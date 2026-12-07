import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { getCropsForScope, getCropById, getDiseaseById } from './src/data/taxonomy';
import { parseUpstreamApiError, validateTaxonomyIds } from './src/utils/datasetLogic';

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
    rejectionReason: {
      type: Type.STRING,
      description: 'If isPlantLeaf is false, explain why (e.g., blurry, non-plant object, microscopy spore).',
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
      description: 'Confidence 0-100 in primaryCropId identification.',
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
    'rejectionReason',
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

  return `You are a specialist agricultural botanist performing STAGE 1 (Species & Anatomy Identification) ONLY.
Do NOT diagnose diseases yet. Your sole job is to:
1. Verify whether this image actually contains real plant leaf/foliage (set isPlantLeaf=false for screenshots, microscopy spores, soil-only, hands-only, or non-plant objects so we NEVER hallucinate).
2. Identify the exact crop species from the allowed list by inspecting leaf venation, lobing depth, margin serration, trichomes/pubescence, surface gloss/wax, and collar/petiole attachment.
3. Explicitly check look-alike botanical groups:
   - Cucurbits: bitter_gourd (deeply 5-7 dissected narrow lobes) vs sponge_gourd (deep sharp pointed 5-7 lobes, dark green) vs ridge_gourd (shallow-angular 5-7 lobes, sandpapery) vs bottle_gourd (soft velvety rounded heart shape) vs snake_gourd (deep basal cordate sinus, 5-lobed) vs pumpkin (large coarse prickly cordate, often silver at vein forks) vs zucchini (deep jagged prickly bush leaf) vs cucumber (triangular-pentagonal rough bristly lobes).
   - Solanaceae: tomato (deeply serrated compound leaflets with glandular hairs) vs potato (smooth-edged oval compound leaflets with tiny interjected leaflets) vs eggplant (large dull felted wavy-edged simple leaf) vs chili (smaller glossy hairless ovate-lanceolate entire leaf).
   - Brassicas: cauliflower (long upright waxy blue-green paddle) vs cabbage (broad rounded cupped waxy blue-green) vs mustard (bright green thin lyrate-lobed) vs radish (stiffly bristly-hairy lyrate rosette) vs turnip (softer light-green lyrate rosette).
   - Legumes: bean (broad ovate rough-papery trifoliate) vs yardlong_bean (long glossy triangular-pointed trifoliate) vs black_gram (hairy narrower ovate-lanceolate trifoliate) vs groundnut (4 rounded oval leaflets in 2 pairs / tetrafoliate).
   - Grasses: rice (narrow 1-2cm linear blade with collar ligule/auricles) vs maize (broad 5-10cm strap blade with thick white midrib & wavy edge) vs wheat (narrow soft blade with clasping hairy auricles) vs sugarcane (long stiff razor-serrated blade with thick white midrib).

ALLOWED CROP IDS:
${lines.join('\n')}`;
}

// ---------- PASS 2: CONSTRAINED PATHOLOGY DIAGNOSIS ----------

