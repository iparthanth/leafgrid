import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { getCropsForScope, getCropById, getDiseaseById } from './src/data/taxonomy';
import {
  evaluateClassificationGate,
  JournalAuditResult,
  mergeJournalAudit,
  normalizeConfidenceScore,
  normalizeSubjectBox,
  parseUpstreamApiError,
  QualityIssueCode,
  SubjectBoundingBox,
  validateTaxonomyIds,
} from './src/utils/datasetLogic';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error('GEMINI_API_KEY is not configured. Please set it in Secrets or environment variables.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

const RESILIENT_MODELS = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'] as const;

class UpstreamAiError extends Error {
  statusCode: number;
  constructor(message: string, statusCode: number) {
    super(message);
    this.statusCode = statusCode;
  }
}

const modelCooldownUntil: Record<string, number> = {};

async function generateWithResilience(
  ai: GoogleGenAI,
  buildParams: (model: string) => Parameters<GoogleGenAI['models']['generateContent']>[0]
) {
  let lastParsed = { status: 500, message: 'AI request failed.', retryable: false };

  for (let pass = 0; pass < 2; pass++) {
    const now = Date.now();
    // Prefer models not currently in a 429 cooldown window
    const orderedModels = [...RESILIENT_MODELS].sort((a, b) => {
      const aCooling = (modelCooldownUntil[a] || 0) > now ? 1 : 0;
      const bCooling = (modelCooldownUntil[b] || 0) > now ? 1 : 0;
      return aCooling - bCooling;
    });

    for (const model of orderedModels) {
      const waitMs = (modelCooldownUntil[model] || 0) - Date.now();
      if (waitMs > 0) {
        if (pass === 0 && orderedModels.some((m) => (modelCooldownUntil[m] || 0) <= Date.now())) {
          continue; // Try an available fallback model immediately
        }
        await new Promise((r) => setTimeout(r, Math.min(waitMs, 6000)));
      }

      const attempts = model === RESILIENT_MODELS[0] ? 1 : 2;
      for (let attempt = 0; attempt < attempts; attempt++) {
        try {
          return await ai.models.generateContent(buildParams(model));
        } catch (err) {
          const parsed = parseUpstreamApiError(err);
          lastParsed = parsed;
          if (!parsed.retryable) {
            throw new UpstreamAiError(parsed.message, parsed.status);
          }
          if (parsed.status === 429) {
            const isDailyQuota = /per_day|daily|limit:\s*0|exceeded your current quota/i.test(
              err instanceof Error ? err.message : String(err)
            );
            modelCooldownUntil[model] = Date.now() + (isDailyQuota ? 300000 : 45000);
            break; // Immediately switch to fallback model rather than sleeping on a rate-limited model
          }
          if (attempt + 1 < attempts) {
            await new Promise((r) => setTimeout(r, 900 + Math.floor(Math.random() * 250)));
          }
        }
      }
    }

    if (pass === 0) {
      await new Promise((r) => setTimeout(r, 2500 + Math.floor(Math.random() * 400)));
    }
  }

  throw new UpstreamAiError(lastParsed.message, lastParsed.status);
}

function isSafePublicUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.startsWith('169.254.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      host.endsWith('.internal') ||
      host.endsWith('.local')
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function parseDataUrl(dataUrl: string): { base64: string; mimeType: string } {
  const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (match) {
    return { mimeType: match[1], base64: match[2] };
  }
  return { mimeType: 'image/jpeg', base64: dataUrl };
}

// ---------- SHARED VISUAL METADATA SUB-SCHEMAS ----------

const subjectBoxSchema = {
  type: Type.OBJECT,
  properties: {
    ymin: { type: Type.INTEGER, description: '0-1000 top edge of primary foreground leaf' },
    xmin: { type: Type.INTEGER, description: '0-1000 left edge of primary foreground leaf' },
    ymax: { type: Type.INTEGER, description: '0-1000 bottom edge of primary foreground leaf' },
    xmax: { type: Type.INTEGER, description: '0-1000 right edge of primary foreground leaf' },
  },
  required: ['ymin', 'xmin', 'ymax', 'xmax'],
};

const JOURNAL_AUDIT_PROMPT_GUIDE = `PUBLICATION / JOURNAL AUDIT SCREENING (for scientific papers & benchmark datasets):
Check the whole photo for defects that cause journal reviewers to reject dataset images, and list ALL applicable codes in journalDefectCodes:
- "watermark_or_text": Any camera watermark ("Shot with ReLens", "Shot on...", date stamps, phone logos) or overlaid text labels (e.g., handwritten/typed words like "mula" or numbers). Do NOT reject the photo for diagnosis just because of a corner watermark—classify the leaf AND flag watermark_or_text!
- "background_clutter": Competing background leaves, weeds, yellow leaves behind the focal leaf, or busy foliage overlapping behind the subject.
- "foreign_object": Fingers, hands, shoes, plastic plant pots, stakes, ruler clutter, or tools in frame.
- "low_resolution": Noticeable pixelation, heavy JPEG blocking, or tiny cropped scale.
- "blur_or_glare": Mild focus softness or specular sun highlights on part of the blade even if still classifiable.`;

const FOREGROUND_LOCK_GUIDE = `PRIMARY FOREGROUND SUBJECT LOCK (CRITICAL):
Field photos often contain ONE closest, centered foreground leaf (the photographer's intended subject) in front of other canopy leaves (sometimes bright yellow/diseased background leaves!), weeds/grass, soil, or fruits.
1. FIRST output "subjectBox" bounding ONLY that single closest, centered foreground leaf blade (normalized 0-1000 ymin, xmin, ymax, xmax).
2. State in "backgroundIgnored" any peripheral leaves, yellow corner leaves, weeds, stems, hands/feet, or watermarks deliberately ignored outside subjectBox.
3. CHECK SHARPNESS & EXPOSURE STRICTLY INSIDE subjectBox (compare against background!): Even if background grass, rice panicles, soil, or trellis leaves are razor-sharp, if the primary foreground leaf blade inside subjectBox has soft/fuzzy/misfocused edges or motion blur (shallow focus missed the front leaf), you MUST reject it (canIdentify=false / diagnosisCertain=false, qualityIssueCode="motion_blur"). NEVER classify a blurry foreground leaf!
4. FRUIT / NON-LEAF CENTERED CHECK: If the main sharp centered object in the foreground is a hanging fruit/gourd, bamboo trellis, stem, or landscape horizon rather than a close-up leaf lamina, set isPlantLeaf=false & qualityIssueCode="not_a_leaf" (or "too_far_low_detail").
5. Base your botanical disease diagnosis STRICTLY on tissue INSIDE subjectBox (never let a yellowed/spotted background leaf contaminate a foreground leaf or vice versa), while checking the leaf's petiole attachment/base just outside fingers if needed to verify palmate vs simple attachment.
6. PALMATE OKRA vs SERRATED JUTE: When a serrated elongated blade is held upright by fingers, check below/around the holding fingers: if the petiole base splits into multiple radiating palmate lobes/ribs (especially reddish palmate ribs), it is OKRA — never confuse a single held okra lobe with unlobed Jute.`;

export interface ImageInputMeta {
  originalWidth?: number;
  originalHeight?: number;
  filename?: string;
}

// ---------- PASS 1: BOTANICAL SPECIES & ANTI-HALLUCINATION GATE ----------

const pass1SpeciesSchema = {
  type: Type.OBJECT,
  properties: {
    subjectBox: subjectBoxSchema,
    backgroundIgnored: {
      type: Type.STRING,
      description: 'Brief note of any background leaves, grass/weeds, or corner watermarks deliberately ignored outside the primary foreground leaf.',
    },
    isPlantLeaf: {
      type: Type.BOOLEAN,
      description: 'True only if the image clearly shows a real plant leaf or plant foliage.',
    },
    canIdentify: {
      type: Type.BOOLEAN,
      description:
        'False if blur, harsh sunlight glare, heavy shadow, obstruction, low detail, or off-frame leaf prevents confident crop species identification.',
    },
    qualityIssueCode: {
      type: Type.STRING,
      description:
        'One of: none, motion_blur, overexposed_sunlight, too_dark_shadow, too_far_low_detail, obstructed_leaf, not_a_leaf, crop_mismatch, ambiguous_symptoms.',
    },
    rejectionReason: {
      type: Type.STRING,
      description:
        'If isPlantLeaf or canIdentify is false, describe the exact problem seen in the image (e.g., severe motion blur, blown-out direct sunlight glare washing out veins, landscape canopy shot too far).',
    },
    retakeTip: {
      type: Type.STRING,
      description: 'Concrete field instruction telling the user how to retake this specific photo.',
    },
    primaryCropId: {
      type: Type.STRING,
      description: 'Exact snake_case crop ID from the allowed list.',
    },
    secondaryCropId: {
      type: Type.STRING,
      description: 'Closest look-alike crop ID from the allowed list.',
    },
    speciesConfidence: {
      type: Type.INTEGER,
      description: 'Integer percentage 0 to 100 (e.g. 92, NEVER 0.92). Keep below 70 if key species traits are unclear or invisible.',
    },
    morphologicalFeatures: {
      type: Type.STRING,
      description: 'Observed venation, lobing depth, margin serration, surface hairs/wax, and petiole/collar on the primary foreground leaf.',
    },
    lookAlikeNotes: {
      type: Type.STRING,
      description: 'Explicit explanation of why primaryCropId beat secondaryCropId and other look-alikes.',
    },
    journalDefectCodes: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: 'Applicable codes from: watermark_or_text, background_clutter, foreign_object, low_resolution, blur_or_glare.',
    },
    journalNotes: {
      type: Type.STRING,
      description: 'Short publication quality review note.',
    },
  },
  propertyOrdering: [
    'subjectBox',
    'backgroundIgnored',
    'isPlantLeaf',
    'canIdentify',
    'qualityIssueCode',
    'rejectionReason',
    'retakeTip',
    'primaryCropId',
    'secondaryCropId',
    'speciesConfidence',
    'morphologicalFeatures',
    'lookAlikeNotes',
    'journalDefectCodes',
    'journalNotes',
  ],
  required: [
    'subjectBox',
    'backgroundIgnored',
    'isPlantLeaf',
    'canIdentify',
    'qualityIssueCode',
    'rejectionReason',
    'retakeTip',
    'primaryCropId',
    'secondaryCropId',
    'speciesConfidence',
    'morphologicalFeatures',
    'lookAlikeNotes',
    'journalDefectCodes',
    'journalNotes',
  ],
};

function buildPass1SpeciesPrompt(scope: string): string {
  const scopedCrops = getCropsForScope(scope);
  const lines = scopedCrops.map(
    (c) =>
      `- ${c.id} (${c.label} | ${c.scientificName} | Group: ${c.lookAlikeGroup} | Anatomy: ${c.leafMorphology} | Separation: ${c.distinguishingTraits})`
  );

  return `You are a specialist agricultural botanist performing STAGE 1 (Foreground Leaf Lock, Photo Quality & Species Gate) ONLY.
Do NOT diagnose diseases yet.

${FOREGROUND_LOCK_GUIDE}

CRITICAL ZERO-GUESSING POLICY:
- NEVER guess a crop species when diagnostic leaf traits are unreadable or missing.
- Inspect photo quality FIRST:
  * Set isPlantLeaf=false & qualityIssueCode="not_a_leaf" if no real plant leaf is visible (screenshots, hands/soil only, flowers without leaves, microscopy).
  * Set canIdentify=false & qualityIssueCode="motion_blur" if motion blur or out-of-focus softness hides venation, leaf margin, or surface texture on the primary foreground leaf.
  * Set canIdentify=false & qualityIssueCode="overexposed_sunlight" if bright direct sunlight / specular glare washes out color, lamina texture, or edges.
  * Set canIdentify=false & qualityIssueCode="too_dark_shadow" if deep shadow or underexposure makes the leaf too dark to inspect.
  * Set canIdentify=false & qualityIssueCode="too_far_low_detail" if the shot is a wide landscape field / plot panorama or the leaf is too distant/tiny to inspect spots or margins cleanly.
  * Set canIdentify=false & qualityIssueCode="obstructed_leaf" if fingers, dirt, droplets, or overlapping foliage hide key diagnostic areas of the primary leaf.
  * Set canIdentify=false & qualityIssueCode="crop_mismatch" if the visible primary leaf clearly belongs to a species NOT in the allowed list below (e.g. taro/kochu, ornamental weed, tree not listed).
- Whenever isPlantLeaf=false or canIdentify=false, explain the exact problem observed in rejectionReason and give an actionable retake instruction in retakeTip. Set speciesConfidence low (<50).
- Return speciesConfidence as an INTEGER 0 to 100 (e.g. 92), NEVER a 0..1 decimal.

${JOURNAL_AUDIT_PROMPT_GUIDE}

Look-alike botanical groups:
- Cucurbits: bitter_gourd vs sponge_gourd vs ridge_gourd vs bottle_gourd vs snake_gourd vs pumpkin vs zucchini vs cucumber.
- Solanaceae: tomato vs potato vs eggplant vs chili.
- Brassicas: cauliflower vs cabbage vs mustard vs radish vs turnip.
- Legumes: bean vs yardlong_bean vs black_gram vs groundnut.
- Grasses: rice vs maize vs wheat vs sugarcane.

ALLOWED CROP IDS:
${lines.join('\n')}`;
}

// ---------- PASS 2: CONSTRAINED PATHOLOGY DIAGNOSIS ----------

const pass2PathologySchema = {
  type: Type.OBJECT,
  properties: {
    subjectBox: subjectBoxSchema,
    backgroundIgnored: {
      type: Type.STRING,
      description: 'Peripheral background foliage, weeds, or watermarks ignored outside the primary foreground leaf.',
    },
    diagnosisCertain: {
      type: Type.BOOLEAN,
      description:
        'False if lesions, halos, mildew/rust pustules, or surface texture on the primary foreground leaf are blurry, washed out by glare, in dark shadow, invisible, or too ambiguous to assign a disease without guessing.',
    },
    qualityIssueCode: {
      type: Type.STRING,
      description:
        'One of: none, motion_blur, overexposed_sunlight, too_dark_shadow, too_far_low_detail, obstructed_leaf, not_a_leaf, crop_mismatch, ambiguous_symptoms.',
    },
    uncertaintyReason: {
      type: Type.STRING,
      description: 'If diagnosisCertain is false, state specifically what cannot be seen or why guessing would risk a wrong label.',
    },
    retakeTip: {
      type: Type.STRING,
      description: 'Concrete field guidance for retaking a sharp, evenly lit close-up of the symptoms.',
    },
    cropId: { type: Type.STRING },
    diseaseId: { type: Type.STRING },
    diseaseConfidence: {
      type: Type.INTEGER,
      description: 'Integer percentage 0 to 100 (e.g. 90, NEVER 0.90). Keep <65 if uncertain.',
    },
    pathologyMarkers: { type: Type.STRING, description: 'Exact lesion geometry, halo, color, sporulation, or feeding pattern on the primary leaf.' },
    careAction: { type: Type.STRING, description: 'Concise dataset verification or agronomic management note.' },
    journalDefectCodes: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: 'Applicable codes from: watermark_or_text, background_clutter, foreign_object, low_resolution, blur_or_glare.',
    },
    journalNotes: {
      type: Type.STRING,
      description: 'Short publication quality review note.',
    },
    topCandidates: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          cropId: { type: Type.STRING },
          diseaseId: { type: Type.STRING },
          confidence: { type: Type.INTEGER, description: 'Integer 0 to 100.' },
          rationale: { type: Type.STRING },
        },
        required: ['cropId', 'diseaseId', 'confidence', 'rationale'],
      },
    },
  },
  propertyOrdering: [
    'subjectBox',
    'backgroundIgnored',
    'diagnosisCertain',
    'qualityIssueCode',
    'uncertaintyReason',
    'retakeTip',
    'cropId',
    'diseaseId',
    'diseaseConfidence',
    'pathologyMarkers',
    'careAction',
    'journalDefectCodes',
    'journalNotes',
    'topCandidates',
  ],
  required: [
    'subjectBox',
    'backgroundIgnored',
    'diagnosisCertain',
    'qualityIssueCode',
    'uncertaintyReason',
    'retakeTip',
    'cropId',
    'diseaseId',
    'diseaseConfidence',
    'pathologyMarkers',
    'careAction',
    'journalDefectCodes',
    'journalNotes',
    'topCandidates',
  ],
};

