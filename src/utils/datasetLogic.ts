import { CROPS, getCropsForScope, getCropById, getDiseaseById } from '../data/taxonomy';

export interface CandidateMatch {
  cropId: string;
  diseaseId: string;
  confidence: number;
  rationale: string;
}

export interface SubjectBoundingBox {
  ymin: number; // 0..1000 normalized
  xmin: number; // 0..1000 normalized
  ymax: number; // 0..1000 normalized
  xmax: number; // 0..1000 normalized
}

export type JournalDefectCode =
  | 'watermark_or_text'
  | 'background_clutter'
  | 'foreign_object'
  | 'low_resolution'
  | 'blur_or_glare';

export const JOURNAL_DEFECT_LABELS: Record<JournalDefectCode, string> = {
  watermark_or_text: 'Camera Watermark / Text Overlay',
  background_clutter: 'Heavy Background Foliage Clutter',
  foreign_object: 'Hand / Pot / Foreign Object in Frame',
  low_resolution: 'Low Resolution (<600px) or Compression Artifact',
  blur_or_glare: 'Soft Focus / Sunlight Glare / Lighting Defect',
};

export interface JournalAuditResult {
  status: 'publication_ready' | 'needs_cleanup' | 'excluded';
  issues: JournalDefectCode[];
  summary: string;
}

export interface CapturedLeafSample {
  id: string;
  filename: string;
  dataUrl: string;
  capturedAt: number;
  source: 'camera' | 'upload';
  cropId: string;
  diseaseId: string;
  confidence: number;
  speciesConfidence?: number;
  diseaseConfidence?: number;
  needsReview?: boolean;
  pipelineUsed?: 'hierarchical_2pass' | 'rapid_single';
  morphologicalFeatures: string;
  pathologyMarkers: string;
  isLookAlikeChecked: boolean;
  lookAlikeNotes: string;
  careAction: string;
  topCandidates: CandidateMatch[];
  verifiedByUser: boolean;
  perceptualHash?: string;
  originalWidth?: number;
  originalHeight?: number;
  subjectBox?: SubjectBoundingBox;
  backgroundIgnored?: string;
  journalAudit?: JournalAuditResult;
}

export function isSampleNeedsReview(sample: Pick<CapturedLeafSample, 'confidence' | 'speciesConfidence' | 'needsReview' | 'verifiedByUser'>): boolean {
  if (sample.verifiedByUser) return false;
  if (sample.needsReview) return true;
  if (sample.confidence < 70) return true;
  if (typeof sample.speciesConfidence === 'number' && sample.speciesConfidence < 70) return true;
  return false;
}

export type QualityIssueCode =
  | 'none'
  | 'motion_blur'
  | 'overexposed_sunlight'
  | 'too_dark_shadow'
  | 'too_far_low_detail'
  | 'obstructed_leaf'
  | 'not_a_leaf'
  | 'crop_mismatch'
  | 'ambiguous_symptoms'
  | 'low_confidence';

export const QUALITY_ISSUE_LABELS: Record<QualityIssueCode, string> = {
  none: 'Clear',
  motion_blur: 'Blurry / Out of Focus',
  overexposed_sunlight: 'Harsh Sunlight / Glare',
  too_dark_shadow: 'Too Dark / Shadow',
  too_far_low_detail: 'Too Far / Low Detail',
  obstructed_leaf: 'Leaf Obstructed / Hidden',
  not_a_leaf: 'Not a Plant Leaf',
  crop_mismatch: 'Outside Active Crop Scope',
  ambiguous_symptoms: 'Unclear / Ambiguous Symptoms',
  low_confidence: 'Low Certainty — Cannot Guess',
};

const VALID_ISSUE_CODES = new Set<QualityIssueCode>(Object.keys(QUALITY_ISSUE_LABELS) as QualityIssueCode[]);

export function normalizeQualityIssueCode(raw: unknown): QualityIssueCode {
  const s = String(raw || '').trim() as QualityIssueCode;
  return VALID_ISSUE_CODES.has(s) ? s : 'none';
}

