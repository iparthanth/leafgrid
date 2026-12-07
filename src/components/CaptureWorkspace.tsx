import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  Check,
  FlipHorizontal2,
  FolderOpen,
  Globe,
  ImagePlus,
  Loader2,
  Search,
  Sparkles,
  Upload,
  Zap,
} from 'lucide-react';
import {
  CORE_33_CROPS,
  CROPS,
  formatTaxonomySummary,
  getCropById,
  getDiseaseById,
} from '../data/taxonomy';
import {
  CapturedLeafSample,
  ClassCountEntry,
  computeLiveClassCounts,
  makeClassKey,
} from '../utils/datasetLogic';
import { captureVideoFrame, prepareImageFile } from '../utils/imagePrep';
import { PWAInstallButton } from './PWAInstallButton';

interface CaptureWorkspaceProps {
  scope: string;
  onScopeChange: (scope: string) => void;
  mode: 'precision' | 'fast';
  onModeChange: (mode: 'precision' | 'fast') => void;
  samples: CapturedLeafSample[];
  onAddSample: (sample: CapturedLeafSample) => void;
  onReassignSample: (sampleId: string, cropId: string, diseaseId: string) => void;
  onOpenFolder: (cropId: string, diseaseId: string) => void;
}

interface QueueItem {
  id: string;
  filename: string;
  status: 'queued' | 'processing' | 'done' | 'error';
  error?: string;
  file?: File;
}

