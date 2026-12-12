import type {
  CalibrationProfile,
  CardLayout,
  PatchMeasurement,
  RenderSettings,
  Vec3,
} from '../types/calibration';
import {
  clamp01,
  deltaE2000,
  linearToSrgb,
  srgb255ToLabD50,
  srgb255ToLinear,
  srgbToLinear,
} from './colorSpaces';
import { getReferencePatches } from './referenceCards';

const NEUTRAL_WB_WEIGHTS = [0.6, 1.0, 1.2, 1.2, 1.0, 0.4];
const SOFT_CLIP_THRESHOLD = 0.94;
const SOFT_CLIP_HEADROOM = 1.0 - SOFT_CLIP_THRESHOLD; // 0.06

/**
 * C1 highlight soft-clipping in linear space.
 * Leaves values <= 0.94 completely undistorted (White L*=96 is ~0.900),
 * smoothly rolling off highlights toward 1.0.
 */
export function softClipLinear(x: number): number {
  if (x <= 0) return 0;
  if (x <= SOFT_CLIP_THRESHOLD) return x;
  return (
    SOFT_CLIP_THRESHOLD +
    SOFT_CLIP_HEADROOM * Math.tanh((x - SOFT_CLIP_THRESHOLD) / SOFT_CLIP_HEADROOM)
  );
}

/**
 * Solve a 3x3 linear system A * x = b using Gaussian elimination with partial pivoting.
 */
function solveLinear3x3(A: number[][], b: number[]): Vec3 {
  const M = [
    [A[0][0], A[0][1], A[0][2], b[0]],
    [A[1][0], A[1][1], A[1][2], b[1]],
    [A[2][0], A[2][1], A[2][2], b[2]],
  ];

  for (let col = 0; col < 3; col++) {
    let pivotRow = col;
    let maxVal = Math.abs(M[col][col]);
    for (let r = col + 1; r < 3; r++) {
      const val = Math.abs(M[r][col]);
      if (val > maxVal) {
        maxVal = val;
        pivotRow = r;
      }
    }
    if (pivotRow !== col) {
      const tmp = M[col];
      M[col] = M[pivotRow];
      M[pivotRow] = tmp;
    }
    const diag = M[col][col];
    if (Math.abs(diag) < 1e-12) {
      throw new Error('Degenerate matrix in 3x3 solver');
    }
    for (let r = col + 1; r < 3; r++) {
      const factor = M[r][col] / diag;
      for (let c = col; c < 4; c++) {
        M[r][c] -= factor * M[col][c];
      }
    }
  }

  const x: Vec3 = [0, 0, 0];
  for (let r = 2; r >= 0; r--) {
    let sum = M[r][3];
    for (let c = r + 1; c < 3; c++) {
      sum -= M[r][c] * x[c];
    }
    x[r] = sum / M[r][r];
  }
  return x;
}

/**
 * Fit Fritsch-Carlson monotone cubic Hermite spline (PCHIP) and sample into 256-entry LUT.
 */