export function normalizeConfidenceScore(raw: unknown, allowUnityAsHundred = true): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  if (n > 0 && n < 1) {
    return Math.max(0, Math.min(100, Math.round(n * 100)));
  }
  if (n === 1 && allowUnityAsHundred) {
    return 100;
  }
  return Math.max(0, Math.min(100, Math.round(n)));
}

export function normalizeSubjectBox(raw: unknown): SubjectBoundingBox | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const ymin = Number(obj.ymin);
  const xmin = Number(obj.xmin);
  const ymax = Number(obj.ymax);
  const xmax = Number(obj.xmax);
  if (![ymin, xmin, ymax, xmax].every((v) => Number.isFinite(v))) return undefined;
  const clamp = (v: number) => Math.max(0, Math.min(1000, Math.round(v)));
  const cymin = clamp(ymin);
  const cxmin = clamp(xmin);
  const cymax = clamp(ymax);
  const cxmax = clamp(xmax);
  if (cymax - cymin < 40 || cxmax - cxmin < 40) return undefined;
  return { ymin: cymin, xmin: cxmin, ymax: cymax, xmax: cxmax };
}

const VALID_JOURNAL_DEFECTS = new Set<JournalDefectCode>(
  Object.keys(JOURNAL_DEFECT_LABELS) as JournalDefectCode[]
);

export function mergeJournalAudit(params: {
  aiIssues?: unknown;
  aiSummary?: string;
  originalWidth?: number;
  originalHeight?: number;
  filename?: string;
}): JournalAuditResult {
  const issuesSet = new Set<JournalDefectCode>();
  if (Array.isArray(params.aiIssues)) {
    for (const raw of params.aiIssues) {
      const code = String(raw || '').trim() as JournalDefectCode;
      if (VALID_JOURNAL_DEFECTS.has(code)) {
        issuesSet.add(code);
      }
    }
  }
  if (
    typeof params.originalWidth === 'number' &&
    typeof params.originalHeight === 'number' &&
    Math.min(params.originalWidth, params.originalHeight) > 0 &&
    Math.min(params.originalWidth, params.originalHeight) < 600
  ) {
    issuesSet.add('low_resolution');
  }

  const issues = Array.from(issuesSet);
  if (issues.length === 0) {
    return {
      status: 'publication_ready',
      issues: [],
      summary: (params.aiSummary || '').trim() || 'Clean foreground leaf framing, sharp focus, and no visible watermarks.',
    };
  }
  return {
    status: 'needs_cleanup',
    issues,
    summary:
      (params.aiSummary || '').trim() ||
      issues.map((i) => JOURNAL_DEFECT_LABELS[i]).join('; '),
  };
}

export function computeDHashFromGrayscale9x8(pixels: ArrayLike<number>): string {
  if (pixels.length < 72) return '';
  let hex = '';
  for (let row = 0; row < 8; row++) {
    let nibble = 0;
    for (let col = 0; col < 8; col++) {
      const left = pixels[row * 9 + col];
      const right = pixels[row * 9 + col + 1];
      const bit = left > right ? 1 : 0;
      nibble = (nibble << 1) | bit;
      if (col === 3 || col === 7) {
        hex += nibble.toString(16);
        nibble = 0;
      }
    }
  }
  return hex;
}

export function hammingDistanceHex(hexA: string, hexB: string): number {
  if (!hexA || !hexB || hexA.length !== hexB.length) return 64;
  let dist = 0;
  for (let i = 0; i < hexA.length; i++) {
    const x = parseInt(hexA[i], 16) ^ parseInt(hexB[i], 16);
    if (Number.isNaN(x)) return 64;
    // Popcount 4-bit nibble
    dist += ((x >> 0) & 1) + ((x >> 1) & 1) + ((x >> 2) & 1) + ((x >> 3) & 1);
  }
  return dist;
}

export function findDuplicateHash(
  candidateHash: string | undefined,
  existingHashes: Iterable<string>,
  maxHammingDistance = 4
): string | null {
  if (!candidateHash) return null;
  for (const h of existingHashes) {
    if (!h) continue;
    if (h === candidateHash || hammingDistanceHex(candidateHash, h) <= maxHammingDistance) {
      return h;
    }
  }
  return null;
}

