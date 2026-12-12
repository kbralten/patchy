import React, { useRef, useState } from 'react';
import {
  CheckCircle2,
  AlertTriangle,
  Download,
  Upload,
  Layers,
  Sliders,
} from 'lucide-react';
import type {
  CalibrationProfile,
  CardLayoutPreference,
  DetectionResult,
  PatchMeasurement,
  RenderSettings,
} from '../types/calibration';
import { serializeProfile } from '../color/profile';
import { triggerBlobDownload } from '../renderer/exporter';

interface ProfilePanelProps {
  profile: CalibrationProfile | null;
  detection: DetectionResult | null;
  renderSettings: RenderSettings;
  layoutPreference: CardLayoutPreference;
  isBatchMode: boolean;
  onRenderSettingsChange: (next: RenderSettings) => void;
  onLayoutPreferenceChange: (pref: CardLayoutPreference) => void;
  onImportProfileFile: (file: File) => void;
  onUseInBatchMode?: () => void;
}

function rgbStr(rgb: [number, number, number]): string {
  return `rgb(${Math.round(rgb[0])}, ${Math.round(rgb[1])}, ${Math.round(rgb[2])})`;
}

export const ProfilePanel: React.FC<ProfilePanelProps> = ({
  profile,
  detection,
  renderSettings,
  layoutPreference,
  isBatchMode,
  onRenderSettingsChange,
  onLayoutPreferenceChange,
  onImportProfileFile,
  onUseInBatchMode,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [selectedPatch, setSelectedPatch] = useState<PatchMeasurement | null>(null);

  const handleExportProfile = () => {
    if (!profile) return;
    const json = serializeProfile(profile);
    const blob = new Blob([json], { type: 'application/json' });
    const base = (profile.sourceImageName || 'patchy').replace(/\.[^.]+$/, '');
    triggerBlobDownload(blob, `${base}.patchy-profile.json`);
  };

  const activeMeanAfter = profile
    ? renderSettings.applyToneCurve
      ? profile.stats.meanDeltaEAfter
      : profile.stats.meanDeltaEAfterMatrixOnly
    : null;

  const activeMaxAfter = profile
    ? renderSettings.applyToneCurve
      ? profile.stats.maxDeltaEAfter
      : profile.stats.maxDeltaEAfterMatrixOnly
    : null;

  return (
    <aside className="flex h-full w-80 shrink-0 flex-col border-l border-zinc-800 bg-zinc-900 text-zinc-100 overflow-y-auto">
      {/* Header & Detection Status */}
      <div className="border-b border-zinc-800 p-4">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
            Calibration Profile
          </h2>
          {detection && (
            <span
              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${
                detection.detected
                  ? 'bg-emerald-950/70 text-emerald-300 border border-emerald-800/70'
                  : 'bg-amber-950/70 text-amber-300 border border-amber-800/70'
              }`}
            >
              {detection.detected ? (
                <>
                  <CheckCircle2 className="h-3 w-3" />
                  {Math.round(detection.confidence * 100)}% conf
                </>
              ) : (
                <>
                  <AlertTriangle className="h-3 w-3" />
                  Manual needed
                </>
              )}
            </span>
          )}
        </div>

        {detection && !detection.detected && detection.reason && (
          <p className="mt-2 rounded-md border border-amber-800/50 bg-amber-950/30 p-2 text-xs text-amber-200">
            {detection.reason}
          </p>
        )}

        {profile && (
          <div className="mt-2 text-xs text-zinc-400 truncate" title={profile.name}>
            {profile.name}
          </div>
        )}
      </div>

      {/* Adjustment Controls */}
      <div className="border-b border-zinc-800 p-4 space-y-4">
        <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-zinc-400">
          <Sliders className="h-3.5 w-3.5" />
          Adjustments
        </div>

        {/* Strength Slider */}
        <div>
          <div className="flex items-center justify-between text-xs mb-1.5">
            <span className="text-zinc-300">Calibration Strength</span>
            <span className="font-mono text-zinc-200">
              {Math.round(renderSettings.strength * 100)}%
            </span>
          </div>
          <input
            type="range"
            min={0}
            max={100}
            value={Math.round(renderSettings.strength * 100)}
            onChange={(e) =>
              onRenderSettingsChange({
                ...renderSettings,
                strength: Number(e.target.value) / 100,
              })
            }
            className="w-full accent-zinc-200 cursor-pointer"
          />
        </div>

        {/* Tone Curve Toggle */}
        <label className="flex items-center justify-between text-xs cursor-pointer">
          <span className="text-zinc-300">Apply Neutral Tone Curve</span>
          <input
            type="checkbox"
            checked={renderSettings.applyToneCurve}
            onChange={(e) =>
              onRenderSettingsChange({
                ...renderSettings,
                applyToneCurve: e.target.checked,
              })
            }
            className="h-4 w-4 rounded border-zinc-600 bg-zinc-800 accent-emerald-500 cursor-pointer"
          />
        </label>

        {/* Card Layout Override */}
        <div>
          <div className="text-xs text-zinc-400 mb-1.5">
            Card Layout {profile ? `(${profile.layout === 'standard' ? 'Standard' : 'Flipped 1&3'})` : ''}
          </div>
          <div className="grid grid-cols-3 gap-1 rounded-lg bg-zinc-950 p-1 border border-zinc-800">
            {(
              [
                { value: 'auto', label: 'Auto' },
                { value: 'standard', label: 'Standard' },
                { value: 'flipped-1-3', label: 'Flip 1&3' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => onLayoutPreferenceChange(opt.value)}
                className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                  layoutPreference === opt.value
                    ? 'bg-zinc-700 text-zinc-100'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* ΔE2000 Quality Stats */}
      {profile && (
        <div className="border-b border-zinc-800 p-4 space-y-3">
          <div className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
            Color Accuracy (ΔE₂₀₀₀)
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-2.5">
              <div className="text-[11px] text-zinc-500">Mean ΔE₀₀</div>
              <div className="mt-1 flex items-baseline gap-1.5 font-mono text-sm">
                <span className="text-zinc-400 line-through text-xs">
                  {profile.stats.meanDeltaEBefore.toFixed(2)}
                </span>
                <span className="font-semibold text-emerald-400">
                  {activeMeanAfter?.toFixed(2)}
                </span>
              </div>
            </div>

            <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-2.5">
              <div className="text-[11px] text-zinc-500">Max ΔE₀₀</div>
              <div className="mt-1 flex items-baseline gap-1.5 font-mono text-sm">
                <span className="text-zinc-400 line-through text-xs">
                  {profile.stats.maxDeltaEBefore.toFixed(2)}
                </span>
                <span className="font-semibold text-zinc-100">
                  {activeMaxAfter?.toFixed(2)}
                </span>
              </div>
            </div>
          </div>

          <div className="text-[11px] text-zinc-500 font-mono">
            WB Gains: R {profile.whiteBalance[0].toFixed(2)} • G{' '}
            {profile.whiteBalance[1].toFixed(2)} • B {profile.whiteBalance[2].toFixed(2)}
          </div>
        </div>
      )}

      {/* 6x4 Reference vs Calibrated Matrix */}
      {profile && profile.patches.length === 24 && (
        <div className="border-b border-zinc-800 p-4">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
              24-Patch Diagnostics
            </span>
            <span className="text-[10px] text-zinc-500">Target / Cal</span>
          </div>

          <div className="grid grid-cols-6 gap-1 rounded-lg bg-zinc-950 p-2 border border-zinc-800">
            {profile.patches.map((p) => {
              const calRgb = renderSettings.applyToneCurve
                ? p.calibratedSrgb
                : p.calibratedMatrixOnlySrgb;
              const de = renderSettings.applyToneCurve
                ? p.deltaEAfter
                : p.deltaEAfterMatrixOnly;
              const isSelected = selectedPatch?.index === p.index;

              return (
                <button
                  key={p.index}
                  type="button"
                  onMouseEnter={() => setSelectedPatch(p)}
                  onClick={() => setSelectedPatch(p)}
                  title={`${p.name}: ΔE ${p.deltaEBefore.toFixed(1)} → ${de.toFixed(1)}`}
                  className={`relative aspect-square rounded-sm overflow-hidden border transition-transform cursor-pointer ${
                    isSelected
                      ? 'border-white scale-110 z-10'
                      : 'border-zinc-700/60 hover:scale-105'
                  }`}
                >
                  {/* Target color top-left, Calibrated bottom-right */}
                  <div
                    className="absolute inset-0"
                    style={{
                      background: `linear-gradient(135deg, ${rgbStr(p.targetSrgb)} 50%, ${rgbStr(calRgb)} 50%)`,
                    }}
                  />
                </button>
              );
            })}
          </div>

          {selectedPatch ? (
            <div className="mt-2.5 rounded-md border border-zinc-800 bg-zinc-950/70 p-2 text-[11px]">
              <div className="font-medium text-zinc-200">
                #{selectedPatch.index + 1} {selectedPatch.name}
              </div>
              <div className="mt-0.5 text-zinc-400">
                ΔE₀₀: {selectedPatch.deltaEBefore.toFixed(2)} →{' '}
                <span className="text-emerald-400 font-semibold">
                  {(renderSettings.applyToneCurve
                    ? selectedPatch.deltaEAfter
                    : selectedPatch.deltaEAfterMatrixOnly
                  ).toFixed(2)}
                </span>
              </div>
            </div>
          ) : (
            <p className="mt-2 text-[11px] text-zinc-500">
              Hover or click a patch to inspect target vs. calibrated accuracy.
            </p>
          )}
        </div>
      )}

      {/* Profile Import / Export / Batch Transfer */}
      <div className="p-4 space-y-2 mt-auto">
        {!isBatchMode && profile && onUseInBatchMode && (
          <button
            type="button"
            onClick={onUseInBatchMode}
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-zinc-100 px-3 py-2 text-xs font-medium text-zinc-900 hover:bg-white transition-colors cursor-pointer"
          >
            <Layers className="h-3.5 w-3.5" />
            Use Profile in Batch Mode
          </button>
        )}

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={!profile}
            onClick={handleExportProfile}
            className="flex items-center justify-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-2.5 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-700 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
          >
            <Download className="h-3.5 w-3.5" />
            Save JSON
          </button>

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="flex items-center justify-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-2.5 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-700 transition-colors cursor-pointer"
          >
            <Upload className="h-3.5 w-3.5" />
            Load JSON
          </button>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept=".json,application/json"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) onImportProfileFile(file);
            e.target.value = '';
          }}
        />
      </div>
    </aside>
  );
};
