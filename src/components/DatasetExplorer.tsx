import React, { useMemo, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  Crop,
  Download,
  EyeOff,
  FileSpreadsheet,
  Folder,
  FolderOpen,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { CROPS, getCropById, getCropsForScope, getDiseaseById } from '../data/taxonomy';
import {
  buildDatasetCsvManifest,
  CapturedLeafSample,
  computeLiveClassCounts,
  isSampleNeedsReview,
  JOURNAL_DEFECT_LABELS,
  makeClassKey,
} from '../utils/datasetLogic';
import { cropDataUrlToSubjectBox } from '../utils/imagePrep';

interface DatasetExplorerProps {
  scope: string;
  samples: CapturedLeafSample[];
  selectedFolder: { cropId: string; diseaseId: string } | null;
  onSelectFolder: (folder: { cropId: string; diseaseId: string } | null) => void;
  onReassignSample: (sampleId: string, cropId: string, diseaseId: string) => void;
  onUpdateSample: (sampleId: string, patch: Partial<CapturedLeafSample>) => void;
  onDeleteSample: (sampleId: string) => void;
  onClearAll: () => void;
  onExportZip: (journalReadyOnly?: boolean) => void;
  isExporting: boolean;
}

type ExplorerViewMode = 'folders' | 'journal';
type AuditFilter = 'all' | 'needs_cleanup' | 'excluded';

export const DatasetExplorer: React.FC<DatasetExplorerProps> = ({
  scope,
  samples,
  selectedFolder,
  onSelectFolder,
  onReassignSample,
  onUpdateSample,
  onDeleteSample,
  onClearAll,
  onExportZip,
  isExporting,
}) => {
  const [viewMode, setViewMode] = useState<ExplorerViewMode>('folders');
  const [auditFilter, setAuditFilter] = useState<AuditFilter>('all');
  const [search, setSearch] = useState('');
  const [onlyPopulated, setOnlyPopulated] = useState(false);
  const [onlyReview, setOnlyReview] = useState(false);
  const [cropFilter, setCropFilter] = useState<string>('all');
  const [confirmClear, setConfirmClear] = useState(false);
  const [visibleLimit, setVisibleLimit] = useState(36);
  const [croppingSampleId, setCroppingSampleId] = useState<string | null>(null);

  const reviewCount = useMemo(
    () => samples.filter((s) => isSampleNeedsReview(s)).length,
    [samples]
  );

  const journalStats = useMemo(() => {
    const needsCleanup: CapturedLeafSample[] = [];
    const excluded: CapturedLeafSample[] = [];
    let cleanCount = 0;

    for (const s of samples) {
      if (s.journalAudit?.status === 'excluded') {
        excluded.push(s);
      } else if (s.journalAudit?.status === 'needs_cleanup' && !s.verifiedByUser) {
        needsCleanup.push(s);
      } else {
        cleanCount++;
      }
    }

    return {
      cleanCount,
      needsCleanup,
      excluded,
      flaggedAll: [...needsCleanup, ...excluded],
    };
  }, [samples]);

  const scopedCrops = useMemo(() => getCropsForScope(scope), [scope]);
  const liveCounts = useMemo(() => computeLiveClassCounts(samples, scope), [samples, scope]);

  const filteredFolders = useMemo(() => {
    const q = search.trim().toLowerCase();
    return liveCounts.allEntries.filter((entry) => {
      if (cropFilter !== 'all' && entry.cropId !== cropFilter) return false;
      if (onlyPopulated && entry.count === 0) return false;
      if (onlyReview) {
        const hasReview = samples.some(
          (s) => s.cropId === entry.cropId && s.diseaseId === entry.diseaseId && isSampleNeedsReview(s)
        );
        if (!hasReview) return false;
      }
      if (!q) return true;
      return (
        entry.diseaseId.toLowerCase().includes(q) ||
        entry.diseaseLabel.toLowerCase().includes(q) ||
        entry.cropId.toLowerCase().includes(q) ||
        entry.cropLabel.toLowerCase().includes(q)
      );
    });
  }, [cropFilter, liveCounts.allEntries, onlyPopulated, onlyReview, samples, search]);

  const folderSamples = useMemo(() => {
    if (!selectedFolder) return [];
    return samples.filter(
      (s) => s.cropId === selectedFolder.cropId && s.diseaseId === selectedFolder.diseaseId
    );
  }, [samples, selectedFolder]);

  const auditItems = useMemo(() => {
    if (auditFilter === 'needs_cleanup') return journalStats.needsCleanup;
    if (auditFilter === 'excluded') return journalStats.excluded;
    return journalStats.flaggedAll;
  }, [auditFilter, journalStats]);

  const handleCropFrontLeaf = async (sample: CapturedLeafSample) => {
    if (!sample.subjectBox || croppingSampleId) return;
    setCroppingSampleId(sample.id);
    try {
      const cropped = await cropDataUrlToSubjectBox(sample.dataUrl, sample.subjectBox);
      onUpdateSample(sample.id, {
        dataUrl: cropped.dataUrl,
        perceptualHash: cropped.perceptualHash,
        originalWidth: cropped.originalWidth,
        originalHeight: cropped.originalHeight,
        subjectBox: undefined,
        verifiedByUser: true,
        journalAudit: {
          status: 'publication_ready',
          issues: [],
          summary: 'Cropped to primary foreground leaf (corner clutter/watermarks removed).',
        },
      });
    } finally {
      setCroppingSampleId(null);
    }
  };

  const handleApproveJournal = (sample: CapturedLeafSample) => {
    onUpdateSample(sample.id, {
      verifiedByUser: true,
      journalAudit: {
        status: 'publication_ready',
        issues: [],
        summary: 'Approved by researcher for journal export.',
      },
    });
  };

  const handleToggleExclude = (sample: CapturedLeafSample) => {
    const isCurrentlyExcluded = sample.journalAudit?.status === 'excluded';
    onUpdateSample(sample.id, {
      journalAudit: isCurrentlyExcluded
        ? {
            status: 'needs_cleanup',
            issues: sample.journalAudit?.issues ?? ['background_clutter'],
            summary: 'Restored from exclusion list.',
          }
        : {
            status: 'excluded',
            issues: sample.journalAudit?.issues ?? [],
            summary: 'Excluded from paper & training ZIP exports.',
          },
    });
  };

  const handleDownloadCsv = () => {
    const csv = buildDatasetCsvManifest(samples.filter((s) => s.journalAudit?.status !== 'excluded'));
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `leafgrid_manifest_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (selectedFolder) {
    const crop = getCropById(selectedFolder.cropId);
    const disease = getDiseaseById(selectedFolder.cropId, selectedFolder.diseaseId);

    return (
      <section className="mx-auto max-w-[1400px] px-4 sm:px-6 py-5 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4 border border-slate-200 bg-white rounded-xl p-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => onSelectFolder(null)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 min-h-[40px]"
            >
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              <span>All Folders</span>
            </button>
            <div className="min-w-0">
              <h1 className="text-base font-bold text-slate-900 truncate">
                {crop?.label ?? selectedFolder.cropId} / {disease?.label ?? selectedFolder.diseaseId}
              </h1>
              <p className="font-mono text-xs text-slate-500 truncate">
                {selectedFolder.cropId}/{selectedFolder.diseaseId}/ · {folderSamples.length} image{folderSamples.length === 1 ? '' : 's'}
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={samples.length === 0 || isExporting}
            onClick={() => onExportZip(false)}
            className="inline-flex items-center gap-2 rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50 min-h-[40px]"
          >
            <Download className="h-4 w-4" aria-hidden="true" />
            <span>{isExporting ? 'Building ZIP…' : 'Export Dataset ZIP'}</span>
          </button>
        </div>

        {disease && (
          <div className="border border-slate-200 bg-white rounded-xl p-4 text-xs text-slate-600 space-y-1">
            <div>
              <strong className="text-slate-900">Causal Agent:</strong> {disease.causalAgent}
              <span className="mx-2 text-slate-300">·</span>
              <strong className="text-slate-900">Type:</strong> {disease.pathogenType}
            </div>
            <div>
              <strong className="text-slate-900">Diagnostic Markers:</strong> {disease.visualMarkers}
            </div>
          </div>
        )}

        {folderSamples.length === 0 ? (
          <div className="border border-slate-200 bg-white rounded-xl p-10 text-center space-y-2">
            <FolderOpen className="mx-auto h-9 w-9 text-slate-400" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-slate-900">Folder is empty</h2>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              Captured or uploaded leaf photos classified as {selectedFolder.cropId}/{selectedFolder.diseaseId} will appear here automatically.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {folderSamples.slice(0, visibleLimit).map((sample) => {
                const targetCrop = getCropById(sample.cropId) ?? CROPS[0];
                const isFlagged = sample.journalAudit?.status === 'needs_cleanup' && !sample.verifiedByUser;
                const isExcluded = sample.journalAudit?.status === 'excluded';
                return (
                  <article
                    key={sample.id}
                    className={`border bg-white rounded-xl overflow-hidden flex flex-col ${
                      isExcluded ? 'border-rose-200 opacity-75' : isFlagged ? 'border-amber-300' : 'border-slate-200'
                    }`}
                  >
                    <div className="relative h-60 bg-slate-950 flex items-center justify-center overflow-hidden">
                      <div className="relative inline-block max-h-60 max-w-full">
                        <img
                          src={sample.dataUrl}
                          alt={sample.filename}
                          loading="lazy"
                          referrerPolicy="no-referrer"
                          className="max-h-60 w-auto max-w-full block"
                        />
                        {sample.subjectBox && (
                          <div
                            title="Primary foreground leaf ROI"
                            className="pointer-events-none absolute border-2 border-emerald-400 bg-emerald-400/10"
                            style={{
                              top: `${sample.subjectBox.ymin / 10}%`,
                              left: `${sample.subjectBox.xmin / 10}%`,
                              width: `${(sample.subjectBox.xmax - sample.subjectBox.xmin) / 10}%`,
                              height: `${(sample.subjectBox.ymax - sample.subjectBox.ymin) / 10}%`,
                            }}
                          />
                        )}
                      </div>
                      {sample.originalWidth && sample.originalHeight && (
                        <span className="absolute bottom-2 right-2 rounded bg-black/75 px-1.5 py-0.5 font-mono text-[10px] text-white">
                          {sample.originalWidth}×{sample.originalHeight}
                        </span>
                      )}
                    </div>
                    <div className="p-4 space-y-3 flex-1 flex flex-col justify-between">
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="font-mono text-slate-600 truncate">{sample.filename}</span>
                          <span className="font-mono font-semibold text-emerald-800 shrink-0">
                            {sample.confidence}%
                          </span>
                        </div>
                        <p className="text-xs text-slate-600 line-clamp-2">
                          {sample.pathologyMarkers || sample.morphologicalFeatures}
                        </p>
                        {isFlagged && sample.journalAudit && (
                          <div className="text-[11px] font-medium text-amber-800">
                            Journal: {sample.journalAudit.issues.map((i) => JOURNAL_DEFECT_LABELS[i]).join(', ')}
                          </div>
                        )}
                      </div>

                      <div className="pt-2 border-t border-slate-100 space-y-2">
                        <div className="grid grid-cols-2 gap-2">
                          <div>
                            <label className="block text-[10px] font-medium text-slate-500 mb-1">
                              Crop Folder
                            </label>
                            <select
                              aria-label={`Change crop for ${sample.filename}`}
                              value={sample.cropId}
                              onChange={(e) => {
                                const nextCrop = getCropById(e.target.value);
                                const nextDisease = nextCrop?.classes[0]?.id ?? 'healthy';
                                onReassignSample(sample.id, e.target.value, nextDisease);
                              }}
                              className="w-full h-9 rounded-md border border-slate-300 bg-white px-2 text-xs text-slate-900"
                            >
                              {CROPS.map((c) => (
                                <option key={c.id} value={c.id}>
                                  {c.label}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div>
                            <label className="block text-[10px] font-medium text-slate-500 mb-1">
                              Disease Folder
                            </label>
                            <select
                              aria-label={`Change disease class for ${sample.filename}`}
                              value={sample.diseaseId}
                              onChange={(e) => onReassignSample(sample.id, sample.cropId, e.target.value)}
                              className="w-full h-9 rounded-md border border-slate-300 bg-white px-2 text-xs text-slate-900"
                            >
                              {targetCrop.classes.map((cls) => (
                                <option key={cls.id} value={cls.id}>
                                  {cls.label}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs pt-1">
                          <span
                            className={
                              isExcluded
                                ? 'text-rose-700 font-semibold'
                                : sample.verifiedByUser
                                ? 'text-emerald-800 font-medium'
                                : isSampleNeedsReview(sample)
                                ? 'text-amber-700 font-semibold'
                                : 'text-slate-500'
                            }
                          >
                            {isExcluded
                              ? 'Excluded from ZIP'
                              : sample.verifiedByUser
                              ? 'Verified clean'
                              : isSampleNeedsReview(sample)
                              ? 'Needs Review'
                              : 'Auto-sorted'}
                          </span>
                          <div className="flex items-center gap-1.5">
                            {sample.subjectBox && (
                              <button
                                type="button"
                                disabled={croppingSampleId === sample.id}
                                onClick={() => handleCropFrontLeaf(sample)}
                                className="inline-flex items-center gap-1 rounded border border-emerald-700 bg-white px-2 py-1 text-[11px] font-semibold text-emerald-900 hover:bg-emerald-50"
                              >
                                <Crop className="h-3 w-3" aria-hidden="true" />
                                <span>{croppingSampleId === sample.id ? 'Cropping…' : 'Crop Front Leaf'}</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => onDeleteSample(sample.id)}
                              aria-label={`Delete ${sample.filename}`}
                              className="inline-flex items-center gap-1 text-rose-700 hover:text-rose-900 font-medium py-1 px-2"
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Remove</span>
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
            {folderSamples.length > visibleLimit && (
              <div className="flex justify-center pt-2">
                <button
                  type="button"
                  onClick={() => setVisibleLimit((v) => v + 36)}
                  className="rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 min-h-[42px]"
                >
                  Load More ({folderSamples.length - visibleLimit} remaining)
                </button>
              </div>
            )}
          </div>
        )}
      </section>
    );
  }

  return (
    <section className="mx-auto max-w-[1400px] px-4 sm:px-6 py-5 space-y-5">
      {/* Header & Export Controls */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border border-slate-200 bg-white rounded-xl p-4">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-lg font-bold text-slate-900">Dataset Workspace</h1>
            <div className="inline-flex items-center gap-1 rounded-lg bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => setViewMode('folders')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors min-h-[34px] ${
                  viewMode === 'folders'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Folder className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Class Folders</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('journal')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors min-h-[34px] ${
                  viewMode === 'journal'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <ShieldAlert className={`h-3.5 w-3.5 ${journalStats.flaggedAll.length > 0 ? 'text-amber-700' : 'text-emerald-700'}`} aria-hidden="true" />
                <span>Journal Audit ({journalStats.flaggedAll.length} Flagged)</span>
              </button>
            </div>
          </div>
          <p className="text-xs text-slate-500">
            {samples.length} collected · <strong className="text-emerald-800">{journalStats.cleanCount} journal-clean</strong> · {journalStats.needsCleanup.length} needing crop/cleanup · {liveCounts.activeClassCount} active folders
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={samples.length === 0}
            onClick={handleDownloadCsv}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 min-h-[40px]"
          >
            <FileSpreadsheet className="h-4 w-4 text-slate-600" aria-hidden="true" />
            <span>CSV Manifest</span>
          </button>

          <button
            type="button"
            disabled={journalStats.cleanCount === 0 || isExporting}
            onClick={() => onExportZip(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50 min-h-[40px]"
          >
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            <span>{isExporting ? 'Packing ZIP…' : 'Export Journal Clean ZIP'}</span>
          </button>

          <button
            type="button"
            disabled={samples.length === 0 || isExporting}
            onClick={() => onExportZip(false)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50 min-h-[40px]"
          >
            <Download className="h-4 w-4" aria-hidden="true" />
            <span>Export All ZIP</span>
          </button>

          {samples.length > 0 && !confirmClear && (
            <button
              type="button"
              onClick={() => setConfirmClear(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-white px-3 py-2 text-xs font-medium text-rose-700 hover:bg-rose-50 min-h-[40px]"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Reset Session</span>
            </button>
          )}

          {confirmClear && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  onClearAll();
                  setConfirmClear(false);
                }}
                className="rounded-lg bg-rose-700 px-3 py-2 text-xs font-semibold text-white hover:bg-rose-800 min-h-[40px]"
              >
                Confirm Clear All
              </button>
              <button
                type="button"
                onClick={() => setConfirmClear(false)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 min-h-[40px]"
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      </div>

      {viewMode === 'journal' ? (
        <div className="space-y-4" data-testid="journal-audit-panel">
          <div className="flex flex-wrap items-center justify-between gap-3 border border-slate-200 bg-white rounded-xl p-4">
            <div className="space-y-0.5">
              <h2 className="text-sm font-bold text-slate-900">
                Publication Quality Audit (Paper Submission Screening)
              </h2>
              <p className="text-xs text-slate-600">
                Inspect photos flagged for camera watermarks, text overlays, heavy background clutter, foreign objects, or low resolution (&lt;600px) before compiling your final ZIP.
              </p>
            </div>
            <div className="inline-flex items-center gap-1 rounded-lg bg-slate-100 p-1 text-xs">
              {(
                [
                  { id: 'all', label: `All Flagged (${journalStats.flaggedAll.length})` },
                  { id: 'needs_cleanup', label: `Needs Cleanup (${journalStats.needsCleanup.length})` },
                  { id: 'excluded', label: `Excluded (${journalStats.excluded.length})` },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setAuditFilter(tab.id)}
                  className={`rounded-md px-3 py-1.5 font-medium transition-colors ${
                    auditFilter === tab.id
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {auditItems.length === 0 ? (
            <div className="border border-slate-200 bg-white rounded-xl p-10 text-center space-y-2">
              <ShieldCheck className="mx-auto h-9 w-9 text-emerald-700" aria-hidden="true" />
              <h3 className="text-sm font-semibold text-slate-900">
                All collected photos pass publication quality screening
              </h3>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                No watermarks, corner overlays, severe background clutter, or low-resolution issues are pending review.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {auditItems.map((sample) => {
                const isExcluded = sample.journalAudit?.status === 'excluded';
                const crop = getCropById(sample.cropId);
                const disease = getDiseaseById(sample.cropId, sample.diseaseId);
                return (
                  <article
                    key={sample.id}
                    className={`border bg-white rounded-xl overflow-hidden flex flex-col ${
                      isExcluded ? 'border-rose-200 opacity-80' : 'border-amber-300'
                    }`}
                  >
                    <div className="relative h-60 bg-slate-950 flex items-center justify-center overflow-hidden">
                      <div className="relative inline-block max-h-60 max-w-full">
                        <img
                          src={sample.dataUrl}
                          alt={sample.filename}
                          loading="lazy"
                          referrerPolicy="no-referrer"
                          className="max-h-60 w-auto max-w-full block"
                        />
                        {sample.subjectBox && (
                          <div
                            title="Foreground leaf crop target"
                            className="pointer-events-none absolute border-2 border-emerald-400 bg-emerald-400/10"
                            style={{
                              top: `${sample.subjectBox.ymin / 10}%`,
                              left: `${sample.subjectBox.xmin / 10}%`,
                              width: `${(sample.subjectBox.xmax - sample.subjectBox.xmin) / 10}%`,
                              height: `${(sample.subjectBox.ymax - sample.subjectBox.ymin) / 10}%`,
                            }}
                          />
                        )}
                      </div>
                      {sample.originalWidth && sample.originalHeight && (
                        <span className="absolute bottom-2 right-2 rounded bg-black/75 px-1.5 py-0.5 font-mono text-[10px] text-white">
                          {sample.originalWidth}×{sample.originalHeight}
                        </span>
                      )}
                    </div>

                    <div className="p-4 space-y-3 flex-1 flex flex-col justify-between">
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="font-semibold text-slate-900 truncate">
                            {crop?.label ?? sample.cropId} · {disease?.label ?? sample.diseaseId}
                          </span>
                          <span className="font-mono text-slate-500 shrink-0">{sample.confidence}%</span>
                        </div>
                        <div className="font-mono text-[11px] text-slate-500 truncate">{sample.filename}</div>
                        <div className="space-y-1 pt-1">
                          {(sample.journalAudit?.issues ?? []).map((code) => (
                            <div key={code} className="text-xs font-medium text-amber-800">
                              • {JOURNAL_DEFECT_LABELS[code]}
                            </div>
                          ))}
                          {sample.journalAudit?.summary && (
                            <p className="text-[11px] text-slate-600 leading-snug">
                              {sample.journalAudit.summary}
                            </p>
                          )}
                        </div>
                      </div>

                      <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center gap-2">
                        {sample.subjectBox && !isExcluded && (
                          <button
                            type="button"
                            disabled={croppingSampleId === sample.id}
                            onClick={() => handleCropFrontLeaf(sample)}
                            className="inline-flex items-center gap-1 rounded-md bg-emerald-700 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50 min-h-[34px]"
                          >
                            <Crop className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>{croppingSampleId === sample.id ? 'Cropping…' : 'Crop to Front Leaf'}</span>
                          </button>
                        )}
                        {!isExcluded && (
                          <button
                            type="button"
                            onClick={() => handleApproveJournal(sample)}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 min-h-[34px]"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-700" aria-hidden="true" />
                            <span>Approve</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleToggleExclude(sample)}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 min-h-[34px]"
                        >
                          {isExcluded ? (
                            <>
                              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Restore</span>
                            </>
                          ) : (
                            <>
                              <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Exclude</span>
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteSample(sample.id)}
                          aria-label={`Delete ${sample.filename}`}
                          className="ml-auto inline-flex items-center justify-center rounded-md p-1.5 text-rose-700 hover:bg-rose-50 min-h-[34px] min-w-[34px]"
                        >
                          <Trash2 className="h-4 w-4" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <>
          {/* Filters */}
          <div className="flex flex-col sm:flex-row sm:items-center gap-3">
            <div className="relative flex-1">
              <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search folders (e.g. bacterial_leaf_blight, blast, bitter_gourd)…"
                aria-label="Search dataset folders"
                className="w-full h-11 rounded-lg border border-slate-300 bg-white pl-9 pr-3 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-700"
              />
            </div>

            <select
              aria-label="Filter folders by crop"
              value={cropFilter}
              onChange={(e) => setCropFilter(e.target.value)}
              className="h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900"
            >
              <option value="all">All Scoped Crops ({scopedCrops.length})</option>
              {scopedCrops.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label} ({c.classes.length})
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() => setOnlyPopulated((v) => !v)}
              className={`h-11 rounded-lg border px-4 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                onlyPopulated
                  ? 'border-emerald-700 bg-emerald-50 text-emerald-900'
                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              {onlyPopulated ? 'Populated Folders Only' : 'All Class Folders'}
            </button>

            <button
              type="button"
              onClick={() => setOnlyReview((v) => !v)}
              className={`h-11 rounded-lg border px-4 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                onlyReview
                  ? 'border-amber-700 bg-amber-50 text-amber-900'
                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              Needs Review ({reviewCount})
            </button>
          </div>

          {/* Folder Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
            {filteredFolders.map((entry) => {
              const preview = samples.find(
                (s) => makeClassKey(s.cropId, s.diseaseId) === entry.key
              );
              return (
                <button
                  key={entry.key}
                  type="button"
                  onClick={() => onSelectFolder({ cropId: entry.cropId, diseaseId: entry.diseaseId })}
                  className="group text-left border border-slate-200 bg-white rounded-xl p-3.5 hover:border-emerald-600 transition-colors flex items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    {preview ? (
                      <img
                        src={preview.dataUrl}
                        alt={entry.diseaseLabel}
                        referrerPolicy="no-referrer"
                        className="h-11 w-11 rounded-lg object-cover border border-slate-200 shrink-0"
                      />
                    ) : (
                      <div className="h-11 w-11 rounded-lg bg-amber-50 border border-amber-200/70 flex items-center justify-center shrink-0">
                        <Folder className="h-5 w-5 text-amber-600" aria-hidden="true" />
                      </div>
                    )}
                    <div className="min-w-0">
                      <div className="font-mono text-xs font-semibold text-slate-900 truncate group-hover:text-emerald-800">
                        {entry.diseaseId}
                      </div>
                      <div className="text-[11px] text-slate-500 truncate">
                        {entry.cropLabel} · {entry.pathogenType}
                      </div>
                    </div>
                  </div>

                  <span
                    className={`font-mono text-sm font-bold shrink-0 px-2 py-1 rounded-md ${
                      entry.count > 0
                        ? 'bg-emerald-50 text-emerald-800'
                        : 'text-slate-400'
                    }`}
                  >
                    {entry.count}
                  </span>
                </button>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
};