export const CaptureWorkspace: React.FC<CaptureWorkspaceProps> = ({
  scope,
  onScopeChange,
  mode,
  onModeChange,
  samples,
  onAddSample,
  onReassignSample,
  onOpenFolder,
}) => {
  const [inputTab, setInputTab] = useState<'camera' | 'upload' | 'url'>('camera');
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);

  const [isClassifying, setIsClassifying] = useState(false);
  const [classifyError, setClassifyError] = useState<string | null>(null);
  const [lastFlashKey, setLastFlashKey] = useState<string | null>(null);
  const [lastCaptureToast, setLastCaptureToast] = useState<{
    cropLabel: string;
    diseaseLabel: string;
    newCount: number;
    confidence: number;
  } | null>(null);

  const [uploadQueue, setUploadQueue] = useState<QueueItem[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [urlInput, setUrlInput] = useState('');
  const [ledgerSearch, setLedgerSearch] = useState('');
  const [showNonZeroOnly, setShowNonZeroOnly] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const batchInputRef = useRef<HTMLInputElement | null>(null);
  const nativeCameraInputRef = useRef<HTMLInputElement | null>(null);

  const scopeSummary = useMemo(() => formatTaxonomySummary(scope), [scope]);
  const liveCounts = useMemo(() => computeLiveClassCounts(samples, scope), [samples, scope]);
  const latestSample = samples[0] ?? null;

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
    setTorchOn(false);
    setTorchSupported(false);
  }, []);

  const startCamera = useCallback(async () => {
    setCameraError(null);
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCameraError('Live camera API unavailable in this browser. Use Native Phone Camera or Batch Upload.');
      return;
    }
    try {
      stopCamera();
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: facingMode },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      const videoTrack = stream.getVideoTracks()[0];
      const capabilities = videoTrack?.getCapabilities?.() as { torch?: boolean } | undefined;
      setTorchSupported(Boolean(capabilities?.torch));
      setCameraActive(true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to start camera';
      setCameraError(`Camera permission or hardware unavailable (${msg}). Use Batch Upload or Native Phone Shutter below.`);
      setCameraActive(false);
    }
  }, [facingMode, stopCamera]);

  useEffect(() => {
    return () => {
      stopCamera();
    };
  }, [stopCamera]);

  useEffect(() => {
    if (cameraActive) {
      startCamera();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [facingMode]);

  const toggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet],
      });
      setTorchOn(next);
    } catch {
      setTorchSupported(false);
    }
  };

  const classifyAndRecord = useCallback(
    async (
      dataUrl: string,
      filename: string,
      source: 'camera' | 'upload'
    ): Promise<CapturedLeafSample> => {
      const res = await fetch('/api/classify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageDataUrl: dataUrl,
          scope,
          mode,
        }),
      });
      const payload = await res.json();
      if (!res.ok) {
        throw new Error(payload.error || `Classification failed (HTTP ${res.status})`);
      }

      if (payload.isPlantLeaf === false) {
        throw new Error(`Non-leaf rejected: ${payload.rejectionReason || 'No plant leaf detected. Photo was not counted.'}`);
      }

      const id = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const sample: CapturedLeafSample = {
        id,
        filename: `${payload.cropId}_${payload.diseaseId}_${id.slice(-6)}.jpg`,
        dataUrl,
        capturedAt: Date.now(),
        source,
        cropId: payload.cropId,
        diseaseId: payload.diseaseId,
        confidence: payload.confidence,
        speciesConfidence: payload.speciesConfidence,
        diseaseConfidence: payload.diseaseConfidence,
        needsReview: Boolean(payload.needsReview),
        pipelineUsed: payload.pipelineUsed,
        morphologicalFeatures: payload.morphologicalFeatures,
        pathologyMarkers: payload.pathologyMarkers,
        isLookAlikeChecked: true,
        lookAlikeNotes: payload.lookAlikeNotes,
        careAction: payload.careAction,
        topCandidates: payload.topCandidates || [],
        verifiedByUser: false,
      };

      onAddSample(sample);

      const key = makeClassKey(sample.cropId, sample.diseaseId);
      const prevCount = liveCounts.byClassKey[key]?.count ?? 0;
      const cropLabel = getCropById(sample.cropId)?.label ?? sample.cropId;
      const diseaseLabel = getDiseaseById(sample.cropId, sample.diseaseId)?.label ?? sample.diseaseId;

      setLastFlashKey(key);
      setLastCaptureToast({
        cropLabel,
        diseaseLabel,
        newCount: prevCount + 1,
        confidence: sample.confidence,
      });
      setTimeout(() => setLastFlashKey((curr) => (curr === key ? null : curr)), 2200);

      return sample;
    },
    [liveCounts.byClassKey, mode, onAddSample, scope]
  );

  const handleCameraShutter = async () => {
    if (!videoRef.current || isClassifying) return;
    const dataUrl = captureVideoFrame(videoRef.current);
    if (!dataUrl) {
      setClassifyError('Camera frame not ready yet. Wait a moment and try again.');
      return;
    }
    setIsClassifying(true);
    setClassifyError(null);
    try {
      await classifyAndRecord(dataUrl, `capture_${Date.now()}.jpg`, 'camera');
    } catch (err) {
      setClassifyError(err instanceof Error ? err.message : 'Capture classification failed');
    } finally {
      setIsClassifying(false);
    }
  };

  const processFilesBatch = async (files: FileList | File[]) => {
    const fileList = Array.from(files).filter((f) => f.type.startsWith('image/') || /\.(jpg|jpeg|png|webp|heic)$/i.test(f.name));
    if (fileList.length === 0) return;

    setClassifyError(null);
    const items: QueueItem[] = fileList.map((f, idx) => ({
      id: `${Date.now()}_${idx}`,
      filename: f.name,
      status: 'queued',
      file: f,
    }));
    setUploadQueue(items);
    setIsClassifying(true);

    for (let i = 0; i < fileList.length; i++) {
      if (i > 0) {
        await new Promise((r) => setTimeout(r, 250));
      }
      const file = fileList[i];
      const qId = items[i].id;
      setUploadQueue((prev) =>
        prev.map((q) => (q.id === qId ? { ...q, status: 'processing', error: undefined } : q))
      );
      try {
        const dataUrl = await prepareImageFile(file);
        await classifyAndRecord(dataUrl, file.name, 'upload');
        setUploadQueue((prev) =>
          prev.map((q) => (q.id === qId ? { ...q, status: 'done', file: undefined } : q))
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed';
        setUploadQueue((prev) =>
          prev.map((q) => (q.id === qId ? { ...q, status: 'error', error: msg } : q))
        );
        setClassifyError(msg);
      }
    }
    setIsClassifying(false);
  };

  const handleRetryFailed = async () => {
    const failedFiles = uploadQueue
      .filter((item) => item.status === 'error' && item.file)
      .map((item) => item.file as File);
    if (failedFiles.length > 0 && !isClassifying) {
      await processFilesBatch(failedFiles);
    }
  };

  const handleUrlClassify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!urlInput.trim() || isClassifying) return;
    setIsClassifying(true);
    setClassifyError(null);
    try {
      const res = await fetch('/api/benchmark-url', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageUrl: urlInput.trim(),
          scope,
          mode,
        }),
      });
      const payload = await res.json();
      if (!res.ok) {
        throw new Error(payload.error || 'Failed to classify image URL');
      }
      if (payload.isPlantLeaf === false) {
        throw new Error(`Non-leaf rejected: ${payload.rejectionReason || 'No plant leaf detected.'}`);
      }
      const id = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const sample: CapturedLeafSample = {
        id,
        filename: `${payload.cropId}_${payload.diseaseId}_${id.slice(-6)}.jpg`,
        dataUrl: payload.previewDataUrl,
        capturedAt: Date.now(),
        source: 'upload',
        cropId: payload.cropId,
        diseaseId: payload.diseaseId,
        confidence: payload.confidence,
        speciesConfidence: payload.speciesConfidence,
        diseaseConfidence: payload.diseaseConfidence,
        needsReview: Boolean(payload.needsReview),
        pipelineUsed: payload.pipelineUsed,
        morphologicalFeatures: payload.morphologicalFeatures,
        pathologyMarkers: payload.pathologyMarkers,
        isLookAlikeChecked: true,
        lookAlikeNotes: payload.lookAlikeNotes,
        careAction: payload.careAction,
        topCandidates: payload.topCandidates || [],
        verifiedByUser: false,
      };
      onAddSample(sample);
      const key = makeClassKey(sample.cropId, sample.diseaseId);
      const prevCount = liveCounts.byClassKey[key]?.count ?? 0;
      setLastFlashKey(key);
      setLastCaptureToast({
        cropLabel: getCropById(sample.cropId)?.label ?? sample.cropId,
        diseaseLabel: getDiseaseById(sample.cropId, sample.diseaseId)?.label ?? sample.diseaseId,
        newCount: prevCount + 1,
        confidence: sample.confidence,
      });
      setUrlInput('');
    } catch (err) {
      setClassifyError(err instanceof Error ? err.message : 'URL classification failed');
    } finally {
      setIsClassifying(false);
    }
  };

  const filteredEntries = useMemo(() => {
    const q = ledgerSearch.trim().toLowerCase();
    return liveCounts.allEntries.filter((entry) => {
      if (showNonZeroOnly && entry.count === 0) return false;
      if (!q) return true;
      return (
        entry.diseaseId.toLowerCase().includes(q) ||
        entry.diseaseLabel.toLowerCase().includes(q) ||
        entry.cropId.toLowerCase().includes(q) ||
        entry.cropLabel.toLowerCase().includes(q)
      );
    });
  }, [ledgerSearch, liveCounts.allEntries, showNonZeroOnly]);

  const topActiveHudClasses = useMemo(() => {
    const nonZero = liveCounts.allEntries.filter((e) => e.count > 0);
    if (nonZero.length > 0) {
      return [...nonZero].sort((a, b) => b.count - a.count).slice(0, 6);
    }
    return liveCounts.allEntries.slice(0, 6);
  }, [liveCounts.allEntries]);

  return (
    <section className="mx-auto max-w-[1400px] px-4 sm:px-6 py-5 space-y-5">
      {/* Scope & Precision Toolbar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border border-slate-200 bg-white rounded-xl p-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex flex-col gap-1 min-w-[260px] flex-1 sm:flex-initial">
            <label htmlFor="scope-select" className="text-xs font-medium text-slate-500">
              Active Dataset Scope
            </label>
            <select
              id="scope-select"
              value={scope}
              onChange={(e) => onScopeChange(e.target.value)}
              className="h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-700"
            >
              <option value="rice_9">Rice — 9 Dataset Classes</option>
              <option value="all_33">All 33 Crops (220 Classes)</option>
              <option value="all_37">All 37 Crops (242 Classes · +Cabbage, Radish, Turnip, Yardlong Bean)</option>
              <optgroup label="Crop Lock — Core 33 Crops">
                {CORE_33_CROPS.map((crop) => (
                  <option key={crop.id} value={`crop:${crop.id}`}>
                    Crop Lock: {crop.id} ({crop.classes.length} classes)
                  </option>
                ))}
              </optgroup>
              <optgroup label="Crop Lock — Extended Crops">
                {CROPS.filter((c) => c.tier === 'extended').map((crop) => (
                  <option key={crop.id} value={`crop:${crop.id}`}>
                    Crop Lock: {crop.id} ({crop.classes.length} classes)
                  </option>
                ))}
              </optgroup>
            </select>
          </div>

          <div className="flex flex-col gap-1 w-full sm:w-auto">
            <span className="text-xs font-medium text-slate-500">Inference Depth</span>
            <div className="grid grid-cols-2 sm:inline-flex items-center gap-1 rounded-lg bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => onModeChange('precision')}
                className={`px-3 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 min-h-[38px] ${
                  mode === 'precision'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                High Thinking
              </button>
              <button
                type="button"
                onClick={() => onModeChange('fast')}
                className={`px-3 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 min-h-[38px] ${
                  mode === 'fast'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Rapid Shutter
              </button>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-5 text-sm">
          <div className="flex items-center gap-4 text-xs text-slate-600">
            <span>
              Scope: <strong className="font-mono text-slate-900">{scopeSummary.cropCount}</strong> crop{scopeSummary.cropCount > 1 ? 's' : ''}
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Classes: <strong className="font-mono text-slate-900">{scopeSummary.classCount}</strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Collected: <strong className="font-mono text-emerald-800" data-testid="total-scoped-count">{liveCounts.totalSamples}</strong>
            </span>
          </div>
          <PWAInstallButton />
        </div>
      </div>

      {/* Main Split Stage: Left Capture/Upload, Right Live Counters & Diagnosis */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left 7 Cols: Live Camera Viewfinder / Batch Upload / Web URL */}
        <div className="lg:col-span-7 border border-slate-200 bg-white rounded-xl overflow-hidden">
          {/* Input Mode Segmented Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-3 sm:px-4 py-3 bg-slate-50/70">
            <div className="grid grid-cols-3 sm:inline-flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg w-full sm:w-auto">
              <button
                type="button"
                onClick={() => setInputTab('camera')}
                className={`inline-flex items-center justify-center gap-1.5 px-2.5 sm:px-3 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 min-h-[38px] ${
                  inputTab === 'camera' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Camera className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="hidden sm:inline">Live Camera</span>
                <span className="sm:hidden">Camera</span>
              </button>
              <button
                type="button"
                onClick={() => setInputTab('upload')}
                className={`inline-flex items-center justify-center gap-1.5 px-2.5 sm:px-3 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 min-h-[38px] ${
                  inputTab === 'upload' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Upload className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="hidden sm:inline">Batch Upload</span>
                <span className="sm:hidden">Upload</span>
              </button>
              <button
                type="button"
                onClick={() => setInputTab('url')}
                className={`inline-flex items-center justify-center gap-1.5 px-2.5 sm:px-3 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 min-h-[38px] ${
                  inputTab === 'url' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Globe className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="hidden sm:inline">Web Image URL</span>
                <span className="sm:hidden">Web URL</span>
              </button>
            </div>

            {/* Native mobile camera shortcut for Pixel 7 Pro */}
            <input
              ref={nativeCameraInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) {
                  processFilesBatch(e.target.files);
                  e.target.value = '';
                }
              }}
            />
            <button
              type="button"
              onClick={() => nativeCameraInputRef.current?.click()}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 min-h-[40px] w-full sm:w-auto"
            >
              <ImagePlus className="h-3.5 w-3.5 text-emerald-700" aria-hidden="true" />
              <span>Phone Native Camera</span>
            </button>
          </div>

          {/* Camera Stage */}
          {inputTab === 'camera' && (
            <div className="p-3 sm:p-4 space-y-4">
              <div className="relative min-h-[340px] sm:aspect-[16/10] w-full overflow-hidden rounded-lg bg-[#0E1712] border border-slate-800 flex flex-col justify-between">
                <video
                  ref={videoRef}
                  playsInline
                  muted
                  className={`absolute inset-0 h-full w-full object-cover ${cameraActive ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}
                />

                {/* Top Real-Time HUD Overlay right inside the camera viewfinder */}
                <div className="relative z-10 pointer-events-none bg-gradient-to-b from-black/80 via-black/45 to-transparent p-3 text-white">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div className="font-medium truncate">
                      {scope === 'rice_9'
                        ? 'Rice · 9 Classes'
                        : scope.startsWith('crop:')
                        ? `${getCropById(scope.slice(5))?.label ?? scope} Lock`
                        : `${scopeSummary.cropCount} Crops · ${scopeSummary.classCount} Classes`}
                    </div>
                    <div className="font-mono text-emerald-300 font-semibold shrink-0">
                      Session: {liveCounts.totalSamples}
                    </div>
                  </div>
                  {/* Live per-class counts visible right on camera screen */}
                  <div className="mt-2 grid grid-cols-2 sm:grid-cols-3 gap-x-3 gap-y-1 text-[11px] font-mono text-slate-200">
                    {topActiveHudClasses.map((entry) => (
                      <div key={entry.key} className="flex items-center justify-between gap-1 truncate">
                        <span className="truncate opacity-90">{entry.diseaseId}</span>
                        <span className="font-semibold text-emerald-300">{entry.count}</span>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Live classification feedback banner after shutter press */}
                {lastCaptureToast && (
                  <div
                    role="status"
                    className="relative z-10 pointer-events-none mx-3 rounded-lg bg-emerald-950/90 border border-emerald-500/40 px-3.5 py-2.5 text-white shadow-md"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <Check className="h-4 w-4 text-emerald-400 shrink-0" aria-hidden="true" />
                        <span className="text-xs font-semibold truncate">
                          {lastCaptureToast.cropLabel} · {lastCaptureToast.diseaseLabel}
                        </span>
                      </div>
                      <span className="font-mono text-xs text-emerald-300 shrink-0">
                        +1 (Total: {lastCaptureToast.newCount}) · {lastCaptureToast.confidence}%
                      </span>
                    </div>
                  </div>
                )}

                {/* Camera Not Started / Fallback Prompt */}
                {!cameraActive && (
                  <div className="relative z-10 flex flex-col items-center justify-center px-5 py-6 text-center text-white my-auto">
                    <Camera className="h-9 w-9 text-emerald-400 mb-2.5" aria-hidden="true" />
                    <h2 className="text-base font-semibold text-balance">
                      Field Camera Viewfinder
                    </h2>
                    <p className="mt-1.5 max-w-md text-xs text-slate-300 leading-relaxed">
                      Start your Pixel 7 Pro or device camera to classify leaves on capture and see real-time counts per disease class right inside the viewfinder.
                    </p>
                    {cameraError && (
                      <p className="mt-3 max-w-md text-xs text-amber-300 bg-amber-950/70 border border-amber-700/50 rounded-md px-3 py-2">
                        {cameraError}
                      </p>
                    )}
                    <div className="mt-4 flex flex-wrap items-center justify-center gap-3">
                      <button
                        type="button"
                        onClick={startCamera}
                        className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-emerald-700 transition-colors min-h-[44px]"
                      >
                        <Camera className="h-4 w-4" aria-hidden="true" />
                        <span>Enable Live Camera</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setInputTab('upload')}
                        className="inline-flex items-center gap-2 rounded-lg border border-slate-600 bg-slate-800/90 px-4 py-2.5 text-xs font-medium text-slate-100 hover:bg-slate-700 transition-colors min-h-[44px]"
                      >
                        <Upload className="h-4 w-4" aria-hidden="true" />
                        <span>Upload Photos Instead</span>
                      </button>
                    </div>
                  </div>
                )}

                {/* Bottom Camera Controls when active */}
                {cameraActive && (
                  <div className="relative z-10 flex items-center justify-between gap-3 bg-gradient-to-t from-black/85 via-black/50 to-transparent p-3">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setFacingMode((m) => (m === 'environment' ? 'user' : 'environment'))}
                        aria-label="Switch camera lens"
                        className="inline-flex items-center justify-center rounded-lg bg-black/60 border border-white/20 text-white h-11 w-11 hover:bg-black/80"
                      >
                        <FlipHorizontal2 className="h-5 w-5" aria-hidden="true" />
                      </button>
                      {torchSupported && (
                        <button
                          type="button"
                          onClick={toggleTorch}
                          aria-label={torchOn ? 'Turn off flashlight' : 'Turn on flashlight'}
                          className={`inline-flex items-center justify-center rounded-lg border h-11 w-11 ${
                            torchOn
                              ? 'bg-amber-500 border-amber-400 text-slate-950'
                              : 'bg-black/60 border-white/20 text-white'
                          }`}
                        >
                          <Zap className="h-5 w-5" aria-hidden="true" />
                        </button>
                      )}
                    </div>

                    <button
                      type="button"
                      disabled={isClassifying}
                      onClick={handleCameraShutter}
                      className="inline-flex items-center gap-2 rounded-full bg-white px-6 py-3 text-sm font-bold text-slate-950 shadow-md hover:bg-emerald-50 active:scale-95 transition-transform disabled:opacity-60 min-h-[48px]"
                    >
                      {isClassifying ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin text-emerald-700" aria-hidden="true" />
                          <span>Classifying…</span>
                        </>
                      ) : (
                        <>
                          <Camera className="h-4 w-4 text-emerald-700" aria-hidden="true" />
                          <span>Capture &amp; Count</span>
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={stopCamera}
                      className="rounded-lg bg-black/60 border border-white/20 px-3 py-2 text-xs font-medium text-white hover:bg-black/80 min-h-[44px]"
                    >
                      Stop
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Batch Upload Stage */}
          {inputTab === 'upload' && (
            <div className="p-4 space-y-4">
              <input
                ref={batchInputRef}
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                onChange={(e) => {
                  if (e.target.files?.length) {
                    processFilesBatch(e.target.files);
                    e.target.value = '';
                  }
                }}
              />
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDragging(false);
                  if (e.dataTransfer.files?.length) {
                    processFilesBatch(e.dataTransfer.files);
                  }
                }}
                className={`rounded-xl border-2 border-dashed p-8 text-center transition-colors ${
                  isDragging ? 'border-emerald-600 bg-emerald-50/70' : 'border-slate-300 bg-slate-50/50'
                }`}
              >
                <Upload className="mx-auto h-9 w-9 text-emerald-700" aria-hidden="true" />
                <h2 className="mt-3 text-base font-semibold text-slate-900">
                  Upload Single or Batch Leaf Photos
                </h2>
                <p className="mt-1 text-xs text-slate-600 max-w-md mx-auto leading-relaxed">
                  Select multiple photos from your Pixel 7 Pro gallery or desktop folder. Each photo is identified by species and disease class, counted live, and sorted into its class folder.
                </p>
                <div className="mt-4 flex flex-wrap items-center justify-center gap-3">
                  <button
                    type="button"
                    disabled={isClassifying}
                    onClick={() => batchInputRef.current?.click()}
                    className="inline-flex items-center gap-2 rounded-lg bg-emerald-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800 transition-colors disabled:opacity-60 min-h-[44px]"
                  >
                    <ImagePlus className="h-4 w-4" aria-hidden="true" />
                    <span>{isClassifying ? 'Processing Batch…' : 'Select Leaf Images'}</span>
                  </button>
                </div>
              </div>

              {uploadQueue.length > 0 && (
                <div className="space-y-2">
                  <div className="border border-slate-200 rounded-lg divide-y divide-slate-100 max-h-60 overflow-y-auto">
                    {uploadQueue.map((item) => (
                      <div key={item.id} className="flex flex-col sm:flex-row sm:items-center justify-between gap-1 sm:gap-3 px-3 py-2 text-xs">
                        <span className="truncate font-mono text-slate-700 min-w-0">{item.filename}</span>
                        <span
                          className={`font-medium break-words ${
                            item.status === 'done'
                              ? 'text-emerald-700 shrink-0'
                              : item.status === 'error'
                              ? 'text-rose-700 min-w-0'
                              : item.status === 'processing'
                              ? 'text-amber-700 shrink-0'
                              : 'text-slate-500 shrink-0'
                          }`}
                        >
                          {item.status === 'done'
                            ? 'Sorted'
                            : item.status === 'processing'
                            ? 'Analyzing…'
                            : item.status === 'error'
                            ? `Error: ${item.error}`
                            : 'Queued'}
                        </span>
                      </div>
                    ))}
                  </div>
                  {uploadQueue.some((q) => q.status === 'error' && q.file) && !isClassifying && (
                    <button
                      type="button"
                      onClick={handleRetryFailed}
                      className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 min-h-[38px]"
                    >
                      Retry Failed Images
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Public Web Image URL Tester */}
          {inputTab === 'url' && (
            <div className="p-4 space-y-4">
              <form onSubmit={handleUrlClassify} className="space-y-3">
                <label htmlFor="leaf-url-input" className="block text-xs font-medium text-slate-700">
                  Test Any Public Leaf Image URL (Web Verification)
                </label>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    id="leaf-url-input"
                    type="url"
                    required
                    value={urlInput}
                    onChange={(e) => setUrlInput(e.target.value)}
                    placeholder="https://example.org/rice_blast_leaf.jpg"
                    className="flex-1 h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-700"
                  />
                  <button
                    type="submit"
                    disabled={isClassifying}
                    className="inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800 transition-colors disabled:opacity-60 min-h-[44px] whitespace-nowrap shrink-0"
                  >
                    {isClassifying ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                        <span>Testing…</span>
                      </>
                    ) : (
                      <>
                        <Sparkles className="h-4 w-4" aria-hidden="true" />
                        <span>Fetch &amp; Classify</span>
                      </>
                    )}
                  </button>
                </div>
                <p className="text-xs text-slate-500">
                  Fetches the image server-side, runs two-stage species &amp; disease recognition, increments the class counter, and stores the sample.
                </p>
              </form>
            </div>
          )}

          {classifyError && (
            <div role="alert" className="mx-4 mb-4 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800 break-words">
              {classifyError}
            </div>
          )}

          {/* Latest Capture Botanical Diagnosis Strip */}
          {latestSample && (
            <div className="border-t border-slate-200 p-4 bg-slate-50/60 space-y-3">
              <div className="flex flex-col sm:flex-row gap-4 items-start">
                <img
                  src={latestSample.dataUrl}
                  alt={`${latestSample.cropId} ${latestSample.diseaseId}`}
                  referrerPolicy="no-referrer"
                  className="h-24 w-28 rounded-lg object-cover border border-slate-200 shrink-0 bg-slate-100"
                />
                <div className="flex-1 min-w-0 space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-sm font-bold text-slate-900">
                      {getCropById(latestSample.cropId)?.label ?? latestSample.cropId} —{' '}
                      {getDiseaseById(latestSample.cropId, latestSample.diseaseId)?.label ?? latestSample.diseaseId}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 font-mono text-xs shrink-0">
                      {typeof latestSample.speciesConfidence === 'number' && (
                        <span className="text-slate-600">
                          Species {latestSample.speciesConfidence}% · Disease {latestSample.diseaseConfidence ?? latestSample.confidence}%
                        </span>
                      )}
                      <span
                        className={`font-semibold ${
                          latestSample.needsReview && !latestSample.verifiedByUser
                            ? 'text-amber-700'
                            : 'text-emerald-800'
                        }`}
                      >
                        {latestSample.needsReview && !latestSample.verifiedByUser
                          ? `Needs Review (${latestSample.confidence}%)`
                          : `${latestSample.confidence}% overall`}
                      </span>
                    </div>
                  </div>
                  <p className="text-xs text-slate-600">
                    <strong className="text-slate-800">Morphology:</strong> {latestSample.morphologicalFeatures}
                  </p>
                  <p className="text-xs text-slate-600">
                    <strong className="text-slate-800">Pathology:</strong> {latestSample.pathologyMarkers}
                  </p>
                  {latestSample.lookAlikeNotes && (
                    <p className="text-xs text-slate-600">
                      <strong className="text-slate-800">Look-Alike Check:</strong> {latestSample.lookAlikeNotes}
                    </p>
                  )}
                </div>
              </div>

              {latestSample.topCandidates.length > 1 && (
                <div className="pt-2 border-t border-slate-200/80">
                  <div className="text-[11px] font-medium text-slate-500 mb-1.5">
                    Differential Candidates (click to reassign folder if needed)
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {latestSample.topCandidates.map((cand, idx) => {
                      const isCurrent =
                        cand.cropId === latestSample.cropId && cand.diseaseId === latestSample.diseaseId;
                      return (
                        <button
                          key={`${cand.cropId}_${cand.diseaseId}_${idx}`}
                          type="button"
                          onClick={() => onReassignSample(latestSample.id, cand.cropId, cand.diseaseId)}
                          className={`rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                            isCurrent
                              ? 'border-emerald-700 bg-emerald-50 text-emerald-900'
                              : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          <span className="font-mono">{cand.cropId}/{cand.diseaseId}</span>
                          <span className="mx-1 text-slate-400">·</span>
                          <span className="font-mono">{Math.round(cand.confidence)}%</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Right 5 Cols: Real-Time Class Counter Ledger */}
        <div className="lg:col-span-5 border border-slate-200 bg-white rounded-xl overflow-hidden flex flex-col">
          <div className="border-b border-slate-200 px-4 py-3.5 flex items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-slate-900">Real-Time Class Counts</h2>
              <p className="text-xs text-slate-500">
                {liveCounts.activeClassCount} of {liveCounts.allEntries.length} classes populated
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowNonZeroOnly((v) => !v)}
              className={`rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                showNonZeroOnly
                  ? 'border-emerald-700 bg-emerald-50 text-emerald-900'
                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              {showNonZeroOnly ? 'Populated Only' : 'Show All Classes'}
            </button>
          </div>

          <div className="px-4 py-2.5 border-b border-slate-100 bg-slate-50/60">
            <div className="relative">
              <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
              <input
                type="search"
                value={ledgerSearch}
                onChange={(e) => setLedgerSearch(e.target.value)}
                placeholder="Filter crop or disease folder…"
                aria-label="Filter class counter list"
                className="w-full h-10 rounded-lg border border-slate-300 bg-white pl-9 pr-3 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-700"
              />
            </div>
          </div>

          <div className="divide-y divide-slate-100 max-h-[540px] overflow-y-auto" data-testid="live-counter-list">
            {filteredEntries.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                No matching classes found. Capture or upload a leaf photo, or clear your filter.
              </div>
            ) : (
              filteredEntries.map((entry: ClassCountEntry) => {
                const isFlashing = lastFlashKey === entry.key;
                return (
                  <div
                    key={entry.key}
                    className={`flex items-center justify-between gap-3 px-4 py-2.5 transition-colors ${
                      isFlashing ? 'bg-emerald-50' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-semibold text-slate-900 truncate">
                          {entry.diseaseLabel}
                        </span>
                        <span className="text-[11px] text-slate-400">·</span>
                        <span className="text-[11px] text-slate-500 truncate">
                          {entry.cropLabel}
                        </span>
                      </div>
                      <div className="font-mono text-[11px] text-slate-500 truncate">
                        {entry.cropId}/{entry.diseaseId}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <span
                        data-testid={`count-${entry.cropId}-${entry.diseaseId}`}
                        className={`font-mono text-sm font-bold min-w-[2.25rem] text-right ${
                          entry.count > 0 ? 'text-emerald-800' : 'text-slate-400'
                        }`}
                      >
                        {entry.count}
                      </span>
                      <button
                        type="button"
                        onClick={() => onOpenFolder(entry.cropId, entry.diseaseId)}
                        aria-label={`Open ${entry.cropLabel} ${entry.diseaseLabel} folder`}
                        className="inline-flex items-center justify-center rounded-md border border-slate-200 bg-white p-1.5 text-slate-600 hover:text-slate-900 hover:border-slate-300 transition-colors min-h-[34px] min-w-[34px]"
                      >
                        <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>
    </section>
  );
};
