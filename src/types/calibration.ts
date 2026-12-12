export type Point2D = {
  x: number;
  y: number;
};

export type Vec3 = [number, number, number];

export type CardLayout = 'standard' | 'flipped-1-3';
export type CardLayoutPreference = 'auto' | CardLayout;

export interface ReferencePatch {
  index: number;
  row: number;
  col: number;
  name: string;
  lab: Vec3;
  targetLinearRgb: Vec3;
  targetSrgb: Vec3;
}

export interface PatchMeasurement {
  index: number;
  row: number;
  col: number;
  name: string;
  targetLab: Vec3;
  targetSrgb: Vec3;
  sampledSrgb: Vec3;
  calibratedSrgb: Vec3;
  calibratedMatrixOnlySrgb: Vec3;
  deltaEBefore: number;
  deltaEAfter: number;
  deltaEAfterMatrixOnly: number;
}

export interface DetectionResult {
  detected: boolean;
  confidence: number;
  layout: CardLayout;
  /** Normalized [0..1] outer card corners in canonical order: [TL, TR, BR, BL] */
  corners: [Point2D, Point2D, Point2D, Point2D];
  /** Normalized [0..1] centers of all 24 patches (6x4 row-major) */
  patchCenters: Point2D[];
  /** Normalized [0..1] quads of all 24 patches [TL, TR, BR, BL] */
  patchQuads: [Point2D, Point2D, Point2D, Point2D][];
  /** Sampled sRGB [0..255] values for the 24 patches */
  sampledSrgb: Vec3[];
  /** Per-patch trimmed RGB standard deviation */
  patchStdDevs: number[];
  /** Quick post-WB mean ΔE2000 from disambiguation */
  meanPostWbDeltaE: number;
  /** Debug/diagnostics message */
  reason?: string;
}

export interface CalibrationStats {
  meanDeltaEBefore: number;
  maxDeltaEBefore: number;
  meanDeltaEAfter: number;
  maxDeltaEAfter: number;
  meanDeltaEAfterMatrixOnly: number;
  maxDeltaEAfterMatrixOnly: number;
}

export interface CalibrationProfile {
  version: 1;
  id: string;
  name: string;
  createdAt: string;
  layout: CardLayout;
  sourceImageName?: string;
  /** Per-channel linear RGB white balance gains [gR, gG, gB] */
  whiteBalance: Vec3;
  /** 3x3 Color Correction Matrix in row-major order (length 9) */
  ccm: number[];
  /** 256-entry 1D neutral tone curve LUT in sRGB-encoded [0..1] space */
  toneLut: number[];
  stats: CalibrationStats;
  patches: PatchMeasurement[];
}

export interface RenderSettings {
  /** Blend strength [0..1] between original and calibrated */
  strength: number;
  /** Whether to apply the 1D neutral tone curve LUT */
  applyToneCurve: boolean;
}

export type ExportFormat = 'image/png' | 'image/jpeg' | 'image/webp';

export interface ExportOptions {
  format: ExportFormat;
  quality: number; // 0..1 for JPEG / WebP
}

export type WorkspaceMode = 'single' | 'batch';
export type ViewerMode = 'wiper' | 'side-by-side';

export interface BatchItem {
  id: string;
  file: File;
  name: string;
  width: number;
  height: number;
  thumbnailUrl: string;
  status: 'ready' | 'exporting' | 'done' | 'error';
  error?: string;
}