function buildMonotoneToneLut(xsIn: number[], ysIn: number[]): number[] {
  const n = xsIn.length;
  const xs = [...xsIn];
  const ys = [...ysIn];

  // Ensure strictly increasing x and non-decreasing y
  for (let i = 1; i < n; i++) {
    if (xs[i] <= xs[i - 1]) {
      xs[i] = Math.min(1, xs[i - 1] + 1e-4);
    }
    if (ys[i] < ys[i - 1]) {
      ys[i] = ys[i - 1];
    }
  }

  const h = new Array<number>(n - 1);
  const delta = new Array<number>(n - 1);
  for (let i = 0; i < n - 1; i++) {
    h[i] = xs[i + 1] - xs[i];
    delta[i] = h[i] > 1e-8 ? (ys[i + 1] - ys[i]) / h[i] : 0;
  }

  const m = new Array<number>(n).fill(0);
  m[0] = delta[0];
  m[n - 1] = delta[n - 2];

  for (let i = 1; i < n - 1; i++) {
    if (delta[i - 1] * delta[i] <= 0) {
      m[i] = 0;
    } else {
      const w1 = 2 * h[i] + h[i - 1];
      const w2 = h[i] + 2 * h[i - 1];
      m[i] = (w1 + w2) / (w1 / delta[i - 1] + w2 / delta[i]);
    }
  }

  // Fritsch-Carlson monotonicity constraint
  for (let i = 0; i < n - 1; i++) {
    if (Math.abs(delta[i]) < 1e-12) {
      m[i] = 0;
      m[i + 1] = 0;
    } else {
      const alpha = m[i] / delta[i];
      const beta = m[i + 1] / delta[i];
      const normSq = alpha * alpha + beta * beta;
      if (normSq > 9) {
        const tau = 3 / Math.sqrt(normSq);
        m[i] = tau * alpha * delta[i];
        m[i + 1] = tau * beta * delta[i];
      }
    }
  }

  const lut = new Array<number>(256);
  for (let idx = 0; idx < 256; idx++) {
    const x = idx / 255;
    if (x <= xs[0]) {
      lut[idx] = clamp01(ys[0]);
      continue;
    }
    if (x >= xs[n - 1]) {
      lut[idx] = clamp01(ys[n - 1]);
      continue;
    }
    let seg = 0;
    for (let i = 0; i < n - 1; i++) {
      if (x >= xs[i] && x <= xs[i + 1]) {
        seg = i;
        break;
      }
    }
    const t = (x - xs[seg]) / h[seg];
    const t2 = t * t;
    const t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1;
    const h10 = t3 - 2 * t2 + t;
    const h01 = -2 * t3 + 3 * t2;
    const h11 = t3 - t2;
    const val =
      h00 * ys[seg] +
      h10 * h[seg] * m[seg] +
      h01 * ys[seg + 1] +
      h11 * h[seg] * m[seg + 1];
    lut[idx] = clamp01(val);
  }
  lut[0] = 0;
  lut[255] = 1;
  return lut;
}

export function sampleToneLut(lut: number[], x01: number): number {
  const x = clamp01(x01);
  const pos = x * 255;
  const lo = Math.floor(pos);
  const hi = Math.min(255, lo + 1);
  const frac = pos - lo;
  return lut[lo] * (1 - frac) + lut[hi] * frac;
}

/**
 * Apply a calibration profile to a single sRGB [0..1] pixel (CPU equivalent of WebGL2 shader).
 */
export function applyCalibrationToSrgb01(
  srgb01: Vec3,
  profile: Pick<CalibrationProfile, 'whiteBalance' | 'ccm' | 'toneLut'>,
  settings: RenderSettings
): Vec3 {
  const strength = clamp01(settings.strength);
  if (strength <= 0) return [srgb01[0], srgb01[1], srgb01[2]];

  let linR = srgbToLinear(srgb01[0]) * profile.whiteBalance[0];
  let linG = srgbToLinear(srgb01[1]) * profile.whiteBalance[1];
  let linB = srgbToLinear(srgb01[2]) * profile.whiteBalance[2];

  if (settings.applyToneCurve && profile.toneLut.length === 256) {
    const wbR = linearToSrgb(softClipLinear(linR));
    const wbG = linearToSrgb(softClipLinear(linG));
    const wbB = linearToSrgb(softClipLinear(linB));
    const yIn = 0.2126 * wbR + 0.7152 * wbG + 0.0722 * wbB;
    const yOut = sampleToneLut(profile.toneLut, yIn);
    const sc = yIn > 1e-4 ? yOut / yIn : 1;

    const lumaR = clamp01(wbR * sc);
    const lumaG = clamp01(wbG * sc);
    const lumaB = clamp01(wbB * sc);

    const perChR = sampleToneLut(profile.toneLut, wbR);
    const perChG = sampleToneLut(profile.toneLut, wbG);
    const perChB = sampleToneLut(profile.toneLut, wbB);

    linR = srgbToLinear(0.5 * (lumaR + perChR));
    linG = srgbToLinear(0.5 * (lumaG + perChG));
    linB = srgbToLinear(0.5 * (lumaB + perChB));
  }

  const m = profile.ccm;
  const cR = softClipLinear(m[0] * linR + m[1] * linG + m[2] * linB);
  const cG = softClipLinear(m[3] * linR + m[4] * linG + m[5] * linB);
  const cB = softClipLinear(m[6] * linR + m[7] * linG + m[8] * linB);

  const outR = linearToSrgb(cR);
  const outG = linearToSrgb(cG);
  const outB = linearToSrgb(cB);

  return [
    srgb01[0] * (1 - strength) + outR * strength,
    srgb01[1] * (1 - strength) + outG * strength,
    srgb01[2] * (1 - strength) + outB * strength,
  ];
}