function buildPass2PathologyPrompt(candidateCropIds: string[]): string {
  const crops = candidateCropIds
    .map((id) => getCropById(id))
    .filter((c): c is NonNullable<typeof c> => Boolean(c));

  const sections = crops.map((crop) => {
    const clsLines = crop.classes
      .map((cls) => `  * ${cls.id} (${cls.label} | ${cls.pathogenType} | ${cls.causalAgent}): ${cls.visualMarkers}`)
      .join('\n');
    return `CROP ${crop.id} (${crop.label}):\n${clsLines}`;
  });

  return `You are a plant pathologist performing STAGE 2 (Foreground Leaf Pathology Diagnosis) strictly constrained to the pre-identified candidate crop(s).
${FOREGROUND_LOCK_GUIDE}

Inspect lesion shape, margins, chlorotic halos, vein delimitation, upper vs lower leaf mildew/rust pustules, viral mottling/curling, or insect scraping ONLY inside subjectBox.

CRITICAL ZERO-GUESSING POLICY:
- NEVER guess a disease class (or default to "healthy") if lesion details, spots, or surface texture are blurry, washed out by bright sunlight glare, obscured by shadow/water/dust, too far away, or genuinely ambiguous between diseases.
- If you cannot diagnose confidently from visible evidence, set diagnosisCertain=false, choose the most accurate qualityIssueCode (motion_blur, overexposed_sunlight, too_dark_shadow, too_far_low_detail, obstructed_leaf, or ambiguous_symptoms), explain the exact missing detail in uncertaintyReason, write how to retake in retakeTip, and set diseaseConfidence < 65.
- Only select "healthy" when the primary foreground leaf lamina is sharp, evenly lit, and demonstrably free of lesions, chlorosis, mosaic, or pest damage (even if a background leaf is yellow!).
- Return all confidence scores as INTEGERS 0 to 100 (e.g. 91), NEVER decimals like 0.91.
- Do NOT invent disease IDs outside the exact list below.

${JOURNAL_AUDIT_PROMPT_GUIDE}

ALLOWED CROPS & EXACT DISEASE DIAGNOSTIC CRITERIA:
${sections.join('\n\n')}`;
}