const pass2PathologySchema = {
  type: Type.OBJECT,
  properties: {
    cropId: { type: Type.STRING },
    diseaseId: { type: Type.STRING },
    diseaseConfidence: { type: Type.NUMBER, description: '0-100 confidence in disease diagnosis.' },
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
  required: ['cropId', 'diseaseId', 'diseaseConfidence', 'pathologyMarkers', 'careAction', 'topCandidates'],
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
Do NOT invent disease IDs outside the exact list below.
If the leaf is clean and free of lesions, chlorosis, mosaic, or pest feeding, select "healthy".

ALLOWED CROPS & EXACT DISEASE DIAGNOSTIC CRITERIA:
${sections.join('\n\n')}`;
}

// ---------- SINGLE-PASS BASELINE (FAST MODE / COMPARISON) ----------

const singlePassSchema = {
  type: Type.OBJECT,
  properties: {
    isPlantLeaf: { type: Type.BOOLEAN },
    rejectionReason: { type: Type.STRING },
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
    'rejectionReason',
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
  return `Classify this leaf image into one cropId and one diseaseId from the allowed taxonomy. Set isPlantLeaf=false if not a real plant leaf.
Allowed taxonomy:\n${lines.join('\n')}`;
}

export interface ClassificationOutput {
  isPlantLeaf: boolean;
  rejectionReason: string;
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

  // PASS 1: Species & Anti-Hallucination Gate
  const pass1Prompt = buildPass1SpeciesPrompt(scope);
  const pass1UserMsg = lockedCrop
    ? `Verify this is a real plant leaf and inspect its morphology against locked crop ${lockedCrop.label} (${lockedCrop.id}).`
    : `Verify this is a real plant leaf, identify its exact botanical crop species, and rule out look-alikes.`;

  const p1Res = await generateWithResilience(ai, (model) => ({
    model,
    contents: { parts: [imagePart, { text: pass1UserMsg }] },
    config: {
      systemInstruction: pass1Prompt,
      responseMimeType: 'application/json',
      responseSchema: pass1SpeciesSchema,
      thinkingConfig: { thinkingLevel: ThinkingLevel.HIGH },
    },
  }));

  const p1 = JSON.parse((p1Res.text ?? '{}').trim());
  const isPlantLeaf = p1.isPlantLeaf !== false;
  const speciesConfidence = Math.max(0, Math.min(100, Math.round(Number(p1.speciesConfidence) || 0)));

  if (!isPlantLeaf) {
    return {
      isPlantLeaf: false,
      rejectionReason: String(p1.rejectionReason || 'Image does not clearly depict a plant leaf.'),
      cropId: lockedCrop ? lockedCrop.id : 'rice',
      diseaseId: 'healthy',
      confidence: 0,
      speciesConfidence: 0,
      diseaseConfidence: 0,
      needsReview: true,
      pipelineUsed: 'hierarchical_2pass',
      latencyMs: Date.now() - start,
      morphologicalFeatures: String(p1.morphologicalFeatures || ''),
      pathologyMarkers: '',
      lookAlikeNotes: String(p1.lookAlikeNotes || ''),
      careAction: 'Retake photo with a single leaf centered in clear daylight.',
      topCandidates: [],
    };
  }

  const resolvedPrimary = lockedCrop
    ? lockedCrop.id
    : getCropById(String(p1.primaryCropId || ''))?.id ?? scopedCrops[0].id;
  const resolvedSecondary = getCropById(String(p1.secondaryCropId || ''))?.id;

  const candidateCropIds =
    !lockedCrop && speciesConfidence < 82 && resolvedSecondary && resolvedSecondary !== resolvedPrimary
      ? [resolvedPrimary, resolvedSecondary]
      : [resolvedPrimary];

  // PASS 2: Constrained Disease Pathology Diagnosis
  const pass2Prompt = buildPass2PathologyPrompt(candidateCropIds);
  const pass2UserMsg = `Stage 1 identified ${resolvedPrimary} (${speciesConfidence}% species confidence; morphology: ${String(
    p1.morphologicalFeatures || ''
  )}). Diagnose the exact disease_id from the allowed list for ${candidateCropIds.join(' or ')}.`;

  const p2Res = await generateWithResilience(ai, (model) => ({
    model,
    contents: { parts: [imagePart, { text: pass2UserMsg }] },
    config: {
      systemInstruction: pass2Prompt,
      responseMimeType: 'application/json',
      responseSchema: pass2PathologySchema,
      thinkingConfig: { thinkingLevel: ThinkingLevel.HIGH },
    },
  }));

  const p2 = JSON.parse((p2Res.text ?? '{}').trim());
  const targetCropInput = lockedCrop ? lockedCrop.id : String(p2.cropId || resolvedPrimary);
  const validated = validateTaxonomyIds(targetCropInput, String(p2.diseaseId || 'healthy'));
  const diseaseConfidence = Math.max(0, Math.min(100, Math.round(Number(p2.diseaseConfidence) || 0)));
  const combinedConfidence = Math.round(speciesConfidence * 0.45 + diseaseConfidence * 0.55);

  const topCandidates = Array.isArray(p2.topCandidates)
    ? p2.topCandidates.slice(0, 3).map((c: Record<string, unknown>) => {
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
    isPlantLeaf: true,
    rejectionReason: '',
    cropId: validated.cropId,
    diseaseId: validated.diseaseId,
    confidence: combinedConfidence,
    speciesConfidence,
    diseaseConfidence,
    needsReview: combinedConfidence < 70 || speciesConfidence < 70 || !validated.matched,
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
            ? `Classify this ${lockedCrop.label} leaf disease.`
            : `Identify the crop species and leaf disease class.`,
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
  const targetCropInput = lockedCrop ? lockedCrop.id : String(parsed.cropId || 'rice');
  const validated = validateTaxonomyIds(targetCropInput, String(parsed.diseaseId || 'healthy'));
  const confidence = Math.max(0, Math.min(100, Math.round(Number(parsed.confidence) || 0)));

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
    rejectionReason: isPlantLeaf ? '' : String(parsed.rejectionReason || 'Not a plant leaf.'),
    cropId: validated.cropId,
    diseaseId: validated.diseaseId,
    confidence,
    speciesConfidence: confidence,
    diseaseConfidence: confidence,
    needsReview: !isPlantLeaf || confidence < 70 || !validated.matched,
    pipelineUsed: 'rapid_single',
    latencyMs: Date.now() - start,
    morphologicalFeatures: String(parsed.morphologicalFeatures || ''),
    pathologyMarkers: String(parsed.pathologyMarkers || ''),
    lookAlikeNotes: String(parsed.lookAlikeNotes || ''),
    careAction: String(parsed.careAction || ''),
    topCandidates,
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
