import JSZip from 'jszip';
import {
  buildDatasetCsvManifest,
  buildDatasetFolderPath,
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

export async function exportDatasetZip(
  samples: CapturedLeafSample[],
  scope: string
): Promise<{ blob: Blob; filename: string; fileCount: number }> {
  const zip = new JSZip();
  const rootFolder = zip.folder('leafgrid_dataset') ?? zip;

  for (const sample of samples) {
    const folderPath = buildDatasetFolderPath(sample);
    const bytes = dataUrlToUint8Array(sample.dataUrl);
    rootFolder.file(folderPath, bytes, { compression: 'STORE' });
  }

  const csvManifest = buildDatasetCsvManifest(samples);
  rootFolder.file('manifest.csv', csvManifest, { compression: 'DEFLATE' });

  const summary = computeLiveClassCounts(samples, scope);
  rootFolder.file(
    'dataset_summary.json',
    JSON.stringify(
      {
        exportedAt: new Date().toISOString(),
        scope,
        totalImages: samples.length,
        scopedImages: summary.totalSamples,
        activeClasses: summary.activeClassCount,
        classes: summary.allEntries.filter((e) => e.count > 0),
      },
      null,
      2
    ),
    { compression: 'DEFLATE' }
  );

  const blob = await zip.generateAsync({ type: 'blob', streamFiles: true });
  const dateSlug = new Date().toISOString().slice(0, 10);
  return {
    blob,
    filename: `leafgrid_${scope}_${dateSlug}.zip`,
    fileCount: samples.length,
  };
}
