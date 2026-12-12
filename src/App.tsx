import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Columns2,
  Crosshair,
  Download,
  Eye,
  Grid3X3,
  Layers,
  Loader2,
  Maximize2,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Upload,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  BatchItem,
  CalibrationProfile,
  CardLayoutPreference,
  DetectionResult,
  ExportFormat,
  ExportOptions,
  Point2D,
  RenderSettings,
  ViewerMode,
  WorkspaceMode,
} from './types/calibration';
import type { WorkerRequest, WorkerResponse } from './workers/calibration.worker';
import { parseAndValidateProfile } from './color/profile';
import {
  buildCalibratedFilename,
  exportBatchZip,
  exportCalibratedImage,
  triggerBlobDownload,
} from './renderer/exporter';
import {
  createThumbnailUrl,
  decodeImageFile,
  extractProxyImageData,
  isSupportedImageFile,
} from './utils/imageLoader';
import { BatchQueue } from './components/BatchQueue';
import { ComparisonViewer } from './components/ComparisonViewer';
import { DropZone } from './components/DropZone';
import { ProfilePanel } from './components/ProfilePanel';

const DEFAULT_RENDER_SETTINGS: RenderSettings = {
  strength: 1.0,
  applyToneCurve: true,
};

const DEFAULT_EXPORT_OPTIONS: ExportOptions = {
  format: 'image/jpeg',
  quality: 0.92,
};

