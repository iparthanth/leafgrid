import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CORE_33_CROPS,
  CROPS,
  RICE_9_CLASSES,
  formatTaxonomySummary,
  getCropsForScope,
} from './taxonomy';

test('Rice dataset has the exact 9 classes from reference dataset', () => {
  const expectedRiceIds = [
    'bacterial_leaf_blight',
    'blast',
    'brown_spot',
    'healthy',
    'hispa',
    'leaf_smut',
    'narrow_brown_spot',
    'sheath_blight',
    'tungro',
  ];
  assert.deepEqual(
    RICE_9_CLASSES.map((c) => c.id),
    expectedRiceIds
  );
  const riceScope = formatTaxonomySummary('rice_9');
  assert.equal(riceScope.cropCount, 1);
  assert.equal(riceScope.classCount, 9);
});

test('Core 33 crops contain exactly 33 crops and 220 disease classes', () => {
  assert.equal(CORE_33_CROPS.length, 33);
  const summary = formatTaxonomySummary('all_33');
  assert.equal(summary.cropCount, 33);
  assert.equal(summary.classCount, 220);
});

test('Extended 37 crops include cabbage, radish, turnip, and yardlong_bean', () => {
  const allIds = CROPS.map((c) => c.id);
  for (const extra of ['cabbage', 'radish', 'turnip', 'yardlong_bean']) {
    assert.ok(allIds.includes(extra), `Missing extended crop: ${extra}`);
  }
  const extSummary = formatTaxonomySummary('all_37');
  assert.equal(extSummary.cropCount, 37);
  assert.ok(extSummary.classCount > 220);
});

test('Every crop and class ID is unique snake_case with botanical metadata', () => {
  const cropIds = new Set<string>();
  for (const crop of CROPS) {
    assert.match(crop.id, /^[a-z][a-z0-9_]*$/);
    assert.ok(!cropIds.has(crop.id), `Duplicate crop id: ${crop.id}`);
    cropIds.add(crop.id);
    assert.ok(crop.leafMorphology.length > 10);
    assert.ok(crop.distinguishingTraits.length > 10);

    const clsIds = new Set<string>();
    for (const cls of crop.classes) {
      assert.match(cls.id, /^[a-z][a-z0-9_]*$/);
      assert.ok(!clsIds.has(cls.id), `Duplicate class id ${cls.id} in ${crop.id}`);
      clsIds.add(cls.id);
      assert.ok(cls.visualMarkers.length > 10);
    }
  }
});

test('Crop lock scope isolates a single crop', () => {
  const locked = getCropsForScope('crop:bitter_gourd');
  assert.equal(locked.length, 1);
  assert.equal(locked[0].id, 'bitter_gourd');
  assert.equal(locked[0].classes.length, 6);
});