// ---------- SINGLE-PASS FAST CLASSIFIER (HIGH-THROUGHPUT PARALLEL BATCH & RAPID CAMERA) ----------

const singlePassSchema = {
  type: Type.OBJECT,
  properties: {
    subjectBox: subjectBoxSchema,
    backgroundIgnored: {
      type: Type.STRING,
      description: 'Background canopy leaves, weeds, soil, or watermarks ignored outside subjectBox.',
    },
    isPlantLeaf: { type: Type.BOOLEAN },
    canIdentify: { type: Type.BOOLEAN },
    qualityIssueCode: { type: Type.STRING },
    rejectionReason: { type: Type.STRING },
    retakeTip: { type: Type.STRING },
    cropId: { type: Type.STRING },
    diseaseId: { type: Type.STRING },
    confidence: {
      type: Type.INTEGER,
      description: 'Integer percentage 0 to 100 (e.g. 93). NEVER return 0.93.',
    },
    morphologicalFeatures: { type: Type.STRING },
    pathologyMarkers: { type: Type.STRING },
    lookAlikeNotes: { type: Type.STRING },
    careAction: { type: Type.STRING },
    journalDefectCodes: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: 'Applicable codes from: watermark_or_text, background_clutter, foreign_object, low_resolution, blur_or_glare.',
    },
    journalNotes: {
      type: Type.STRING,
      description: 'Short publication quality review note.',
    },
    topCandidates: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          cropId: { type: Type.STRING },
          diseaseId: { type: Type.STRING },
          confidence: { type: Type.INTEGER },
          rationale: { type: Type.STRING },
        },
        required: ['cropId', 'diseaseId', 'confidence', 'rationale'],
      },
    },
  },
  propertyOrdering: [
    'subjectBox',
    'backgroundIgnored',
    'isPlantLeaf',
    'canIdentify',
    'qualityIssueCode',
    'rejectionReason',
    'retakeTip',
    'cropId',
    'diseaseId',
    'confidence',
    'morphologicalFeatures',
    'pathologyMarkers',
    'lookAlikeNotes',
    'careAction',
    'journalDefectCodes',
    'journalNotes',
    'topCandidates',
  ],
  required: [
    'subjectBox',
    'backgroundIgnored',
    'isPlantLeaf',
    'canIdentify',
    'qualityIssueCode',
    'rejectionReason',
    'retakeTip',
    'cropId',
    'diseaseId',
    'confidence',
    'morphologicalFeatures',
    'pathologyMarkers',
    'lookAlikeNotes',
    'careAction',
    'journalDefectCodes',
    'journalNotes',
    'topCandidates',
  ],
};

function buildSinglePassPrompt(scope: string): string {
  const scopedCrops = getCropsForScope(scope);
  const lines = scopedCrops.map((crop) => {
    const classIds = crop.classes.map((c) => c.id).join(', ');
    return `- ${crop.id} (${crop.leafMorphology}) -> [${classIds}]`;
  });
  return `Classify the PRIMARY FOREGROUND leaf in this image into one cropId and one diseaseId from the allowed taxonomy.
${FOREGROUND_LOCK_GUIDE}

ZERO-GUESSING RULE: Never guess crop or disease if the primary foreground leaf inside subjectBox is blurry/out-of-focus (motion_blur—even if background weeds are sharp!), overexposed by sunlight glare (overexposed_sunlight), too dark (too_dark_shadow), too distant / landscape plot panorama (too_far_low_detail), obstructed (obstructed_leaf), not a close-up leaf such as a hanging fruit/gourd on a trellis (not_a_leaf), belongs to a species outside the allowed taxonomy (crop_mismatch), or symptoms are unclear (ambiguous_symptoms). Set isPlantLeaf=false or canIdentify=false, explain the exact visual defect in rejectionReason, and write how to retake in retakeTip.
Return confidence as an INTEGER 0 to 100 (e.g. 92), NEVER a 0..1 decimal.

${JOURNAL_AUDIT_PROMPT_GUIDE}

Allowed taxonomy:
${lines.join('\n')}`;
}

// ---------- WHOLE-PLANT PRE-SCAN SCHEMA ("PLANT LOCK MEMORY") ----------

const cropPlantSchema = {
  type: Type.OBJECT,
  properties: {
    isCropPlant: {
      type: Type.BOOLEAN,
      description: 'True if the image shows a whole crop plant, vine, bush, seedling, or crop plot/canopy.',
    },
    canIdentify: {
      type: Type.BOOLEAN,
      description: 'True if canopy foliage, stems, vine tendrils, flowers, fruits/pods, or growth habit identify the crop with >=70% certainty.',
    },
    cropId: {
      type: Type.STRING,
      description: 'Exact snake_case cropId from the allowed list.',
    },
    alternativeCropId: {
      type: Type.STRING,
      description: 'Closest look-alike cropId if uncertain.',
    },
    confidence: {
      type: Type.INTEGER,
      description: 'Integer percentage 0 to 100 (e.g., 91). NEVER 0.91.',
    },
    plantTraits: {
      type: Type.STRING,
      description: 'Observed whole-plant morphology (vine/trellis, rosette, erect stem, pod/fruit shape, panicle, leaf arrangement).',
    },
    rejectionReason: {
      type: Type.STRING,
      description: 'If canIdentify is false, state why the plant crop cannot be locked safely.',
    },
  },
  propertyOrdering: [
    'isCropPlant',
    'canIdentify',
    'cropId',
    'alternativeCropId',
    'confidence',
    'plantTraits',
    'rejectionReason',
  ],
  required: [
    'isCropPlant',
    'canIdentify',
    'cropId',
    'alternativeCropId',
    'confidence',
    'plantTraits',
    'rejectionReason',
  ],
};