export default function App() {
  const workerRef = useRef<Worker | null>(null);
  const nextReqIdRef = useRef(1);
  const replaceInputRef = useRef<HTMLInputElement>(null);

  const [workspaceMode, setWorkspaceMode] = useState<WorkspaceMode>('single');
  const [viewerMode, setViewerMode] = useState<ViewerMode>('wiper');

  // Reference / Single image state
  const [refImageId, setRefImageId] = useState<string>('');
  const [refImageName, setRefImageName] = useState<string | null>(null);
  const [refBitmap, setRefBitmap] = useState<ImageBitmap | null>(null);
  const [refThumbUrl, setRefThumbUrl] = useState<string | null>(null);
  const [detection, setDetection] = useState<DetectionResult | null>(null);
  const [profile, setProfile] = useState<CalibrationProfile | null>(null);

  // Batch state
  const [batchItems, setBatchItems] = useState<BatchItem[]>([]);
  const [selectedBatchId, setSelectedBatchId] = useState<string | null>(null);
  const [viewingBatchTarget, setViewingBatchTarget] = useState(false);
  const [batchTargetBitmap, setBatchTargetBitmap] = useState<ImageBitmap | null>(null);

  // Controls & overlays
  const [renderSettings, setRenderSettings] = useState<RenderSettings>(
    DEFAULT_RENDER_SETTINGS
  );
  const [layoutPreference, setLayoutPreference] =
    useState<CardLayoutPreference>('auto');
  const [showCardOutline, setShowCardOutline] = useState(true);
  const [showPatchGrid, setShowPatchGrid] = useState(false);
  const [adjustMode, setAdjustMode] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<Point2D>({ x: 0, y: 0 });

  // Export & status
  const [exportOptions, setExportOptions] = useState<ExportOptions>(
    DEFAULT_EXPORT_OPTIONS
  );
  const [showExportMenu, setShowExportMenu] = useState(false);
  const [isDetecting, setIsDetecting] = useState(false);
  const [isExportingSingle, setIsExportingSingle] = useState(false);
  const [batchExportProgress, setBatchExportProgress] = useState<{
    completed: number;
    total: number;
    label: string;
  } | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);

  // Initialize calibration Web Worker
  useEffect(() => {
    const worker = new Worker(
      new URL('./workers/calibration.worker.ts', import.meta.url),
      { type: 'module' }
    );
    workerRef.current = worker;

    worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      const msg = event.data;
      if (msg.type === 'error') {
        setIsDetecting(false);
        setStatusError(msg.message);
        return;
      }
      if (msg.type === 'result') {
        setIsDetecting(false);
        setDetection(msg.detection);
        setProfile(msg.profile);
        setStatusError(null);
      }
    };

    return () => {
      worker.terminate();
      workerRef.current = null;
    };
  }, []);

  // Load selected batch target bitmap when active
  useEffect(() => {
    let cancelled = false;
    if (workspaceMode !== 'batch' || !viewingBatchTarget || !selectedBatchId) {
      setBatchTargetBitmap((prev) => {
        prev?.close();
        return null;
      });
      return;
    }

    const item = batchItems.find((b) => b.id === selectedBatchId);
    if (!item) return;

    decodeImageFile(item.file)
      .then((bmp) => {
        if (cancelled) {
          bmp.close();
          return;
        }
        setBatchTargetBitmap((prev) => {
          prev?.close();
          return bmp;
        });
        setZoom(1);
        setPan({ x: 0, y: 0 });
      })
      .catch((err) => {
        if (!cancelled) {
          setStatusError(err instanceof Error ? err.message : String(err));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [workspaceMode, viewingBatchTarget, selectedBatchId, batchItems]);

  const sendWorkerMessage = useCallback((req: WorkerRequest, transfer?: Transferable[]) => {
    if (!workerRef.current) return;
    if (transfer && transfer.length > 0) {
      workerRef.current.postMessage(req, transfer);
    } else {
      workerRef.current.postMessage(req);
    }
  }, []);

  const loadReferenceImage = useCallback(
    async (file: File, prefOverride?: CardLayoutPreference) => {
      setStatusError(null);
      setIsDetecting(true);
      setAdjustMode(false);
      try {
        const bitmap = await decodeImageFile(file);
        const thumbUrl = await createThumbnailUrl(bitmap);
        const proxy = extractProxyImageData(bitmap, 1200);
        const imageId = `img-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

        setRefBitmap((prev) => {
          prev?.close();
          return bitmap;
        });
        setRefThumbUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev);
          return thumbUrl;
        });
        setRefImageId(imageId);
        setRefImageName(file.name);
        setViewingBatchTarget(false);
        setZoom(1);
        setPan({ x: 0, y: 0 });

        const reqId = nextReqIdRef.current++;
        const copyBuffer = proxy.rgba.slice().buffer;
        sendWorkerMessage(
          {
            type: 'detect-and-solve',
            requestId: reqId,
            imageId,
            imageName: file.name,
            rgbaBuffer: copyBuffer,
            width: proxy.width,
            height: proxy.height,
            layoutPreference: prefOverride ?? layoutPreference,
          },
          [copyBuffer]
        );
      } catch (err) {
        setIsDetecting(false);
        setStatusError(err instanceof Error ? err.message : String(err));
      }
    },
    [layoutPreference, sendWorkerMessage]
  );

  const addBatchFiles = useCallback(async (files: File[]) => {
    const validFiles = files.filter(isSupportedImageFile);
    if (validFiles.length === 0) {
      setStatusError('No supported JPEG, PNG, or WebP files found.');
      return;
    }

    const newItems: BatchItem[] = [];
    for (const file of validFiles) {
      try {
        const bmp = await decodeImageFile(file);
        const thumbUrl = await createThumbnailUrl(bmp);
        newItems.push({
          id: `batch-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          file,
          name: file.name,
          width: bmp.width,
          height: bmp.height,
          thumbnailUrl: thumbUrl,
          status: 'ready',
        });
        bmp.close();
      } catch {
        // skip unreadable file
      }
    }

    if (newItems.length > 0) {
      setBatchItems((prev) => [...prev, ...newItems]);
      setSelectedBatchId((prev) => prev ?? newItems[0].id);
      setViewingBatchTarget(true);
    }
  }, []);

  const handleImportProfile = useCallback(async (file: File) => {
    try {
      const text = await file.text();
      const loaded = parseAndValidateProfile(text);
      setProfile(loaded);
      setLayoutPreference(loaded.layout);
      setStatusError(null);
      setWorkspaceMode('batch');
      if (batchItems.length > 0) {
        setViewingBatchTarget(true);
      }
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : String(err));
    }
  }, [batchItems.length]);

  const handleLayoutPreferenceChange = (pref: CardLayoutPreference) => {
    setLayoutPreference(pref);
    if (refBitmap && refImageId && detection) {
      setIsDetecting(true);
      const reqId = nextReqIdRef.current++;
      sendWorkerMessage({
        type: 'resamp-and-solve',
        requestId: reqId,
        imageId: refImageId,
        imageName: refImageName ?? 'reference',
        corners: detection.corners,
        layoutPreference: pref,
      });
    }
  };

  const handleCornersChange = (
    corners: [Point2D, Point2D, Point2D, Point2D],
    commit: boolean
  ) => {
    setDetection((prev) => (prev ? { ...prev, corners } : prev));
    if (commit && refImageId) {
      setIsDetecting(true);
      const reqId = nextReqIdRef.current++;
      sendWorkerMessage({
        type: 'resamp-and-solve',
        requestId: reqId,
        imageId: refImageId,
        imageName: refImageName ?? 'reference',
        corners,
        layoutPreference,
      });
    }
  };

  const handleExportCurrentImage = async () => {
    const activeBmp =
      workspaceMode === 'batch' && viewingBatchTarget
        ? batchTargetBitmap
        : refBitmap;
    const activeName =
      workspaceMode === 'batch' && viewingBatchTarget
        ? batchItems.find((b) => b.id === selectedBatchId)?.name ?? 'calibrated'
        : refImageName ?? 'calibrated';

    if (!activeBmp || !profile) return;
    setIsExportingSingle(true);
    setStatusError(null);
    try {
      const blob = await exportCalibratedImage(
        activeBmp,
        profile,
        renderSettings,
        exportOptions
      );
      triggerBlobDownload(
        blob,
        buildCalibratedFilename(activeName, exportOptions.format)
      );
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsExportingSingle(false);
      setShowExportMenu(false);
    }
  };

  const handleExportBatchItem = async (item: BatchItem) => {
    if (!profile) return;
    setStatusError(null);
    try {
      const bmp = await decodeImageFile(item.file);
      try {
        const blob = await exportCalibratedImage(
          bmp,
          profile,
          renderSettings,
          exportOptions
        );
        triggerBlobDownload(
          blob,
          buildCalibratedFilename(item.name, exportOptions.format)
        );
      } finally {
        bmp.close();
      }
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleExportAllZip = async () => {
    if (!profile || batchItems.length === 0) return;
    setStatusError(null);
    try {
      const zipBlob = await exportBatchZip(
        batchItems,
        profile,
        renderSettings,
        exportOptions,
        (completed, total, label) =>
          setBatchExportProgress({ completed, total, label })
      );
      triggerBlobDownload(zipBlob, 'patchy_calibrated_batch.zip');
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : String(err));
    } finally {
      setBatchExportProgress(null);
    }
  };

  const activeBitmap =
    workspaceMode === 'batch' && viewingBatchTarget
      ? batchTargetBitmap
      : refBitmap;
  const isViewingReferenceCard =
    workspaceMode === 'single' || !viewingBatchTarget;

  return (
    <div
      className="flex h-screen w-screen flex-col overflow-hidden bg-zinc-900 text-zinc-100"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        const files = Array.from(e.dataTransfer.files);
        if (files.length === 0) return;
        const jsonFile = files.find((f) => f.name.toLowerCase().endsWith('.json'));
        const imageFiles = files.filter((f) =>
          isSupportedImageFile(f)
        );
        if (jsonFile) {
          void handleImportProfile(jsonFile);
        }
        if (imageFiles.length > 0) {
          if (workspaceMode === 'batch' && profile) {
            void addBatchFiles(imageFiles);
          } else {
            void loadReferenceImage(imageFiles[0]);
            if (workspaceMode === 'batch' && imageFiles.length > 1) {
              void addBatchFiles(imageFiles.slice(1));
            }
          }
        }
      }}
    >
      {/* Top Toolbar */}
      <header className="flex h-12 shrink-0 items-center justify-between border-b border-zinc-800 bg-zinc-950 px-4">
        {/* Brand + Mode Switcher */}
        <div className="flex items-center gap-4">
          <div className="flex items-center gap-2">
            <div className="grid h-6 w-6 grid-cols-3 gap-0.5 rounded bg-zinc-800 p-1 border border-zinc-700">
              <span className="rounded-[1px] bg-amber-600" />
              <span className="rounded-[1px] bg-emerald-600" />
              <span className="rounded-[1px] bg-sky-600" />
              <span className="rounded-[1px] bg-rose-600" />
              <span className="rounded-[1px] bg-zinc-300" />
              <span className="rounded-[1px] bg-zinc-600" />
            </div>
            <span className="text-sm font-semibold tracking-tight text-zinc-100">
              Patchy
            </span>
          </div>

          <div className="flex items-center rounded-lg border border-zinc-800 bg-zinc-900 p-0.5">
            <button
              type="button"
              onClick={() => {
                setWorkspaceMode('single');
                setViewingBatchTarget(false);
              }}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                workspaceMode === 'single'
                  ? 'bg-zinc-700 text-zinc-100'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Sparkles className="h-3.5 w-3.5" />
              In-Frame
            </button>
            <button
              type="button"
              onClick={() => setWorkspaceMode('batch')}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                workspaceMode === 'batch'
                  ? 'bg-zinc-700 text-zinc-100'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Layers className="h-3.5 w-3.5" />
              Profile + Batch
            </button>
          </div>
        </div>

        {/* Center Viewer Controls */}
        <div className="flex items-center gap-2">
          {/* View Mode */}
          <div className="flex items-center rounded-lg border border-zinc-800 bg-zinc-900 p-0.5">
            <button
              type="button"
              onClick={() => setViewerMode('wiper')}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                viewerMode === 'wiper'
                  ? 'bg-zinc-700 text-zinc-100'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              Wiper
            </button>
            <button
              type="button"
              onClick={() => setViewerMode('side-by-side')}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                viewerMode === 'side-by-side'
                  ? 'bg-zinc-700 text-zinc-100'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Columns2 className="h-3.5 w-3.5" />
              Side-by-Side
            </button>
          </div>

          {/* Overlay toggles (shown when viewing reference / single card) */}
          {isViewingReferenceCard && activeBitmap && (
            <div className="flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900 p-0.5">
              <button
                type="button"
                onClick={() => setShowCardOutline((v) => !v)}
                title="Toggle Card Outline"
                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors cursor-pointer ${
                  showCardOutline
                    ? 'bg-zinc-700 text-emerald-300'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <Eye className="h-3.5 w-3.5" />
                Outline
              </button>
              <button
                type="button"
                onClick={() => setShowPatchGrid((v) => !v)}
                title="Toggle 24-Patch Grid"
                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors cursor-pointer ${
                  showPatchGrid
                    ? 'bg-zinc-700 text-zinc-100'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <Grid3X3 className="h-3.5 w-3.5" />
                Patches
              </button>
              <button
                type="button"
                onClick={() => setAdjustMode((v) => !v)}
                title="Manually Adjust 4 Card Corners"
                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors cursor-pointer ${
                  adjustMode
                    ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <Crosshair className="h-3.5 w-3.5" />
                Adjust Corners
              </button>
            </div>
          )}

          {/* Zoom Controls */}
          {activeBitmap && (
            <div className="flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 text-xs">
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(0.25, z / 1.25))}
                className="p-1 text-zinc-400 hover:text-zinc-100 cursor-pointer"
                title="Zoom Out"
              >
                <ZoomOut className="h-3.5 w-3.5" />
              </button>
              <span className="w-11 text-center font-mono text-[11px] text-zinc-300">
                {Math.round(zoom * 100)}%
              </span>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(12, z * 1.25))}
                className="p-1 text-zinc-400 hover:text-zinc-100 cursor-pointer"
                title="Zoom In"
              >
                <ZoomIn className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setZoom(1);
                  setPan({ x: 0, y: 0 });
                }}
                className="p-1 text-zinc-400 hover:text-zinc-100 cursor-pointer"
                title="Reset View"
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>

        {/* Right Actions: Open / Replace + Export */}
        <div className="flex items-center gap-2 relative">
          <button
            type="button"
            onClick={() => replaceInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-700 transition-colors cursor-pointer"
          >
            <Upload className="h-3.5 w-3.5" />
            {refBitmap ? 'New Card Photo' : 'Open Photo'}
          </button>

          <input
            ref={replaceInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void loadReferenceImage(file);
              e.target.value = '';
            }}
          />

          <div className="relative">
            <button
              type="button"
              disabled={!activeBitmap || !profile || isExportingSingle}
              onClick={() => setShowExportMenu((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-100 px-3 py-1.5 text-xs font-semibold text-zinc-900 hover:bg-white disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              {isExportingSingle ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              Export Image
            </button>

            {showExportMenu && (
              <div className="absolute right-0 top-10 z-50 w-64 rounded-xl border border-zinc-700 bg-zinc-900 p-3.5 shadow-2xl space-y-3">
                <div className="text-xs font-semibold text-zinc-200 flex items-center justify-between">
                  <span>Export Full Resolution</span>
                  {activeBitmap && (
                    <span className="font-mono text-[10px] text-zinc-400">
                      {activeBitmap.width}×{activeBitmap.height}
                    </span>
                  )}
                </div>

                <div>
                  <label className="block text-[11px] text-zinc-400 mb-1">
                    Format
                  </label>
                  <div className="grid grid-cols-3 gap-1 rounded-lg bg-zinc-950 p-1 border border-zinc-800">
                    {(
                      [
                        { value: 'image/jpeg', label: 'JPEG' },
                        { value: 'image/png', label: 'PNG' },
                        { value: 'image/webp', label: 'WebP' },
                      ] as { value: ExportFormat; label: string }[]
                    ).map((fmt) => (
                      <button
                        key={fmt.value}
                        type="button"
                        onClick={() =>
                          setExportOptions((prev) => ({
                            ...prev,
                            format: fmt.value,
                          }))
                        }
                        className={`rounded py-1 text-[11px] font-medium cursor-pointer ${
                          exportOptions.format === fmt.value
                            ? 'bg-zinc-700 text-zinc-100'
                            : 'text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        {fmt.label}
                      </button>
                    ))}
                  </div>
                </div>

                {exportOptions.format !== 'image/png' && (
                  <div>
                    <div className="flex justify-between text-[11px] text-zinc-400 mb-1">
                      <span>Quality</span>
                      <span className="font-mono text-zinc-200">
                        {Math.round(exportOptions.quality * 100)}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={50}
                      max={100}
                      value={Math.round(exportOptions.quality * 100)}
                      onChange={(e) =>
                        setExportOptions((prev) => ({
                          ...prev,
                          quality: Number(e.target.value) / 100,
                        }))
                      }
                      className="w-full accent-zinc-200 cursor-pointer"
                    />
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => void handleExportCurrentImage()}
                  disabled={isExportingSingle}
                  className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-zinc-100 py-2 text-xs font-semibold text-zinc-900 hover:bg-white cursor-pointer"
                >
                  <Download className="h-3.5 w-3.5" />
                  Download
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Main Content Area */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        {/* Left: Viewer + Optional Batch Strip */}
        <div className="flex flex-1 flex-col min-w-0 min-h-0">
          <main className="relative flex flex-1 items-center justify-center min-h-0 bg-zinc-900 overflow-hidden">
            {statusError && (
              <div className="absolute top-3 left-1/2 -translate-x-1/2 z-40 rounded-lg border border-red-800/70 bg-red-950/90 px-4 py-2 text-xs text-red-200 shadow-lg flex items-center gap-3">
                <span>{statusError}</span>
                <button
                  type="button"
                  onClick={() => setStatusError(null)}
                  className="text-red-300 hover:text-white font-semibold cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
            )}

            {isDetecting && (
              <div className="absolute top-3 right-3 z-40 inline-flex items-center gap-2 rounded-lg border border-zinc-700 bg-zinc-950/90 px-3 py-1.5 text-xs text-zinc-200 shadow-lg">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-400" />
                Detecting 24-patch target…
              </div>
            )}

            {activeBitmap ? (
              <ComparisonViewer
                bitmap={activeBitmap}
                profile={profile}
                detection={isViewingReferenceCard ? detection : null}
                viewerMode={viewerMode}
                renderSettings={renderSettings}
                showCardOutline={isViewingReferenceCard && showCardOutline}
                showPatchGrid={isViewingReferenceCard && showPatchGrid}
                adjustMode={isViewingReferenceCard && adjustMode}
                zoom={zoom}
                pan={pan}
                onZoomChange={setZoom}
                onPanChange={setPan}
                onCornersChange={handleCornersChange}
              />
            ) : workspaceMode === 'batch' && profile ? (
              <div className="p-6 flex items-center justify-center w-full h-full">
                <DropZone
                  title="Drop Target Photos for Batch Calibration"
                  subtitle={`Active profile "${profile.name}" is ready. Drop multiple JPEG, PNG, or WebP photos to preview and export them.`}
                  multiple
                  onImageFiles={(files) => void addBatchFiles(files)}
                />
              </div>
            ) : (
              <div className="p-6 flex items-center justify-center w-full h-full">
                <DropZone
                  title={
                    workspaceMode === 'single'
                      ? 'Drop a Photo Containing a 24-Patch Color Card'
                      : 'Drop a Reference Color Card Photo (or Saved Profile)'
                  }
                  subtitle={
                    workspaceMode === 'single'
                      ? 'Automatic card detection handles full-frame, small-in-frame, rotated, and Datacolor SpyderCHECKR 24 charts.'
                      : 'Build a reusable profile from a dedicated target photo, then calibrate an entire batch of images.'
                  }
                  onImageFiles={(files) => void loadReferenceImage(files[0])}
                  onProfileFile={(file) => void handleImportProfile(file)}
                />
              </div>
            )}

            {/* Quick hint bar when adjustMode is active */}
            {adjustMode && isViewingReferenceCard && activeBitmap && (
              <div className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 z-30 rounded-full border border-amber-500/40 bg-zinc-950/90 px-4 py-1.5 text-xs text-amber-200 shadow-lg flex items-center gap-2">
                <Maximize2 className="h-3.5 w-3.5" />
                Drag the 4 amber corner handles onto the outer edges of the 24-patch grid
              </div>
            )}
          </main>

          {workspaceMode === 'batch' && (
            <BatchQueue
              referenceName={refImageName}
              referenceThumbUrl={refThumbUrl}
              isViewingReference={isViewingReferenceCard}
              profile={profile}
              items={batchItems}
              selectedItemId={selectedBatchId}
              exportProgress={batchExportProgress}
              onSelectReference={() => {
                setViewingBatchTarget(false);
                setZoom(1);
                setPan({ x: 0, y: 0 });
              }}
              onSelectItem={(id) => {
                setSelectedBatchId(id);
                setViewingBatchTarget(true);
              }}
              onAddFiles={(files) => void addBatchFiles(files)}
              onRemoveItem={(id) => {
                setBatchItems((prev) => {
                  const target = prev.find((p) => p.id === id);
                  if (target?.thumbnailUrl) URL.revokeObjectURL(target.thumbnailUrl);
                  const remaining = prev.filter((p) => p.id !== id);
                  if (selectedBatchId === id) {
                    setSelectedBatchId(remaining[0]?.id ?? null);
                    if (remaining.length === 0) setViewingBatchTarget(false);
                  }
                  return remaining;
                });
              }}
              onClearItems={() => {
                batchItems.forEach((b) => {
                  if (b.thumbnailUrl) URL.revokeObjectURL(b.thumbnailUrl);
                });
                setBatchItems([]);
                setSelectedBatchId(null);
                setViewingBatchTarget(false);
              }}
              onExportItem={(item) => void handleExportBatchItem(item)}
              onExportAllZip={() => void handleExportAllZip()}
            />
          )}
        </div>

        {/* Right: Profile & Diagnostics Panel */}
        <ProfilePanel
          profile={profile}
          detection={detection}
          renderSettings={renderSettings}
          layoutPreference={layoutPreference}
          isBatchMode={workspaceMode === 'batch'}
          onRenderSettingsChange={setRenderSettings}
          onLayoutPreferenceChange={handleLayoutPreferenceChange}
          onImportProfileFile={(file) => void handleImportProfile(file)}
          onUseInBatchMode={() => {
            setWorkspaceMode('batch');
            setViewingBatchTarget(false);
          }}
        />
      </div>
    </div>
  );
}