/**
 * Compute quick neutral-patch white balance gains for disambiguation scoring.
 */
export function computeNeutralWhiteBalance(
  sampledSrgb: Vec3[],
  layout: CardLayout
): Vec3 {
  const ref = getReferencePatches(layout);
  const gains: Vec3 = [1, 1, 1];
  for (let ch = 0; ch < 3; ch++) {
    let num = 0;
    let den = 0;
    for (let k = 0; k < 6; k++) {
      const idx = 18 + k;
      const w = NEUTRAL_WB_WEIGHTS[k];
      const x = srgbToLinear(sampledSrgb[idx][ch] / 255);
      const y = ref[idx].targetLinearRgb[ch];
      num += w * x * y;
      den += w * x * x;
    }
    const g = den > 1e-8 ? num / den : 1;
    gains[ch] = Math.max(0.1, Math.min(10, g));
  }
  return gains;
}

/**
 * Fit complete calibration profile (White Balance + 3x3 Ridge CCM + 1D Neutral Tone LUT)
 * from 24 sampled sRGB [0..255] patch measurements.
 */
export function solveCalibrationProfile(
  sampledSrgb: Vec3[],
  layout: CardLayout,
  meta?: {
    id?: string;
    name?: string;
    sourceImageName?: string;
  }
): CalibrationProfile {
  if (sampledSrgb.length !== 24) {
    throw new Error(`Expected 24 sampled patches, got ${sampledSrgb.length}`);
  }

  const refPatches = getReferencePatches(layout);

  // Step A: White Balance & Exposure from the 6 raw neutral patches (indices 18..23)
  const whiteBalance = computeNeutralWhiteBalance(sampledSrgb, layout);

  // Compute post-WB sRGB [0..1] for all 24 patches
  const wbSrgb01: Vec3[] = sampledSrgb.map((raw) => {
    const lin = srgb255ToLinear(raw);
    return [
      linearToSrgb(softClipLinear(lin[0] * whiteBalance[0])),
      linearToSrgb(softClipLinear(lin[1] * whiteBalance[1])),
      linearToSrgb(softClipLinear(lin[2] * whiteBalance[2])),
    ];
  });

  // Step B: Fit 1D Neutral Tone Curve LUT from post-WB neutral patches (Black -> White)
  const neutralPairs: { x: number; y: number }[] = [];
  for (let k = 5; k >= 0; k--) {
    const idx = 18 + k;
    const wb = wbSrgb01[idx];
    const xLuma = 0.2126 * wb[0] + 0.7152 * wb[1] + 0.0722 * wb[2];
    const tSrgb = refPatches[idx].targetSrgb;
    const yLuma =
      (0.2126 * tSrgb[0] + 0.7152 * tSrgb[1] + 0.0722 * tSrgb[2]) / 255;
    neutralPairs.push({ x: clamp01(xLuma), y: clamp01(yLuma) });
  }

  neutralPairs.sort((a, b) => a.x - b.x);
  const xs = [0, ...neutralPairs.map((p) => Math.max(0.005, Math.min(0.995, p.x))), 1];
  const ys = [0, ...neutralPairs.map((p) => p.y), 1];
  const toneLut = buildMonotoneToneLut(xs, ys);

  // Step C: 3x3 Ridge-Regularized CCM in linear RGB space after WB + 50/50 Tone LUT
  const lambda = 0.002;
  const XtWX: number[][] = [
    [lambda, 0, 0],
    [0, lambda, 0],
    [0, 0, lambda],
  ];
  // Shrink toward identity matrix
  const XtWY: number[][] = [
    [lambda, 0, 0],
    [0, lambda, 0],
    [0, 0, lambda],
  ];

  for (let i = 0; i < 24; i++) {
    const wb = wbSrgb01[i];
    const yIn = 0.2126 * wb[0] + 0.7152 * wb[1] + 0.0722 * wb[2];
    const yOut = sampleToneLut(toneLut, yIn);
    const sc = yIn > 1e-4 ? yOut / yIn : 1;

    const toned01: Vec3 = [
      0.5 * (clamp01(wb[0] * sc) + sampleToneLut(toneLut, wb[0])),
      0.5 * (clamp01(wb[1] * sc) + sampleToneLut(toneLut, wb[1])),
      0.5 * (clamp01(wb[2] * sc) + sampleToneLut(toneLut, wb[2])),
    ];
    const ccmIn: Vec3 = [
      srgbToLinear(toned01[0]),
      srgbToLinear(toned01[1]),
      srgbToLinear(toned01[2]),
    ];

    const w = i >= 18 ? 2.0 : 1.0; // Extra weight on neutral patches to preserve gray balance
    const target = refPatches[i].targetLinearRgb;
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        XtWX[r][c] += w * ccmIn[r] * ccmIn[c];
        XtWY[r][c] += w * ccmIn[r] * target[c];
      }
    }
  }

  // Column c of M^T is row c of M (which computes output channel c)
  const col0 = solveLinear3x3(XtWX, [XtWY[0][0], XtWY[1][0], XtWY[2][0]]);
  const col1 = solveLinear3x3(XtWX, [XtWY[0][1], XtWY[1][1], XtWY[2][1]]);
  const col2 = solveLinear3x3(XtWX, [XtWY[0][2], XtWY[1][2], XtWY[2][2]]);

  const ccm = [
    col0[0], col0[1], col0[2],
    col1[0], col1[1], col1[2],
    col2[0], col2[1], col2[2],
  ];

  // Compute per-patch diagnostics & summary statistics
  const partialProfile = { whiteBalance, ccm, toneLut };
  const patches: PatchMeasurement[] = [];

  let sumBefore = 0;
  let maxBefore = 0;
  let sumAfter = 0;
  let maxAfter = 0;
  let sumMatrix = 0;
  let maxMatrix = 0;

  for (let i = 0; i < 24; i++) {
    const ref = refPatches[i];
    const raw255 = sampledSrgb[i];
    const raw01: Vec3 = [raw255[0] / 255, raw255[1] / 255, raw255[2] / 255];

    const calFull01 = applyCalibrationToSrgb01(raw01, partialProfile, {
      strength: 1,
      applyToneCurve: true,
    });
    const calMat01 = applyCalibrationToSrgb01(raw01, partialProfile, {
      strength: 1,
      applyToneCurve: false,
    });

    const calFull255: Vec3 = [
      calFull01[0] * 255,
      calFull01[1] * 255,
      calFull01[2] * 255,
    ];
    const calMat255: Vec3 = [
      calMat01[0] * 255,
      calMat01[1] * 255,
      calMat01[2] * 255,
    ];

    const deBefore = deltaE2000(srgb255ToLabD50(raw255), ref.lab);
    const deAfter = deltaE2000(srgb255ToLabD50(calFull255), ref.lab);
    const deMatrix = deltaE2000(srgb255ToLabD50(calMat255), ref.lab);

    sumBefore += deBefore;
    if (deBefore > maxBefore) maxBefore = deBefore;
    sumAfter += deAfter;
    if (deAfter > maxAfter) maxAfter = deAfter;
    sumMatrix += deMatrix;
    if (deMatrix > maxMatrix) maxMatrix = deMatrix;

    patches.push({
      index: i,
      row: ref.row,
      col: ref.col,
      name: ref.name,
      targetLab: ref.lab,
      targetSrgb: ref.targetSrgb,
      sampledSrgb: raw255,
      calibratedSrgb: calFull255,
      calibratedMatrixOnlySrgb: calMat255,
      deltaEBefore: deBefore,
      deltaEAfter: deAfter,
      deltaEAfterMatrixOnly: deMatrix,
    });
  }

  const id =
    meta?.id ??
    (typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `prof-${Date.now()}`);

  return {
    version: 1,
    id,
    name: meta?.name ?? (meta?.sourceImageName ? `${meta.sourceImageName} Profile` : 'Color Target Profile'),
    createdAt: new Date().toISOString(),
    layout,
    sourceImageName: meta?.sourceImageName,
    whiteBalance,
    ccm,
    toneLut,
    stats: {
      meanDeltaEBefore: sumBefore / 24,
      maxDeltaEBefore: maxBefore,
      meanDeltaEAfter: sumAfter / 24,
      maxDeltaEAfter: maxAfter,
      meanDeltaEAfterMatrixOnly: sumMatrix / 24,
      maxDeltaEAfterMatrixOnly: maxMatrix,
    },
    patches,
  };
}
