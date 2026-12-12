import type { Point2D, Vec3 } from '../types/calibration';
import { applyHomography, computeHomography } from './homography';

export interface SampledCardResult {
  sampledSrgb: Vec3[];
  patchStdDevs: number[];
  patchCenters: Point2D[];
  patchQuads: [Point2D, Point2D, Point2D, Point2D][];
}

function sampleBilinearRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  px: number,
  py: number
): Vec3 {
  const x = Math.max(0, Math.min(width - 1.001, px));
  const y = Math.max(0, Math.min(height - 1.001, py));
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(width - 1, x0 + 1);
  const y1 = Math.min(height - 1, y0 + 1);
  const fx = x - x0;
  const fy = y - y0;

  const i00 = (y0 * width + x0) * 4;
  const i10 = (y0 * width + x1) * 4;
  const i01 = (y1 * width + x0) * 4;
  const i11 = (y1 * width + x1) * 4;

  const w00 = (1 - fx) * (1 - fy);
  const w10 = fx * (1 - fy);
  const w01 = (1 - fx) * fy;
  const w11 = fx * fy;

  return [
    rgba[i00] * w00 + rgba[i10] * w10 + rgba[i01] * w01 + rgba[i11] * w11,
    rgba[i00 + 1] * w00 + rgba[i10 + 1] * w10 + rgba[i01 + 1] * w01 + rgba[i11 + 1] * w11,
    rgba[i00 + 2] * w00 + rgba[i10 + 2] * w10 + rgba[i01 + 2] * w01 + rgba[i11 + 2] * w11,
  ];
}

/**
 * Sample the 24 patch colors (6x4 row-major) from normalized [0..1] outer card corners
 * ordered [TL, TR, BR, BL].
 * Samples the central ~45% (inset [0.22..0.78] per cell) using a 13x13 grid and a
 * 20%/20% luminance-trimmed mean to ignore patch borders, glare, and printed text.
 */
export function sampleCardFromCorners(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  cornersNormalized: [Point2D, Point2D, Point2D, Point2D]
): SampledCardResult {
  const canonicalCorners: Point2D[] = [
    { x: 0, y: 0 },
    { x: 6, y: 0 },
    { x: 6, y: 4 },
    { x: 0, y: 4 },
  ];

  const pixelCorners: Point2D[] = cornersNormalized.map((c) => ({
    x: c.x * width,
    y: c.y * height,
  }));

  const H = computeHomography(canonicalCorners, pixelCorners);
  if (!H) {
    throw new Error('Failed to compute homography from card corners');
  }

  const sampledSrgb: Vec3[] = [];
  const patchStdDevs: number[] = [];
  const patchCenters: Point2D[] = [];
  const patchQuads: [Point2D, Point2D, Point2D, Point2D][] = [];

  const gridN = 13;
  const minFrac = 0.22;
  const maxFrac = 0.78;
  const stepFrac = (maxFrac - minFrac) / (gridN - 1);

  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 6; col++) {
      const centerPx = applyHomography(H, { x: col + 0.5, y: row + 0.5 });
      patchCenters.push({
        x: centerPx.x / width,
        y: centerPx.y / height,
      });

      const q0 = applyHomography(H, { x: col + 0.1, y: row + 0.1 });
      const q1 = applyHomography(H, { x: col + 0.9, y: row + 0.1 });
      const q2 = applyHomography(H, { x: col + 0.9, y: row + 0.9 });
      const q3 = applyHomography(H, { x: col + 0.1, y: row + 0.9 });
      patchQuads.push([
        { x: q0.x / width, y: q0.y / height },
        { x: q1.x / width, y: q1.y / height },
        { x: q2.x / width, y: q2.y / height },
        { x: q3.x / width, y: q3.y / height },
      ]);

      const pixels: { r: number; g: number; b: number; luma: number }[] = [];
      for (let gy = 0; gy < gridN; gy++) {
        const cy = row + minFrac + gy * stepFrac;
        for (let gx = 0; gx < gridN; gx++) {
          const cx = col + minFrac + gx * stepFrac;
          const pt = applyHomography(H, { x: cx, y: cy });
          const [r, g, b] = sampleBilinearRgba(rgba, width, height, pt.x, pt.y);
          const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
          pixels.push({ r, g, b, luma });
        }
      }

      pixels.sort((a, b) => a.luma - b.luma);
      const trimCount = Math.floor(pixels.length * 0.2);
      const trimmed = pixels.slice(trimCount, pixels.length - trimCount);

      let sr = 0;
      let sg = 0;
      let sb = 0;
      for (const p of trimmed) {
        sr += p.r;
        sg += p.g;
        sb += p.b;
      }
      const n = trimmed.length;
      const mr = sr / n;
      const mg = sg / n;
      const mb = sb / n;

      let vr = 0;
      let vg = 0;
      let vb = 0;
      for (const p of trimmed) {
        vr += (p.r - mr) * (p.r - mr);
        vg += (p.g - mg) * (p.g - mg);
        vb += (p.b - mb) * (p.b - mb);
      }
      const stdDev = Math.sqrt((vr + vg + vb) / (3 * n));

      sampledSrgb.push([mr, mg, mb]);
      patchStdDevs.push(stdDev);
    }
  }

  return {
    sampledSrgb,
    patchStdDevs,
    patchCenters,
    patchQuads,
  };
}