export interface RetakePhotoItem {
  id: string;
  filename: string;
  dataUrl: string;
  capturedAt: number;
  source: 'camera' | 'upload';
  issueCode: QualityIssueCode;
  reason: string;
  retakeTip: string;
}

export function evaluateClassificationGate(input: {
  isPlantLeaf: boolean;
  canIdentify: boolean;
  qualityIssueCode?: unknown;
  rejectionReason?: string;
  retakeTip?: string;
  speciesConfidence: number;
  diseaseConfidence: number;
  matched: boolean;
}): {
  accepted: boolean;
  issueCode: QualityIssueCode;
  reason: string;
  retakeTip: string;
} {
  const rawCode = normalizeQualityIssueCode(input.qualityIssueCode);
  const reasonClean = (input.rejectionReason || '').trim();
  const tipClean = (input.retakeTip || '').trim();

  if (!input.isPlantLeaf) {
    return {
      accepted: false,
      issueCode: rawCode !== 'none' ? rawCode : 'not_a_leaf',
      reason: reasonClean || 'No clear plant leaf is visible in this photo.',
      retakeTip: tipClean || 'Center a single plant leaf in the frame and retake.',
    };
  }

  if (!input.canIdentify) {
    return {
      accepted: false,
      issueCode: rawCode !== 'none' ? rawCode : 'ambiguous_symptoms',
      reason:
        reasonClean ||
        'Leaf details or symptoms are too unclear (blur, glare, shadow, or obstruction) to classify reliably.',
      retakeTip: tipClean || 'Hold steady in shaded natural light and frame the leaf close enough to read veins and spots.',
    };
  }

  if (!input.matched) {
    return {
      accepted: false,
      issueCode: 'crop_mismatch',
      reason: reasonClean || 'This leaf does not match any allowed crop or disease class in the selected scope.',
      retakeTip: tipClean || 'Switch Active Dataset Scope to All Crops or retake if the wrong plant was captured.',
    };
  }

  if (input.speciesConfidence < 72) {
    return {
      accepted: false,
      issueCode: rawCode !== 'none' ? rawCode : 'low_confidence',
      reason:
        reasonClean ||
        `Crop species certainty is too low (${input.speciesConfidence}%) to record without risking a wrong crop folder.`,
      retakeTip: tipClean || 'Capture more of the whole leaf blade, margin, and petiole/collar so species traits are visible.',
    };
  }

  if (input.diseaseConfidence < 70) {
    return {
      accepted: false,
      issueCode: rawCode !== 'none' ? rawCode : 'ambiguous_symptoms',
      reason:
        reasonClean ||
        `Disease symptoms are too uncertain (${input.diseaseConfidence}%) to label without guessing.`,
      retakeTip: tipClean || 'Retake slightly closer in even diffused light showing lesions or healthy tissue sharply.',
    };
  }

  return {
    accepted: true,
    issueCode: 'none',
    reason: '',
    retakeTip: '',
  };
}

export interface ClassCountEntry {
  key: string; // `${cropId}::${diseaseId}`
  cropId: string;
  cropLabel: string;
  diseaseId: string;
  diseaseLabel: string;
  pathogenType: string;
  count: number;
  verifiedCount: number;
}

export interface CropCountSummary {
  cropId: string;
  cropLabel: string;
  totalCount: number;
  classes: ClassCountEntry[];
}

export function makeClassKey(cropId: string, diseaseId: string): string {
  return `${cropId}::${diseaseId}`;
}

