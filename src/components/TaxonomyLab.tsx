import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  Database,
  ExternalLink,
  FlaskConical,
  Globe,
  Image as ImageIcon,
  Loader2,
  Search,
  XCircle,
} from 'lucide-react';
import { CORE_33_CROPS, CROPS, CropDef } from '../data/taxonomy';
import { getOpenDatasetsForCrop } from '../data/openDatasets';
import { VERIFIED_WEB_BENCHMARK_CORPUS } from '../data/webBenchmarkCorpus';
import {
  BenchmarkCaseResult,
  BenchmarkComparisonRow,
  computeBenchmarkMetrics,
  computeComparisonSummary,
} from '../utils/datasetLogic';

export const TaxonomyLab: React.FC = () => {
  const [selectedCropId, setSelectedCropId] = useState<string>('rice');
  const [cropSearch, setCropSearch] = useState('');
  const [tierFilter, setTierFilter] = useState<'all' | 'core33' | 'extended'>('all');

  const [researchTarget, setResearchTarget] = useState<string | null>(null);
  const [researchLoading, setResearchLoading] = useState(false);
  const [researchResult, setResearchResult] = useState<{
    title: string;
    summary: string;
    sources: Array<{ uri: string; title: string }>;
  } | null>(null);
  const [researchError, setResearchError] = useState<string | null>(null);

  // Wikimedia Web Leaf Search state
  const [webSearchTarget, setWebSearchTarget] = useState<string | null>(null);
  const [webSearchLoading, setWebSearchLoading] = useState(false);
  const [webSearchResults, setWebSearchResults] = useState<{
    cropId: string;
    diseaseId: string;
    query: string;
    items: Array<{ title: string; imageUrl: string }>;
  } | null>(null);

  // Batch Web URL Accuracy & Head-to-Head Comparison Benchmark state
  const [benchmarkInput, setBenchmarkInput] = useState('');
  const [benchmarkMode, setBenchmarkMode] = useState<'single' | 'compare'>('compare');
  const [benchmarkRunning, setBenchmarkRunning] = useState(false);
  const [benchmarkResults, setBenchmarkResults] = useState<BenchmarkCaseResult[]>([]);
  const [comparisonRows, setComparisonRows] = useState<BenchmarkComparisonRow[]>([]);
  const [benchmarkError, setBenchmarkError] = useState<string | null>(null);

  // Open Research Dataset (Hugging Face Project-AgML & PlantDoc) live fetcher
  const [openDatasetLoading, setOpenDatasetLoading] = useState(false);
  const [openDatasetData, setOpenDatasetData] = useState<{
    cropId: string;
    sourceTitle: string;
    sourceUrl: string;
    classes: string[];
    totalRows?: number;
    message?: string;
    items: Array<{ label: string; diseaseId: string; imageUrl: string; title: string }>;
  } | null>(null);

  const filteredCrops = useMemo(() => {
    const q = cropSearch.trim().toLowerCase();
    return CROPS.filter((c) => {
      if (tierFilter !== 'all' && c.tier !== tierFilter) return false;
      if (!q) return true;
      return (
        c.id.toLowerCase().includes(q) ||
        c.label.toLowerCase().includes(q) ||
        c.family.toLowerCase().includes(q) ||
        c.lookAlikeGroup.toLowerCase().includes(q) ||
        c.classes.some((d) => d.id.toLowerCase().includes(q) || d.label.toLowerCase().includes(q))
      );
    });
  }, [cropSearch, tierFilter]);

  const activeCrop: CropDef = useMemo(
    () => CROPS.find((c) => c.id === selectedCropId) ?? CROPS[0],
    [selectedCropId]
  );

  const openDatasets = useMemo(
    () => getOpenDatasetsForCrop(activeCrop.id),
    [activeCrop.id]
  );

  const totalCoreClasses = useMemo(
    () => CORE_33_CROPS.reduce((acc, c) => acc + c.classes.length, 0),
    []
  );
  const totalAllClasses = useMemo(
    () => CROPS.reduce((acc, c) => acc + c.classes.length, 0),
    []
  );

  const handleFetchOpenDataset = async (cropId: string, sourceId?: string) => {
    setOpenDatasetLoading(true);
    setResearchError(null);
    try {
      const res = await fetch('/api/open-datasets/fetch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cropId, sourceId, limit: 8 }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Open dataset fetch failed');
      }
      setOpenDatasetData({
        cropId: data.cropId,
        sourceTitle: data.activeSource?.title || cropId,
        sourceUrl: data.activeSource?.url || '',
        classes: data.classes || [],
        totalRows: data.totalRows,
        message: data.message,
        items: data.items || [],
      });
    } catch (err) {
      setResearchError(err instanceof Error ? err.message : 'Open dataset fetch failed');
    } finally {
      setOpenDatasetLoading(false);
    }
  };

  const handleResearchDisease = async (cropId: string, diseaseId: string, label: string) => {
    setResearchTarget(`${cropId}::${diseaseId}`);
    setResearchLoading(true);
    setResearchError(null);
    try {
      const res = await fetch('/api/research-disease', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cropId, diseaseId }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Web lookup failed');
      }
      setResearchResult({
        title: `${activeCrop.label} — ${label}`,
        summary: data.summary,
        sources: data.sources || [],
      });
    } catch (err) {
      setResearchError(err instanceof Error ? err.message : 'Lookup failed');
    } finally {
      setResearchLoading(false);
    }
  };

  const handleFetchWebSamples = async (cropId: string, diseaseId: string) => {
    setWebSearchTarget(`${cropId}::${diseaseId}`);
    setWebSearchLoading(true);
    setResearchError(null);
    try {
      const res = await fetch('/api/search-web-leaves', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cropId, diseaseId }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Wikimedia search failed');
      }
      setWebSearchResults({
        cropId,
        diseaseId,
        query: data.query,
        items: data.items || [],
      });
    } catch (err) {
      setResearchError(err instanceof Error ? err.message : 'Wikimedia search failed');
    } finally {
      setWebSearchLoading(false);
      setWebSearchTarget(null);
    }
  };

  const handleLoadVerifiedCorpus = () => {
    const lines = VERIFIED_WEB_BENCHMARK_CORPUS.map(
      (item) => `${item.expectedCropId},${item.expectedDiseaseId},${item.imageUrl}`
    );
    setBenchmarkInput(lines.join('\n'));
  };

  const handleAppendWebCase = (cropId: string, diseaseId: string, imageUrl: string) => {
    const line = `${cropId},${diseaseId},${imageUrl}`;
    setBenchmarkInput((prev) => (prev.trim() ? `${prev.trim()}\n${line}` : line));
  };

  const handleRunBatchBenchmark = async (e: React.FormEvent) => {
    e.preventDefault();
    const lines = benchmarkInput
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) return;

    setBenchmarkRunning(true);
    setBenchmarkError(null);
    setBenchmarkResults([]);
    setComparisonRows([]);

    const singleResults: BenchmarkCaseResult[] = [];
    const compRows: BenchmarkComparisonRow[] = [];

    for (let i = 0; i < lines.length; i++) {
      const parts = lines[i].split(',').map((p) => p.trim());
      if (parts.length < 3) {
        setBenchmarkError(`Line ${i + 1} invalid. Use format: crop_id,disease_id,https://image-url`);
        continue;
      }
      const [expectedCropId, expectedDiseaseId, ...rest] = parts;
      const imageUrl = rest.join(',');

      try {
        if (benchmarkMode === 'compare') {
          const res = await fetch('/api/compare-url', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ imageUrl, scope: 'all_37' }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || 'HTTP error');
          const h = data.hierarchical;
          const b = data.baseline;
          compRows.push({
            caseId: `Case ${i + 1}`,
            expectedCropId,
            expectedDiseaseId,
            hierarchicalCropId: h.cropId,
            hierarchicalDiseaseId: h.diseaseId,
            hierarchicalConfidence: h.confidence,
            hierarchicalCropCorrect: h.cropId === expectedCropId,
            hierarchicalExactMatch: h.cropId === expectedCropId && h.diseaseId === expectedDiseaseId,
            hierarchicalLatencyMs: h.latencyMs || 0,
            baselineCropId: b.cropId,
            baselineDiseaseId: b.diseaseId,
            baselineConfidence: b.confidence,
            baselineCropCorrect: b.cropId === expectedCropId,
            baselineExactMatch: b.cropId === expectedCropId && b.diseaseId === expectedDiseaseId,
            baselineLatencyMs: b.latencyMs || 0,
          });
          setComparisonRows([...compRows]);
        } else {
          const res = await fetch('/api/benchmark-url', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ imageUrl, scope: 'all_37', mode: 'precision' }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || 'HTTP error');
          singleResults.push({
            caseId: `Case ${i + 1}`,
            expectedCropId,
            expectedDiseaseId,
            predictedCropId: data.cropId,
            predictedDiseaseId: data.diseaseId,
            cropCorrect: data.cropId === expectedCropId,
            diseaseCorrect: data.diseaseId === expectedDiseaseId,
            exactMatch: data.cropId === expectedCropId && data.diseaseId === expectedDiseaseId,
            confidence: data.confidence,
          });
          setBenchmarkResults([...singleResults]);
        }
      } catch (err) {
        setBenchmarkError(
          `Case ${i + 1} (${expectedCropId}/${expectedDiseaseId}) failed: ${
            err instanceof Error ? err.message : 'Network error'
          }`
        );
      }
    }

    setBenchmarkRunning(false);
  };

  const benchmarkMetrics = useMemo(
    () => computeBenchmarkMetrics(benchmarkResults),
    [benchmarkResults]
  );
  const comparisonSummary = useMemo(
    () => computeComparisonSummary(comparisonRows),
    [comparisonRows]
  );

  return (
    <section className="mx-auto max-w-[1400px] px-4 sm:px-6 py-5 space-y-6">
      {/* Header Summary */}
      <div className="border border-slate-200 bg-white rounded-xl p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-lg font-bold text-slate-900">
            Botanical Taxonomy &amp; Look-Alike Disambiguation Lab
          </h1>
          <p className="text-xs text-slate-600 mt-1 max-w-2xl leading-relaxed">
            Verified plant pathology directory covering all 33 core dataset crops ({totalCoreClasses} classes) plus 4 extended leafy and root crops ({CROPS.length} crops / {totalAllClasses} classes total), with two-pass species-first validation and head-to-head baseline benchmarking.
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg shrink-0">
          <button
            type="button"
            onClick={() => setTierFilter('all')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md ${
              tierFilter === 'all' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            All ({CROPS.length})
          </button>
          <button
            type="button"
            onClick={() => setTierFilter('core33')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md ${
              tierFilter === 'core33' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            Core 33 (220)
          </button>
          <button
            type="button"
            onClick={() => setTierFilter('extended')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md ${
              tierFilter === 'extended' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            +4 Extended
          </button>
        </div>
      </div>

      {/* Directory Split: Left Crop List, Right Morphological Traits + Disease Table + Search Grounding */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <div className="lg:col-span-4 lg:sticky lg:top-20 border border-slate-200 bg-white rounded-xl overflow-hidden">
          <div className="p-3 border-b border-slate-200 bg-slate-50/70">
            <div className="relative">
              <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
              <input
                type="search"
                value={cropSearch}
                onChange={(e) => setCropSearch(e.target.value)}
                placeholder="Search crop, family, or disease…"
                aria-label="Search crops and diseases"
                className="w-full h-10 rounded-lg border border-slate-300 bg-white pl-9 pr-3 text-xs text-slate-900"
              />
            </div>
          </div>
          <div className="divide-y divide-slate-100 max-h-[560px] overflow-y-auto">
            {filteredCrops.map((crop) => {
              const selected = crop.id === activeCrop.id;
              return (
                <button
                  key={crop.id}
                  type="button"
                  onClick={() => setSelectedCropId(crop.id)}
                  className={`w-full text-left px-4 py-3 flex items-center justify-between gap-2 transition-colors ${
                    selected ? 'bg-emerald-50 text-emerald-950' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="text-xs font-bold truncate">{crop.label}</div>
                    <div className="text-[11px] text-slate-500 truncate">
                      {crop.scientificName} · {crop.lookAlikeGroup}
                    </div>
                  </div>
                  <span className="font-mono text-xs font-semibold text-slate-600 shrink-0">
                    {crop.classes.length}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="lg:col-span-8 space-y-5">
          {/* Morphological Profile Card */}
          <div className="border border-slate-200 bg-white rounded-xl p-5 space-y-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <h2 className="text-base font-bold text-slate-900">{activeCrop.label}</h2>
                <p className="text-xs text-slate-500">
                  {activeCrop.scientificName} · Family: {activeCrop.family} · Group: {activeCrop.lookAlikeGroup}
                </p>
              </div>
              <span className="font-mono text-xs font-semibold text-emerald-800">
                {activeCrop.classes.length} verified classes
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-100 text-xs">
              <div>
                <div className="font-semibold text-slate-800 mb-1">Leaf Morphology</div>
                <p className="text-slate-600 leading-relaxed">{activeCrop.leafMorphology}</p>
              </div>
              <div>
                <div className="font-semibold text-slate-800 mb-1">Look-Alike Separation Rule</div>
                <p className="text-slate-600 leading-relaxed">{activeCrop.distinguishingTraits}</p>
              </div>
            </div>

            {openDatasets.length > 0 && (
              <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 space-y-0.5">
                  <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                    <Database className="h-3.5 w-3.5 text-emerald-700" aria-hidden="true" />
                    <span>Open-Source Research Datasets Linked ({openDatasets.length})</span>
                  </div>
                  <div className="text-[11px] text-slate-500 truncate">
                    {openDatasets.map((d) => `${d.title} (${d.region})`).join(' · ')}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {openDatasets.map((src) => (
                    <button
                      key={src.id}
                      type="button"
                      disabled={openDatasetLoading}
                      onClick={() => handleFetchOpenDataset(activeCrop.id, src.id)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-700 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-900 hover:bg-emerald-100 disabled:opacity-50"
                    >
                      {openDatasetLoading ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <Database className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      <span>Fetch {src.shortLabel || (src.provider === 'github_plantdoc' ? 'PlantDoc' : 'AgML Samples')}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {openDatasetData && openDatasetData.cropId === activeCrop.id && (
            <div className="border border-emerald-200 bg-emerald-50/30 rounded-xl p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="text-sm font-bold text-slate-900 truncate">
                    Public Research Dataset: {openDatasetData.sourceTitle}
                  </h3>
                  {openDatasetData.classes.length > 0 && (
                    <p className="text-[11px] text-slate-600 mt-0.5">
                      Classes: {openDatasetData.classes.join(', ')}
                      {openDatasetData.totalRows ? ` · ${openDatasetData.totalRows.toLocaleString()} total images` : ''}
                    </p>
                  )}
                </div>
                {openDatasetData.sourceUrl && (
                  <a
                    href={openDatasetData.sourceUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-800 hover:underline shrink-0"
                  >
                    <span>Open Source Repo</span>
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  </a>
                )}
              </div>

              {openDatasetData.message && (
                <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                  {openDatasetData.message}
                </p>
              )}

              {openDatasetData.items.length > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {openDatasetData.items.map((item) => {
                    const alreadyAdded = benchmarkInput.includes(item.imageUrl);
                    return (
                      <div key={item.imageUrl} className="border border-slate-200 bg-white rounded-lg p-2.5 flex items-center gap-3">
                        <img
                          src={item.imageUrl}
                          alt={item.title}
                          referrerPolicy="no-referrer"
                          className="h-14 w-14 rounded-md object-cover bg-slate-100 shrink-0"
                        />
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="text-xs font-semibold text-slate-900 truncate">{item.label}</div>
                          <div className="font-mono text-[11px] text-slate-500 truncate">
                            {openDatasetData.cropId}/{item.diseaseId}
                          </div>
                          <button
                            type="button"
                            disabled={alreadyAdded}
                            onClick={() =>
                              handleAppendWebCase(
                                openDatasetData.cropId,
                                item.diseaseId,
                                item.imageUrl
                              )
                            }
                            className={`text-[11px] font-semibold ${
                              alreadyAdded
                                ? 'text-slate-500 cursor-default'
                                : 'text-emerald-800 hover:underline'
                            }`}
                          >
                            {alreadyAdded ? 'Added to Benchmark Runner' : '+ Add to Benchmark Runner'}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Disease Classes Table */}
          <div className="border border-slate-200 bg-white rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-bold text-slate-900">
                Pathology Classes for {activeCrop.label}
              </h3>
              <span className="text-[11px] text-slate-500">
                Fetch real Wikimedia leaf photos or verify symptoms via Google Search
              </span>
            </div>
            <div className="divide-y divide-slate-100">
              {activeCrop.classes.map((cls) => {
                const key = `${activeCrop.id}::${cls.id}`;
                const isLooking = researchLoading && researchTarget === key;
                return (
                  <div key={cls.id} className="p-4 flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-slate-900">{cls.label}</span>
                        <span className="font-mono text-xs text-slate-500">{cls.id}</span>
                        <span className="text-xs text-slate-400">·</span>
                        <span className="text-xs text-slate-600">{cls.pathogenType}</span>
                      </div>
                      <div className="text-xs text-slate-500">
                        Causal agent: <span className="italic">{cls.causalAgent}</span>
                      </div>
                      <p className="text-xs text-slate-700 leading-relaxed">{cls.visualMarkers}</p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={webSearchLoading}
                        onClick={() => handleFetchWebSamples(activeCrop.id, cls.id)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 min-h-[38px]"
                      >
                        {webSearchLoading && webSearchTarget === key ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-700" aria-hidden="true" />
                        ) : (
                          <ImageIcon className="h-3.5 w-3.5 text-emerald-700" aria-hidden="true" />
                        )}
                        <span>Fetch Web Photos</span>
                      </button>

                      <button
                        type="button"
                        disabled={researchLoading}
                        onClick={() => handleResearchDisease(activeCrop.id, cls.id, cls.label)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 min-h-[38px]"
                      >
                        {isLooking ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-700" aria-hidden="true" />
                        ) : (
                          <Globe className="h-3.5 w-3.5 text-emerald-700" aria-hidden="true" />
                        )}
                        <span>Web Verify</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {webSearchResults && (
            <div className="border border-slate-200 bg-white rounded-xl p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-slate-900">
                  Wikimedia Commons Web Photos: {webSearchResults.cropId}/{webSearchResults.diseaseId}
                </h3>
                <span className="font-mono text-[11px] text-slate-500">
                  Query: {webSearchResults.query}
                </span>
              </div>
              {webSearchResults.items.length === 0 ? (
                <p className="text-xs text-slate-500">
                  No field leaf photos matched that query on Wikimedia Commons. Try another class or paste a direct image URL below.
                </p>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {webSearchResults.items.map((item) => {
                    const alreadyAdded = benchmarkInput.includes(item.imageUrl);
                    return (
                      <div key={item.imageUrl} className="border border-slate-200 rounded-lg p-2.5 flex items-center gap-3">
                        <img
                          src={item.imageUrl}
                          alt={item.title}
                          referrerPolicy="no-referrer"
                          className="h-14 w-14 rounded-md object-cover bg-slate-100 shrink-0"
                        />
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="text-xs font-medium text-slate-800 truncate">{item.title}</div>
                          <button
                            type="button"
                            disabled={alreadyAdded}
                            onClick={() =>
                              handleAppendWebCase(
                                webSearchResults.cropId,
                                webSearchResults.diseaseId,
                                item.imageUrl
                              )
                            }
                            className={`text-[11px] font-semibold ${
                              alreadyAdded
                                ? 'text-slate-500 cursor-default'
                                : 'text-emerald-800 hover:underline'
                            }`}
                          >
                            {alreadyAdded ? 'Added to Benchmark Runner' : '+ Add to Benchmark Runner'}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {researchError && (
            <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800">
              {researchError}
            </div>
          )}

          {researchResult && (
            <div className="border border-emerald-200 bg-emerald-50/40 rounded-xl p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-slate-900">
                  Web-Grounded Pathology Verification: {researchResult.title}
                </h3>
              </div>
              <div className="text-xs text-slate-700 whitespace-pre-wrap leading-relaxed">
                {researchResult.summary}
              </div>
              {researchResult.sources.length > 0 && (
                <div className="pt-2 border-t border-emerald-200/70 space-y-1">
                  <div className="text-[11px] font-semibold text-slate-700">Verified Sources</div>
                  <div className="flex flex-wrap gap-3">
                    {researchResult.sources.slice(0, 5).map((src, i) => (
                      <a
                        key={`${src.uri}_${i}`}
                        href={src.uri}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-xs text-emerald-800 hover:underline"
                      >
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                        <span className="truncate max-w-[240px]">{src.title || src.uri}</span>
                      </a>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Batch Web URL Accuracy & Head-to-Head Baseline Comparison Runner */}
          <div className="border border-slate-200 bg-white rounded-xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <FlaskConical className="h-4 w-4 text-emerald-700" aria-hidden="true" />
                <h3 className="text-sm font-bold text-slate-900">
                  Web Validation &amp; Head-to-Head Model Benchmark
                </h3>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleLoadVerifiedCorpus}
                  className="rounded-lg border border-emerald-700 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-900 hover:bg-emerald-100"
                >
                  Load Verified 15-Crop Web Corpus
                </button>
              </div>
            </div>

            <p className="text-xs text-slate-600 leading-relaxed">
              Run real Wikimedia Commons leaf images through both our <strong>2-Pass Hierarchical Botanical + Pathology Pipeline</strong> and a <strong>Single-Pass Baseline</strong> across all 37 crops to measure species disambiguation and disease accuracy.
            </p>

            <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              <button
                type="button"
                onClick={() => setBenchmarkMode('compare')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md ${
                  benchmarkMode === 'compare' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                Compare 2-Pass vs. Baseline
              </button>
              <button
                type="button"
                onClick={() => setBenchmarkMode('single')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md ${
                  benchmarkMode === 'single' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                2-Pass Only
              </button>
            </div>

            <form onSubmit={handleRunBatchBenchmark} className="space-y-3">
              <textarea
                rows={5}
                value={benchmarkInput}
                onChange={(e) => setBenchmarkInput(e.target.value)}
                placeholder={'rice,bacterial_leaf_blight,https://...\nbitter_gourd,healthy,https://...'}
                aria-label="Validation test cases"
                className="w-full rounded-lg border border-slate-300 bg-white p-3 font-mono text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-700"
              />
              <button
                type="submit"
                disabled={benchmarkRunning || !benchmarkInput.trim()}
                className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 min-h-[40px]"
              >
                {benchmarkRunning ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    <span>Evaluating Web Images…</span>
                  </>
                ) : (
                  <span>
                    {benchmarkMode === 'compare'
                      ? 'Run Head-to-Head Comparison'
                      : 'Run 2-Pass Benchmark'}
                  </span>
                )}
              </button>
            </form>

            {benchmarkError && (
              <div className="text-xs text-rose-700">{benchmarkError}</div>
            )}

            {comparisonRows.length > 0 && (
              <div className="space-y-3 pt-2 border-t border-slate-200">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs bg-slate-50 rounded-lg p-3 border border-slate-200">
                  <div>
                    <div className="text-slate-500">2-Pass Crop Acc</div>
                    <div className="font-mono text-base font-bold text-emerald-800">
                      {comparisonSummary.hierarchicalCropPct}%
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">2-Pass Exact Match</div>
                    <div className="font-mono text-base font-bold text-emerald-800">
                      {comparisonSummary.hierarchicalExactPct}%
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">Baseline Crop Acc</div>
                    <div className="font-mono text-base font-bold text-slate-700">
                      {comparisonSummary.baselineCropPct}%
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">Baseline Exact Match</div>
                    <div className="font-mono text-base font-bold text-slate-700">
                      {comparisonSummary.baselineExactPct}%
                    </div>
                  </div>
                </div>

                <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg overflow-x-auto">
                  {comparisonRows.map((r) => (
                    <div key={r.caseId} className="grid grid-cols-1 md:grid-cols-3 gap-2 px-3 py-2.5 text-xs items-center">
                      <div className="font-mono font-semibold text-slate-900 truncate">
                        Target: {r.expectedCropId}/{r.expectedDiseaseId}
                      </div>
                      <div className="flex items-center gap-1.5 font-mono">
                        {r.hierarchicalExactMatch ? (
                          <CheckCircle2 className="h-4 w-4 text-emerald-700 shrink-0" aria-hidden="true" />
                        ) : (
                          <XCircle className="h-4 w-4 text-rose-700 shrink-0" aria-hidden="true" />
                        )}
                        <span className="truncate">
                          2-Pass: {r.hierarchicalCropId}/{r.hierarchicalDiseaseId} ({r.hierarchicalConfidence}%)
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 font-mono text-slate-600">
                        {r.baselineExactMatch ? (
                          <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" aria-hidden="true" />
                        ) : (
                          <XCircle className="h-4 w-4 text-amber-700 shrink-0" aria-hidden="true" />
                        )}
                        <span className="truncate">
                          Base: {r.baselineCropId}/{r.baselineDiseaseId} ({r.baselineConfidence}%)
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {benchmarkResults.length > 0 && (
              <div className="space-y-3 pt-2 border-t border-slate-200">
                <div className="flex flex-wrap gap-6 text-xs">
                  <span>
                    Cases: <strong className="font-mono text-slate-900">{benchmarkMetrics.total}</strong>
                  </span>
                  <span>
                    Crop Species Accuracy:{' '}
                    <strong className="font-mono text-emerald-800">{benchmarkMetrics.cropAccuracyPct}%</strong>
                  </span>
                  <span>
                    Exact Crop + Disease Match:{' '}
                    <strong className="font-mono text-emerald-800">{benchmarkMetrics.exactAccuracyPct}%</strong>
                  </span>
                  <span>
                    Mean Confidence:{' '}
                    <strong className="font-mono text-slate-900">{benchmarkMetrics.avgConfidence}%</strong>
                  </span>
                </div>

                <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
                  {benchmarkResults.map((r) => (
                    <div key={r.caseId} className="flex items-center justify-between gap-3 px-3 py-2 text-xs">
                      <div className="flex items-center gap-2 min-w-0">
                        {r.exactMatch ? (
                          <CheckCircle2 className="h-4 w-4 text-emerald-700 shrink-0" aria-hidden="true" />
                        ) : (
                          <XCircle className="h-4 w-4 text-rose-700 shrink-0" aria-hidden="true" />
                        )}
                        <span className="font-mono truncate">
                          Expected: {r.expectedCropId}/{r.expectedDiseaseId} → Predicted: {r.predictedCropId}/{r.predictedDiseaseId}
                        </span>
                      </div>
                      <span className="font-mono text-slate-600 shrink-0">{r.confidence}%</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
};