function buildCropPlantPrompt(scope: string): string {
  const effectiveScope =
    scope === 'rice_9' || scope.startsWith('crop:') ? 'all_37' : scope;
  const scopedCrops = getCropsForScope(effectiveScope);
  const lines = scopedCrops.map(
    (c) => `- ${c.id} (${c.label} | ${c.scientificName} | ${c.leafMorphology})`
  );
  return `You are an agronomist identifying the WHOLE CROP PLANT species from a field overview, trellis, bush, or crop plot before close-up leaf inspection.
Use whole-plant architecture (canopy habit, stems, tendrils, flowers, fruits/pods, leaf arrangement) to identify the primary centered crop plant.
If no crop plant is visible or the image is too blurry/ambiguous or an uncatalogued wild plant/weed, set canIdentify=false and explain in rejectionReason.
Return confidence as an INTEGER 0 to 100 (e.g. 92), NEVER a decimal like 0.92.

ALLOWED CROP IDS:
${lines.join('\n')}`;
}

export interface ClassificationOutput {
  isPlantLeaf: boolean;
  canIdentify: boolean;
  qualityIssueCode: QualityIssueCode;
  rejectionReason: string;
  retakeTip: string;
  cropId: string;
  diseaseId: string;
  confidence: number;
  speciesConfidence: number;
  diseaseConfidence: number;
  needsReview: boolean;
  pipelineUsed: 'hierarchical_2pass' | 'rapid_single';
  latencyMs: number;
  morphologicalFeatures: string;
  pathologyMarkers: string;
  lookAlikeNotes: string;
  careAction: string;
  subjectBox?: SubjectBoundingBox;
  backgroundIgnored: string;
  journalAudit: JournalAuditResult;
  topCandidates: Array<{ cropId: string; diseaseId: string; confidence: number; rationale: string }>;
}

