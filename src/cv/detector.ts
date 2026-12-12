import type {
  CardLayoutPreference,
  DetectionResult,
  Point2D,
} from '../types/calibration';
import { disambiguateAndScore } from './disambiguate';
import { fitGridHypotheses } from './gridFit';
import { findPatchCandidates } from './patchFinder';
import {
  adaptiveThresholdMask,
  buildIntegralImage,
  downsampleRgba,
  rgbaToGray,
} from './preprocess';

/**
 * Fallback outer-contour detector for cases where dark/bright outer card border
 * is visible even if patch candidates are sparse.
 */
function fallbackOuterQuadHypotheses(
  gray: Uint8Array,
  width: number,
  height: number
): [Point2D, Point2D, Point2D, Point2D][] {
  const integral = buildIntegralImage(gray, width, height);
  const radius = Math.max(40, Math.round(Math.max(width, height) * 0.14));
  const mask = adaptiveThresholdMask(gray, integral, width, height, radius, 8, true);

  // Find large connected dark regions with aspect ~1.3..1.8
  const n = width * height;
  const visited = new Uint8Array(n);
  const minArea = n * 0.04;
  const maxArea = n * 0.85;
  const quads: [Point2D, Point2D, Point2D, Point2D][] = [];

  const queue = new Int32Array(n);
  for (let start = 0; start < n; start += 4) {
    if (mask[start] === 0 || visited[start]) continue;

    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    visited[start] = 1;

    let minX = width;
    let maxX = 0;
    let minY = height;
    let maxY = 0;
    let count = 0;

    while (head < tail) {
      const idx = queue[head++];
      count++;
      const x = idx % width;
      const y = (idx - x) / width;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;

      if (x > 0 && mask[idx - 1] && !visited[idx - 1]) {
        visited[idx - 1] = 1;
        queue[tail++] = idx - 1;
      }
      if (x + 1 < width && mask[idx + 1] && !visited[idx + 1]) {
        visited[idx + 1] = 1;
        queue[tail++] = idx + 1;
      }
      if (y > 0 && mask[idx - width] && !visited[idx - width]) {
        visited[idx - width] = 1;
        queue[tail++] = idx - width;
      }
      if (y + 1 < height && mask[idx + width] && !visited[idx + width]) {
        visited[idx + width] = 1;
        queue[tail++] = idx + width;
      }
    }

    if (count < minArea || count > maxArea) continue;
    const bw = maxX - minX + 1;
    const bh = maxY - minY + 1;
    const aspect = Math.max(bw, bh) / Math.max(1, Math.min(bw, bh));
    const fill = count / (bw * bh);
    if (aspect < 1.2 || aspect > 1.9 || fill < 0.55) continue;

    for (const margin of [0.05, 0.09]) {
      const mx = bw * margin;
      const my = bh * margin;
      quads.push([
        { x: (minX + mx) / width, y: (minY + my) / height },
        { x: (maxX - mx) / width, y: (minY + my) / height },
        { x: (maxX - mx) / width, y: (maxY - my) / height },
        { x: (minX + mx) / width, y: (maxY - my) / height },
      ]);
    }
    if (quads.length >= 6) break;
  }

  return quads;
}

const DEFAULT_FALLBACK_CORNERS: [Point2D, Point2D, Point2D, Point2D] = [
  { x: 0.2, y: 0.25 },
  { x: 0.8, y: 0.25 },
  { x: 0.8, y: 0.75 },
  { x: 0.2, y: 0.75 },
];

/**
 * Automatically detect the 24-patch color target card in an RGBA image buffer.
 */
export function detectColorCard(
  rgbaInput: Uint8ClampedArray,
  widthInput: number,
  heightInput: number,
  layoutPreference: CardLayoutPreference = 'auto'
): DetectionResult {
  const { rgba, width, height } = downsampleRgba(
    rgbaInput,
    widthInput,
    heightInput,
    1200
  );
  const gray = rgbaToGray(rgba, width, height);

  const candidates = findPatchCandidates(rgba, gray, width, height);
  const gridHypotheses = fitGridHypotheses(candidates, width, height);

  let bestResult: DetectionResult | null = null;

  for (const hyp of gridHypotheses) {
    const res = disambiguateAndScore(
      rgba,
      width,
      height,
      hyp.corners,
      layoutPreference
    );
    if (!bestResult || res.confidence > bestResult.confidence) {
      bestResult = res;
    }
    if (bestResult.detected && bestResult.confidence > 0.88) {
      break;
    }
  }

  if (!bestResult || !bestResult.detected) {
    const outerQuads = fallbackOuterQuadHypotheses(gray, width, height);
    for (const quad of outerQuads) {
      const res = disambiguateAndScore(rgba, width, height, quad, layoutPreference);
      if (!bestResult || res.confidence > bestResult.confidence) {
        bestResult = res;
      }
    }
  }

  if (!bestResult) {
    return {
      detected: false,
      confidence: 0,
      layout: layoutPreference === 'auto' ? 'standard' : layoutPreference,
      corners: DEFAULT_FALLBACK_CORNERS,
      patchCenters: [],
      patchQuads: [],
      sampledSrgb: [],
      patchStdDevs: [],
      meanPostWbDeltaE: 999,
      reason: 'No 24-patch color grid detected. Use Adjust Corners to align manually.',
    };
  }

  return bestResult;
}
