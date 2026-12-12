import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { MoveHorizontal } from 'lucide-react';
import type {
  CalibrationProfile,
  DetectionResult,
  Point2D,
  RenderSettings,
  ViewerMode,
} from '../types/calibration';
import { WebGLCalibrator } from '../renderer/webglCalibrator';
import { DetectionOverlay } from './DetectionOverlay';

interface ComparisonViewerProps {
  bitmap: ImageBitmap;
  profile: CalibrationProfile | null;
  detection: DetectionResult | null;
  viewerMode: ViewerMode;
  renderSettings: RenderSettings;
  showCardOutline: boolean;
  showPatchGrid: boolean;
  adjustMode: boolean;
  zoom: number;
  pan: Point2D;
  onZoomChange: (zoom: number) => void;
  onPanChange: (pan: Point2D) => void;
  onCornersChange?: (
    corners: [Point2D, Point2D, Point2D, Point2D],
    commit: boolean
  ) => void;
}

export const ComparisonViewer: React.FC<ComparisonViewerProps> = ({
  bitmap,
  profile,
  detection,
  viewerMode,
  renderSettings,
  showCardOutline,
  showPatchGrid,
  adjustMode,
  zoom,
  pan,
  onZoomChange,
  onPanChange,
  onCornersChange,
}) => {
  const viewportRef = useRef<HTMLDivElement>(null);
  const origCanvasRef = useRef<HTMLCanvasElement>(null);
  const calCanvasRef = useRef<HTMLCanvasElement>(null);
  const calibratorRef = useRef<WebGLCalibrator | null>(null);

  const [viewportSize, setViewportSize] = useState({ width: 800, height: 600 });
  const [splitPos, setSplitPos] = useState(0.5);
  const [isDraggingSplit, setIsDraggingSplit] = useState(false);
  const [isPanning, setIsPanning] = useState(false);
  const panStartRef = useRef<{ x: number; y: number; panX: number; panY: number }>({
    x: 0,
    y: 0,
    panX: 0,
    panY: 0,
  });

  // Measure viewport container
  useLayoutEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        setViewportSize({ width, height });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Initialize WebGL2 calibrator when calibrated canvas mounts
  useEffect(() => {
    const canvas = calCanvasRef.current;
    if (!canvas) return;
    const cal = new WebGLCalibrator(canvas);
    calibratorRef.current = cal;
    return () => {
      cal.dispose();
      calibratorRef.current = null;
    };
  }, [viewerMode]);

  // Upload bitmap to original 2D canvas and calibrated WebGL2 canvas
  useEffect(() => {
    const origCanvas = origCanvasRef.current;
    if (origCanvas) {
      // Clamp preview canvas dimensions to safe GPU limit if gigantic
      const maxDim = calibratorRef.current?.getMaxTextureSize() ?? 4096;
      const scale = Math.min(
        1,
        maxDim / Math.max(bitmap.width, bitmap.height)
      );
      const pw = Math.max(1, Math.round(bitmap.width * scale));
      const ph = Math.max(1, Math.round(bitmap.height * scale));
      origCanvas.width = pw;
      origCanvas.height = ph;
      const ctx = origCanvas.getContext('2d');
      ctx?.drawImage(bitmap, 0, 0, pw, ph);

      calibratorRef.current?.setImage(bitmap, pw, ph);
      calibratorRef.current?.render(profile, renderSettings);
    }
  }, [bitmap, viewerMode]);

  // Re-render WebGL2 shader instantaneously whenever profile or renderSettings change
  useEffect(() => {
    calibratorRef.current?.render(profile, renderSettings);
  }, [profile, renderSettings]);

  // Compute fitted display box inside pane
  const paneWidth =
    viewerMode === 'side-by-side'
      ? Math.max(1, (viewportSize.width - 12) / 2)
      : Math.max(1, viewportSize.width);
  const paneHeight = Math.max(1, viewportSize.height);
  const pad = 24;
  const availW = Math.max(60, paneWidth - pad * 2);
  const availH = Math.max(60, paneHeight - pad * 2);
  const fitScale = Math.min(availW / bitmap.width, availH / bitmap.height);
  const baseW = bitmap.width * fitScale;
  const baseH = bitmap.height * fitScale;

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    const nextZoom = Math.max(0.25, Math.min(12, zoom * factor));
    if (nextZoom === zoom) return;

    const rect = e.currentTarget.getBoundingClientRect();
    const cx = e.clientX - rect.left - rect.width / 2;
    const cy = e.clientY - rect.top - rect.height / 2;
    const ratio = nextZoom / zoom;

    onZoomChange(nextZoom);
    onPanChange({
      x: cx - (cx - pan.x) * ratio,
      y: cy - (cy - pan.y) * ratio,
    });
  };

  const startPan = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || isDraggingSplit) return;
    setIsPanning(true);
    panStartRef.current = {
      x: e.clientX,
      y: e.clientY,
      panX: pan.x,
      panY: pan.y,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const movePan = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isPanning) return;
    onPanChange({
      x: panStartRef.current.panX + (e.clientX - panStartRef.current.x),
      y: panStartRef.current.panY + (e.clientY - panStartRef.current.y),
    });
  };

  const endPan = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isPanning) return;
    setIsPanning(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  const imageTransformStyle: React.CSSProperties = {
    width: `${baseW}px`,
    height: `${baseH}px`,
    transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
    transformOrigin: 'center center',
  };

  const overlayEl = detection && (
    <DetectionOverlay
      detection={detection}
      profile={profile}
      imageWidth={bitmap.width}
      imageHeight={bitmap.height}
      showCardOutline={showCardOutline}
      showPatchGrid={showPatchGrid}
      adjustMode={adjustMode}
      applyToneCurve={renderSettings.applyToneCurve}
      onCornersChange={onCornersChange}
    />
  );

  if (viewerMode === 'side-by-side') {
    return (
      <div
        ref={viewportRef}
        className="relative flex h-full w-full gap-3 overflow-hidden bg-zinc-950 p-1.5 select-none"
      >
        {/* Left Pane: Original */}
        <div
          onWheel={handleWheel}
          onPointerDown={startPan}
          onPointerMove={movePan}
          onPointerUp={endPan}
          className="relative flex flex-1 items-center justify-center overflow-hidden rounded-lg bg-zinc-900 border border-zinc-800 cursor-grab active:cursor-grabbing"
        >
          <span className="pointer-events-none absolute left-3 top-3 z-20 rounded bg-zinc-950/80 px-2 py-0.5 text-[11px] font-medium tracking-wide text-zinc-300 border border-zinc-700/70">
            ORIGINAL
          </span>
          <div className="relative shrink-0" style={imageTransformStyle}>
            <canvas
              ref={origCanvasRef}
              className="block h-full w-full"
            />
            {overlayEl}
          </div>
        </div>

        {/* Right Pane: Calibrated */}
        <div
          onWheel={handleWheel}
          onPointerDown={startPan}
          onPointerMove={movePan}
          onPointerUp={endPan}
          className="relative flex flex-1 items-center justify-center overflow-hidden rounded-lg bg-zinc-900 border border-zinc-800 cursor-grab active:cursor-grabbing"
        >
          <span className="pointer-events-none absolute left-3 top-3 z-20 rounded bg-zinc-950/80 px-2 py-0.5 text-[11px] font-medium tracking-wide text-emerald-300 border border-zinc-700/70">
            CALIBRATED
          </span>
          <div className="relative shrink-0" style={imageTransformStyle}>
            <canvas
              ref={calCanvasRef}
              className="block h-full w-full"
            />
            {overlayEl}
          </div>
        </div>
      </div>
    );
  }

  // Wiper Overlay Mode
  return (
    <div
      ref={viewportRef}
      onWheel={handleWheel}
      onPointerDown={startPan}
      onPointerMove={(e) => {
        if (isDraggingSplit && viewportRef.current) {
          const rect = viewportRef.current.getBoundingClientRect();
          const frac = Math.max(
            0.02,
            Math.min(0.98, (e.clientX - rect.left) / rect.width)
          );
          setSplitPos(frac);
          return;
        }
        movePan(e);
      }}
      onPointerUp={(e) => {
        if (isDraggingSplit) {
          setIsDraggingSplit(false);
          try {
            e.currentTarget.releasePointerCapture(e.pointerId);
          } catch {
            // ignore
          }
          return;
        }
        endPan(e);
      }}
      className="relative flex h-full w-full items-center justify-center overflow-hidden bg-zinc-900 select-none cursor-grab active:cursor-grabbing"
    >
      <span className="pointer-events-none absolute left-3 top-3 z-20 rounded bg-zinc-950/80 px-2 py-0.5 text-[11px] font-medium tracking-wide text-zinc-300 border border-zinc-700/70">
        ORIGINAL
      </span>
      <span className="pointer-events-none absolute right-3 top-3 z-20 rounded bg-zinc-950/80 px-2 py-0.5 text-[11px] font-medium tracking-wide text-emerald-300 border border-zinc-700/70">
        CALIBRATED
      </span>

      <div className="relative shrink-0" style={imageTransformStyle}>
        <canvas ref={origCanvasRef} className="block h-full w-full" />
        {/* Calibrated overlay clipped cleanly along viewport split position */}
        <canvas
          ref={calCanvasRef}
          className="pointer-events-none absolute inset-0 block h-full w-full"
          style={{
            clipPath: (() => {
              // Convert viewport splitPos (in container pixels) to normalized [0..100%] inside image box
              const splitPxFromCenter =
                (splitPos - 0.5) * viewportSize.width;
              const imgLeftFromCenter = pan.x - (baseW * zoom) / 2;
              const relX =
                (splitPxFromCenter - imgLeftFromCenter) /
                Math.max(1, baseW * zoom);
              const pct = Math.max(0, Math.min(100, relX * 100));
              return `inset(0 0 0 ${pct}%)`;
            })(),
          }}
        />
        {overlayEl}
      </div>

      {/* Draggable Wiper Divider */}
      <div
        onPointerDown={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setIsDraggingSplit(true);
          viewportRef.current?.setPointerCapture(e.pointerId);
        }}
        style={{ left: `${splitPos * 100}%` }}
        className="absolute inset-y-0 z-30 -ml-2 w-4 flex items-center justify-center cursor-col-resize group"
        title="Drag to compare Original vs Calibrated"
      >
        <div className="h-full w-0.5 bg-zinc-200/80 shadow-[0_0_8px_rgba(0,0,0,0.8)] group-hover:bg-white" />
        <div className="absolute flex h-8 w-8 items-center justify-center rounded-full border border-zinc-600 bg-zinc-900/95 text-zinc-200 shadow-lg group-hover:border-zinc-300 group-hover:scale-105 transition-transform">
          <MoveHorizontal className="h-4 w-4" />
        </div>
      </div>
    </div>
  );
};