async function classifyHierarchical2Pass(
  base64Data: string,
  mimeType: string,
  scope: string,
  meta: ImageInputMeta = {}
): Promise<ClassificationOutput> {
  const start = Date.now();
  const ai = getGeminiClient();
  const scopedCrops = getCropsForScope(scope);
  const lockedCrop = scope.startsWith('crop:') ? scopedCrops[0] : scope === 'rice_9' ? scopedCrops[0] : null;
  const imagePart = { inlineData: { mimeType: mimeType || 'image/jpeg', data: base64Data } };

  // Optimization: When scope locks to a single crop (e.g. rice_9 or crop:tomato),
  // combine leaf quality gate + crop match + pathology into 1 precision call instead of 2 sequential calls.
  if (lockedCrop) {
    const lockedPrompt = `${buildPass2PathologyPrompt([lockedCrop.id])}

ALSO CHECK QUALITY & CROP MATCH BEFORE DIAGNOSING:
- Verify the PRIMARY FOREGROUND leaf (inside subjectBox) is a sharp, well-lit ${lockedCrop.label} (${lockedCrop.scientificName}) leaf.
- Set diagnosisCertain=false & qualityIssueCode to one of [motion_blur, overexposed_sunlight, too_dark_shadow, too_far_low_detail, obstructed_leaf, not_a_leaf, crop_mismatch, ambiguous_symptoms] if the primary leaf is blurry, sun-glared, in deep shadow, too distant (landscape canopy shot), obstructed, not a plant leaf, belongs to a DIFFERENT crop species, or lesions are unclear.
- Write the exact visual problem in uncertaintyReason and clear retake instructions in retakeTip.`;

    const lockedRes = await generateWithResilience(ai, (model) => ({
      model,
      contents: {
        parts: [
          imagePart,
          {
            text: `Locate the primary foreground ${lockedCrop.label} leaf in subjectBox, ignore background leaves/weeds, verify crop & quality, and diagnose the exact disease_id. Never guess if blurry, glared by sunlight, too distant, or uncertain.`,
          },
        ],
      },
      config: {
        systemInstruction: lockedPrompt,
        responseMimeType: 'application/json',
        responseSchema: pass2PathologySchema,
        thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
      },
    }));

    const pLocked = JSON.parse((lockedRes.text ?? '{}').trim());
    const validated = validateTaxonomyIds(lockedCrop.id, String(pLocked.diseaseId || 'healthy'));
    const diseaseConfidence = normalizeConfidenceScore(pLocked.diseaseConfidence);
    const issueStr = String(pLocked.qualityIssueCode || 'none');
    const isNotLeaf = issueStr === 'not_a_leaf';
    const subjectBox = normalizeSubjectBox(pLocked.subjectBox);
    const backgroundIgnored = String(pLocked.backgroundIgnored || '').trim();
    const journalAudit = mergeJournalAudit({
      aiIssues: pLocked.journalDefectCodes,
      aiSummary: String(pLocked.journalNotes || ''),
      originalWidth: meta.originalWidth,
      originalHeight: meta.originalHeight,
      filename: meta.filename,
    });

    const gate = evaluateClassificationGate({
      isPlantLeaf: !isNotLeaf,
      canIdentify: pLocked.diagnosisCertain !== false,
      qualityIssueCode: issueStr,
      rejectionReason: String(pLocked.uncertaintyReason || ''),
      retakeTip: String(pLocked.retakeTip || ''),
      speciesConfidence: isNotLeaf ? 0 : Math.max(diseaseConfidence, issueStr === 'crop_mismatch' ? 35 : 90),
      diseaseConfidence,
      matched: validated.matched,
    });

    const topCandidates = Array.isArray(pLocked.topCandidates)
      ? pLocked.topCandidates.slice(0, 3).map((c: Record<string, unknown>) => {
          const v = validateTaxonomyIds(lockedCrop.id, String(c.diseaseId || validated.diseaseId));
          return {
            cropId: v.cropId,
            diseaseId: v.diseaseId,
            confidence: normalizeConfidenceScore(c.confidence),
            rationale: String(c.rationale || ''),
          };
        })
      : [];

    return {
      isPlantLeaf: !isNotLeaf,
      canIdentify: gate.accepted,
      qualityIssueCode: gate.issueCode,
      rejectionReason: gate.reason,
      retakeTip: gate.retakeTip,
      cropId: validated.cropId,
      diseaseId: validated.diseaseId,
      confidence: gate.accepted ? diseaseConfidence : 0,
      speciesConfidence: gate.accepted ? 95 : 0,
      diseaseConfidence,
      needsReview: !gate.accepted || diseaseConfidence < 80,
      pipelineUsed: 'hierarchical_2pass',
      latencyMs: Date.now() - start,
      morphologicalFeatures: `${lockedCrop.label} locked-scope verification`,
      pathologyMarkers: String(pLocked.pathologyMarkers || ''),
      lookAlikeNotes: `Single-crop lock (${lockedCrop.label})`,
      careAction: gate.accepted ? String(pLocked.careAction || '') : gate.retakeTip,
      subjectBox,
      backgroundIgnored,
      journalAudit,
      topCandidates: gate.accepted ? topCandidates : [],
    };
  }

  // PASS 1 (Un-locked multi-crop scope): Foreground Subject Lock, Quality & Species Gate
  const pass1Prompt = buildPass1SpeciesPrompt(scope);
  const pass1UserMsg = `Locate the single closest foreground leaf in subjectBox, note ignored background foliage/watermarks, verify quality, and identify its exact botanical crop species.`;

  const p1Res = await generateWithResilience(ai, (model) => ({
    model,
    contents: { parts: [imagePart, { text: pass1UserMsg }] },
    config: {
      systemInstruction: pass1Prompt,
      responseMimeType: 'application/json',
      responseSchema: pass1SpeciesSchema,
      thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
    },
  }));

  const p1 = JSON.parse((p1Res.text ?? '{}').trim());
  const isPlantLeaf = p1.isPlantLeaf !== false;
  const p1CanIdentify = p1.canIdentify !== false;
  const speciesConfidence = normalizeConfidenceScore(p1.speciesConfidence);
  const p1Box = normalizeSubjectBox(p1.subjectBox);
  const p1BgIgnored = String(p1.backgroundIgnored || '').trim();
  const p1Journal = mergeJournalAudit({
    aiIssues: p1.journalDefectCodes,
    aiSummary: String(p1.journalNotes || ''),
    originalWidth: meta.originalWidth,
    originalHeight: meta.originalHeight,
    filename: meta.filename,
  });

  const boxMaxSpan = p1Box ? Math.max(p1Box.xmax - p1Box.xmin, p1Box.ymax - p1Box.ymin) : 1000;
  const tooSmallTinySubject = boxMaxSpan < 220;

  const p1Gate = evaluateClassificationGate({
    isPlantLeaf,
    canIdentify: p1CanIdentify && !tooSmallTinySubject,
    qualityIssueCode: tooSmallTinySubject ? 'too_far_low_detail' : p1.qualityIssueCode,
    rejectionReason: tooSmallTinySubject
      ? 'Only a tiny distant leaf (<22% of frame) was found behind foreground objects — move closer so the target leaf fills the center.'
      : String(p1.rejectionReason || ''),
    retakeTip: tooSmallTinySubject
      ? 'Move the camera closer (15–30 cm) so a single focal leaf blade fills the viewfinder center.'
      : String(p1.retakeTip || ''),
    speciesConfidence,
    diseaseConfidence: 100, // evaluated in Pass 2
    matched: Boolean(getCropById(String(p1.primaryCropId || ''))),
  });

  if (!p1Gate.accepted) {
    return {
      isPlantLeaf,
      canIdentify: false,
      qualityIssueCode: p1Gate.issueCode,
      rejectionReason: p1Gate.reason,
      retakeTip: p1Gate.retakeTip,
      cropId: 'rice',
      diseaseId: 'healthy',
      confidence: 0,
      speciesConfidence: isPlantLeaf ? speciesConfidence : 0,
      diseaseConfidence: 0,
      needsReview: true,
      pipelineUsed: 'hierarchical_2pass',
      latencyMs: Date.now() - start,
      morphologicalFeatures: String(p1.morphologicalFeatures || ''),
      pathologyMarkers: '',
      lookAlikeNotes: String(p1.lookAlikeNotes || ''),
      careAction: p1Gate.retakeTip,
      subjectBox: p1Box,
      backgroundIgnored: p1BgIgnored,
      journalAudit: p1Journal,
      topCandidates: [],
    };
  }

  const resolvedPrimary = getCropById(String(p1.primaryCropId || ''))?.id ?? scopedCrops[0].id;
  const resolvedSecondary = getCropById(String(p1.secondaryCropId || ''))?.id;

  const candidateCropIds =
    speciesConfidence < 82 && resolvedSecondary && resolvedSecondary !== resolvedPrimary
      ? [resolvedPrimary, resolvedSecondary]
      : [resolvedPrimary];

  // PASS 2: Constrained Disease Pathology Diagnosis on primary foreground leaf
  const pass2Prompt = buildPass2PathologyPrompt(candidateCropIds);
  const pass2UserMsg = `Stage 1 locked the primary foreground ${resolvedPrimary} leaf (${speciesConfidence}% species confidence; subjectBox: ${
    p1Box ? `${p1Box.xmin},${p1Box.ymin}..${p1Box.xmax},${p1Box.ymax}` : 'center'
  }; morphology: ${String(
    p1.morphologicalFeatures || ''
  )}). Diagnose ONLY that foreground leaf from the allowed list for ${candidateCropIds.join(' or ')}. Ignore peripheral/background leaves. If symptoms are blurry, glared, dark, or ambiguous, set diagnosisCertain=false.`;

  const p2Res = await generateWithResilience(ai, (model) => ({
    model,
    contents: { parts: [imagePart, { text: pass2UserMsg }] },
    config: {
      systemInstruction: pass2Prompt,
      responseMimeType: 'application/json',
      responseSchema: pass2PathologySchema,
      thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
    },
  }));

  const p2 = JSON.parse((p2Res.text ?? '{}').trim());
  const targetCropInput = String(p2.cropId || resolvedPrimary);
  const validated = validateTaxonomyIds(targetCropInput, String(p2.diseaseId || 'healthy'));
  const diseaseConfidence = normalizeConfidenceScore(p2.diseaseConfidence);
  const combinedConfidence = Math.round(speciesConfidence * 0.45 + diseaseConfidence * 0.55);

  const p2Box = normalizeSubjectBox(p2.subjectBox) || p1Box;
  const bgIgnored = String(p2.backgroundIgnored || p1BgIgnored).trim();
  const combinedDefectCodes = [
    ...(Array.isArray(p1.journalDefectCodes) ? p1.journalDefectCodes : []),
    ...(Array.isArray(p2.journalDefectCodes) ? p2.journalDefectCodes : []),
  ];
  const journalAudit = mergeJournalAudit({
    aiIssues: combinedDefectCodes,
    aiSummary: String(p2.journalNotes || p1.journalNotes || ''),
    originalWidth: meta.originalWidth,
    originalHeight: meta.originalHeight,
    filename: meta.filename,
  });

  const p2Gate = evaluateClassificationGate({
    isPlantLeaf: true,
    canIdentify: p2.diagnosisCertain !== false,
    qualityIssueCode: p2.qualityIssueCode,
    rejectionReason: String(p2.uncertaintyReason || ''),
    retakeTip: String(p2.retakeTip || ''),
    speciesConfidence,
    diseaseConfidence,
    matched: validated.matched,
  });

  if (!p2Gate.accepted) {
    return {
      isPlantLeaf: true,
      canIdentify: false,
      qualityIssueCode: p2Gate.issueCode,
      rejectionReason: p2Gate.reason,
      retakeTip: p2Gate.retakeTip,
      cropId: validated.cropId,
      diseaseId: validated.diseaseId,
      confidence: combinedConfidence,
      speciesConfidence,
      diseaseConfidence,
      needsReview: true,
      pipelineUsed: 'hierarchical_2pass',
      latencyMs: Date.now() - start,
      morphologicalFeatures: String(p1.morphologicalFeatures || ''),
      pathologyMarkers: String(p2.pathologyMarkers || ''),
      lookAlikeNotes: String(p1.lookAlikeNotes || ''),
      careAction: p2Gate.retakeTip,
      subjectBox: p2Box,
      backgroundIgnored: bgIgnored,
      journalAudit,
      topCandidates: [],
    };
  }

  const topCandidates = Array.isArray(p2.topCandidates)
    ? p2.topCandidates.slice(0, 3).map((c: Record<string, unknown>) => {
        const v = validateTaxonomyIds(
          String(c.cropId || validated.cropId),
          String(c.diseaseId || validated.diseaseId)
        );
        return {
          cropId: v.cropId,
          diseaseId: v.diseaseId,
          confidence: normalizeConfidenceScore(c.confidence),
          rationale: String(c.rationale || ''),
        };
      })
    : [];

  return {
    isPlantLeaf: true,
    canIdentify: true,
    qualityIssueCode: 'none',
    rejectionReason: '',
    retakeTip: '',
    cropId: validated.cropId,
    diseaseId: validated.diseaseId,
    confidence: combinedConfidence,
    speciesConfidence,
    diseaseConfidence,
    needsReview: combinedConfidence < 80,
    pipelineUsed: 'hierarchical_2pass',
    latencyMs: Date.now() - start,
    morphologicalFeatures: String(p1.morphologicalFeatures || ''),
    pathologyMarkers: String(p2.pathologyMarkers || ''),
    lookAlikeNotes: String(p1.lookAlikeNotes || ''),
    careAction: String(p2.careAction || ''),
    subjectBox: p2Box,
    backgroundIgnored: bgIgnored,
    journalAudit,
    topCandidates,
  };
}

