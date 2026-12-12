import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import type { Point2D } from '../../types/calibration';
import { linearToSrgb } from '../../color/colorSpaces';
import { getReferencePatches } from '../../color/referenceCards';
import { solveCalibrationProfile } from '../../color/solver';
import { detectColorCard } from '../detector';
import { computeHomography, invertHomography, applyHomography } from '../homography';

const WORKSPACE_ROOT = path.resolve(__dirname, '../../..');

async function loadImageRgba(filename: string): Promise<{
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
}> {
  const fullPath = path.join(WORKSPACE_ROOT, filename);
  const { data, info } = await sharp(fullPath)
    .rotate() // Respect EXIF orientation just like browser createImageBitmap(..., { imageOrientation: 'from-image' })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  return {
    rgba: new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength),
    width: info.width,
    height: info.height,
  };
}

describe('CV Card Auto-Detector Integration', () => {
  it('detects Standard layout chart 139049i64990CCC7C3EAEBB.webp with printed text', async () => {
    const { rgba, width, height } = await loadImageRgba(
      '139049i64990CCC7C3EAEBB.webp'
    );
    const detection = detectColorCard(rgba, width, height, 'auto');

    expect(detection.detected).toBe(true);
    expect(detection.layout).toBe('standard');
    expect(detection.confidence).toBeGreaterThan(0.75);

    const profile = solveCalibrationProfile(
      detection.sampledSrgb,
      detection.layout
    );
    expect(profile.stats.meanDeltaEAfter).toBeLessThan(2.0);
  });

  it('detects rotated/dark-bezel SpyderCHECKR 24 photo PXL_20261212_183513236.jpg', async () => {
    const { rgba, width, height } = await loadImageRgba(
      'PXL_20261212_183513236.jpg'
    );
    const detection = detectColorCard(rgba, width, height, 'auto');

    expect(detection.detected).toBe(true);
    expect(detection.layout).toBe('flipped-1-3');
    expect(detection.confidence).toBeGreaterThanOrEqual(0.65);

    const profile = solveCalibrationProfile(
      detection.sampledSrgb,
      detection.layout
    );
    expect(profile.stats.meanDeltaEAfter).toBeLessThan(5.0);
    expect(profile.stats.meanDeltaEAfter).toBeLessThan(
      profile.stats.meanDeltaEBefore * 0.65
    );
  });

  it('detects small-in-frame skewed card (~12% area) amidst clutter and color cast', () => {
    const W = 1200;
    const H = 900;
    const rgba = new Uint8ClampedArray(W * H * 4);

    // Cluttered textured background with warm daylight tint & distractor shapes
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const idx = (y * W + x) * 4;
        const checker = ((Math.floor(x / 60) + Math.floor(y / 60)) % 2) * 35;
        const wave = Math.sin(x * 0.025) * 18 + Math.cos(y * 0.03) * 18;
        rgba[idx] = Math.max(20, Math.min(230, Math.round(135 + checker + wave)));
        rgba[idx + 1] = Math.max(20, Math.min(230, Math.round(125 + checker * 0.8 + wave)));
        rgba[idx + 2] = Math.max(20, Math.min(230, Math.round(110 + checker * 0.6 + wave)));
        rgba[idx + 3] = 255;
      }
    }

    // Add a couple of distractor rectangles elsewhere in the scene
    for (let y = 80; y < 240; y++) {
      for (let x = 100; x < 340; x++) {
        const idx = (y * W + x) * 4;
        rgba[idx] = 210;
        rgba[idx + 1] = 195;
        rgba[idx + 2] = 175;
      }
    }

    // Place a 24-patch card occupying ~11% of the frame with 14-deg rotation + perspective skew
    // Area ~ 0.11 * 1200 * 900 = 118,800 px => ~420 x 280
    const dstCardCorners: Point2D[] = [
      { x: 630, y: 310 },
      { x: 1015, y: 395 },
      { x: 935, y: 675 },
      { x: 565, y: 560 },
    ];
    const srcCardCorners: Point2D[] = [
      { x: -0.25, y: -0.25 },
      { x: 6.25, y: -0.25 },
      { x: 6.25, y: 4.25 },
      { x: -0.25, y: 4.25 },
    ];

    const Hfwd = computeHomography(srcCardCorners, dstCardCorners)!;
    const Hinv = invertHomography(Hfwd)!;
    const ref = getReferencePatches('standard');

    // Bounding box of card bezel
    const minX = 540;
    const maxX = 1040;
    const minY = 290;
    const maxY = 695;

    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const cPt = applyHomography(Hinv, { x, y });
        if (cPt.x < -0.25 || cPt.x > 6.25 || cPt.y < -0.25 || cPt.y > 4.25) {
          continue;
        }
        const idx = (y * W + x) * 4;
        const col = Math.floor(cPt.x);
        const row = Math.floor(cPt.y);
        const fx = cPt.x - col;
        const fy = cPt.y - row;

        if (
          col >= 0 &&
          col < 6 &&
          row >= 0 &&
          row < 4 &&
          fx > 0.08 &&
          fx < 0.92 &&
          fy > 0.08 &&
          fy < 0.92
        ) {
          // Apply a warm cast to patch linear RGB
          const lin = ref[row * 6 + col].targetLinearRgb;
          const r = linearToSrgb(Math.min(1, lin[0] * 1.15));
          const g = linearToSrgb(Math.min(1, lin[1] * 0.98));
          const b = linearToSrgb(Math.min(1, lin[2] * 0.72));
          // Slight deterministic noise
          const n = (((x * 73856093) ^ (y * 19349663)) % 5) - 2;
          rgba[idx] = Math.max(0, Math.min(255, Math.round(r * 255 + n)));
          rgba[idx + 1] = Math.max(0, Math.min(255, Math.round(g * 255 + n)));
          rgba[idx + 2] = Math.max(0, Math.min(255, Math.round(b * 255 + n)));
        } else {
          // Dark card bezel
          rgba[idx] = 35;
          rgba[idx + 1] = 35;
          rgba[idx + 2] = 35;
        }
      }
    }

    const detection = detectColorCard(rgba, W, H, 'auto');
    expect(detection.detected).toBe(true);
    expect(detection.layout).toBe('standard');

    const profile = solveCalibrationProfile(
      detection.sampledSrgb,
      detection.layout
    );
    expect(profile.stats.meanDeltaEAfter).toBeLessThan(3.0);
  });

  it('returns detected = false on a non-card cluttered scene', () => {
    const W = 640;
    const H = 480;
    const rgba = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const idx = (y * W + x) * 4;
        rgba[idx] = (x * 13 + y * 7) % 255;
        rgba[idx + 1] = (x * 3 + y * 19) % 255;
        rgba[idx + 2] = (x * 29 + y * 5) % 255;
        rgba[idx + 3] = 255;
      }
    }
    const detection = detectColorCard(rgba, W, H, 'auto');
    expect(detection.detected).toBe(false);
  });
});
