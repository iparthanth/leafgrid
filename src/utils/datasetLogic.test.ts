import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDatasetCsvManifest,
  buildDatasetFolderPath,
  CapturedLeafSample,
  computeBenchmarkMetrics,
  computeLiveClassCounts,
  makeClassKey,
  reassignSampleClass,
  validateTaxonomyIds,
} from './datasetLogic';

function makeSample(overrides: Partial<CapturedLeafSample> = {}): CapturedLeafSample {
  return {
    id: 'sample_12345678',
    filename: 'rice_blast_sample_1.jpg',
    dataUrl: 'data:image/jpeg;base64,abc',
    capturedAt: 1700000000000,
    source: 'camera',
    cropId: 'rice',
    diseaseId: 'blast',
    confidence: 96,
    morphologicalFeatures: 'Narrow linear parallel-veined grass blade with auricle',
    pathologyMarkers: 'Diamond-shaped lesion with gray center',
    isLookAlikeChecked: true,
    lookAlikeNotes: 'Distinguished from maize by narrow blade and ligule',
    careAction: 'Isolate sample for Magnaporthe oryzae folder',
    topCandidates: [],
    verifiedByUser: false,
    ...overrides,
  };
}

test('computeLiveClassCounts increments counts accurately under rice_9 scope', () => {
  const samples = [
    makeSample({ id: '1', cropId: 'rice', diseaseId: 'blast' }),
    makeSample({ id: '2', cropId: 'rice', diseaseId: 'blast', verifiedByUser: true }),
    makeSample({ id: '3', cropId: 'rice', diseaseId: 'tungro' }),
    makeSample({ id: '4', cropId: 'tomato', diseaseId: 'early_blight' }), // outside rice_9 scope
  ];

  const stats = computeLiveClassCounts(samples, 'rice_9');
  assert.equal(stats.totalSamples, 3);
  assert.equal(stats.activeClassCount, 2);
  assert.equal(stats.byClassKey[makeClassKey('rice', 'blast')].count, 2);
  assert.equal(stats.byClassKey[makeClassKey('rice', 'blast')].verifiedCount, 1);
  assert.equal(stats.byClassKey[makeClassKey('rice', 'tungro')].count, 1);
  assert.equal(stats.byClassKey[makeClassKey('rice', 'healthy')].count, 0);
});

test('reassignSampleClass moves sample between classes and updates counts', () => {
  const initial = [makeSample({ id: 'abc12345', cropId: 'rice', diseaseId: 'brown_spot' })];
  const updated = reassignSampleClass(initial, 'abc12345', 'rice', 'narrow_brown_spot');

  assert.equal(updated[0].diseaseId, 'narrow_brown_spot');
  assert.equal(updated[0].verifiedByUser, true);
  assert.equal(buildDatasetFolderPath(updated[0]), 'rice/narrow_brown_spot/rice_narrow_brown_spot_abc12345.jpg');

  const counts = computeLiveClassCounts(updated, 'rice_9');
  assert.equal(counts.byClassKey[makeClassKey('rice', 'brown_spot')].count, 0);
  assert.equal(counts.byClassKey[makeClassKey('rice', 'narrow_brown_spot')].count, 1);
});

test('buildDatasetCsvManifest escapes CSV values cleanly', () => {
  const csv = buildDatasetCsvManifest([
    makeSample({ morphologicalFeatures: 'Narrow, parallel-veined "grass" blade' }),
  ]);
  const lines = csv.split('\n');
  assert.equal(lines.length, 2);
  assert.ok(lines[1].includes('"Narrow, parallel-veined ""grass"" blade"'));
  assert.ok(lines[1].includes('rice/blast/rice_blast_sample_1.jpg'));
});

test('validateTaxonomyIds protects against invalid class names', () => {
  assert.deepEqual(validateTaxonomyIds('rice', 'blast'), {
    cropId: 'rice',
    diseaseId: 'blast',
    matched: true,
  });
  assert.deepEqual(validateTaxonomyIds('rice', 'invented_fake_disease'), {
    cropId: 'rice',
    diseaseId: 'healthy',
    matched: false,
  });
});

