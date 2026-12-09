import JSZip from 'jszip';
import { getCropById } from '../data/taxonomy';
import { buildTrainingScriptPy } from '../data/openDatasets';
import {
  buildDatasetCsvManifest,
  CapturedLeafSample,
  computeLiveClassCounts,
} from './datasetLogic';

function dataUrlToUint8Array(dataUrl: string): Uint8Array {
  const parts = dataUrl.split(',');
  const base64 = parts.length > 1 ? parts[1] : parts[0];
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export interface ExportZipOptions {
  journalReadyOnly?: boolean;
}

export async function exportDatasetZip(
  samples: CapturedLeafSample[],
  scope: string,
  options: ExportZipOptions = {}
): Promise<{ blob: Blob; filename: string; fileCount: number }> {
  const eligible = samples.filter((sample) => {
    if (sample.journalAudit?.status === 'excluded') return false;
    if (options.journalReadyOnly && !sample.verifiedByUser && sample.journalAudit?.status === 'needs_cleanup') {
      return false;
    }
    return true;
  });

  const zip = new JSZip();
  const rootFolder = zip.folder('leafgrid_dataset') ?? zip;

  // Deterministic journal-grade zero-padded file numbering per crop/disease folder
  const classCounters = new Map<string, number>();
  const exportedSamples: CapturedLeafSample[] = [];

  for (const sample of eligible) {
    const classKey = `${sample.cropId}/${sample.diseaseId}`;
    const seq = (classCounters.get(classKey) ?? 0) + 1;
    classCounters.set(classKey, seq);
    const padded = String(seq).padStart(4, '0');
    const cleanFilename = `${sample.cropId}_${sample.diseaseId}_${padded}.jpg`;
    const folderPath = `${sample.cropId}/${sample.diseaseId}/${cleanFilename}`;
    const bytes = dataUrlToUint8Array(sample.dataUrl);
    rootFolder.file(folderPath, bytes, { compression: 'STORE' });
    exportedSamples.push({ ...sample, filename: cleanFilename });
  }

  const csvManifest = buildDatasetCsvManifest(exportedSamples);
  rootFolder.file('metadata.csv', csvManifest, { compression: 'DEFLATE' });

  const summary = computeLiveClassCounts(exportedSamples, scope);
  const cleanCount = exportedSamples.filter(
    (s) => s.verifiedByUser || !s.journalAudit || s.journalAudit.status === 'publication_ready'
  ).length;
  const cleanupCount = exportedSamples.length - cleanCount;

  rootFolder.file(
    'dataset_summary.json',
    JSON.stringify(
      {
        exportedAt: new Date().toISOString(),
        scope,
        journalReadyOnly: Boolean(options.journalReadyOnly),
        totalImages: exportedSamples.length,
        journalCleanImages: cleanCount,
        flaggedForCleanupImages: cleanupCount,
        scopedImages: summary.totalSamples,
        activeClasses: summary.activeClassCount,
        classes: summary.allEntries.filter((e) => e.count > 0),
      },
      null,
      2
    ),
    { compression: 'DEFLATE' }
  );

  // Generate journal-ready Data-in-Brief protocol README
  const activeRows = summary.allEntries
    .filter((e) => e.count > 0)
    .map(
      (e) =>
        `| ${e.cropLabel} (${getCropById(e.cropId)?.scientificName ?? e.cropId}) | \`${e.cropId}/${e.diseaseId}/\` | ${e.diseaseLabel} | ${e.pathogenType} | ${e.count} |`
    );

  const readmeLines = [
    '# LeafGrid Field Plant Disease Dataset',
    '',
    `- **Exported**: ${new Date().toISOString()}`,
    `- **Dataset Scope**: \`${scope}\``,
    `- **Total Images Included**: ${exportedSamples.length}`,
    `- **Journal Audit Clean / Verified**: ${cleanCount}`,
    `- **Active Crop-Disease Folders**: ${summary.activeClassCount}`,
    '',
    '## Directory Hierarchy',
    '```',
    'leafgrid_dataset/',
    '  <crop_id>/',
    '    <disease_id>/',
    '      <crop_id>_<disease_id>_0001.jpg',
    '  metadata.csv',
    '  dataset_summary.json',
    '  DATASET_PAPER_PROTOCOL.md',
    '```',
    '',
    '## Quality Control Protocol',
    '1. Foreground salient-leaf isolation and botanical species disambiguation before disease labeling.',
    '2. Perceptual 64-bit dHash duplicate suppression prevents train/test split leakage.',
    '3. Automatic rejection of motion-blurred, sun-glared, dark-shadow, or obstructed captures prior to storage.',
    '4. Publication audit screening for camera watermarks, text overlays, background distraction, and low-resolution images (<600px).',
    '',
    '## Class Distribution Table',
    '| Crop (Scientific Name) | Folder Path | Disease Class | Pathogen Type | Samples |',
    '| --- | --- | --- | --- | ---: |',
    ...(activeRows.length > 0 ? activeRows : ['| None | — | — | — | 0 |']),
    '',
  ];
  rootFolder.file('DATASET_PAPER_PROTOCOL.md', readmeLines.join('\n'), { compression: 'DEFLATE' });
  rootFolder.file('train_leafgrid_99.py', buildTrainingScriptPy(), { compression: 'DEFLATE' });

  const blob = await zip.generateAsync({ type: 'blob', streamFiles: true });
  const dateSlug = new Date().toISOString().slice(0, 10);
  const suffix = options.journalReadyOnly ? '_journal_clean' : '';
  return {
    blob,
    filename: `leafgrid_${scope}${suffix}_${dateSlug}.zip`,
    fileCount: exportedSamples.length,
  };
}