export function computeLiveClassCounts(
  samples: CapturedLeafSample[],
  scope: string
): {
  totalSamples: number;
  activeClassCount: number;
  byClassKey: Record<string, ClassCountEntry>;
  byCrop: CropCountSummary[];
  allEntries: ClassCountEntry[];
} {
  const scopedCrops = getCropsForScope(scope);
  const byClassKey: Record<string, ClassCountEntry> = {};

  for (const crop of scopedCrops) {
    for (const cls of crop.classes) {
      const key = makeClassKey(crop.id, cls.id);
      byClassKey[key] = {
        key,
        cropId: crop.id,
        cropLabel: crop.label,
        diseaseId: cls.id,
        diseaseLabel: cls.label,
        pathogenType: cls.pathogenType,
        count: 0,
        verifiedCount: 0,
      };
    }
  }

  let scopedTotal = 0;
  for (const sample of samples) {
    const key = makeClassKey(sample.cropId, sample.diseaseId);
    if (byClassKey[key]) {
      byClassKey[key].count += 1;
      if (sample.verifiedByUser) {
        byClassKey[key].verifiedCount += 1;
      }
      scopedTotal += 1;
    }
  }

  const byCrop: CropCountSummary[] = scopedCrops.map((crop) => {
    const classes = crop.classes.map((cls) => byClassKey[makeClassKey(crop.id, cls.id)]);
    const totalCount = classes.reduce((sum, entry) => sum + entry.count, 0);
    return {
      cropId: crop.id,
      cropLabel: crop.label,
      totalCount,
      classes,
    };
  });

  const allEntries = Object.values(byClassKey);
  const activeClassCount = allEntries.filter((e) => e.count > 0).length;

  return {
    totalSamples: scopedTotal,
    activeClassCount,
    byClassKey,
    byCrop,
    allEntries,
  };
}

export interface CropBalanceStatus {
  cropId: string;
  cropLabel: string;
  totalCount: number;
  targetTotal: number;
  completedClasses: number;
  totalClasses: number;
  isComplete: boolean;
}

export interface ClassBalanceSummary {
  targetPerClass: number;
  completedClasses: number;
  inProgressClasses: number;
  emptyClasses: number;
  totalNeededRemaining: number;
  overallTargetTotal: number;
  cropBalances: CropBalanceStatus[];
  priorityClasses: ClassCountEntry[];
}

export function computeClassBalanceSummary(
  byCrop: CropCountSummary[],
  allEntries: ClassCountEntry[],
  targetPerClass: number
): ClassBalanceSummary {
  const safeTarget = Math.max(1, Math.round(targetPerClass) || 50);
  let completedClasses = 0;
  let inProgressClasses = 0;
  let emptyClasses = 0;
  let totalNeededRemaining = 0;

  for (const entry of allEntries) {
    if (entry.count >= safeTarget) {
      completedClasses++;
    } else {
      totalNeededRemaining += safeTarget - entry.count;
      if (entry.count > 0) inProgressClasses++;
      else emptyClasses++;
    }
  }

  const cropBalances: CropBalanceStatus[] = byCrop.map((crop) => {
    const completed = crop.classes.filter((c) => c.count >= safeTarget).length;
    const totalClasses = crop.classes.length;
    const targetTotal = totalClasses * safeTarget;
    return {
      cropId: crop.cropId,
      cropLabel: crop.cropLabel,
      totalCount: crop.totalCount,
      targetTotal,
      completedClasses: completed,
      totalClasses,
      isComplete: totalClasses > 0 && completed === totalClasses,
    };
  });

  // Prioritize classes that still need photos (lowest count first, or partially started)
  const priorityClasses = allEntries
    .filter((e) => e.count < safeTarget)
    .sort((a, b) => a.count - b.count);

  return {
    targetPerClass: safeTarget,
    completedClasses,
    inProgressClasses,
    emptyClasses,
    totalNeededRemaining,
    overallTargetTotal: allEntries.length * safeTarget,
    cropBalances,
    priorityClasses,
  };
}

export function reassignSampleClass(
  samples: CapturedLeafSample[],
  sampleId: string,
  newCropId: string,
  newDiseaseId: string
): CapturedLeafSample[] {
  const crop = getCropById(newCropId);
  const disease = getDiseaseById(newCropId, newDiseaseId);
  if (!crop || !disease) {
    return samples;
  }

  return samples.map((s) => {
    if (s.id !== sampleId) return s;
    const ext = s.filename.split('.').pop() || 'jpg';
    const baseId = s.id.slice(0, 8);
    return {
      ...s,
      cropId: newCropId,
      diseaseId: newDiseaseId,
      verifiedByUser: true,
      filename: `${newCropId}_${newDiseaseId}_${baseId}.${ext}`,
    };
  });
}

