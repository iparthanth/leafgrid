import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  Check,
  Crop,
  FlipHorizontal2,
  FolderOpen,
  Globe,
  ImagePlus,
  Loader2,
  Lock,
  Pause,
  Play,
  RefreshCw,
  ScanSearch,
  Search,
  ShieldAlert,
  Sparkles,
  Trash2,
  Unlock,
  Upload,
  X,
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
  computeClassBalanceSummary,
  computeLiveClassCounts,
  findDuplicateHash,
  JOURNAL_DEFECT_LABELS,
  makeClassKey,
  normalizeQualityIssueCode,
  QUALITY_ISSUE_LABELS,
  QualityIssueCode,
  RetakePhotoItem,
} from '../utils/datasetLogic';
import {
  captureVideoFrame,
  cropDataUrlToSubjectBox,
  PreparedImageResult,
  prepareImageFile,
} from '../utils/imagePrep';
import { PWAInstallButton } from './PWAInstallButton';

interface CaptureWorkspaceProps {
  scope: string;
  onScopeChange: (scope: string) => void;
  mode: 'precision' | 'fast';
  onModeChange: (mode: 'precision' | 'fast') => void;
  targetPerClass: number;
  onTargetPerClassChange: (target: number) => void;
  lockedPlantCrop: string | null;
  onLockPlantCrop: (cropId: string | null) => void;
  samples: CapturedLeafSample[];
  retakeItems: RetakePhotoItem[];
  onAddSample: (sample: CapturedLeafSample) => void;
  onUpdateSample: (sampleId: string, patch: Partial<CapturedLeafSample>) => void;
  onAddRetakeItem: (item: RetakePhotoItem) => void;
  onRemoveRetakeItem: (id: string) => void;
  onClearRetakes: () => void;
  onReassignSample: (sampleId: string, cropId: string, diseaseId: string) => void;
  onOpenFolder: (cropId: string, diseaseId: string) => void;
}

interface QueueItem {
  id: string;
  filename: string;
  status: 'queued' | 'processing' | 'done' | 'retake' | 'duplicate' | 'error';
  error?: string;
  issueCode?: QualityIssueCode;
  file?: File;
}

type QueueFilter = 'all' | 'retake' | 'duplicate' | 'error' | 'done';
type LedgerBalanceFilter = 'all' | 'needed' | 'complete';

