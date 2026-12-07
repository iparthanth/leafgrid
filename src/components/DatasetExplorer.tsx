import React, { useMemo, useState } from 'react';
import {
  ArrowLeft,
  Download,
  FileSpreadsheet,
  Folder,
  FolderOpen,
  Search,
  Trash2,
} from 'lucide-react';
import { CROPS, getCropById, getCropsForScope, getDiseaseById } from '../data/taxonomy';
import {
  buildDatasetCsvManifest,
  CapturedLeafSample,
  computeLiveClassCounts,
  isSampleNeedsReview,
  makeClassKey,
} from '../utils/datasetLogic';

interface DatasetExplorerProps {
  scope: string;
  samples: CapturedLeafSample[];
  selectedFolder: { cropId: string; diseaseId: string } | null;
  onSelectFolder: (folder: { cropId: string; diseaseId: string } | null) => void;
  onReassignSample: (sampleId: string, cropId: string, diseaseId: string) => void;
  onDeleteSample: (sampleId: string) => void;
  onClearAll: () => void;
  onExportZip: () => void;
  isExporting: boolean;
}

export const DatasetExplorer: React.FC<DatasetExplorerProps> = ({
  scope,
  samples,
  selectedFolder,
  onSelectFolder,
  onReassignSample,
  onDeleteSample,
  onClearAll,
  onExportZip,
  isExporting,
}) => {
  const [search, setSearch] = useState('');
  const [onlyPopulated, setOnlyPopulated] = useState(false);
  const [onlyReview, setOnlyReview] = useState(false);
  const [cropFilter, setCropFilter] = useState<string>('all');
  const [confirmClear, setConfirmClear] = useState(false);
  const [visibleLimit, setVisibleLimit] = useState(36);

  const reviewCount = useMemo(
    () => samples.filter((s) => isSampleNeedsReview(s)).length,
    [samples]
  );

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

  const handleDownloadCsv = () => {
    const csv = buildDatasetCsvManifest(samples);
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
            onClick={onExportZip}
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
                return (
                  <article
                    key={sample.id}
                    className="border border-slate-200 bg-white rounded-xl overflow-hidden flex flex-col"
                  >
                    <div className="relative aspect-[4/3] bg-slate-100">
                      <img
                        src={sample.dataUrl}
                        alt={sample.filename}
                        loading="lazy"
                        referrerPolicy="no-referrer"
                        className="h-full w-full object-cover"
                      />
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

                      <div className="flex items-center justify-between text-xs pt-1">
                        <span
                          className={
                            sample.verifiedByUser
                              ? 'text-emerald-800 font-medium'
                              : isSampleNeedsReview(sample)
                              ? 'text-amber-700 font-semibold'
                              : 'text-slate-500'
                          }
                        >
                          {sample.verifiedByUser
                            ? 'Verified override'
                            : isSampleNeedsReview(sample)
                            ? 'Needs Review'
                            : 'Auto-sorted'}
                        </span>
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
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border border-slate-200 bg-white rounded-xl p-4">
        <div>
          <h1 className="text-lg font-bold text-slate-900">Dataset Class Folders</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            {samples.length} total captured photos · {liveCounts.activeClassCount} active folders · Organized for direct model training export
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
            disabled={samples.length === 0 || isExporting}
            onClick={onExportZip}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50 min-h-[40px]"
          >
            <Download className="h-4 w-4" aria-hidden="true" />
            <span>{isExporting ? 'Packing ZIP…' : 'Export Folders ZIP'}</span>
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
    </section>
  );
};