test('computeBenchmarkMetrics computes crop and exact match percentages', () => {
  const metrics = computeBenchmarkMetrics([
    {
      caseId: '1',
      expectedCropId: 'rice',
      expectedDiseaseId: 'blast',
      predictedCropId: 'rice',
      predictedDiseaseId: 'blast',
      cropCorrect: true,
      diseaseCorrect: true,
      exactMatch: true,
      confidence: 95,
    },
    {
      caseId: '2',
      expectedCropId: 'bitter_gourd',
      expectedDiseaseId: 'downy_mildew',
      predictedCropId: 'bitter_gourd',
      predictedDiseaseId: 'powdery_mildew',
      cropCorrect: true,
      diseaseCorrect: false,
      exactMatch: false,
      confidence: 75,
    },
  ]);
  assert.equal(metrics.total, 2);
  assert.equal(metrics.cropAccuracyPct, 100);
  assert.equal(metrics.exactAccuracyPct, 50);
  assert.equal(metrics.avgConfidence, 85);
});

import { VERIFIED_WEB_BENCHMARK_CORPUS } from '../data/webBenchmarkCorpus';
import { getDiseaseById } from '../data/taxonomy';
import {
  computeClassBalanceSummary,
  computeComparisonSummary,
  evaluateClassificationGate,
  isSampleNeedsReview,
  parseUpstreamApiError,
} from './datasetLogic';

test('VERIFIED_WEB_BENCHMARK_CORPUS entries map to valid taxonomy crops and classes', () => {
  assert.ok(VERIFIED_WEB_BENCHMARK_CORPUS.length >= 15);
  for (const item of VERIFIED_WEB_BENCHMARK_CORPUS) {
    assert.match(item.imageUrl, /^https:\/\/.+\.(jpg|jpeg|png)$/i);
    const disease = getDiseaseById(item.expectedCropId, item.expectedDiseaseId);
    assert.ok(disease, `Invalid taxonomy pair in corpus: ${item.expectedCropId}/${item.expectedDiseaseId}`);
  }
});

test('isSampleNeedsReview flags low-confidence captures unless manually verified', () => {
  assert.equal(isSampleNeedsReview({ confidence: 65, speciesConfidence: 88, verifiedByUser: false }), true);
  assert.equal(isSampleNeedsReview({ confidence: 85, speciesConfidence: 62, verifiedByUser: false }), true);
  assert.equal(isSampleNeedsReview({ confidence: 65, speciesConfidence: 62, verifiedByUser: true }), false);
  assert.equal(isSampleNeedsReview({ confidence: 92, speciesConfidence: 95, verifiedByUser: false }), false);
});

test('computeComparisonSummary compares hierarchical 2-pass vs baseline single-pass', () => {
  const summary = computeComparisonSummary([
    {
      caseId: '1',
      expectedCropId: 'bitter_gourd',
      expectedDiseaseId: 'healthy',
      hierarchicalCropId: 'bitter_gourd',
      hierarchicalDiseaseId: 'healthy',
      hierarchicalConfidence: 94,
      hierarchicalCropCorrect: true,
      hierarchicalExactMatch: true,
      hierarchicalLatencyMs: 2100,
      baselineCropId: 'ridge_gourd',
      baselineDiseaseId: 'healthy',
      baselineConfidence: 76,
      baselineCropCorrect: false,
      baselineExactMatch: false,
      baselineLatencyMs: 950,
    },
    {
      caseId: '2',
      expectedCropId: 'rice',
      expectedDiseaseId: 'bacterial_leaf_blight',
      hierarchicalCropId: 'rice',
      hierarchicalDiseaseId: 'bacterial_leaf_blight',
      hierarchicalConfidence: 91,
      hierarchicalCropCorrect: true,
      hierarchicalExactMatch: true,
      hierarchicalLatencyMs: 1900,
      baselineCropId: 'rice',
      baselineDiseaseId: 'bacterial_leaf_blight',
      baselineConfidence: 88,
      baselineCropCorrect: true,
      baselineExactMatch: true,
      baselineLatencyMs: 900,
    },
  ]);
  assert.equal(summary.total, 2);
  assert.equal(summary.hierarchicalCropPct, 100);
  assert.equal(summary.hierarchicalExactPct, 100);
  assert.equal(summary.baselineCropPct, 50);
  assert.equal(summary.baselineExactPct, 50);
  assert.equal(summary.hierarchicalWins, 1);
});