export const CaptureWorkspace: React.FC<CaptureWorkspaceProps> = ({
  scope,
  onScopeChange,
  mode,
  onModeChange,
  targetPerClass,
  onTargetPerClassChange,
  lockedPlantCrop,
  onLockPlantCrop,
  samples,
  retakeItems,
  onAddSample,
  onUpdateSample,
  onAddRetakeItem,
  onRemoveRetakeItem,
  onClearRetakes,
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

  const [isScanningPlant, setIsScanningPlant] = useState(false);
  const [autoScoutPlant, setAutoScoutPlant] = useState(false);
  const [plantScanHint, setPlantScanHint] = useState<string | null>(null);
  const [isCroppingLatest, setIsCroppingLatest] = useState(false);

  const [uploadQueue, setUploadQueue] = useState<QueueItem[]>([]);
  const [queueFilter, setQueueFilter] = useState<QueueFilter>('all');
  const [queueDisplayLimit, setQueueDisplayLimit] = useState(40);
  const [retakeDisplayLimit, setRetakeDisplayLimit] = useState(12);
  const [batchStartedAt, setBatchStartedAt] = useState<number | null>(null);
  const [isBatchPaused, setIsBatchPaused] = useState(false);
  const [replacingRetakeId, setReplacingRetakeId] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [urlInput, setUrlInput] = useState('');
  const [ledgerSearch, setLedgerSearch] = useState('');
  const [ledgerFilter, setLedgerFilter] = useState<LedgerBalanceFilter>('all');

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const batchInputRef = useRef<HTMLInputElement | null>(null);
  const nativeCameraInputRef = useRef<HTMLInputElement | null>(null);
  const plantUploadInputRef = useRef<HTMLInputElement | null>(null);
  const replaceRetakeInputRef = useRef<HTMLInputElement | null>(null);
  const pendingReplaceIdRef = useRef<string | null>(null);
  const autoScoutBusyRef = useRef(false);
  const batchControlRef = useRef<{ paused: boolean; cancelled: boolean }>({
    paused: false,
    cancelled: false,
  });

  const scopeSummary = useMemo(() => formatTaxonomySummary(scope), [scope]);
  const liveCounts = useMemo(() => computeLiveClassCounts(samples, scope), [samples, scope]);
  const latestSample = samples[0] ?? null;
  const lockedCropMeta = useMemo(
    () => (lockedPlantCrop ? getCropById(lockedPlantCrop) ?? null : null),
    [lockedPlantCrop]
  );
  const existingHashes = useMemo(
    () => samples.map((s) => s.perceptualHash).filter((h): h is string => Boolean(h)),
    [samples]
  );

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

  const identifyPlantCropFromPrep = useCallback(
    async (prep: PreparedImageResult, silentOnMiss = false): Promise<boolean> => {
      try {
        const res = await fetch('/api/identify-crop-plant', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ imageDataUrl: prep.dataUrl, scope }),
        });
        const payload = await res.json();
        if (!res.ok) {
          throw new Error(payload.error || 'Whole-plant identification failed');
        }
        if (payload.canIdentify && payload.cropId) {
          onLockPlantCrop(String(payload.cropId));
          setPlantScanHint(
            `Plant Locked: ${payload.cropLabel} (${payload.confidence}%) — ${payload.plantTraits}`
          );
          setAutoScoutPlant(false);
          return true;
        }
        if (!silentOnMiss) {
          setPlantScanHint(
            payload.rejectionReason || 'Plant crop still unclear — frame stems, canopy, or flowers cleanly.'
          );
        }
        return false;
      } catch (err) {
        if (!silentOnMiss) {
          setClassifyError(err instanceof Error ? err.message : 'Plant scan failed');
        }
        return false;
      }
    },
    [onLockPlantCrop, scope]
  );

  useEffect(() => {
    if (!cameraActive || !autoScoutPlant || lockedPlantCrop) return;
    const timer = setInterval(async () => {
      if (autoScoutBusyRef.current || !videoRef.current) return;
      const frame = captureVideoFrame(videoRef.current, 768, 0.78);
      if (!frame) return;
      autoScoutBusyRef.current = true;
      try {
        await identifyPlantCropFromPrep(frame, true);
      } finally {
        autoScoutBusyRef.current = false;
      }
    }, 1450);
    return () => clearInterval(timer);
  }, [autoScoutPlant, cameraActive, identifyPlantCropFromPrep, lockedPlantCrop]);

  const handleScanWholePlantButton = async () => {
    if (!videoRef.current || isScanningPlant || isClassifying) return;
    const prep = captureVideoFrame(videoRef.current, 896, 0.84);
    if (!prep) {
      setClassifyError('Camera frame not ready yet.');
      return;
    }
    setIsScanningPlant(true);
    setClassifyError(null);
    try {
      await identifyPlantCropFromPrep(prep, false);
    } finally {
      setIsScanningPlant(false);
    }
  };

  const handlePlantOverviewFile = async (file: File) => {
    setIsScanningPlant(true);
    setClassifyError(null);
    try {
      const prep = await prepareImageFile(file, 896, 0.84);
      await identifyPlantCropFromPrep(prep, false);
    } catch (err) {
      setClassifyError(err instanceof Error ? err.message : 'Failed to scan whole-plant photo');
    } finally {
      setIsScanningPlant(false);
    }
  };

  const recordPayloadOutcome = useCallback(
    (
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      payload: any,
      prep: PreparedImageResult,
      filename: string,
      source: 'camera' | 'upload',
      showToast: boolean
    ):
      | { outcome: 'sorted'; sample: CapturedLeafSample }
      | { outcome: 'retake'; retakeItem: RetakePhotoItem } => {
      if (payload.isPlantLeaf === false || payload.canIdentify === false) {
        const issueCode = normalizeQualityIssueCode(
          payload.qualityIssueCode || (payload.isPlantLeaf === false ? 'not_a_leaf' : 'ambiguous_symptoms')
        );
        const retakeItem: RetakePhotoItem = {
          id: `retake_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          filename,
          dataUrl: prep.dataUrl,
          capturedAt: Date.now(),
          source,
          issueCode,
          reason:
            String(payload.rejectionReason || '').trim() ||
            'Photo quality or visibility prevented safe identification.',
          retakeTip:
            String(payload.retakeTip || payload.careAction || '').trim() ||
            'Retake clearly in even daylight with the primary leaf centered and in sharp focus.',
        };
        onAddRetakeItem(retakeItem);
        return { outcome: 'retake', retakeItem };
      }

      const id = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const sample: CapturedLeafSample = {
        id,
        filename: `${payload.cropId}_${payload.diseaseId}_${id.slice(-6)}.jpg`,
        dataUrl: prep.dataUrl,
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
        perceptualHash: prep.perceptualHash,
        originalWidth: prep.originalWidth,
        originalHeight: prep.originalHeight,
        subjectBox: payload.subjectBox,
        backgroundIgnored: payload.backgroundIgnored,
        journalAudit: payload.journalAudit,
      };

      onAddSample(sample);

      if (showToast) {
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
      }

      return { outcome: 'sorted', sample };
    },
    [liveCounts.byClassKey, onAddRetakeItem, onAddSample]
  );

  const classifyAndRecord = useCallback(
    async (
      prep: PreparedImageResult,
      filename: string,
      source: 'camera' | 'upload'
    ): Promise<
      | { outcome: 'sorted'; sample: CapturedLeafSample }
      | { outcome: 'retake'; retakeItem: RetakePhotoItem }
    > => {
      const res = await fetch('/api/classify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageDataUrl: prep.dataUrl,
          scope,
          mode,
          originalWidth: prep.originalWidth,
          originalHeight: prep.originalHeight,
          filename,
        }),
      });
      const payload = await res.json();
      if (!res.ok) {
        throw new Error(payload.error || `Classification failed (HTTP ${res.status})`);
      }
      return recordPayloadOutcome(payload, prep, filename, source, true);
    },
    [mode, recordPayloadOutcome, scope]
  );

  const handleCameraShutter = async () => {
    if (!videoRef.current || isClassifying) return;
    const prep = captureVideoFrame(videoRef.current);
    if (!prep) {
      setClassifyError('Camera frame not ready yet. Wait a moment and try again.');
      return;
    }
    if (findDuplicateHash(prep.perceptualHash, existingHashes, 4)) {
      setClassifyError('Duplicate leaf skipped — identical frame already saved in this session.');
      return;
    }
    setIsClassifying(true);
    setClassifyError(null);
    try {
      const result = await classifyAndRecord(prep, `capture_${Date.now()}.jpg`, 'camera');
      if (result.outcome === 'retake') {
        setClassifyError(
          `Retake Needed (${QUALITY_ISSUE_LABELS[result.retakeItem.issueCode]}): ${result.retakeItem.reason}`
        );
      }
    } catch (err) {
      setClassifyError(err instanceof Error ? err.message : 'Capture classification failed');
    } finally {
      setIsClassifying(false);
    }
  };

  const handleCropFrontLeafLatest = async () => {
    if (!latestSample?.subjectBox || isCroppingLatest) return;
    setIsCroppingLatest(true);
    try {
      const cropped = await cropDataUrlToSubjectBox(latestSample.dataUrl, latestSample.subjectBox);
      onUpdateSample(latestSample.id, {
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
    } catch (err) {
      setClassifyError(err instanceof Error ? err.message : 'Failed to crop foreground leaf');
    } finally {
      setIsCroppingLatest(false);
    }
  };

  const processFilesBatch = async (files: FileList | File[]) => {
    const fileList = Array.from(files).filter(
      (f) => f.type.startsWith('image/') || /\.(jpg|jpeg|png|webp|heic|heif)$/i.test(f.name)
    );
    if (fileList.length === 0) return;

    setClassifyError(null);
    setQueueFilter('all');
    setQueueDisplayLimit(40);
    setBatchStartedAt(Date.now());
    setIsBatchPaused(false);
    batchControlRef.current = { paused: false, cancelled: false };

    const items: QueueItem[] = fileList.map((f, idx) => ({
      id: `${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
      filename: f.name,
      status: 'queued',
      file: f,
    }));
    setUploadQueue(items);
    setIsClassifying(true);

    // Perceptual hash set seeded with already-saved samples so re-uploaded identical photos are skipped automatically
    const seenHashes = new Set<string>(existingHashes);
    let cooldownUntil = 0;

    if (items.length <= 2) {
      for (const item of items) {
        if (batchControlRef.current.cancelled) break;
        while (batchControlRef.current.paused && !batchControlRef.current.cancelled) {
          await new Promise((r) => setTimeout(r, 250));
        }
        if (batchControlRef.current.cancelled) break;
        const file = item.file;
        if (!file) continue;

        setUploadQueue((prev) =>
          prev.map((q) => (q.id === item.id ? { ...q, status: 'processing', error: undefined } : q))
        );

        try {
          const prep = await prepareImageFile(file);
          if (findDuplicateHash(prep.perceptualHash, seenHashes, 4)) {
            setUploadQueue((prev) =>
              prev.map((q) =>
                q.id === item.id
                  ? {
                      ...q,
                      status: 'duplicate',
                      error: 'Duplicate or near-identical leaf already counted',
                      file: undefined,
                    }
                  : q
              )
            );
            continue;
          }
          if (prep.perceptualHash) seenHashes.add(prep.perceptualHash);

          const result = await classifyAndRecord(prep, file.name, 'upload');
          if (result.outcome === 'retake') {
            setUploadQueue((prev) =>
              prev.map((q) =>
                q.id === item.id
                  ? {
                      ...q,
                      status: 'retake',
                      issueCode: result.retakeItem.issueCode,
                      error: result.retakeItem.reason,
                      file: undefined,
                    }
                  : q
              )
            );
          } else {
            setUploadQueue((prev) =>
              prev.map((q) => (q.id === item.id ? { ...q, status: 'done', file: undefined } : q))
            );
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Failed';
          setUploadQueue((prev) =>
            prev.map((q) => (q.id === item.id ? { ...q, status: 'error', error: msg } : q))
          );
        }
      }
    } else {
      // Chunk into 6 items per request sequentially; server isolates each image in staggered parallel workers
      const chunkSize = mode === 'precision' ? 5 : 6;
      const chunks: QueueItem[][] = [];
      for (let i = 0; i < items.length; i += chunkSize) {
        chunks.push(items.slice(i, i + chunkSize));
      }

      const retryCounts = new Map<string, number>();
      let cIdx = 0;

      while (cIdx < chunks.length && !batchControlRef.current.cancelled) {
        while (batchControlRef.current.paused && !batchControlRef.current.cancelled) {
          await new Promise((r) => setTimeout(r, 250));
        }
        if (batchControlRef.current.cancelled) break;

        const now = Date.now();
        if (cooldownUntil > now) {
          await new Promise((r) => setTimeout(r, cooldownUntil - now));
        }

        const chunk = chunks[cIdx++];
        const chunkIds = new Set(chunk.map((c) => c.id));

        setUploadQueue((prev) =>
          prev.map((q) => (chunkIds.has(q.id) ? { ...q, status: 'processing', error: undefined } : q))
        );

        const prepared: Array<{ id: string; filename: string; prep: PreparedImageResult; item: QueueItem }> = [];
        const prepFailures = new Map<string, string>();
        const dupIds = new Set<string>();

        for (const item of chunk) {
          if (!item.file) continue;
          try {
            const prep = await prepareImageFile(item.file);
            if (findDuplicateHash(prep.perceptualHash, seenHashes, 4)) {
              dupIds.add(item.id);
            } else {
              if (prep.perceptualHash) seenHashes.add(prep.perceptualHash);
              prepared.push({ id: item.id, filename: item.filename, prep, item });
            }
          } catch (err) {
            prepFailures.set(item.id, err instanceof Error ? err.message : 'Failed to read image');
          }
        }

        if (dupIds.size > 0 || prepFailures.size > 0) {
          setUploadQueue((prev) =>
            prev.map((q) => {
              if (dupIds.has(q.id)) {
                return {
                  ...q,
                  status: 'duplicate',
                  error: 'Duplicate or near-identical leaf already counted',
                  file: undefined,
                };
              }
              if (prepFailures.has(q.id)) {
                return { ...q, status: 'error', error: prepFailures.get(q.id) };
              }
              return q;
            })
          );
        }

        if (prepared.length === 0) continue;

        try {
          const res = await fetch('/api/classify-batch', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              items: prepared.map((p) => ({
                id: p.id,
                imageDataUrl: p.prep.dataUrl,
                originalWidth: p.prep.originalWidth,
                originalHeight: p.prep.originalHeight,
                filename: p.filename,
              })),
              scope,
              mode,
            }),
          });
          const payload = await res.json();
          if (!res.ok) {
            throw new Error(payload.error || `Batch chunk failed (HTTP ${res.status})`);
          }

          const byId = new Map<string, { prep: PreparedImageResult; filename: string; item: QueueItem }>();
          for (const p of prepared) {
            byId.set(p.id, { prep: p.prep, filename: p.filename, item: p.item });
          }

          const updates = new Map<string, Partial<QueueItem>>();
          const transientRequeue: QueueItem[] = [];
          const resultsArr = Array.isArray(payload.results) ? payload.results : [];
          for (const row of resultsArr) {
            const meta = byId.get(String(row.id));
            if (!meta) continue;
            if (row.error || !row.result) {
              const errMsg = String(row.error || 'Omitted in batch response');
              const tries = retryCounts.get(meta.item.id) ?? 0;
              if (/503|429|demand|quota|rate limit/i.test(errMsg) && tries < 2) {
                retryCounts.set(meta.item.id, tries + 1);
                transientRequeue.push(meta.item);
                updates.set(String(row.id), {
                  status: 'queued',
                  error: 'Rate-limit pause — auto-retrying cleanly',
                });
              } else {
                updates.set(String(row.id), {
                  status: 'error',
                  error: errMsg,
                });
              }
              continue;
            }
            const outcome = recordPayloadOutcome(
              row.result,
              meta.prep,
              meta.filename,
              'upload',
              resultsArr.indexOf(row) === resultsArr.length - 1
            );
            if (outcome.outcome === 'retake') {
              updates.set(String(row.id), {
                status: 'retake',
                issueCode: outcome.retakeItem.issueCode,
                error: outcome.retakeItem.reason,
                file: undefined,
              });
            } else {
              updates.set(String(row.id), { status: 'done', file: undefined });
            }
          }

          if (transientRequeue.length > 0) {
            cooldownUntil = Date.now() + 5500;
            for (let i = 0; i < transientRequeue.length; i += chunkSize) {
              chunks.push(transientRequeue.slice(i, i + chunkSize));
            }
          }

          setUploadQueue((prev) =>
            prev.map((q) => {
              const u = updates.get(q.id);
              return u ? { ...q, ...u } : q;
            })
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Batch request failed';
          const retryable = /503|429|demand|quota|rate limit/i.test(msg);
          if (retryable) {
            cooldownUntil = Date.now() + 5500;
            const retryChunk: QueueItem[] = [];
            for (const p of prepared) {
              const tries = retryCounts.get(p.id) ?? 0;
              if (tries < 2) {
                retryCounts.set(p.id, tries + 1);
                retryChunk.push(p.item);
              }
            }
            if (retryChunk.length > 0) {
              chunks.push(retryChunk);
            }
          }
          const prepIds = new Set(prepared.map((p) => p.id));
          setUploadQueue((prev) =>
            prev.map((q) =>
              prepIds.has(q.id)
                ? {
                    ...q,
                    status: retryable && (retryCounts.get(q.id) ?? 0) <= 2 ? 'queued' : 'error',
                    error: retryable ? 'Rate-limit pause — auto-retrying cleanly' : msg,
                  }
                : q
            )
          );
        }

        await new Promise((r) => setTimeout(r, 120));
      }
    }

    if (batchControlRef.current.cancelled) {
      setUploadQueue((prev) =>
        prev.map((q) =>
          q.status === 'queued' || q.status === 'processing'
            ? { ...q, status: 'error', error: 'Cancelled by user' }
            : q
        )
      );
    }

    setIsBatchPaused(false);
    setIsClassifying(false);
  };

  const handleTogglePauseBatch = () => {
    const next = !isBatchPaused;
    batchControlRef.current.paused = next;
    setIsBatchPaused(next);
  };

  const handleCancelBatch = () => {
    batchControlRef.current.cancelled = true;
    batchControlRef.current.paused = false;
    setIsBatchPaused(false);
  };

  const handleRetryFailed = async () => {
    const failedFiles = uploadQueue
      .filter((item) => item.status === 'error' && item.file)
      .map((item) => item.file as File);
    if (failedFiles.length > 0 && !isClassifying) {
      await processFilesBatch(failedFiles);
    }
  };

  const handleReplaceRetakeFile = async (retakeId: string, file: File) => {
    setReplacingRetakeId(retakeId);
    setClassifyError(null);
    try {
      const prep = await prepareImageFile(file);
      const res = await classifyAndRecord(prep, file.name, 'upload');
      if (res.outcome === 'sorted') {
        onRemoveRetakeItem(retakeId);
      } else {
        onRemoveRetakeItem(retakeId);
        setClassifyError(
          `Replacement photo still needs retake (${QUALITY_ISSUE_LABELS[res.retakeItem.issueCode]}): ${res.retakeItem.reason}`
        );
      }
    } catch (err) {
      setClassifyError(err instanceof Error ? err.message : 'Replacement classification failed');
    } finally {
      setReplacingRetakeId(null);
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
      if (payload.isPlantLeaf === false || payload.canIdentify === false) {
        const issueCode = normalizeQualityIssueCode(
          payload.qualityIssueCode || (payload.isPlantLeaf === false ? 'not_a_leaf' : 'ambiguous_symptoms')
        );
        const retakeItem: RetakePhotoItem = {
          id: `retake_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          filename: urlInput.trim().split('/').pop() || 'web_image.jpg',
          dataUrl: payload.previewDataUrl,
          capturedAt: Date.now(),
          source: 'upload',
          issueCode,
          reason: String(payload.rejectionReason || 'Image quality or clarity insufficient.'),
          retakeTip: String(payload.retakeTip || payload.careAction || 'Use a sharper, evenly lit leaf photo.'),
        };
        onAddRetakeItem(retakeItem);
        setClassifyError(`Could not classify safely (${QUALITY_ISSUE_LABELS[issueCode]}): ${retakeItem.reason}`);
        setUrlInput('');
        return;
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
        subjectBox: payload.subjectBox,
        backgroundIgnored: payload.backgroundIgnored,
        journalAudit: payload.journalAudit,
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

  const balanceSummary = useMemo(
    () => computeClassBalanceSummary(liveCounts.byCrop, liveCounts.allEntries, targetPerClass),
    [liveCounts.allEntries, liveCounts.byCrop, targetPerClass]
  );

  const filteredEntries = useMemo(() => {
    const q = ledgerSearch.trim().toLowerCase();
    return liveCounts.allEntries.filter((entry) => {
      if (ledgerFilter === 'needed' && entry.count >= targetPerClass) return false;
      if (ledgerFilter === 'complete' && entry.count < targetPerClass) return false;
      if (!q) return true;
      return (
        entry.diseaseId.toLowerCase().includes(q) ||
        entry.diseaseLabel.toLowerCase().includes(q) ||
        entry.cropId.toLowerCase().includes(q) ||
        entry.cropLabel.toLowerCase().includes(q)
      );
    });
  }, [ledgerFilter, ledgerSearch, liveCounts.allEntries, targetPerClass]);

  const topActiveHudClasses = useMemo(() => {
    const nonZero = liveCounts.allEntries.filter((e) => e.count > 0);
    if (nonZero.length > 0) {
      return [...nonZero].sort((a, b) => b.count - a.count).slice(0, 6);
    }
    return liveCounts.allEntries.slice(0, 6);
  }, [liveCounts.allEntries]);

  const queueStats = useMemo(() => {
    let done = 0;
    let retake = 0;
    let duplicate = 0;
    let error = 0;
    let processing = 0;
    let queued = 0;
    for (const item of uploadQueue) {
      if (item.status === 'done') done++;
      else if (item.status === 'retake') retake++;
      else if (item.status === 'duplicate') duplicate++;
      else if (item.status === 'error') error++;
      else if (item.status === 'processing') processing++;
      else queued++;
    }
    const total = uploadQueue.length;
    const completed = done + retake + duplicate + error;
    const pct = total > 0 ? Math.round((completed / total) * 100) : 0;
    let rateLabel = '';
    if (batchStartedAt && completed >= 2 && isClassifying) {
      const elapsedSec = Math.max(1, (Date.now() - batchStartedAt) / 1000);
      const perSec = completed / elapsedSec;
      const remainingSec = Math.round((total - completed) / Math.max(0.05, perSec));
      const mins = Math.floor(remainingSec / 60);
      const secs = remainingSec % 60;
      rateLabel = `${perSec.toFixed(1)}/s · ~${mins > 0 ? `${mins}m ` : ''}${secs}s left`;
    }
    return { total, completed, done, retake, duplicate, error, processing, queued, pct, rateLabel };
  }, [batchStartedAt, isClassifying, uploadQueue]);

  const filteredQueueItems = useMemo(() => {
    const list =
      queueFilter === 'all'
        ? uploadQueue
        : uploadQueue.filter((item) => item.status === queueFilter);
    return list;
  }, [queueFilter, uploadQueue]);

  return (
    <section className="mx-auto max-w-[1400px] px-4 sm:px-6 py-5 space-y-5">
      {/* Scope, Speed & Field Target Toolbar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border border-slate-200 bg-white rounded-xl p-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex flex-col gap-1 min-w-[240px] flex-1 sm:flex-initial">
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
            <span className="text-xs font-medium text-slate-500">Speed vs Reasoning</span>
            <div className="grid grid-cols-2 sm:inline-flex items-center gap-1 rounded-lg bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => onModeChange('fast')}
                className={`px-3 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 min-h-[38px] ${
                  mode === 'fast'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Fast Field Batch
              </button>
              <button
                type="button"
                onClick={() => onModeChange('precision')}
                className={`px-3 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 min-h-[38px] ${
                  mode === 'precision'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Deep Precision
              </button>
            </div>
          </div>

          <div className="flex flex-col gap-1 w-full sm:w-auto">
            <label htmlFor="target-per-class-select" className="text-xs font-medium text-slate-500">
              Target / Class
            </label>
            <select
              id="target-per-class-select"
              value={targetPerClass}
              onChange={(e) => onTargetPerClassChange(Number(e.target.value))}
              className="h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm font-mono font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-700"
            >
              <option value={25}>25 / class</option>
              <option value={50}>50 / class</option>
              <option value={100}>100 / class</option>
              <option value={200}>200 / class</option>
              <option value={500}>500 / class</option>
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-4 text-sm">
          <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600">
            <span>
              Collected: <strong className="font-mono text-emerald-800" data-testid="total-scoped-count">{liveCounts.totalSamples}</strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Classes Full: <strong className="font-mono text-slate-900" data-testid="classes-full-count">{balanceSummary.completedClasses}/{scopeSummary.classCount}</strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Still Need: <strong className="font-mono text-amber-700">{balanceSummary.totalNeededRemaining}</strong>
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
                <div className="relative z-10 pointer-events-none bg-gradient-to-b from-black/80 via-black/45 to-transparent p-3 text-white space-y-2">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                      {lockedCropMeta ? (
                        <div className="pointer-events-auto inline-flex items-center gap-1.5 rounded-md bg-emerald-950/90 border border-emerald-400/60 px-2.5 py-1 text-[11px] font-semibold text-emerald-100">
                          <Lock className="h-3 w-3 text-emerald-300 shrink-0" aria-hidden="true" />
                          <span className="truncate">Plant Lock: {lockedCropMeta.label} · Saved</span>
                          <button
                            type="button"
                            onClick={() => onLockPlantCrop(null)}
                            aria-label="Unlock saved plant crop"
                            className="ml-1 inline-flex items-center gap-0.5 rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-medium text-white hover:bg-white/20"
                          >
                            <Unlock className="h-2.5 w-2.5" aria-hidden="true" />
                            <span>Unlock</span>
                          </button>
                        </div>
                      ) : (
                        <span className="font-medium truncate">
                          {scope === 'rice_9'
                            ? 'Rice · 9 Classes'
                            : scope.startsWith('crop:')
                            ? `${getCropById(scope.slice(5))?.label ?? scope} Lock`
                            : `${scopeSummary.cropCount} Crops · ${scopeSummary.classCount} Classes`}
                        </span>
                      )}
                    </div>
                    <div className="font-mono text-emerald-300 font-semibold shrink-0">
                      Session: {liveCounts.totalSamples}
                    </div>
                  </div>
                  {/* Live per-class counts & target quotas visible right on camera screen */}
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-3 gap-y-1 text-[11px] font-mono text-slate-200">
                    {topActiveHudClasses.map((entry) => {
                      const isDone = entry.count >= targetPerClass;
                      const hudLabel =
                        scope === 'rice_9' || scope.startsWith('crop:')
                          ? entry.diseaseId
                          : `${entry.cropId}/${entry.diseaseId}`;
                      return (
                        <div key={entry.key} className="flex items-center justify-between gap-1 truncate">
                          <span className="truncate opacity-90">{hudLabel}</span>
                          <span className={`font-semibold shrink-0 ${isDone ? 'text-amber-300' : 'text-emerald-300'}`}>
                            {entry.count}/{targetPerClass}{isDone ? ' ✓' : ''}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Whole-Plant Pre-Scan Hint / Lock Notification */}
                {plantScanHint && (
                  <div className="relative z-10 mx-3 flex items-center justify-between gap-2 rounded-md bg-slate-950/90 border border-emerald-500/40 px-3 py-1.5 text-[11px] text-emerald-100">
                    <span className="truncate">{plantScanHint}</span>
                    <button
                      type="button"
                      onClick={() => setPlantScanHint(null)}
                      aria-label="Dismiss plant lock message"
                      className="text-slate-400 hover:text-white shrink-0"
                    >
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                )}

                {/* Live classification feedback banner after shutter press */}
                {lastCaptureToast && (
                  <div
                    role="status"
                    className={`relative z-10 pointer-events-none mx-3 rounded-lg px-3.5 py-2.5 text-white shadow-md border ${
                      lastCaptureToast.newCount >= targetPerClass
                        ? 'bg-amber-950/90 border-amber-400/50'
                        : 'bg-emerald-950/90 border-emerald-500/40'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <Check className="h-4 w-4 text-emerald-400 shrink-0" aria-hidden="true" />
                        <span className="text-xs font-semibold truncate">
                          {lastCaptureToast.cropLabel} · {lastCaptureToast.diseaseLabel}
                        </span>
                      </div>
                      <span className="font-mono text-xs text-emerald-300 shrink-0">
                        {lastCaptureToast.newCount}/{targetPerClass}
                        {lastCaptureToast.newCount >= targetPerClass ? ' ENOUGH ✓ (Move to next)' : ` · ${lastCaptureToast.confidence}%`}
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
                      Pan over the whole plant to lock crop memory first, then tap Capture on individual leaves to inspect diseases and track class quotas live.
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
                  <div className="relative z-10 flex flex-wrap items-center justify-between gap-2 bg-gradient-to-t from-black/85 via-black/55 to-transparent p-3">
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setFacingMode((m) => (m === 'environment' ? 'user' : 'environment'))}
                        aria-label="Switch camera lens"
                        className="inline-flex items-center justify-center rounded-lg bg-black/60 border border-white/20 text-white h-10 w-10 hover:bg-black/80"
                      >
                        <FlipHorizontal2 className="h-4 w-4" aria-hidden="true" />
                      </button>
                      {torchSupported && (
                        <button
                          type="button"
                          onClick={toggleTorch}
                          aria-label={torchOn ? 'Turn off flashlight' : 'Turn on flashlight'}
                          className={`inline-flex items-center justify-center rounded-lg border h-10 w-10 ${
                            torchOn
                              ? 'bg-amber-500 border-amber-400 text-slate-950'
                              : 'bg-black/60 border-white/20 text-white'
                          }`}
                        >
                          <Zap className="h-4 w-4" aria-hidden="true" />
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={isScanningPlant || isClassifying}
                        onClick={handleScanWholePlantButton}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-black/65 border border-emerald-400/50 px-2.5 h-10 text-xs font-semibold text-emerald-200 hover:bg-black/85 disabled:opacity-60"
                      >
                        {isScanningPlant ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <ScanSearch className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        <span>Scan Plant</span>
                      </button>
                      {!lockedPlantCrop && (
                        <button
                          type="button"
                          onClick={() => setAutoScoutPlant((v) => !v)}
                          className={`inline-flex items-center gap-1 rounded-lg border px-2.5 h-10 text-xs font-semibold transition-colors ${
                            autoScoutPlant
                              ? 'bg-emerald-600 border-emerald-400 text-white'
                              : 'bg-black/60 border-white/20 text-slate-200 hover:bg-black/80'
                          }`}
                        >
                          <span>{autoScoutPlant ? 'Scouting…' : 'Auto Scout'}</span>
                        </button>
                      )}
                    </div>

                    <button
                      type="button"
                      disabled={isClassifying}
                      onClick={handleCameraShutter}
                      className="inline-flex items-center gap-2 rounded-full bg-white px-5 py-2.5 text-sm font-bold text-slate-950 shadow-md hover:bg-emerald-50 active:scale-95 transition-transform disabled:opacity-60 min-h-[46px]"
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
                      className="rounded-lg bg-black/60 border border-white/20 px-3 py-2 text-xs font-medium text-white hover:bg-black/80 min-h-[40px]"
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
              {/* Whole-Plant Crop Lock Strip for Upload Workflow */}
              <input
                ref={plantUploadInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) handlePlantOverviewFile(file);
                  e.target.value = '';
                }}
              />
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs">
                <div className="flex items-center gap-2 min-w-0">
                  <Lock className={`h-3.5 w-3.5 shrink-0 ${lockedCropMeta ? 'text-emerald-700' : 'text-slate-400'}`} aria-hidden="true" />
                  {lockedCropMeta ? (
                    <span className="font-medium text-slate-900 truncate">
                      Plant Lock Saved: <strong>{lockedCropMeta.label}</strong> ({lockedCropMeta.classes.length} classes)
                    </span>
                  ) : (
                    <span className="text-slate-600">
                      Lock crop memory from a whole-plant photo before uploading close-up leaves.
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={isScanningPlant || isClassifying}
                    onClick={() => plantUploadInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-100 disabled:opacity-60 min-h-[34px]"
                  >
                    {isScanningPlant ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-700" aria-hidden="true" />
                    ) : (
                      <ScanSearch className="h-3.5 w-3.5 text-emerald-700" aria-hidden="true" />
                    )}
                    <span>{isScanningPlant ? 'Scanning Plant…' : 'Scan Whole Plant Photo'}</span>
                  </button>
                  {lockedCropMeta && (
                    <button
                      type="button"
                      onClick={() => onLockPlantCrop(null)}
                      className="rounded-md px-2 py-1 text-xs font-medium text-slate-600 hover:text-slate-900"
                    >
                      Unlock
                    </button>
                  )}
                </div>
              </div>

              {plantScanHint && (
                <div className="flex items-center justify-between gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-900">
                  <span>{plantScanHint}</span>
                  <button
                    type="button"
                    onClick={() => setPlantScanHint(null)}
                    aria-label="Dismiss plant scan note"
                    className="text-emerald-700 hover:text-emerald-950"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              )}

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
                  Select up to 1,000+ leaf photos. Duplicate leaves are skipped automatically, blurred or glared shots go to Needs Retake, and watermarked or cluttered photos are flagged for Journal Audit.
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
                <div className="space-y-3 border border-slate-200 rounded-xl p-3 sm:p-4 bg-slate-50/60" data-testid="batch-queue-panel">
                  {/* Live Batch Telemetry & Pause/Cancel Controls */}
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="font-semibold text-slate-900">
                        Batch Progress: <span className="font-mono">{queueStats.completed} / {queueStats.total}</span> ({queueStats.pct}%)
                        {queueStats.rateLabel && (
                          <span className="ml-2 font-mono text-[11px] font-normal text-slate-500">
                            ({queueStats.rateLabel})
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                        <span className="text-emerald-800">Sorted {queueStats.done}</span>
                        <span className="text-amber-700">Retake {queueStats.retake}</span>
                        {queueStats.duplicate > 0 && <span className="text-slate-600">Dupes {queueStats.duplicate}</span>}
                        {queueStats.error > 0 && <span className="text-rose-700">Errors {queueStats.error}</span>}
                      </div>
                    </div>

                    <div className="h-2 w-full rounded-full bg-slate-200 overflow-hidden">
                      <div
                        className="h-full bg-emerald-700 transition-all duration-300"
                        style={{ width: `${queueStats.pct}%` }}
                      />
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {(['all', 'retake', 'duplicate', 'error', 'done'] as QueueFilter[]).map((f) => {
                          const count =
                            f === 'all'
                              ? queueStats.total
                              : f === 'retake'
                              ? queueStats.retake
                              : f === 'duplicate'
                              ? queueStats.duplicate
                              : f === 'error'
                              ? queueStats.error
                              : queueStats.done;
                          return (
                            <button
                              key={f}
                              type="button"
                              onClick={() => {
                                setQueueFilter(f);
                                setQueueDisplayLimit(40);
                              }}
                              className={`rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                                queueFilter === f
                                  ? 'border-emerald-700 bg-emerald-50 text-emerald-900'
                                  : 'border-slate-300 bg-white text-slate-600 hover:bg-slate-50'
                              }`}
                            >
                              {f === 'all'
                                ? 'All'
                                : f === 'retake'
                                ? 'Retake'
                                : f === 'duplicate'
                                ? 'Dupes'
                                : f === 'error'
                                ? 'Errors'
                                : 'Sorted'}{' '}
                              ({count})
                            </button>
                          );
                        })}
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {isClassifying && (
                          <>
                            <button
                              type="button"
                              onClick={handleTogglePauseBatch}
                              className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 min-h-[34px]"
                            >
                              {isBatchPaused ? <Play className="h-3.5 w-3.5" aria-hidden="true" /> : <Pause className="h-3.5 w-3.5" aria-hidden="true" />}
                              <span>{isBatchPaused ? 'Resume' : 'Pause'}</span>
                            </button>
                            <button
                              type="button"
                              onClick={handleCancelBatch}
                              className="inline-flex items-center gap-1 rounded-md border border-rose-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50 min-h-[34px]"
                            >
                              <X className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Stop</span>
                            </button>
                          </>
                        )}
                        {!isClassifying && uploadQueue.some((q) => q.status === 'error' && q.file) && (
                          <button
                            type="button"
                            onClick={handleRetryFailed}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 min-h-[34px]"
                          >
                            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Retry Failed Images ({queueStats.error})</span>
                          </button>
                        )}
                        {!isClassifying && (
                          <button
                            type="button"
                            onClick={() => setUploadQueue([])}
                            className="rounded-md px-2 py-1 text-[11px] font-medium text-slate-500 hover:text-slate-800"
                          >
                            Clear Log
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Paginated Queue Rows (Keeps 1000-photo mobile DOM fast) */}
                  <div className="border border-slate-200 bg-white rounded-lg divide-y divide-slate-100 max-h-64 overflow-y-auto">
                    {filteredQueueItems.slice(0, queueDisplayLimit).map((item) => (
                      <div key={item.id} className="flex flex-col sm:flex-row sm:items-center justify-between gap-1 sm:gap-3 px-3 py-2 text-xs">
                        <span className="truncate font-mono text-slate-700 min-w-0">{item.filename}</span>
                        <span
                          className={`font-medium break-words ${
                            item.status === 'done'
                              ? 'text-emerald-700 shrink-0'
                              : item.status === 'retake'
                              ? 'text-amber-700 min-w-0'
                              : item.status === 'duplicate'
                              ? 'text-slate-500 min-w-0'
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
                            : item.status === 'duplicate'
                            ? 'Duplicate skipped'
                            : item.status === 'retake'
                            ? `Retake (${QUALITY_ISSUE_LABELS[item.issueCode || 'ambiguous_symptoms']}): ${item.error}`
                            : item.status === 'error'
                            ? `Error: ${item.error}`
                            : 'Queued'}
                        </span>
                      </div>
                    ))}
                    {filteredQueueItems.length > queueDisplayLimit && (
                      <div className="p-2 text-center bg-slate-50">
                        <button
                          type="button"
                          onClick={() => setQueueDisplayLimit((n) => n + 50)}
                          className="text-xs font-semibold text-emerald-800 hover:underline py-1"
                        >
                          Show 50 more ({filteredQueueItems.length - queueDisplayLimit} remaining)
                        </button>
                      </div>
                    )}
                  </div>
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
                  Fetches the image server-side, runs foreground leaf lock + disease recognition, increments the class counter, and stores the sample.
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
                <div className="relative h-24 w-28 rounded-lg overflow-hidden border border-slate-200 shrink-0 bg-slate-100">
                  <img
                    src={latestSample.dataUrl}
                    alt={`${latestSample.cropId} ${latestSample.diseaseId}`}
                    referrerPolicy="no-referrer"
                    className="h-full w-full object-fill"
                  />
                  {latestSample.subjectBox && (
                    <div
                      title="Primary foreground leaf ROI"
                      className="pointer-events-none absolute border-2 border-emerald-400 bg-emerald-400/10"
                      style={{
                        top: `${latestSample.subjectBox.ymin / 10}%`,
                        left: `${latestSample.subjectBox.xmin / 10}%`,
                        width: `${(latestSample.subjectBox.xmax - latestSample.subjectBox.xmin) / 10}%`,
                        height: `${(latestSample.subjectBox.ymax - latestSample.subjectBox.ymin) / 10}%`,
                      }}
                    />
                  )}
                </div>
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
                  {latestSample.backgroundIgnored && (
                    <p className="text-xs text-slate-600">
                      <strong className="text-slate-800">Background Ignored:</strong> {latestSample.backgroundIgnored}
                    </p>
                  )}
                  {latestSample.lookAlikeNotes && (
                    <p className="text-xs text-slate-600">
                      <strong className="text-slate-800">Look-Alike Check:</strong> {latestSample.lookAlikeNotes}
                    </p>
                  )}

                  {/* Journal Audit Banner & 1-Click Crop Front Leaf */}
                  {(latestSample.subjectBox ||
                    (latestSample.journalAudit?.status === 'needs_cleanup' && !latestSample.verifiedByUser)) && (
                    <div className="pt-1.5 flex flex-wrap items-center justify-between gap-2">
                      {latestSample.journalAudit?.status === 'needs_cleanup' && !latestSample.verifiedByUser ? (
                        <div className="inline-flex items-center gap-1.5 text-[11px] font-medium text-amber-800">
                          <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          <span>
                            Journal Flag:{' '}
                            {latestSample.journalAudit.issues
                              .map((code) => JOURNAL_DEFECT_LABELS[code])
                              .join(', ')}
                          </span>
                        </div>
                      ) : (
                        <span className="text-[11px] text-emerald-800 font-medium">
                          Foreground subject isolated
                        </span>
                      )}

                      {latestSample.subjectBox && (
                        <button
                          type="button"
                          disabled={isCroppingLatest}
                          onClick={handleCropFrontLeafLatest}
                          className="inline-flex items-center gap-1 rounded-md border border-emerald-700 bg-white px-2.5 py-1 text-[11px] font-semibold text-emerald-900 hover:bg-emerald-50 disabled:opacity-50"
                        >
                          <Crop className="h-3 w-3" aria-hidden="true" />
                          <span>{isCroppingLatest ? 'Cropping…' : 'Crop Front Leaf'}</span>
                        </button>
                      )}
                    </div>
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

          {/* Unprocessable / Retake Gallery — Zero Wrong-Guess Protection */}
          <input
            ref={replaceRetakeInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            className="hidden"
            onChange={(e) => {
              const targetId = pendingReplaceIdRef.current;
              const file = e.target.files?.[0];
              if (targetId && file) {
                handleReplaceRetakeFile(targetId, file);
              }
              e.target.value = '';
            }}
          />
          {retakeItems.length > 0 && (
            <div className="border-t border-amber-200 bg-amber-50/50 p-4 space-y-3" data-testid="retake-gallery">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-start gap-2 min-w-0">
                  <AlertTriangle className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
                  <div className="min-w-0">
                    <h3 className="text-xs sm:text-sm font-bold text-slate-900">
                      Needs Retake ({retakeItems.length}) — Not Added to Dataset
                    </h3>
                    <p className="text-xs text-slate-600">
                      Photos below were blurred, washed out by sunlight, obscured, or unclear. No wrong crop or disease was guessed—retake or replace them cleanly.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={onClearRetakes}
                  className="inline-flex items-center gap-1 rounded-md border border-amber-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-amber-50 shrink-0"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Clear All</span>
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {retakeItems.slice(0, retakeDisplayLimit).map((item) => (
                  <article
                    key={item.id}
                    className="border border-amber-200 bg-white rounded-xl overflow-hidden flex flex-col"
                  >
                    <div className="flex gap-3 p-3 items-start">
                      <img
                        src={item.dataUrl}
                        alt={`Unprocessed ${item.filename}`}
                        loading="lazy"
                        referrerPolicy="no-referrer"
                        className="h-20 w-20 rounded-lg object-cover border border-slate-200 shrink-0 bg-slate-100"
                      />
                      <div className="flex-1 min-w-0 space-y-1">
                        <div className="text-xs font-bold text-amber-800 break-words">
                          {QUALITY_ISSUE_LABELS[item.issueCode]}
                        </div>
                        <div className="font-mono text-[11px] text-slate-500 truncate">
                          {item.filename}
                        </div>
                        <p className="text-xs text-slate-800 break-words leading-snug">
                          {item.reason}
                        </p>
                        <p className="text-[11px] text-slate-600 break-words leading-snug">
                          <strong className="text-slate-700">Retake Tip:</strong> {item.retakeTip}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 px-3 py-2 border-t border-slate-100 bg-slate-50/70">
                      <button
                        type="button"
                        disabled={replacingRetakeId === item.id}
                        onClick={() => {
                          pendingReplaceIdRef.current = item.id;
                          replaceRetakeInputRef.current?.click();
                        }}
                        className="inline-flex items-center gap-1.5 rounded-md bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-60 min-h-[34px]"
                      >
                        <Camera className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{replacingRetakeId === item.id ? 'Checking…' : 'Retake / Replace'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => onRemoveRetakeItem(item.id)}
                        aria-label={`Dismiss ${item.filename}`}
                        className="rounded-md px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 min-h-[34px]"
                      >
                        Dismiss
                      </button>
                    </div>
                  </article>
                ))}
              </div>

              {retakeItems.length > retakeDisplayLimit && (
                <div className="flex justify-center">
                  <button
                    type="button"
                    onClick={() => setRetakeDisplayLimit((n) => n + 12)}
                    className="rounded-lg border border-amber-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-amber-50 min-h-[38px]"
                  >
                    Show More Unprocessed ({retakeItems.length - retakeDisplayLimit} remaining)
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Right 5 Cols: Real-Time Field Quota & Class Counter Ledger */}
        <div className="lg:col-span-5 border border-slate-200 bg-white rounded-xl overflow-hidden flex flex-col">
          <div className="border-b border-slate-200 px-4 py-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold text-slate-900">Field Collection Balance</h2>
                <p className="text-xs text-slate-500">
                  {balanceSummary.completedClasses} of {liveCounts.allEntries.length} classes reached {targetPerClass} photos
                </p>
              </div>
              <div className="inline-flex items-center gap-1 rounded-lg bg-slate-100 p-0.5 text-[11px]">
                {(['all', 'needed', 'complete'] as LedgerBalanceFilter[]).map((modeKey) => (
                  <button
                    key={modeKey}
                    type="button"
                    onClick={() => setLedgerFilter(modeKey)}
                    className={`rounded-md px-2 py-1 font-medium transition-colors ${
                      ledgerFilter === modeKey
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {modeKey === 'all' ? 'All' : modeKey === 'needed' ? 'Need More' : 'Enough ✓'}
                  </button>
                ))}
              </div>
            </div>

            {/* Multi-Crop / Variety Balance Strip when inspecting all crops */}
            {balanceSummary.cropBalances.length > 1 && (
              <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                {balanceSummary.cropBalances.map((cb) => (
                  <button
                    key={cb.cropId}
                    type="button"
                    onClick={() => setLedgerSearch((prev) => (prev === cb.cropId ? '' : cb.cropId))}
                    className={`rounded-md border px-2 py-1 text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                      ledgerSearch.toLowerCase() === cb.cropId
                        ? 'border-emerald-700 bg-emerald-50 text-emerald-900'
                        : cb.isComplete
                        ? 'border-emerald-200 bg-emerald-50/50 text-emerald-800'
                        : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {cb.cropLabel}: <span className="font-mono">{cb.completedClasses}/{cb.totalClasses}</span>
                    {cb.isComplete ? ' ✓' : ''}
                  </button>
                ))}
              </div>
            )}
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
                const isComplete = entry.count >= targetPerClass;
                const remaining = Math.max(0, targetPerClass - entry.count);
                const pct = Math.min(100, Math.round((entry.count / Math.max(1, targetPerClass)) * 100));
                return (
                  <div
                    key={entry.key}
                    className={`flex items-center justify-between gap-3 px-4 py-2.5 transition-colors ${
                      isFlashing ? 'bg-emerald-50' : isComplete ? 'bg-emerald-50/30 hover:bg-emerald-50/50' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-semibold text-slate-900 truncate">
                          {entry.diseaseLabel}
                        </span>
                        <span className="text-[11px] text-slate-400">·</span>
                        <span className="text-[11px] text-slate-500 truncate">
                          {entry.cropLabel}
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <div className="h-1.5 flex-1 max-w-[140px] rounded-full bg-slate-200 overflow-hidden">
                          <div
                            className={`h-full transition-all duration-300 ${isComplete ? 'bg-emerald-700' : 'bg-amber-500'}`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                        <span className="font-mono text-[10px] text-slate-500 truncate">
                          {isComplete ? 'Enough ✓' : `Need ${remaining}`}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <span
                        data-testid={`count-${entry.cropId}-${entry.diseaseId}`}
                        className={`font-mono text-xs font-bold text-right ${
                          isComplete
                            ? 'text-emerald-800'
                            : entry.count > 0
                            ? 'text-slate-900'
                            : 'text-slate-400'
                        }`}
                      >
                        {entry.count}/{targetPerClass}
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