export function buildDatasetFolderPath(sample: Pick<CapturedLeafSample, 'cropId' | 'diseaseId' | 'filename'>): string {
  return `${sample.cropId}/${sample.diseaseId}/${sample.filename}`;
}

export function buildDatasetCsvManifest(samples: CapturedLeafSample[]): string {
  const header = [
    'id',
    'folder_path',
    'crop_id',
    'crop_label',
    'scientific_name',
    'disease_id',
    'disease_label',
    'confidence',
    'original_resolution',
    'journal_status',
    'journal_issues',
    'perceptual_hash',
    'verified_by_user',
    'source',
    'captured_at_iso',
    'morphological_features',
    'pathology_markers',
  ].join(',');

  const escapeCsv = (val: string | number | boolean): string => {
    const s = String(val ?? '');
    if (s.includes(',') || s.includes('"') || s.includes('\n')) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  };

  const rows = samples.map((sample) => {
    const crop = getCropById(sample.cropId);
    const disease = getDiseaseById(sample.cropId, sample.diseaseId);
    const resolution =
      sample.originalWidth && sample.originalHeight
        ? `${sample.originalWidth}x${sample.originalHeight}`
        : '';
    return [
      escapeCsv(sample.id),
      escapeCsv(buildDatasetFolderPath(sample)),
      escapeCsv(sample.cropId),
      escapeCsv(crop?.label ?? sample.cropId),
      escapeCsv(crop?.scientificName ?? ''),
      escapeCsv(sample.diseaseId),
      escapeCsv(disease?.label ?? sample.diseaseId),
      escapeCsv(sample.confidence),
      escapeCsv(resolution),
      escapeCsv(sample.journalAudit?.status ?? 'publication_ready'),
      escapeCsv((sample.journalAudit?.issues ?? []).join(';')),
      escapeCsv(sample.perceptualHash ?? ''),
      escapeCsv(sample.verifiedByUser),
      escapeCsv(sample.source),
      escapeCsv(new Date(sample.capturedAt).toISOString()),
      escapeCsv(sample.morphologicalFeatures),
      escapeCsv(sample.pathologyMarkers),
    ].join(',');
  });

  return [header, ...rows].join('\n');
}

export function validateTaxonomyIds(cropId: string, diseaseId: string): {
  cropId: string;
  diseaseId: string;
  matched: boolean;
} {
  const exactCrop = CROPS.find((c) => c.id === cropId);
  if (exactCrop) {
    const exactDisease = exactCrop.classes.find((d) => d.id === diseaseId);
    if (exactDisease) {
      return { cropId: exactCrop.id, diseaseId: exactDisease.id, matched: true };
    }
    // Fallback to healthy or first class of that crop if unknown disease string returned
    const healthy = exactCrop.classes.find((d) => d.id === 'healthy');
    return {
      cropId: exactCrop.id,
      diseaseId: healthy ? healthy.id : exactCrop.classes[0].id,
      matched: false,
    };
  }
  return {
    cropId: 'rice',
    diseaseId: 'healthy',
    matched: false,
  };
}

export interface BenchmarkCaseResult {
  caseId: string;
  expectedCropId: string;
  expectedDiseaseId: string;
  predictedCropId: string;
  predictedDiseaseId: string;
  cropCorrect: boolean;
  diseaseCorrect: boolean;
  exactMatch: boolean;
  confidence: number;
}

export function computeBenchmarkMetrics(results: BenchmarkCaseResult[]): {
  total: number;
  cropAccuracyPct: number;
  exactAccuracyPct: number;
  avgConfidence: number;
} {
  if (results.length === 0) {
    return { total: 0, cropAccuracyPct: 0, exactAccuracyPct: 0, avgConfidence: 0 };
  }
  const cropHits = results.filter((r) => r.cropCorrect).length;
  const exactHits = results.filter((r) => r.exactMatch).length;
  const confSum = results.reduce((acc, r) => acc + r.confidence, 0);
  return {
    total: results.length,
    cropAccuracyPct: Math.round((cropHits / results.length) * 1000) / 10,
    exactAccuracyPct: Math.round((exactHits / results.length) * 1000) / 10,
    avgConfidence: Math.round((confSum / results.length) * 10) / 10,
  };
}