test('parseUpstreamApiError unwraps Gemini 503/429 JSON error payloads cleanly', () => {
  const err503 = parseUpstreamApiError(
    new Error(
      '{"error":{"code":503,"message":"This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.","status":"UNAVAILABLE"}}'
    )
  );
  assert.equal(err503.status, 503);
  assert.equal(err503.retryable, true);
  assert.ok(!err503.message.startsWith('{'));

  const err429 = parseUpstreamApiError(new Error('RESOURCE_EXHAUSTED 429 quota exceeded'));
  assert.equal(err429.status, 429);
  assert.equal(err429.retryable, true);

  const errGeneric = parseUpstreamApiError(new Error('Invalid image payload.'));
  assert.equal(errGeneric.status, 500);
  assert.equal(errGeneric.retryable, false);
  assert.equal(errGeneric.message, 'Invalid image payload.');
});

test('evaluateClassificationGate rejects blurry, sun-glared, low-confidence, or non-leaf images without guessing', () => {
  const blurry = evaluateClassificationGate({
    isPlantLeaf: true,
    canIdentify: false,
    qualityIssueCode: 'motion_blur',
    rejectionReason: 'Leaf lesions are blurred out from camera shake.',
    retakeTip: 'Hold steady and tap the leaf to lock focus.',
    speciesConfidence: 40,
    diseaseConfidence: 30,
    matched: true,
  });
  assert.equal(blurry.accepted, false);
  assert.equal(blurry.issueCode, 'motion_blur');
  assert.ok(blurry.reason.includes('blurred'));

  const sunlight = evaluateClassificationGate({
    isPlantLeaf: true,
    canIdentify: false,
    qualityIssueCode: 'overexposed_sunlight',
    rejectionReason: 'Harsh sunlight glare washes out leaf color.',
    speciesConfidence: 80,
    diseaseConfidence: 45,
    matched: true,
  });
  assert.equal(sunlight.accepted, false);
  assert.equal(sunlight.issueCode, 'overexposed_sunlight');

  const lowDiseaseConf = evaluateClassificationGate({
    isPlantLeaf: true,
    canIdentify: true,
    speciesConfidence: 90,
    diseaseConfidence: 62,
    matched: true,
  });
  assert.equal(lowDiseaseConf.accepted, false);
  assert.equal(lowDiseaseConf.issueCode, 'ambiguous_symptoms');

  const clearLeaf = evaluateClassificationGate({
    isPlantLeaf: true,
    canIdentify: true,
    qualityIssueCode: 'none',
    speciesConfidence: 93,
    diseaseConfidence: 89,
    matched: true,
  });
  assert.equal(clearLeaf.accepted, true);
  assert.equal(clearLeaf.issueCode, 'none');
});

test('computeClassBalanceSummary tracks completed vs remaining classes and crop varieties', () => {
  const counts = computeLiveClassCounts(
    [
      makeSample({ id: '1', cropId: 'rice', diseaseId: 'blast' }),
      makeSample({ id: '2', cropId: 'rice', diseaseId: 'blast' }),
      makeSample({ id: '3', cropId: 'rice', diseaseId: 'tungro' }),
    ],
    'rice_9'
  );
  const balance = computeClassBalanceSummary(counts.byCrop, counts.allEntries, 2);
  assert.equal(balance.completedClasses, 1); // blast has 2/2
  assert.equal(balance.inProgressClasses, 1); // tungro has 1/2
  assert.equal(balance.emptyClasses, 7);
  assert.equal(balance.totalNeededRemaining, 1 + 7 * 2);
  assert.equal(balance.cropBalances[0].completedClasses, 1);
  assert.equal(balance.cropBalances[0].isComplete, false);
});