async function classifySinglePassBaseline(
  base64Data: string,
  mimeType: string,
  scope: string,
  meta: ImageInputMeta = {}
): Promise<ClassificationOutput> {
  const start = Date.now();
  const ai = getGeminiClient();
  const scopedCrops = getCropsForScope(scope);
  const lockedCrop = scope.startsWith('crop:') ? scopedCrops[0] : scope === 'rice_9' ? scopedCrops[0] : null;
  const imagePart = { inlineData: { mimeType: mimeType || 'image/jpeg', data: base64Data } };

  const response = await generateWithResilience(ai, (model) => ({
    model,
    contents: {
      parts: [
        imagePart,
        {
          text: lockedCrop
            ? `Lock onto the closest foreground ${lockedCrop.label} leaf in subjectBox, ignore background leaves, and classify its disease. If blurry, sun-glared, too dark, obstructed, too distant, wrong plant, or unclear, set canIdentify=false.`
            : `Lock onto the single closest foreground leaf in subjectBox, ignore background leaves/weeds, and identify its crop species & disease. If blurry, sun-glared, too dark, obstructed, too distant, or outside taxonomy, set canIdentify=false.`,
        },
      ],
    },
    config: {
      systemInstruction: buildSinglePassPrompt(scope),
      responseMimeType: 'application/json',
      responseSchema: singlePassSchema,
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
    },
  }));

  const parsed = JSON.parse((response.text ?? '{}').trim());
  const isPlantLeaf = parsed.isPlantLeaf !== false;
  const canIdentify = parsed.canIdentify !== false;
  const targetCropInput = lockedCrop ? lockedCrop.id : String(parsed.cropId || 'rice');
  const validated = validateTaxonomyIds(targetCropInput, String(parsed.diseaseId || 'healthy'));
  const confidence = normalizeConfidenceScore(parsed.confidence);
  const subjectBox = normalizeSubjectBox(parsed.subjectBox);
  const backgroundIgnored = String(parsed.backgroundIgnored || '').trim();
  const journalAudit = mergeJournalAudit({
    aiIssues: parsed.journalDefectCodes,
    aiSummary: String(parsed.journalNotes || ''),
    originalWidth: meta.originalWidth,
    originalHeight: meta.originalHeight,
    filename: meta.filename,
  });

  const boxMaxSpan = subjectBox
    ? Math.max(subjectBox.xmax - subjectBox.xmin, subjectBox.ymax - subjectBox.ymin)
    : 1000;
  const tooSmallTinySubject = boxMaxSpan < 220;

  const gate = evaluateClassificationGate({
    isPlantLeaf,
    canIdentify: canIdentify && !tooSmallTinySubject,
    qualityIssueCode: tooSmallTinySubject ? 'too_far_low_detail' : parsed.qualityIssueCode,
    rejectionReason: tooSmallTinySubject
      ? 'Only a tiny distant leaf (<22% of frame) was found behind foreground objects — move closer so the target leaf fills the center.'
      : String(parsed.rejectionReason || ''),
    retakeTip: tooSmallTinySubject
      ? 'Move the camera closer (15–30 cm) so a single focal leaf blade fills the viewfinder center.'
      : String(parsed.retakeTip || ''),
    speciesConfidence: confidence,
    diseaseConfidence: confidence,
    matched: validated.matched,
  });

  const topCandidates = Array.isArray(parsed.topCandidates)
    ? parsed.topCandidates.slice(0, 3).map((c: Record<string, unknown>) => {
        const v = validateTaxonomyIds(
          lockedCrop ? lockedCrop.id : String(c.cropId || validated.cropId),
          String(c.diseaseId || validated.diseaseId)
        );
        return {
          cropId: v.cropId,
          diseaseId: v.diseaseId,
          confidence: normalizeConfidenceScore(c.confidence),
          rationale: String(c.rationale || ''),
        };
      })
    : [];

  return {
    isPlantLeaf,
    canIdentify: gate.accepted,
    qualityIssueCode: gate.issueCode,
    rejectionReason: gate.reason,
    retakeTip: gate.retakeTip,
    cropId: validated.cropId,
    diseaseId: validated.diseaseId,
    confidence,
    speciesConfidence: confidence,
    diseaseConfidence: confidence,
    needsReview: !gate.accepted || confidence < 80,
    pipelineUsed: 'rapid_single',
    latencyMs: Date.now() - start,
    morphologicalFeatures: String(parsed.morphologicalFeatures || ''),
    pathologyMarkers: String(parsed.pathologyMarkers || ''),
    lookAlikeNotes: String(parsed.lookAlikeNotes || ''),
    careAction: gate.accepted ? String(parsed.careAction || '') : gate.retakeTip,
    subjectBox,
    backgroundIgnored,
    journalAudit,
    topCandidates,
  };
}

// ---------- PARALLEL ISOLATED BATCH WORKER (ZERO CROSS-IMAGE LEAKAGE) ----------

async function classifyBatchChunk(
  items: Array<{ id: string; base64: string; mimeType: string; meta: ImageInputMeta }>,
  scope: string,
  mode: 'precision' | 'fast'
): Promise<Array<{ id: string; result?: ClassificationOutput; error?: string }>> {
  const results: Array<{ id: string; result?: ClassificationOutput; error?: string }> = new Array(items.length);
  let nextIdx = 0;
  const concurrency = Math.min(3, items.length);

  const worker = async (workerIndex: number) => {
    if (workerIndex > 0) {
      await new Promise((r) => setTimeout(r, workerIndex * 180));
    }
    while (true) {
      const idx = nextIdx++;
      if (idx >= items.length) break;
      const item = items[idx];
      try {
        const out =
          mode === 'precision'
            ? await classifyHierarchical2Pass(item.base64, item.mimeType, scope, item.meta)
            : await classifySinglePassBaseline(item.base64, item.mimeType, scope, item.meta);
        results[idx] = { id: item.id, result: out };
      } catch (err: unknown) {
        const parsed =
          err instanceof UpstreamAiError
            ? { status: err.statusCode, message: err.message }
            : parseUpstreamApiError(err);
        results[idx] = { id: item.id, error: parsed.message };
      }
    }
  };

  await Promise.all(Array.from({ length: concurrency }, (_, i) => worker(i)));
  return results;
}

async function identifyWholeCropPlant(
  base64Data: string,
  mimeType: string,
  scope: string
) {
  const start = Date.now();
  const ai = getGeminiClient();
  const imagePart = { inlineData: { mimeType: mimeType || 'image/jpeg', data: base64Data } };

  const response = await generateWithResilience(ai, (model) => ({
    model,
    contents: {
      parts: [
        imagePart,
        {
          text: 'Identify the whole crop plant species in this overview frame so leaf capture can be locked to this crop.',
        },
      ],
    },
    config: {
      systemInstruction: buildCropPlantPrompt(scope),
      responseMimeType: 'application/json',
      responseSchema: cropPlantSchema,
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
    },
  }));

  const parsed = JSON.parse((response.text ?? '{}').trim());
  const isCropPlant = parsed.isCropPlant !== false;
  const confidence = normalizeConfidenceScore(parsed.confidence);
  const crop = getCropById(String(parsed.cropId || ''));
  const altCrop = getCropById(String(parsed.alternativeCropId || ''));
  const canIdentify = isCropPlant && parsed.canIdentify !== false && Boolean(crop) && confidence >= 68;

  return {
    isCropPlant,
    canIdentify,
    cropId: crop?.id ?? '',
    cropLabel: crop?.label ?? '',
    scientificName: crop?.scientificName ?? '',
    alternativeCropId: altCrop?.id ?? '',
    confidence,
    plantTraits: String(parsed.plantTraits || '').trim(),
    rejectionReason: canIdentify
      ? ''
      : String(parsed.rejectionReason || 'Could not identify the crop plant confidently from this overview angle.').trim(),
    latencyMs: Date.now() - start,
  };
}