export interface BenchmarkComparisonRow {
  caseId: string;
  expectedCropId: string;
  expectedDiseaseId: string;
  hierarchicalCropId: string;
  hierarchicalDiseaseId: string;
  hierarchicalConfidence: number;
  hierarchicalCropCorrect: boolean;
  hierarchicalExactMatch: boolean;
  hierarchicalLatencyMs: number;
  baselineCropId: string;
  baselineDiseaseId: string;
  baselineConfidence: number;
  baselineCropCorrect: boolean;
  baselineExactMatch: boolean;
  baselineLatencyMs: number;
}

export function computeComparisonSummary(rows: BenchmarkComparisonRow[]): {
  total: number;
  hierarchicalCropPct: number;
  hierarchicalExactPct: number;
  baselineCropPct: number;
  baselineExactPct: number;
  hierarchicalWins: number;
} {
  if (rows.length === 0) {
    return {
      total: 0,
      hierarchicalCropPct: 0,
      hierarchicalExactPct: 0,
      baselineCropPct: 0,
      baselineExactPct: 0,
      hierarchicalWins: 0,
    };
  }
  const hCrop = rows.filter((r) => r.hierarchicalCropCorrect).length;
  const hExact = rows.filter((r) => r.hierarchicalExactMatch).length;
  const bCrop = rows.filter((r) => r.baselineCropCorrect).length;
  const bExact = rows.filter((r) => r.baselineExactMatch).length;
  const wins = rows.filter((r) => r.hierarchicalExactMatch && !r.baselineExactMatch).length;
  return {
    total: rows.length,
    hierarchicalCropPct: Math.round((hCrop / rows.length) * 1000) / 10,
    hierarchicalExactPct: Math.round((hExact / rows.length) * 1000) / 10,
    baselineCropPct: Math.round((bCrop / rows.length) * 1000) / 10,
    baselineExactPct: Math.round((bExact / rows.length) * 1000) / 10,
    hierarchicalWins: wins,
  };
}

export function parseUpstreamApiError(err: unknown): {
  status: number;
  message: string;
  retryable: boolean;
} {
  const raw = err instanceof Error ? err.message : String(err || 'Request failed.');
  let status = 500;
  let message = raw;

  const jsonStart = raw.indexOf('{');
  if (jsonStart !== -1) {
    try {
      const parsed = JSON.parse(raw.slice(jsonStart));
      const inner = parsed?.error ?? parsed;
      if (typeof inner?.code === 'number') {
        status = inner.code;
      }
      if (typeof inner?.message === 'string' && inner.message.trim()) {
        message = inner.message.trim();
      }
    } catch {
      // Keep raw error text
    }
  }

  if (status === 500) {
    if (/\b503\b|UNAVAILABLE|high demand|overloaded/i.test(raw)) status = 503;
    else if (/\b429\b|RESOURCE_EXHAUSTED|quota|rate limit/i.test(raw)) status = 429;
    else if (/\b502\b|\b504\b|ETIMEDOUT|timeout/i.test(raw)) status = 504;
    else if (/\b403\b|PERMISSION_DENIED/i.test(raw)) status = 403;
    else if (/\b400\b|API_KEY_INVALID|INVALID_ARGUMENT/i.test(raw)) status = 400;
  }

  const retryable = status === 503 || status === 429 || status === 502 || status === 504;

  let friendlyMessage = message;
  if (status === 503) {
    friendlyMessage =
      'AI model is temporarily experiencing high demand (503). Automatic retries and backup capacity were busy—please wait a few seconds and tap Retry.';
  } else if (status === 429) {
    friendlyMessage =
      'API rate limit or quota reached (429). Wait a few seconds, or switch to Rapid Shutter mode and retry.';
  } else if (status === 403 || status === 400) {
    if (/API_KEY_INVALID|PERMISSION_DENIED/i.test(raw)) {
      friendlyMessage =
        'Gemini API key was rejected (check GEMINI_API_KEY in Settings > Secrets or Render Environment).';
    }
  }

  return { status, message: friendlyMessage, retryable };
}

