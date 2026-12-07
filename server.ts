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
  parseUpstreamApiError,
  QualityIssueCode,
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

async function generateWithResilience(
  ai: GoogleGenAI,
  buildParams: (model: string) => Parameters<GoogleGenAI['models']['generateContent']>[0]
) {
  const retryDelaysMs = [800, 1800];
  let lastParsed = { status: 500, message: 'AI request failed.', retryable: false };

  for (const model of RESILIENT_MODELS) {
    for (let attempt = 0; attempt <= retryDelaysMs.length; attempt++) {
      try {
        return await ai.models.generateContent(buildParams(model));
      } catch (err) {
        const parsed = parseUpstreamApiError(err);
        lastParsed = parsed;
        if (!parsed.retryable) {
          throw new UpstreamAiError(parsed.message, parsed.status);
        }
        if (attempt < retryDelaysMs.length) {
          const jitter = Math.floor(Math.random() * 250);
          await new Promise((r) => setTimeout(r, retryDelaysMs[attempt] + jitter));
        }
      }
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

// ---------- PASS 1: BOTANICAL SPECIES & ANTI-HALLUCINATION GATE ----------

const pass1SpeciesSchema = {
  type: Type.OBJECT,
  properties: {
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
        'If isPlantLeaf or canIdentify is false, describe the exact problem seen in the image (e.g., severe motion blur, blown-out direct sunlight glare washing out veins, hand covering leaf).',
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
      type: Type.NUMBER,
      description: 'Confidence 0-100 in primaryCropId identification. Keep below 70 if key species traits are unclear or invisible.',
    },
    morphologicalFeatures: {
      type: Type.STRING,
      description: 'Observed venation, lobing depth, margin serration, surface hairs/wax, and petiole/collar.',
    },
    lookAlikeNotes: {
      type: Type.STRING,
      description: 'Explicit explanation of why primaryCropId beat secondaryCropId and other look-alikes.',
    },
  },
  required: [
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
  ],
};

function buildPass1SpeciesPrompt(scope: string): string {
  const scopedCrops = getCropsForScope(scope);
  const lines = scopedCrops.map(
    (c) =>
      `- ${c.id} (${c.label} | ${c.scientificName} | Group: ${c.lookAlikeGroup} | Anatomy: ${c.leafMorphology} | Separation: ${c.distinguishingTraits})`
  );

  return `You are a specialist agricultural botanist performing STAGE 1 (Photo Quality & Species Gate) ONLY.
Do NOT diagnose diseases yet.

CRITICAL ZERO-GUESSING POLICY:
- NEVER guess a crop species when diagnostic leaf traits are unreadable or missing.
- Inspect photo quality FIRST:
  * Set isPlantLeaf=false & qualityIssueCode="not_a_leaf" if no real plant leaf is visible (screenshots, hands/soil only, flowers without leaves, microscopy).
  * Set canIdentify=false & qualityIssueCode="motion_blur" if motion blur or out-of-focus softness hides venation, leaf margin, or surface texture.
  * Set canIdentify=false & qualityIssueCode="overexposed_sunlight" if bright direct sunlight / specular glare washes out color, lamina texture, or edges.
  * Set canIdentify=false & qualityIssueCode="too_dark_shadow" if deep shadow or underexposure makes the leaf too dark to inspect.
  * Set canIdentify=false & qualityIssueCode="too_far_low_detail" if the leaf is too distant or tiny to read species traits.
  * Set canIdentify=false & qualityIssueCode="obstructed_leaf" if fingers, dirt, droplets, or overlapping foliage hide key diagnostic areas.
  * Set canIdentify=false & qualityIssueCode="crop_mismatch" if the visible leaf clearly belongs to a species NOT in the allowed list below.
- Whenever isPlantLeaf=false or canIdentify=false, explain the exact problem observed in rejectionReason and give an actionable retake instruction in retakeTip. Set speciesConfidence low (<50).

If clear, identify the exact crop species from the allowed list by checking look-alike botanical groups:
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
    diagnosisCertain: {
      type: Type.BOOLEAN,
      description:
        'False if lesions, halos, mildew/rust pustules, or surface texture are blurry, washed out by glare, in dark shadow, invisible, or too ambiguous to assign a disease without guessing.',
    },
    qualityIssueCode: {
      type: Type.STRING,
      description:
        'One of: none, motion_blur, overexposed_sunlight, too_dark_shadow, too_far_low_detail, obstructed_leaf, ambiguous_symptoms.',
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
    diseaseConfidence: { type: Type.NUMBER, description: '0-100 confidence in disease diagnosis. Keep <65 if uncertain.' },
    pathologyMarkers: { type: Type.STRING, description: 'Exact lesion geometry, halo, color, sporulation, or feeding pattern.' },
    careAction: { type: Type.STRING, description: 'Concise dataset verification or agronomic management note.' },
    topCandidates: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          cropId: { type: Type.STRING },
          diseaseId: { type: Type.STRING },
          confidence: { type: Type.NUMBER },
          rationale: { type: Type.STRING },
        },
        required: ['cropId', 'diseaseId', 'confidence', 'rationale'],
      },
    },
  },
  required: [
    'diagnosisCertain',
    'qualityIssueCode',
    'uncertaintyReason',
    'retakeTip',
    'cropId',
    'diseaseId',
    'diseaseConfidence',
    'pathologyMarkers',
    'careAction',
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

  return `You are a plant pathologist performing STAGE 2 (Disease & Pest Diagnosis) strictly constrained to the pre-identified candidate crop(s).
Inspect lesion shape, margins, chlorotic halos, vein delimitation, upper vs lower leaf mildew/rust pustules, viral mottling/curling, or insect scraping.

CRITICAL ZERO-GUESSING POLICY:
- NEVER guess a disease class (or default to "healthy") if lesion details, spots, or surface texture are blurry, washed out by bright sunlight glare, obscured by shadow/water/dust, too far away, or genuinely ambiguous between diseases.
- If you cannot diagnose confidently from visible evidence, set diagnosisCertain=false, choose the most accurate qualityIssueCode (motion_blur, overexposed_sunlight, too_dark_shadow, too_far_low_detail, obstructed_leaf, or ambiguous_symptoms), explain the exact missing detail in uncertaintyReason, write how to retake in retakeTip, and set diseaseConfidence < 65.
- Only select "healthy" when the leaf lamina is sharp, evenly lit, and demonstrably free of lesions, chlorosis, mosaic, or pest damage.
- Do NOT invent disease IDs outside the exact list below.

ALLOWED CROPS & EXACT DISEASE DIAGNOSTIC CRITERIA:
${sections.join('\n\n')}`;
}

// ---------- SINGLE-PASS BASELINE (FAST MODE / COMPARISON) ----------

const singlePassSchema = {
  type: Type.OBJECT,
  properties: {
    isPlantLeaf: { type: Type.BOOLEAN },
    canIdentify: { type: Type.BOOLEAN },
    qualityIssueCode: { type: Type.STRING },
    rejectionReason: { type: Type.STRING },
    retakeTip: { type: Type.STRING },
    cropId: { type: Type.STRING },
    diseaseId: { type: Type.STRING },
    confidence: { type: Type.NUMBER },
    morphologicalFeatures: { type: Type.STRING },
    pathologyMarkers: { type: Type.STRING },
    lookAlikeNotes: { type: Type.STRING },
    careAction: { type: Type.STRING },
    topCandidates: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          cropId: { type: Type.STRING },
          diseaseId: { type: Type.STRING },
          confidence: { type: Type.NUMBER },
          rationale: { type: Type.STRING },
        },
        required: ['cropId', 'diseaseId', 'confidence', 'rationale'],
      },
    },
  },
  required: [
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
    'topCandidates',
  ],
};

function buildSinglePassPrompt(scope: string): string {
  const scopedCrops = getCropsForScope(scope);
  const lines = scopedCrops.map((crop) => {
    const classIds = crop.classes.map((c) => c.id).join(', ');
    return `- ${crop.id}: [${classIds}]`;
  });
  return `Classify this leaf image into one cropId and one diseaseId from the allowed taxonomy.
ZERO-GUESSING RULE: Never guess crop or disease if the photo is blurry (motion_blur), overexposed by sunlight glare (overexposed_sunlight), too dark (too_dark_shadow), too distant (too_far_low_detail), obstructed (obstructed_leaf), not a leaf (not_a_leaf), wrong crop for the allowed taxonomy (crop_mismatch), or symptoms are too unclear (ambiguous_symptoms). Set isPlantLeaf=false or canIdentify=false, explain the exact visual defect in rejectionReason, and write how to retake in retakeTip.
Allowed taxonomy:\n${lines.join('\n')}`;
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
  topCandidates: Array<{ cropId: string; diseaseId: string; confidence: number; rationale: string }>;
}

async function classifyHierarchical2Pass(
  base64Data: string,
  mimeType: string,
  scope: string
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
- Verify the photo shows a sharp, well-lit ${lockedCrop.label} (${lockedCrop.scientificName}) leaf.
- Set diagnosisCertain=false & qualityIssueCode to one of [motion_blur, overexposed_sunlight, too_dark_shadow, too_far_low_detail, obstructed_leaf, not_a_leaf, crop_mismatch, ambiguous_symptoms] if the leaf is blurry, sun-glared, in deep shadow, obstructed, not a plant leaf, belongs to a DIFFERENT crop species, or lesions are unclear.
- Write the exact visual problem in uncertaintyReason and clear retake instructions in retakeTip.`;

    const lockedRes = await generateWithResilience(ai, (model) => ({
      model,
      contents: {
        parts: [
          imagePart,
          {
            text: `Verify this is a clear ${lockedCrop.label} leaf and diagnose the exact disease_id. Never guess if blurry, glared by sunlight, or uncertain.`,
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
    const diseaseConfidence = Math.max(0, Math.min(100, Math.round(Number(pLocked.diseaseConfidence) || 0)));
    const issueStr = String(pLocked.qualityIssueCode || 'none');
    const isNotLeaf = issueStr === 'not_a_leaf';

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
            confidence: Math.max(0, Math.min(100, Math.round(Number(c.confidence) || 0))),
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
      topCandidates: gate.accepted ? topCandidates : [],
    };
  }

  // PASS 1 (Un-locked multi-crop scope): Species & Anti-Hallucination Gate
  const pass1Prompt = buildPass1SpeciesPrompt(scope);
  const pass1UserMsg = `Verify this is a real plant leaf, identify its exact botanical crop species, and rule out look-alikes.`;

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
  const speciesConfidence = Math.max(0, Math.min(100, Math.round(Number(p1.speciesConfidence) || 0)));

  const p1Gate = evaluateClassificationGate({
    isPlantLeaf,
    canIdentify: p1CanIdentify,
    qualityIssueCode: p1.qualityIssueCode,
    rejectionReason: String(p1.rejectionReason || ''),
    retakeTip: String(p1.retakeTip || ''),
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
      topCandidates: [],
    };
  }

  const resolvedPrimary = getCropById(String(p1.primaryCropId || ''))?.id ?? scopedCrops[0].id;
  const resolvedSecondary = getCropById(String(p1.secondaryCropId || ''))?.id;

  const candidateCropIds =
    speciesConfidence < 82 && resolvedSecondary && resolvedSecondary !== resolvedPrimary
      ? [resolvedPrimary, resolvedSecondary]
      : [resolvedPrimary];

  // PASS 2: Constrained Disease Pathology Diagnosis
  const pass2Prompt = buildPass2PathologyPrompt(candidateCropIds);
  const pass2UserMsg = `Stage 1 identified ${resolvedPrimary} (${speciesConfidence}% species confidence; morphology: ${String(
    p1.morphologicalFeatures || ''
  )}). Diagnose the exact disease_id from the allowed list for ${candidateCropIds.join(' or ')}. If symptoms are too blurry, washed out by sunlight, dark, or ambiguous, set diagnosisCertain=false rather than guessing.`;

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
  const diseaseConfidence = Math.max(0, Math.min(100, Math.round(Number(p2.diseaseConfidence) || 0)));
  const combinedConfidence = Math.round(speciesConfidence * 0.45 + diseaseConfidence * 0.55);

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
          confidence: Math.max(0, Math.min(100, Math.round(Number(c.confidence) || 0))),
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
    topCandidates,
  };
}

async function classifySinglePassBaseline(
  base64Data: string,
  mimeType: string,
  scope: string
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
            ? `Classify this ${lockedCrop.label} leaf disease. If blurry, sun-glared, too dark, obstructed, wrong plant, or symptoms unclear, set canIdentify=false rather than guessing.`
            : `Identify the crop species and leaf disease class. If blurry, sun-glared, too dark, obstructed, or unclear, set canIdentify=false rather than guessing.`,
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
  const confidence = Math.max(0, Math.min(100, Math.round(Number(parsed.confidence) || 0)));

  const gate = evaluateClassificationGate({
    isPlantLeaf,
    canIdentify,
    qualityIssueCode: parsed.qualityIssueCode,
    rejectionReason: String(parsed.rejectionReason || ''),
    retakeTip: String(parsed.retakeTip || ''),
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
          confidence: Math.max(0, Math.min(100, Math.round(Number(c.confidence) || 0))),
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
    topCandidates,
  };
}

// ---------- MULTI-IMAGE BATCH CLASSIFIER (4-6 PHOTOS PER GEMINI CALL) ----------

const batchClassificationSchema = {
  type: Type.ARRAY,
  items: {
    type: Type.OBJECT,
    properties: {
      index: { type: Type.INTEGER, description: '0-based PHOTO_INDEX from the prompt.' },
      isPlantLeaf: { type: Type.BOOLEAN },
      canIdentify: { type: Type.BOOLEAN },
      qualityIssueCode: { type: Type.STRING },
      rejectionReason: { type: Type.STRING },
      retakeTip: { type: Type.STRING },
      cropId: { type: Type.STRING },
      diseaseId: { type: Type.STRING },
      confidence: { type: Type.NUMBER },
      pathologyMarkers: { type: Type.STRING },
    },
    required: [
      'index',
      'isPlantLeaf',
      'canIdentify',
      'qualityIssueCode',
      'rejectionReason',
      'retakeTip',
      'cropId',
      'diseaseId',
      'confidence',
      'pathologyMarkers',
    ],
  },
};

function buildBatchPrompt(scope: string): string {
  const scopedCrops = getCropsForScope(scope);
  const lines = scopedCrops.map((crop) => {
    const clsList = crop.classes.map((c) => `${c.id} (${c.visualMarkers})`).join('; ');
    return `- ${crop.id} [${crop.label}]: ${clsList}`;
  });
  return `You are classifying a numbered batch of field leaf photos (PHOTO_INDEX 0, 1, 2...).
Return ONE JSON object for EVERY index in order.

STRICT ZERO-GUESSING POLICY FOR EACH IMAGE:
- Never guess crop or disease if that photo has motion blur (motion_blur), harsh sunlight glare (overexposed_sunlight), deep dark shadow (too_dark_shadow), leaf too small/far (too_far_low_detail), hand/dirt/leaf obstruction (obstructed_leaf), is not a plant leaf (not_a_leaf), belongs to a crop outside the allowed list (crop_mismatch), or shows unclear/ambiguous symptoms (ambiguous_symptoms).
- Whenever a photo cannot be classified cleanly with high confidence, set canIdentify=false (or isPlantLeaf=false), pick the matching qualityIssueCode, explain the actual problem seen in THAT photo inside rejectionReason, and give a short retake instruction in retakeTip.

ALLOWED CROPS & DISEASE MARKERS:
${lines.join('\n')}`;
}

async function classifyBatchChunk(
  items: Array<{ id: string; base64: string; mimeType: string }>,
  scope: string,
  mode: 'precision' | 'fast'
): Promise<Array<{ id: string; result?: ClassificationOutput; error?: string }>> {
  const start = Date.now();
  const ai = getGeminiClient();
  const scopedCrops = getCropsForScope(scope);
  const lockedCrop = scope.startsWith('crop:') ? scopedCrops[0] : scope === 'rice_9' ? scopedCrops[0] : null;

  const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [
    {
      text: `Analyze all ${items.length} photos below (indices 0 through ${items.length - 1})${
        lockedCrop ? ` under locked crop ${lockedCrop.label} (${lockedCrop.id})` : ''
      }. Output exactly ${items.length} results matching each PHOTO_INDEX.`,
    },
  ];

  items.forEach((item, idx) => {
    parts.push({ text: `PHOTO_INDEX ${idx}:` });
    parts.push({
      inlineData: {
        mimeType: item.mimeType || 'image/jpeg',
        data: item.base64,
      },
    });
  });

  const response = await generateWithResilience(ai, (model) => ({
    model,
    contents: { parts },
    config: {
      systemInstruction: buildBatchPrompt(scope),
      responseMimeType: 'application/json',
      responseSchema: batchClassificationSchema,
      thinkingConfig: {
        thinkingLevel: mode === 'precision' ? ThinkingLevel.MEDIUM : ThinkingLevel.LOW,
      },
    },
  }));

  const rawArray = JSON.parse((response.text ?? '[]').trim());
  const byIndex = new Map<number, Record<string, unknown>>();
  if (Array.isArray(rawArray)) {
    for (const row of rawArray) {
      if (row && typeof row.index === 'number') {
        byIndex.set(row.index, row as Record<string, unknown>);
      }
    }
  }

  const latencyMs = Math.round((Date.now() - start) / Math.max(1, items.length));

  return items.map((item, idx) => {
    const parsed = byIndex.get(idx);
    if (!parsed) {
      return { id: item.id, error: 'Model omitted this photo from batch response. Tap Retry Failed.' };
    }
    const isPlantLeaf = parsed.isPlantLeaf !== false;
    const canIdentify = parsed.canIdentify !== false;
    const targetCropInput = lockedCrop ? lockedCrop.id : String(parsed.cropId || 'rice');
    const validated = validateTaxonomyIds(targetCropInput, String(parsed.diseaseId || 'healthy'));
    const confidence = Math.max(0, Math.min(100, Math.round(Number(parsed.confidence) || 0)));

    const gate = evaluateClassificationGate({
      isPlantLeaf,
      canIdentify,
      qualityIssueCode: parsed.qualityIssueCode,
      rejectionReason: String(parsed.rejectionReason || ''),
      retakeTip: String(parsed.retakeTip || ''),
      speciesConfidence: confidence,
      diseaseConfidence: confidence,
      matched: validated.matched,
    });

    const out: ClassificationOutput = {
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
      pipelineUsed: mode === 'precision' ? 'hierarchical_2pass' : 'rapid_single',
      latencyMs,
      morphologicalFeatures: lockedCrop ? `${lockedCrop.label} batch field pass` : `${validated.cropId} batch pass`,
      pathologyMarkers: String(parsed.pathologyMarkers || ''),
      lookAlikeNotes: '',
      careAction: gate.accepted ? '' : gate.retakeTip,
      topCandidates: [],
    };
    return { id: item.id, result: out };
  });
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

  app.post('/api/classify', async (req, res) => {
    try {
      const { imageDataUrl, scope = 'rice_9', mode = 'precision' } = req.body ?? {};
      if (!imageDataUrl || typeof imageDataUrl !== 'string') {
        return res.status(400).json({ error: 'imageDataUrl is required.' });
      }
      const { base64, mimeType } = parseDataUrl(imageDataUrl);
      if (!base64 || base64.length < 32) {
        return res.status(400).json({ error: 'Invalid or empty image payload.' });
      }
      const result =
        mode === 'fast'
          ? await classifySinglePassBaseline(base64, mimeType, String(scope))
          : await classifyHierarchical2Pass(base64, mimeType, String(scope));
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
      if (items.length > 8) {
        return res.status(400).json({ error: 'Maximum 8 images per /api/classify-batch request.' });
      }
      const prepared = items.map((entry: { id?: unknown; imageDataUrl?: unknown }, idx: number) => {
        const { base64, mimeType } = parseDataUrl(String(entry?.imageDataUrl || ''));
        return {
          id: String(entry?.id || idx),
          base64,
          mimeType,
        };
      });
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

      const response = await generateWithResilience(ai, (model) => ({
        model,
        contents: prompt,
        config: {
          tools: [{ googleSearch: {} }],
        },
      }));

      const chunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
      const sources = chunks
        .map((c: { web?: { uri?: string; title?: string } }) => c.web)
        .filter((w): w is { uri: string; title: string } => Boolean(w?.uri));

      return res.json({
        summary: response.text || 'No grounded summary returned.',
        sources,
      });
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
