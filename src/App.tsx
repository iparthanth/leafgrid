import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, Database, Download, FlaskConical, Server } from 'lucide-react';
import { CaptureWorkspace } from './components/CaptureWorkspace';
import { DatasetExplorer } from './components/DatasetExplorer';
import { DeployGuide } from './components/DeployGuide';
import { OfflineIndicator } from './components/PWAInstallButton';
import { TaxonomyLab } from './components/TaxonomyLab';
import { CapturedLeafSample, reassignSampleClass, RetakePhotoItem } from './utils/datasetLogic';
import {
  clearRetakeItems,
  deleteRetakeItemById,
  deleteSampleById,
  loadAllSamples,
  loadRetakeItems,
  loadSettings,
  replaceAllSamples,
  saveRetakeItem,
  saveSample,
  saveSettings,
} from './utils/storage';
import { exportDatasetZip } from './utils/zipExporter';

type ActiveTab = 'capture' | 'dataset' | 'taxonomy' | 'deploy';

export default function App() {
  const initialSettings = useRef(loadSettings()).current;
  const [activeTab, setActiveTab] = useState<ActiveTab>('capture');
  const [scope, setScope] = useState<string>(initialSettings.scope);
  const [mode, setMode] = useState<'precision' | 'fast'>(initialSettings.mode);
  const [targetPerClass, setTargetPerClass] = useState<number>(initialSettings.targetPerClass);
  const [lockedPlantCrop, setLockedPlantCrop] = useState<string | null>(initialSettings.lockedPlantCrop ?? null);
  const [samples, setSamples] = useState<CapturedLeafSample[]>([]);
  const [retakeItems, setRetakeItems] = useState<RetakePhotoItem[]>([]);
  const [selectedFolder, setSelectedFolder] = useState<{ cropId: string; diseaseId: string } | null>(null);
  const [isExporting, setIsExporting] = useState(false);

  const previousMultiScopeRef = useRef<string>(
    initialSettings.scope.startsWith('crop:') ? 'all_37' : initialSettings.scope
  );

  useEffect(() => {
    Promise.all([loadAllSamples(), loadRetakeItems()]).then(([loadedSamples, loadedRetakes]) => {
      setSamples(loadedSamples);
      setRetakeItems(loadedRetakes);
    });
  }, []);

  const handleScopeChange = useCallback((nextScope: string) => {
    setScope(nextScope);
    if (!nextScope.startsWith('crop:')) {
      previousMultiScopeRef.current = nextScope;
    }
    const nextLocked = nextScope.startsWith('crop:') ? nextScope.slice(5) : null;
    setLockedPlantCrop(nextLocked);
    saveSettings({ scope: nextScope, mode, targetPerClass, lockedPlantCrop: nextLocked });
  }, [mode, targetPerClass]);

  const handleLockPlantCrop = useCallback((cropId: string | null) => {
    if (cropId) {
      if (!scope.startsWith('crop:')) {
        previousMultiScopeRef.current = scope;
      }
      const nextScope = `crop:${cropId}`;
      setLockedPlantCrop(cropId);
      setScope(nextScope);
      saveSettings({ scope: nextScope, mode, targetPerClass, lockedPlantCrop: cropId });
    } else {
      const fallbackScope = previousMultiScopeRef.current || 'all_37';
      setLockedPlantCrop(null);
      setScope(fallbackScope);
      saveSettings({ scope: fallbackScope, mode, targetPerClass, lockedPlantCrop: null });
    }
  }, [mode, scope, targetPerClass]);

  const handleModeChange = useCallback((nextMode: 'precision' | 'fast') => {
    setMode(nextMode);
    saveSettings({ scope, mode: nextMode, targetPerClass, lockedPlantCrop });
  }, [lockedPlantCrop, scope, targetPerClass]);

  const handleTargetPerClassChange = useCallback((nextTarget: number) => {
    const safeTarget = Math.max(1, Math.min(5000, Math.round(nextTarget) || 50));
    setTargetPerClass(safeTarget);
    saveSettings({ scope, mode, targetPerClass: safeTarget, lockedPlantCrop });
  }, [lockedPlantCrop, mode, scope]);

  const handleAddSample = useCallback((sample: CapturedLeafSample) => {
    setSamples((prev) => [sample, ...prev]);
    saveSample(sample);
  }, []);

  const handleUpdateSample = useCallback((sampleId: string, patch: Partial<CapturedLeafSample>) => {
    setSamples((prev) =>
      prev.map((s) => {
        if (s.id !== sampleId) return s;
        const updated = { ...s, ...patch };
        saveSample(updated);
        return updated;
      })
    );
  }, []);

  const handleAddRetakeItem = useCallback((item: RetakePhotoItem) => {
    setRetakeItems((prev) => [item, ...prev]);
    saveRetakeItem(item);
  }, []);

  const handleRemoveRetakeItem = useCallback((id: string) => {
    setRetakeItems((prev) => prev.filter((r) => r.id !== id));
    deleteRetakeItemById(id);
  }, []);

  const handleClearRetakes = useCallback(() => {
    setRetakeItems([]);
    clearRetakeItems();
  }, []);

  const handleReassignSample = useCallback((sampleId: string, cropId: string, diseaseId: string) => {
    setSamples((prev) => {
      const updated = reassignSampleClass(prev, sampleId, cropId, diseaseId);
      const changed = updated.find((s) => s.id === sampleId);
      if (changed) {
        saveSample(changed);
      }
      return updated;
    });
  }, []);

  const handleDeleteSample = useCallback((sampleId: string) => {
    setSamples((prev) => prev.filter((s) => s.id !== sampleId));
    deleteSampleById(sampleId);
  }, []);

  const handleClearAll = useCallback(() => {
    setSamples([]);
    setRetakeItems([]);
    replaceAllSamples([]);
    clearRetakeItems();
    setSelectedFolder(null);
  }, []);

  const handleOpenFolder = useCallback((cropId: string, diseaseId: string) => {
    setSelectedFolder({ cropId, diseaseId });
    setActiveTab('dataset');
  }, []);

  const handleExportZip = useCallback(async (journalReadyOnly = false) => {
    if (samples.length === 0 || isExporting) return;
    setIsExporting(true);
    try {
      const { blob, filename } = await exportDatasetZip(samples, scope, { journalReadyOnly });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
    } finally {
      setIsExporting(false);
    }
  }, [isExporting, samples, scope]);

  return (
    <div className="min-h-screen bg-[#F7F8F6] text-[#132219] pb-20 md:pb-8">
      {/* 3-Zone Top Navigation Bar */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-sm">
        <div className="mx-auto max-w-[1400px] flex items-center justify-between gap-8 px-4 sm:px-6 h-14">
          <a
            href="#capture"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab('capture');
            }}
            className="text-lg font-bold tracking-tight text-[#132219] whitespace-nowrap shrink-0"
          >
            LeafGrid
          </a>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600" aria-label="Primary">
            <button
              type="button"
              onClick={() => setActiveTab('capture')}
              className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'capture'
                  ? 'border-emerald-700 text-slate-900 font-semibold'
                  : 'border-transparent hover:text-slate-900'
              }`}
            >
              Capture
            </button>
            <button
              type="button"
              onClick={() => {
                setSelectedFolder(null);
                setActiveTab('dataset');
              }}
              className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'dataset'
                  ? 'border-emerald-700 text-slate-900 font-semibold'
                  : 'border-transparent hover:text-slate-900'
              }`}
            >
              Dataset ({samples.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('taxonomy')}
              className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'taxonomy'
                  ? 'border-emerald-700 text-slate-900 font-semibold'
                  : 'border-transparent hover:text-slate-900'
              }`}
            >
              Taxonomy
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('deploy')}
              className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'deploy'
                  ? 'border-emerald-700 text-slate-900 font-semibold'
                  : 'border-transparent hover:text-slate-900'
              }`}
            >
              Deploy
            </button>
          </nav>

          <div className="flex items-center shrink-0">
            <button
              type="button"
              disabled={samples.length === 0 || isExporting}
              onClick={() => handleExportZip(false)}
              className="inline-flex items-center gap-2 rounded-lg bg-[#132219] px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-900 disabled:opacity-45 transition-colors whitespace-nowrap shrink-0 min-h-[40px]"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{isExporting ? 'Exporting…' : 'Export ZIP'}</span>
            </button>
          </div>
        </div>
      </header>

      <main>
        {activeTab === 'capture' && (
          <CaptureWorkspace
            scope={scope}
            onScopeChange={handleScopeChange}
            mode={mode}
            onModeChange={handleModeChange}
            targetPerClass={targetPerClass}
            onTargetPerClassChange={handleTargetPerClassChange}
            lockedPlantCrop={lockedPlantCrop}
            onLockPlantCrop={handleLockPlantCrop}
            samples={samples}
            retakeItems={retakeItems}
            onAddSample={handleAddSample}
            onUpdateSample={handleUpdateSample}
            onAddRetakeItem={handleAddRetakeItem}
            onRemoveRetakeItem={handleRemoveRetakeItem}
            onClearRetakes={handleClearRetakes}
            onReassignSample={handleReassignSample}
            onOpenFolder={handleOpenFolder}
          />
        )}

        {activeTab === 'dataset' && (
          <DatasetExplorer
            scope={scope}
            samples={samples}
            selectedFolder={selectedFolder}
            onSelectFolder={setSelectedFolder}
            onReassignSample={handleReassignSample}
            onUpdateSample={handleUpdateSample}
            onDeleteSample={handleDeleteSample}
            onClearAll={handleClearAll}
            onExportZip={handleExportZip}
            isExporting={isExporting}
          />
        )}

        {activeTab === 'taxonomy' && <TaxonomyLab />}

        {activeTab === 'deploy' && <DeployGuide />}
      </main>

      {/* Mobile Bottom Thumb-Zone Navigation (<= 64px height, within 15% mobile sticky cap) */}
      <nav
        aria-label="Mobile Navigation"
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 border-t border-slate-200 bg-white/95 backdrop-blur-md grid grid-cols-4 h-16"
      >
        <button
          type="button"
          onClick={() => setActiveTab('capture')}
          className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${
            activeTab === 'capture' ? 'text-emerald-800 font-semibold' : 'text-slate-600'
          }`}
        >
          <Camera className="h-5 w-5" aria-hidden="true" />
          <span>Capture</span>
        </button>
        <button
          type="button"
          onClick={() => {
            setSelectedFolder(null);
            setActiveTab('dataset');
          }}
          className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${
            activeTab === 'dataset' ? 'text-emerald-800 font-semibold' : 'text-slate-600'
          }`}
        >
          <Database className="h-5 w-5" aria-hidden="true" />
          <span>Dataset</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('taxonomy')}
          className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${
            activeTab === 'taxonomy' ? 'text-emerald-800 font-semibold' : 'text-slate-600'
          }`}
        >
          <FlaskConical className="h-5 w-5" aria-hidden="true" />
          <span>Taxonomy</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('deploy')}
          className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${
            activeTab === 'deploy' ? 'text-emerald-800 font-semibold' : 'text-slate-600'
          }`}
        >
          <Server className="h-5 w-5" aria-hidden="true" />
          <span>Deploy</span>
        </button>
      </nav>

      <OfflineIndicator />
    </div>
  );
}
