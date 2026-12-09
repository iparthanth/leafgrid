import React from 'react';
import { Check, Cpu, Download, ExternalLink, Server, Smartphone } from 'lucide-react';
import { buildTrainingScriptPy } from '../data/openDatasets';
import { PWAInstallButton } from './PWAInstallButton';

export const DeployGuide: React.FC = () => {
  const handleDownloadTrainingScript = () => {
    const blob = new Blob([buildTrainingScriptPy()], { type: 'text/x-python' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'train_leafgrid_99.py';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <section className="mx-auto max-w-[1100px] px-4 sm:px-6 py-6 space-y-6">
      <div className="border border-slate-200 bg-white rounded-xl p-6 space-y-2">
        <h1 className="text-lg font-bold text-slate-900">
          Pixel 7 Pro Installation, GitHub &amp; Render Blueprint Setup
        </h1>
        <p className="text-sm text-slate-600 leading-relaxed">
          LeafGrid ships as an installable Progressive Web App (PWA) with a production Express + Vite full-stack server and a ready-to-deploy <code className="font-mono text-xs bg-slate-100 px-1.5 py-0.5 rounded">render.yaml</code> Blueprint.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        {/* Mobile PWA Card */}
        <div className="border border-slate-200 bg-white rounded-xl p-5 space-y-4">
          <div className="flex items-center gap-2.5">
            <Smartphone className="h-5 w-5 text-emerald-700" aria-hidden="true" />
            <h2 className="text-sm font-bold text-slate-900">Install on Google Pixel 7 Pro</h2>
          </div>
          <ol className="space-y-2.5 text-xs text-slate-700 leading-relaxed list-decimal list-inside">
            <li>Open your deployed Render URL (or this app URL) in Chrome on your Pixel 7 Pro.</li>
            <li>Tap <strong>Install Phone App</strong> below (or Chrome menu ⋮ → <strong>Add to Home screen / Install app</strong>).</li>
            <li>Launch LeafGrid directly from your home screen in standalone full-screen camera mode. Captured photos and live counts stay stored locally in IndexedDB even if field signal drops.</li>
          </ol>
          <div className="pt-2">
            <PWAInstallButton />
          </div>
        </div>

        {/* Render & GitHub Card */}
        <div className="border border-slate-200 bg-white rounded-xl p-5 space-y-4">
          <div className="flex items-center gap-2.5">
            <Server className="h-5 w-5 text-emerald-700" aria-hidden="true" />
            <h2 className="text-sm font-bold text-slate-900">GitHub &amp; Render Blueprint Deploy</h2>
          </div>
          <ol className="space-y-2.5 text-xs text-slate-700 leading-relaxed list-decimal list-inside">
            <li>
              Download or push this project folder to your GitHub repository:{' '}
              <a
                href="https://github.com/iparthanth/leafgrid"
                target="_blank"
                rel="noopener noreferrer"
                className="text-emerald-800 font-medium hover:underline inline-flex items-center gap-1"
              >
                <span>iparthanth/leafgrid</span>
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
            </li>
            <li>
              In Render Blueprints, select that repository — <code className="font-mono bg-slate-100 px-1 py-0.5 rounded">render.yaml</code> automatically sets <code className="font-mono bg-slate-100 px-1 py-0.5 rounded">npm install &amp;&amp; npm run build</code>, <code className="font-mono bg-slate-100 px-1 py-0.5 rounded">npm start</code>, and health check <code className="font-mono bg-slate-100 px-1 py-0.5 rounded">/health</code>.
            </li>
            <li>
              Add your <code className="font-mono bg-slate-100 px-1 py-0.5 rounded">GEMINI_API_KEY</code> in Render Environment Variables and click <strong>Manual Deploy</strong>.
            </li>
            <li>
              To keep Render awake 24/7 in the field, point any uptime monitor to <code className="font-mono bg-slate-100 px-1 py-0.5 rounded">https://leafzi.onrender.com/health</code> (or select the Starter always-on instance plan in <code className="font-mono bg-slate-100 px-1 py-0.5 rounded">render.yaml</code>).
            </li>
          </ol>
        </div>
      </div>

      {/* 95-99% Hybrid Open-Dataset + Field Training Card */}
      <div className="border border-emerald-200 bg-emerald-50/40 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2">
            <Cpu className="h-4 w-4 text-emerald-800" aria-hidden="true" />
            <h2 className="text-sm font-bold text-slate-900">
              Open-Source Dataset + Hybrid ConvNeXt Training Script (95–99% Pipeline)
            </h2>
          </div>
          <p className="text-xs text-slate-700 leading-relaxed max-w-2xl">
            Every exported dataset ZIP (and the button here) includes <code className="font-mono bg-white px-1 py-0.5 rounded border border-emerald-200">train_leafgrid_99.py</code>, which automatically downloads 19 verified <code className="font-mono">Project-AgML</code> Bangladesh &amp; South Asia Hugging Face leaf datasets, merges them with your field photos, and fine-tunes <code className="font-mono">ConvNeXt-Small (384px)</code> in Google Colab / Kaggle.
          </p>
        </div>
        <button
          type="button"
          onClick={handleDownloadTrainingScript}
          className="inline-flex items-center gap-2 rounded-lg bg-emerald-800 px-4 py-2.5 text-xs font-semibold text-white hover:bg-emerald-900 shrink-0 min-h-[40px]"
        >
          <Download className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Download train_leafgrid_99.py</span>
        </button>
      </div>

      <div className="border border-slate-200 bg-white rounded-xl p-5 space-y-3">
        <h3 className="text-xs font-bold text-slate-900">Included Blueprint Configuration (render.yaml)</h3>
        <pre className="rounded-lg bg-slate-950 text-slate-100 p-4 font-mono text-xs overflow-x-auto leading-relaxed">
{`services:
  - type: web
    name: leafgrid
    runtime: node
    plan: starter
    buildCommand: NODE_ENV=development npm install --include=dev && npm run build
    startCommand: npm start
    healthCheckPath: /health
    envVars:
      - key: NODE_ENV
        value: production
      - key: NODE_VERSION
        value: 22.14.0
      - key: GEMINI_API_KEY
        sync: false`}
        </pre>
        <div className="flex flex-wrap items-center gap-4 text-xs text-slate-600 pt-1">
          <span className="inline-flex items-center gap-1.5">
            <Check className="h-3.5 w-3.5 text-emerald-700" aria-hidden="true" />
            Server-side API key protection
          </span>
          <span className="inline-flex items-center gap-1.5">
            <Check className="h-3.5 w-3.5 text-emerald-700" aria-hidden="true" />
            Offline PWA manifest &amp; service worker
          </span>
          <span className="inline-flex items-center gap-1.5">
            <Check className="h-3.5 w-3.5 text-emerald-700" aria-hidden="true" />
            Direct ZIP dataset folder export
          </span>
        </div>
      </div>
    </section>
  );
};
