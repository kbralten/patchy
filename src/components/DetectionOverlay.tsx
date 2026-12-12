import React, { useRef, useState } from 'react';
import type {
  CalibrationProfile,
  DetectionResult,
  Point2D,
} from '../types/calibration';

interface DetectionOverlayProps {
  detection: DetectionResult;
  profile: CalibrationProfile | null;
  imageWidth: number;
  imageHeight: number;
  showCardOutline: boolean;
  showPatchGrid: boolean;
  adjustMode: boolean;
  applyToneCurve: boolean;
  onCornersChange?: (
    corners: [Point2D, Point2D, Point2D, Point2D],
    commit: boolean
  ) => void;
}

const CORNER_LABELS = ['TL (1)', 'TR', 'BR', 'BL'];

function rgbCss(rgb: [number, number, number]): string {
  return `rgb(${Math.round(rgb[0])}, ${Math.round(rgb[1])}, ${Math.round(rgb[2])})`;
}

export const DetectionOverlay: React.FC<DetectionOverlayProps> = ({
  detection,
  profile,
  imageWidth,
  imageHeight,
  showCardOutline,
  showPatchGrid,
  adjustMode,
  applyToneCurve,
  onCornersChange,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [draggingIdx, setDraggingIdx] = useState<number | null>(null);
  const [hoveredPatchIdx, setHoveredPatchIdx] = useState<number | null>(null);

  if (!showCardOutline && !showPatchGrid && !adjustMode) {
    return null;
  }

  const corners = detection.corners;
  const toPx = (p: Point2D) => ({
    x: p.x * imageWidth,
    y: p.y * imageHeight,
  });

  const cornerPts = corners.map(toPx);
  const quadPointsStr = cornerPts.map((p) => `${p.x},${p.y}`).join(' ');

  const getNormalizedFromPointer = (clientX: number, clientY: number): Point2D => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) {
      return { x: 0.5, y: 0.5 };
    }
    return {
      x: Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (clientY - rect.top) / rect.height)),
    };
  };

  const handleCornerPointerDown = (
    idx: number,
    e: React.PointerEvent<HTMLDivElement>
  ) => {
    if (!adjustMode) return;
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setDraggingIdx(idx);
  };

  const handleCornerPointerMove = (
    idx: number,
    e: React.PointerEvent<HTMLDivElement>
  ) => {
    if (draggingIdx !== idx || !onCornersChange) return;
    e.preventDefault();
    e.stopPropagation();
    const pt = getNormalizedFromPointer(e.clientX, e.clientY);
    const next = [...corners] as [Point2D, Point2D, Point2D, Point2D];
    next[idx] = pt;
    onCornersChange(next, false);
  };

  const handleCornerPointerUp = (
    idx: number,
    e: React.PointerEvent<HTMLDivElement>
  ) => {
    if (draggingIdx !== idx) return;
    e.preventDefault();
    e.stopPropagation();
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {
      // ignore if already released
    }
    setDraggingIdx(null);
    if (onCornersChange) {
      const pt = getNormalizedFromPointer(e.clientX, e.clientY);
      const next = [...corners] as [Point2D, Point2D, Point2D, Point2D];
      next[idx] = pt;
      onCornersChange(next, true);
    }
  };

  const hoveredPatch =
    hoveredPatchIdx !== null && profile?.patches[hoveredPatchIdx]
      ? profile.patches[hoveredPatchIdx]
      : null;

  return (
    <div
      ref={containerRef}
      className="absolute inset-0 pointer-events-none select-none"
    >
      <svg
        viewBox={`0 0 ${imageWidth} ${imageHeight}`}
        preserveAspectRatio="none"
        className="h-full w-full overflow-visible"
      >
        {(showCardOutline || adjustMode) && (
          <>
            <polygon
              points={quadPointsStr}
              fill="none"
              stroke="rgba(0, 0, 0, 0.75)"
              strokeWidth={4}
              vectorEffect="non-scaling-stroke"
            />
            <polygon
              points={quadPointsStr}
              fill={adjustMode ? 'rgba(255, 255, 255, 0.04)' : 'none'}
              stroke={
                detection.detected
                  ? '#10b981'
                  : adjustMode
                  ? '#f59e0b'
                  : '#ef4444'
              }
              strokeWidth={2}
              strokeDasharray={detection.detected ? undefined : '6 4'}
              vectorEffect="non-scaling-stroke"
            />
          </>
        )}

        {showPatchGrid &&
          detection.patchQuads.map((quad, idx) => {
            const pts = quad.map(toPx).map((p) => `${p.x},${p.y}`).join(' ');
            const center = detection.patchCenters[idx];
            const cp = center ? toPx(center) : null;
            const patch = profile?.patches[idx];
            const de = patch
              ? applyToneCurve
                ? patch.deltaEAfter
                : patch.deltaEAfterMatrixOnly
              : null;

            return (
              <g
                key={idx}
                className="pointer-events-auto cursor-crosshair"
                onMouseEnter={() => setHoveredPatchIdx(idx)}
                onMouseLeave={() =>
                  setHoveredPatchIdx((prev) => (prev === idx ? null : prev))
                }
              >
                <polygon
                  points={pts}
                  fill="rgba(255, 255, 255, 0.01)"
                  stroke={
                    hoveredPatchIdx === idx
                      ? '#ffffff'
                      : 'rgba(255, 255, 255, 0.55)'
                  }
                  strokeWidth={hoveredPatchIdx === idx ? 2 : 1}
                  vectorEffect="non-scaling-stroke"
                />
                {cp && patch && de !== null && (
                  <circle
                    cx={cp.x}
                    cy={cp.y}
                    r={Math.max(3, Math.min(imageWidth, imageHeight) * 0.004)}
                    fill={
                      de < 2.5
                        ? '#10b981'
                        : de < 5
                        ? '#f59e0b'
                        : '#ef4444'
                    }
                    stroke="#18181b"
                    strokeWidth={1}
                    vectorEffect="non-scaling-stroke"
                  />
                )}
              </g>
            );
          })}
      </svg>

      {/* Corner indicators / draggable handles */}
      {(showCardOutline || adjustMode) &&
        corners.map((c, idx) => (
          <div
            key={idx}
            onPointerDown={(e) => handleCornerPointerDown(idx, e)}
            onPointerMove={(e) => handleCornerPointerMove(idx, e)}
            onPointerUp={(e) => handleCornerPointerUp(idx, e)}
            style={{
              left: `${c.x * 100}%`,
              top: `${c.y * 100}%`,
              transform: 'translate(-50%, -50%)',
            }}
            className={`absolute flex items-center justify-center ${
              adjustMode
                ? 'pointer-events-auto h-5 w-5 rounded-full border-2 border-zinc-900 bg-amber-400 shadow-md cursor-grab active:cursor-grabbing hover:scale-125 transition-transform'
                : 'h-2.5 w-2.5 rounded-full border border-zinc-900 bg-emerald-400'
            }`}
          >
            {(adjustMode || idx === 0) && (
              <span
                className="pointer-events-none absolute -top-5 whitespace-nowrap rounded bg-zinc-950/90 px-1.5 py-0.5 text-[10px] font-medium text-zinc-100 border border-zinc-700"
              >
                {CORNER_LABELS[idx]}
              </span>
            )}
          </div>
        ))}

      {/* Hovered patch ΔE tooltip */}
      {hoveredPatch && detection.patchCenters[hoveredPatch.index] && (
        <div
          style={{
            left: `${Math.min(
              85,
              Math.max(15, detection.patchCenters[hoveredPatch.index].x * 100)
            )}%`,
            top: `${Math.max(
              8,
              detection.patchCenters[hoveredPatch.index].y * 100 - 4
            )}%`,
            transform: 'translate(-50%, -100%)',
          }}
          className="pointer-events-none absolute z-30 rounded-lg border border-zinc-700 bg-zinc-900/95 px-2.5 py-2 text-xs text-zinc-100 shadow-xl backdrop-blur-sm min-w-[175px]"
        >
          <div className="font-medium text-zinc-100 flex items-center justify-between gap-3">
            <span>
              #{hoveredPatch.index + 1} {hoveredPatch.name}
            </span>
          </div>
          <div className="mt-1.5 flex items-center gap-2">
            <div className="flex items-center gap-1">
              <span
                className="inline-block h-3.5 w-3.5 rounded-sm border border-zinc-600"
                style={{ backgroundColor: rgbCss(hoveredPatch.sampledSrgb) }}
                title="Sampled"
              />
              <span className="text-zinc-400">→</span>
              <span
                className="inline-block h-3.5 w-3.5 rounded-sm border border-zinc-600"
                style={{
                  backgroundColor: rgbCss(
                    applyToneCurve
                      ? hoveredPatch.calibratedSrgb
                      : hoveredPatch.calibratedMatrixOnlySrgb
                  ),
                }}
                title="Calibrated"
              />
              <span className="text-zinc-400">vs</span>
              <span
                className="inline-block h-3.5 w-3.5 rounded-sm border border-zinc-600"
                style={{ backgroundColor: rgbCss(hoveredPatch.targetSrgb) }}
                title="Target"
              />
            </div>
          </div>
          <div className="mt-1 text-[11px] text-zinc-400">
            ΔE₀₀: {hoveredPatch.deltaEBefore.toFixed(2)} →{' '}
            <span className="font-semibold text-emerald-400">
              {(applyToneCurve
                ? hoveredPatch.deltaEAfter
                : hoveredPatch.deltaEAfterMatrixOnly
              ).toFixed(2)}
            </span>
          </div>
        </div>
      )}
    </div>
  );
};
