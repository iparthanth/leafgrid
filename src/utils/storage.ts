import { CapturedLeafSample, RetakePhotoItem } from './datasetLogic';

const DB_NAME = 'leafgrid_dataset_db';
const DB_VERSION = 2;
const STORE_SAMPLES = 'samples';
const STORE_RETAKES = 'retake_items';
const SETTINGS_KEY = 'leafgrid_settings_v1';

export interface AppSettings {
  scope: string;
  mode: 'precision' | 'fast';
  targetPerClass: number;
  lockedPlantCrop?: string | null;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_SAMPLES)) {
        db.createObjectStore(STORE_SAMPLES, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_RETAKES)) {
        db.createObjectStore(STORE_RETAKES, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function loadAllSamples(): Promise<CapturedLeafSample[]> {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_SAMPLES, 'readonly');
      const store = tx.objectStore(STORE_SAMPLES);
      const req = store.getAll();
      req.onsuccess = () => {
        const items = (req.result as CapturedLeafSample[]) || [];
        items.sort((a, b) => b.capturedAt - a.capturedAt);
        resolve(items);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

export async function saveSample(sample: CapturedLeafSample): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_SAMPLES, 'readwrite');
      tx.objectStore(STORE_SAMPLES).put(sample);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Graceful fallback if IndexedDB unavailable
  }
}

export async function replaceAllSamples(samples: CapturedLeafSample[]): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_SAMPLES, 'readwrite');
      const store = tx.objectStore(STORE_SAMPLES);
      store.clear();
      for (const s of samples) {
        store.put(s);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Graceful fallback
  }
}

export async function deleteSampleById(id: string): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_SAMPLES, 'readwrite');
      tx.objectStore(STORE_SAMPLES).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Graceful fallback
  }
}

export async function loadRetakeItems(): Promise<RetakePhotoItem[]> {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_RETAKES, 'readonly');
      const req = tx.objectStore(STORE_RETAKES).getAll();
      req.onsuccess = () => {
        const items = (req.result as RetakePhotoItem[]) || [];
        items.sort((a, b) => b.capturedAt - a.capturedAt);
        resolve(items);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

export async function saveRetakeItem(item: RetakePhotoItem): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_RETAKES, 'readwrite');
      tx.objectStore(STORE_RETAKES).put(item);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Graceful fallback
  }
}

export async function deleteRetakeItemById(id: string): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_RETAKES, 'readwrite');
      tx.objectStore(STORE_RETAKES).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Graceful fallback
  }
}

export async function clearRetakeItems(): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_RETAKES, 'readwrite');
      tx.objectStore(STORE_RETAKES).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Graceful fallback
  }
}

export function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { scope: 'rice_9', mode: 'fast', targetPerClass: 50, lockedPlantCrop: null };
    const parsed = JSON.parse(raw);
    const parsedTarget = Number(parsed.targetPerClass);
    return {
      scope: typeof parsed.scope === 'string' ? parsed.scope : 'rice_9',
      mode: parsed.mode === 'precision' ? 'precision' : 'fast',
      targetPerClass: Number.isFinite(parsedTarget) && parsedTarget >= 1 ? Math.round(parsedTarget) : 50,
      lockedPlantCrop: typeof parsed.lockedPlantCrop === 'string' && parsed.lockedPlantCrop ? parsed.lockedPlantCrop : null,
    };
  } catch {
    return { scope: 'rice_9', mode: 'fast', targetPerClass: 50, lockedPlantCrop: null };
  }
}

export function saveSettings(settings: AppSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota errors
  }
}
