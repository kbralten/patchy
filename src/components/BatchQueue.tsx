import React, { useRef } from 'react';
import {
  Archive,
  Download,
  ImagePlus,
  Trash2,
  X,
  CheckCircle2,
} from 'lucide-react';
import type { BatchItem, CalibrationProfile } from '../types/calibration';

interface BatchQueueProps {
  referenceName: string | null;
  referenceThumbUrl: string | null;
  isViewingReference: boolean;
  profile: CalibrationProfile | null;
  items: BatchItem[];
  selectedItemId: string | null;
  exportProgress: { completed: number; total: number; label: string } | null;
  onSelectReference: () => void;
  onSelectItem: (id: string) => void;
  onAddFiles: (files: File[]) => void;
  onRemoveItem: (id: string) => void;
  onClearItems: () => void;
  onExportItem: (item: BatchItem) => void;
  onExportAllZip: () => void;
}

export const BatchQueue: React.FC<BatchQueueProps> = ({
  referenceName,
  referenceThumbUrl,
  isViewingReference,
  profile,
  items,
  selectedItemId,
  exportProgress,
  onSelectReference,
  onSelectItem,
  onAddFiles,
  onRemoveItem,
  onClearItems,
  onExportItem,
  onExportAllZip,
}) => {
  const inputRef = useRef<HTMLInputElement>(null);

  return (
    <div className="flex h-32 shrink-0 items-center gap-3 border-t border-zinc-800 bg-zinc-900 px-4 py-2.5">
      {/* Pinned Reference Card */}
      <button
        type="button"
        onClick={onSelectReference}
        className={`relative flex h-24 w-28 shrink-0 flex-col overflow-hidden rounded-lg border text-left transition-all cursor-pointer ${
          isViewingReference
            ? 'border-emerald-400 ring-1 ring-emerald-400/50'
            : 'border-zinc-700 hover:border-zinc-500'
        } bg-zinc-950`}
      >
        {referenceThumbUrl ? (
          <img
            src={referenceThumbUrl}
            alt="Reference Card"
            className="h-full w-full object-cover opacity-85"
          />
        ) : (
          <div className="flex flex-1 items-center justify-center text-[11px] text-zinc-500 px-2 text-center">
            No Ref Card
          </div>
        )}
        <div className="absolute inset-x-0 bottom-0 bg-zinc-950/85 px-1.5 py-1 text-[10px] leading-tight">
          <div className="font-semibold text-emerald-300 flex items-center gap-1">
            {profile && <CheckCircle2 className="h-2.5 w-2.5" />}
            REF PROFILE
          </div>
          <div className="truncate text-zinc-400">
            {referenceName || (profile ? profile.name : 'Drop card')}
          </div>
        </div>
      </button>

      <div className="h-20 w-px bg-zinc-800 shrink-0" />

      {/* Add Target Photos Button */}
      <button
        type="button"
        onClick={() => inputRef.current?.click()}
        className="flex h-24 w-24 shrink-0 flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-zinc-700 bg-zinc-800/40 text-zinc-300 hover:border-zinc-500 hover:bg-zinc-800 transition-colors cursor-pointer"
      >
        <ImagePlus className="h-5 w-5" />
        <span className="text-[11px] font-medium">Add Photos</span>
      </button>

      <input
        ref={inputRef}
        type="file"
        multiple
        accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            onAddFiles(Array.from(e.target.files));
          }
          e.target.value = '';
        }}
      />

      {/* Scrollable Batch Queue */}
      <div className="flex flex-1 items-center gap-2.5 overflow-x-auto py-1">
        {items.length === 0 ? (
          <div className="text-xs text-zinc-500 px-2">
            Drop or add target photos to apply the active calibration profile.
          </div>
        ) : (
          items.map((item) => {
            const isSelected = !isViewingReference && selectedItemId === item.id;
            return (
              <div
                key={item.id}
                onClick={() => onSelectItem(item.id)}
                className={`group relative h-24 w-28 shrink-0 overflow-hidden rounded-lg border bg-zinc-950 cursor-pointer transition-all ${
                  isSelected
                    ? 'border-zinc-100 ring-1 ring-zinc-100/40'
                    : 'border-zinc-700 hover:border-zinc-500'
                }`}
              >
                {item.thumbnailUrl && (
                  <img
                    src={item.thumbnailUrl}
                    alt={item.name}
                    className="h-full w-full object-cover"
                  />
                )}

                <div className="absolute right-1 top-1 flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                  {profile && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onExportItem(item);
                      }}
                      title="Export calibrated image"
                      className="rounded bg-zinc-900/90 p-1 text-zinc-200 hover:bg-zinc-800 border border-zinc-700 cursor-pointer"
                    >
                      <Download className="h-3 w-3" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onRemoveItem(item.id);
                    }}
                    title="Remove from batch"
                    className="rounded bg-zinc-900/90 p-1 text-zinc-300 hover:bg-red-900 hover:text-white border border-zinc-700 cursor-pointer"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>

                <div className="absolute inset-x-0 bottom-0 bg-zinc-950/85 px-1.5 py-1 text-[10px] text-zinc-200 truncate">
                  {item.name}
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Batch Actions */}
      <div className="flex shrink-0 flex-col items-end justify-center gap-2 pl-2">
        <button
          type="button"
          disabled={!profile || items.length === 0 || exportProgress !== null}
          onClick={onExportAllZip}
          className="inline-flex items-center gap-2 rounded-lg bg-zinc-100 px-3.5 py-2 text-xs font-semibold text-zinc-900 hover:bg-white disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
        >
          <Archive className="h-3.5 w-3.5" />
          {exportProgress
            ? `${exportProgress.completed}/${exportProgress.total}`
            : `Export All (.zip)`}
        </button>

        {items.length > 0 && !exportProgress && (
          <button
            type="button"
            onClick={onClearItems}
            className="inline-flex items-center gap-1 text-[11px] text-zinc-400 hover:text-zinc-200 cursor-pointer"
          >
            <Trash2 className="h-3 w-3" />
            Clear Queue ({items.length})
          </button>
        )}

        {exportProgress && (
          <div className="w-36">
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
              <div
                className="h-full bg-emerald-400 transition-all"
                style={{
                  width: `${Math.round(
                    (exportProgress.completed / Math.max(1, exportProgress.total)) *
                      100
                  )}%`,
                }}
              />
            </div>
            <div className="mt-0.5 truncate text-[10px] text-zinc-400">
              {exportProgress.label}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