async function fetchPublicImageAsBase64(imageUrl: string): Promise<{ base64: string; mimeType: string }> {
  if (!isSafePublicUrl(imageUrl)) {
    throw new Error('A valid public http/https image URL is required.');
  }
  const fetchRes = await fetch(imageUrl, {
    headers: { 'User-Agent': 'LeafGridResearchApp/1.0' },
    signal: AbortSignal.timeout(15000),
  });
  if (!fetchRes.ok) {
    throw new Error(`Failed to fetch image URL (HTTP ${fetchRes.status}).`);
  }
  const contentType = fetchRes.headers.get('content-type') || 'image/jpeg';
  if (!contentType.startsWith('image/')) {
    throw new Error(`URL did not return an image (got ${contentType}).`);
  }
  const arrayBuf = await fetchRes.arrayBuffer();
  if (arrayBuf.byteLength > 15 * 1024 * 1024) {
    throw new Error('Image exceeds 15MB limit.');
  }
  return {
    base64: Buffer.from(arrayBuf).toString('base64'),
    mimeType: contentType.split(';')[0],
  };
}

async function startServer() {
  const app = express();
  const httpServer = http.createServer(app);
  app.use(express.json({ limit: '25mb' }));

  app.get('/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'leafgrid',
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
    });
  });

  app.post('/api/identify-crop-plant', async (req, res) => {
    try {
      const { imageDataUrl, scope = 'all_37' } = req.body ?? {};
      if (!imageDataUrl || typeof imageDataUrl !== 'string') {
        return res.status(400).json({ error: 'imageDataUrl is required.' });
      }
      const { base64, mimeType } = parseDataUrl(imageDataUrl);
      if (!base64 || base64.length < 32) {
        return res.status(400).json({ error: 'Invalid or empty image payload.' });
      }
      const result = await identifyWholeCropPlant(base64, mimeType, String(scope));
      return res.json(result);
    } catch (err: unknown) {
      const parsed = err instanceof UpstreamAiError
        ? { status: err.statusCode, message: err.message }
        : parseUpstreamApiError(err);
      console.error('[api/identify-crop-plant] error:', parsed.message);
      return res.status(parsed.status).json({ error: parsed.message });
    }
  });

  app.post('/api/classify', async (req, res) => {
    try {
      const { imageDataUrl, scope = 'rice_9', mode = 'precision', originalWidth, originalHeight, filename } = req.body ?? {};
      if (!imageDataUrl || typeof imageDataUrl !== 'string') {
        return res.status(400).json({ error: 'imageDataUrl is required.' });
      }
      const { base64, mimeType } = parseDataUrl(imageDataUrl);
      if (!base64 || base64.length < 32) {
        return res.status(400).json({ error: 'Invalid or empty image payload.' });
      }
      const meta: ImageInputMeta = {
        originalWidth: typeof originalWidth === 'number' ? originalWidth : undefined,
        originalHeight: typeof originalHeight === 'number' ? originalHeight : undefined,
        filename: typeof filename === 'string' ? filename : undefined,
      };
      const result =
        mode === 'fast'
          ? await classifySinglePassBaseline(base64, mimeType, String(scope), meta)
          : await classifyHierarchical2Pass(base64, mimeType, String(scope), meta);
      return res.json(result);
    } catch (err: unknown) {
      const parsed = err instanceof UpstreamAiError
        ? { status: err.statusCode, message: err.message }
        : parseUpstreamApiError(err);
      console.error('[api/classify] error:', parsed.message);
      return res.status(parsed.status).json({ error: parsed.message });
    }
  });

  app.post('/api/classify-batch', async (req, res) => {
    try {
      const { items, scope = 'rice_9', mode = 'fast' } = req.body ?? {};
      if (!Array.isArray(items) || items.length === 0) {
        return res.status(400).json({ error: 'items array is required.' });
      }
      if (items.length > 10) {
        return res.status(400).json({ error: 'Maximum 10 images per /api/classify-batch request.' });
      }
      const prepared = items.map(
        (
          entry: {
            id?: unknown;
            imageDataUrl?: unknown;
            originalWidth?: unknown;
            originalHeight?: unknown;
            filename?: unknown;
          },
          idx: number
        ) => {
          const { base64, mimeType } = parseDataUrl(String(entry?.imageDataUrl || ''));
          return {
            id: String(entry?.id || idx),
            base64,
            mimeType,
            meta: {
              originalWidth: typeof entry?.originalWidth === 'number' ? entry.originalWidth : undefined,
              originalHeight: typeof entry?.originalHeight === 'number' ? entry.originalHeight : undefined,
              filename: typeof entry?.filename === 'string' ? entry.filename : undefined,
            },
          };
        }
      );
      if (prepared.some((p) => !p.base64 || p.base64.length < 32)) {
        return res.status(400).json({ error: 'One or more batch items have invalid image data.' });
      }
      const results = await classifyBatchChunk(
        prepared,
        String(scope),
        mode === 'precision' ? 'precision' : 'fast'
      );
      return res.json({ results });
    } catch (err: unknown) {
      const parsed = err instanceof UpstreamAiError
        ? { status: err.statusCode, message: err.message }
        : parseUpstreamApiError(err);
      console.error('[api/classify-batch] error:', parsed.message);
      return res.status(parsed.status).json({ error: parsed.message });
    }
  });

  app.post('/api/benchmark-url', async (req, res) => {
    try {
      const { imageUrl, scope = 'all_37', mode = 'precision' } = req.body ?? {};
      const { base64, mimeType } = await fetchPublicImageAsBase64(String(imageUrl || ''));
      const result =
        mode === 'fast'
          ? await classifySinglePassBaseline(base64, mimeType, String(scope))
          : await classifyHierarchical2Pass(base64, mimeType, String(scope));
      return res.json({
        ...result,
        previewDataUrl: `data:${mimeType};base64,${base64}`,
      });
    } catch (err: unknown) {
      const parsed = err instanceof UpstreamAiError
        ? { status: err.statusCode, message: err.message }
        : parseUpstreamApiError(err);
      console.error('[api/benchmark-url] error:', parsed.message);
      return res.status(parsed.status).json({ error: parsed.message });
    }
  });

  app.post('/api/compare-url', async (req, res) => {
    try {
      const { imageUrl, scope = 'all_37' } = req.body ?? {};
      const { base64, mimeType } = await fetchPublicImageAsBase64(String(imageUrl || ''));
      const [hierarchical, baseline] = await Promise.all([
        classifyHierarchical2Pass(base64, mimeType, String(scope)),
        classifySinglePassBaseline(base64, mimeType, String(scope)),
      ]);
      return res.json({ hierarchical, baseline });
    } catch (err: unknown) {
      const parsed = err instanceof UpstreamAiError
        ? { status: err.statusCode, message: err.message }
        : parseUpstreamApiError(err);
      console.error('[api/compare-url] error:', parsed.message);
      return res.status(parsed.status).json({ error: parsed.message });
    }
  });

  app.post('/api/search-web-leaves', async (req, res) => {
    try {
      const { cropId, diseaseId } = req.body ?? {};
      const crop = getCropById(String(cropId || ''));
      const disease = crop ? getDiseaseById(crop.id, String(diseaseId || '')) : undefined;
      if (!crop) {
        return res.status(400).json({ error: 'Valid cropId is required.' });
      }

      const sciPrimary = crop.scientificName.split('/')[0].replace(/\(.*?\)/g, '').trim();
      const agentClean = disease?.causalAgent
        ? disease.causalAgent.replace(/\(.*?\)/g, '').split('/')[0].split(',')[0].trim()
        : '';

      const queries: string[] = [];
      if (disease && disease.id !== 'healthy') {
        queries.push(`${crop.label} ${disease.label}`);
        if (
          agentClean &&
          !/^(none|abiotic|physiological|nutrient|multiple)/i.test(agentClean) &&
          agentClean.length > 3
        ) {
          queries.push(`${agentClean} ${crop.label}`);
          queries.push(`${agentClean} leaf`);
        }
        queries.push(`${sciPrimary} ${disease.label}`);
        queries.push(`${crop.label} ${disease.id.replace(/_/g, ' ')}`);
        queries.push(`${crop.label} leaf disease`);
      } else {
        queries.push(`${sciPrimary} leaf`);
        queries.push(`${crop.label} leaves`);
        queries.push(`${crop.label} plant leaf`);
      }

      const uniqueQueries = Array.from(new Set(queries.map((q) => q.trim()).filter(Boolean)));
      const collected: Array<{ title: string; mime: string; imageUrl: string }> = [];
      const seenUrls = new Set<string>();
      let usedQuery = uniqueQueries[0] || crop.label;

      for (const queryTerm of uniqueQueries) {
        const apiUrl = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(
          queryTerm
        )}&gsrnamespace=6&gsrlimit=12&prop=imageinfo&iiprop=url|mime&iiurlwidth=800&format=json`;

        const fetchRes = await fetch(apiUrl, {
          headers: { 'User-Agent': 'LeafGridResearchApp/1.0' },
          signal: AbortSignal.timeout(10000),
        });
        if (!fetchRes.ok) continue;

        const data = await fetchRes.json();
        const pages = Object.values(data?.query?.pages || {}) as Array<{
          title?: string;
          imageinfo?: Array<{ mime?: string; thumburl?: string; url?: string }>;
        }>;

        const filtered = pages
          .map((p) => {
            const info = p.imageinfo?.[0];
            const title = (p.title || '').replace(/^File:/, '');
            const url = (info?.thumburl || info?.url || '').split('?')[0];
            return {
              title,
              mime: info?.mime || '',
              imageUrl: url,
            };
          })
          .filter(
            (item) =>
              (item.mime === 'image/jpeg' || item.mime === 'image/png') &&
              item.imageUrl.startsWith('https://') &&
              !/conidia|spore|microscop|diagram|illustration|drawing|sketch|chart|herbarium_label/i.test(
                item.title
              )
          );

        if (filtered.length > 0 && collected.length === 0) {
          usedQuery = queryTerm;
        }
        for (const item of filtered) {
          if (!seenUrls.has(item.imageUrl)) {
            seenUrls.add(item.imageUrl);
            collected.push(item);
          }
          if (collected.length >= 6) break;
        }
        if (collected.length >= 5) break;
      }

      return res.json({ query: usedQuery, items: collected.slice(0, 6) });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Web leaf search failed';
      console.error('[api/search-web-leaves] error:', message);
      return res.status(500).json({ error: message });
    }
  });

  app.post('/api/research-disease', async (req, res) => {
    try {
      const { cropId, diseaseId } = req.body ?? {};
      const crop = getCropById(String(cropId || ''));
      const disease = crop ? getDiseaseById(crop.id, String(diseaseId || '')) : undefined;
      if (!crop || !disease) {
        return res.status(400).json({ error: 'Valid cropId and diseaseId are required.' });
      }
      const ai = getGeminiClient();
      const prompt = `Verify published plant pathology references and field diagnostic criteria for "${crop.label} (${crop.scientificName}) — ${disease.label} (${disease.causalAgent})". Summarize:
1. Key diagnostic leaf symptoms that distinguish it from look-alike diseases on ${crop.label}.
2. Common published leaf datasets or extension guides covering this class.
3. Field collection tips (lighting, leaf angle, adaxial vs abaxial side) for training high-accuracy CV models.`;

      // 1. Try live Google Search grounding once without poisoning shared image-model cooldowns
      try {
        const groundedRes = await ai.models.generateContent({
          model: RESILIENT_MODELS[0],
          contents: prompt,
          config: {
            tools: [{ googleSearch: {} }],
          },
        });
        const chunks = groundedRes.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
        const sources = chunks
          .map((c: { web?: { uri?: string; title?: string } }) => c.web)
          .filter((w): w is { uri: string; title: string } => Boolean(w?.uri));
        if (groundedRes.text) {
          return res.json({
            summary: groundedRes.text,
            sources,
          });
        }
      } catch (searchErr) {
        const parsedSearch = parseUpstreamApiError(searchErr);
        console.warn('[api/research-disease] Google Search grounding unavailable, switching to Wikipedia + AI synthesis:', parsedSearch.message);
      }

      // 2. Fallback: Fetch live Wikipedia plant-pathology references & synthesize via resilient Gemini text pass
      const wikiSources: Array<{ uri: string; title: string; snippet: string }> = [];
      try {
        const searchTerms = [
          `${crop.label} ${disease.id === 'healthy' ? crop.scientificName : disease.label}`,
          disease.causalAgent && !/^(none|abiotic|physiological|multiple)/i.test(disease.causalAgent)
            ? disease.causalAgent.replace(/\(.*?\)/g, '').split('/')[0].trim()
            : crop.scientificName,
        ];
        const seenPageIds = new Set<number>();
        for (const term of searchTerms) {
          const wikiUrl = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
            term
          )}&srlimit=3&format=json`;
          const wRes = await fetch(wikiUrl, {
            headers: { 'User-Agent': 'LeafGridResearchApp/1.0' },
            signal: AbortSignal.timeout(8000),
          });
          if (!wRes.ok) continue;
          const wJson = await wRes.json();
          const hits = Array.isArray(wJson?.query?.search) ? wJson.query.search : [];
          for (const hit of hits) {
            if (typeof hit?.pageid === 'number' && !seenPageIds.has(hit.pageid)) {
              seenPageIds.add(hit.pageid);
              wikiSources.push({
                uri: `https://en.wikipedia.org/?curid=${hit.pageid}`,
                title: `${String(hit.title || 'Wikipedia Reference')} — Wikipedia`,
                snippet: String(hit.snippet || '').replace(/<[^>]+>/g, ''),
              });
            }
            if (wikiSources.length >= 4) break;
          }
          if (wikiSources.length >= 4) break;
        }
      } catch {
        // Proceed with built-in taxonomic markers if offline
      }

      const publicSources = wikiSources.map(({ uri, title }) => ({ uri, title }));
      const excerptBlock = wikiSources.length
        ? `\n\nRetrieved reference excerpts:\n${wikiSources.map((s) => `- ${s.title}: ${s.snippet}`).join('\n')}`
        : '';

      try {
        const synthRes = await generateWithResilience(ai, (model) => ({
          model,
          contents: `${prompt}\n\nVerified LeafGrid Morphology: ${crop.leafMorphology}\nVerified Pathology Markers: ${disease.visualMarkers}${excerptBlock}`,
        }));
        return res.json({
          summary: synthRes.text || `${crop.label} — ${disease.label} (${disease.causalAgent}): ${disease.visualMarkers}`,
          sources: publicSources,
        });
      } catch {
        // Final offline-resilient fallback using built-in curated taxonomy + fetched Wikipedia links
        return res.json({
          summary: `1. Diagnostic Symptoms (${crop.label} — ${disease.label}): ${disease.visualMarkers}\n2. Botanical Look-Alike Separation: ${crop.distinguishingTraits}\n3. Field Collection Guidance: Frame one sharp, evenly lit foreground leaf in the center; keep bright background leaves out of focus or use Plant Lock first.`,
          sources: publicSources,
        });
      }
    } catch (err: unknown) {
      const parsed = err instanceof UpstreamAiError
        ? { status: err.statusCode, message: err.message }
        : parseUpstreamApiError(err);
      console.error('[api/research-disease] error:', parsed.message);
      return res.status(parsed.status).json({ error: parsed.message });
    }
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ws: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = fs.existsSync(path.join(__dirname, 'index.html'))
      ? __dirname
      : path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (req, res) => {
      if (req.path.startsWith('/api/')) {
        return res.status(404).json({ error: 'Not found' });
      }
      return res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`LeafGrid server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
