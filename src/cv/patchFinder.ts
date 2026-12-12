import type { Point2D, Vec3 } from '../types/calibration';
import {
  adaptiveThresholdMask,
  buildIntegralImage,
  erodeMask4,
} from './preprocess';

export interface PatchCandidate {
  cx: number;
  cy: number;
  w: number;
  h: number;
  size: number;
  angle: number;
  area: number;
  rgb: Vec3;
  stdDev: number;
}

interface ComponentAccum {
  count: number;
  sumX: number;
  sumY: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  perimeterPts: Point2D[];
}

function cross(o: Point2D, a: Point2D, b: Point2D): number {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

function convexHull(points: Point2D[]): Point2D[] {
  if (points.length <= 3) return points;
  const pts = [...points].sort((a, b) => (a.x !== b.x ? a.x - b.x : a.y - b.y));
  const lower: Point2D[] = [];
  for (const p of pts) {
    while (
      lower.length >= 2 &&
      cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0
    ) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: Point2D[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (
      upper.length >= 2 &&
      cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0
    ) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

function polygonArea(poly: Point2D[]): number {
  let area = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    area += a.x * b.y - b.x * a.y;
  }
  return Math.abs(area) * 0.5;
}

function minAreaObb(hull: Point2D[]): {
  w: number;
  h: number;
  angle: number;
  cx: number;
  cy: number;
} {
  let bestArea = Infinity;
  let bestW = 0;
  let bestH = 0;
  let bestAngle = 0;
  let bestCx = 0;
  let bestCy = 0;

  for (let i = 0; i < hull.length; i++) {
    const p0 = hull[i];
    const p1 = hull[(i + 1) % hull.length];
    const dx = p1.x - p0.x;
    const dy = p1.y - p0.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) continue;
    const ux = dx / len;
    const uy = dy / len;
    const vx = -uy;
    const vy = ux;

    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;

    for (const p of hull) {
      const u = p.x * ux + p.y * uy;
      const v = p.x * vx + p.y * vy;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }

    const w = maxU - minU;
    const h = maxV - minV;
    const area = w * h;
    if (area < bestArea) {
      bestArea = area;
      bestW = w;
      bestH = h;
      bestAngle = Math.atan2(uy, ux);
      const cu = 0.5 * (minU + maxU);
      const cv = 0.5 * (minV + maxV);
      bestCx = cu * ux + cv * vx;
      bestCy = cu * uy + cv * vy;
    }
  }

  return { w: bestW, h: bestH, angle: bestAngle, cx: bestCx, cy: bestCy };
}

/**
 * Sample interior color uniformity using trimmed luminance (resistant to printed text).
 */
function sampleInteriorStats(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  cx: number,
  cy: number,
  halfSize: number
): { rgb: Vec3; stdDev: number } {
  const step = Math.max(1, halfSize / 4);
  const samples: { r: number; g: number; b: number; luma: number }[] = [];

  for (let dy = -2; dy <= 2; dy++) {
    const py = Math.round(cy + dy * step * 0.6);
    if (py < 0 || py >= height) continue;
    for (let dx = -2; dx <= 2; dx++) {
      const px = Math.round(cx + dx * step * 0.6);
      if (px < 0 || px >= width) continue;
      const idx = (py * width + px) * 4;
      const r = rgba[idx];
      const g = rgba[idx + 1];
      const b = rgba[idx + 2];
      samples.push({ r, g, b, luma: 0.2126 * r + 0.7152 * g + 0.0722 * b });
    }
  }

  if (samples.length === 0) return { rgb: [0, 0, 0], stdDev: 999 };
  samples.sort((a, b) => a.luma - b.luma);

  const trim = Math.floor(samples.length * 0.2);
  const kept = samples.slice(trim, Math.max(trim + 1, samples.length - trim));

  let mr = 0;
  let mg = 0;
  let mb = 0;
  for (const s of kept) {
    mr += s.r;
    mg += s.g;
    mb += s.b;
  }
  mr /= kept.length;
  mg /= kept.length;
  mb /= kept.length;

  let vr = 0;
  let vg = 0;
  let vb = 0;
  for (const s of kept) {
    vr += (s.r - mr) * (s.r - mr);
    vg += (s.g - mg) * (s.g - mg);
    vb += (s.b - mb) * (s.b - mb);
  }
  const stdDev = Math.sqrt(
    Math.max(vr, vg, vb) / Math.max(1, kept.length)
  );
  return { rgb: [mr, mg, mb], stdDev };
}

function extractCandidatesFromMask(
  mask: Uint8Array,
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  minArea: number,
  maxArea: number
): PatchCandidate[] {
  const n = width * height;
  const labels = new Int32Array(n);
  const parent: number[] = [0]; // 1-indexed roots

  function findRoot(x: number): number {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  }

  function union(a: number, b: number): number {
    const ra = findRoot(a);
    const rb = findRoot(b);
    if (ra === rb) return ra;
    if (ra < rb) {
      parent[rb] = ra;
      return ra;
    } else {
      parent[ra] = rb;
      return rb;
    }
  }

  // First pass: 4-connected labeling
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const idx = row + x;
      if (mask[idx] === 0) continue;
      const left = x > 0 ? labels[idx - 1] : 0;
      const top = y > 0 ? labels[idx - width] : 0;
      if (left === 0 && top === 0) {
        const nextId = parent.length;
        parent.push(nextId);
        labels[idx] = nextId;
      } else if (left !== 0 && top === 0) {
        labels[idx] = left;
      } else if (left === 0 && top !== 0) {
        labels[idx] = top;
      } else {
        labels[idx] = union(left, top);
      }
    }
  }

  const comps = new Map<number, ComponentAccum>();

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const idx = row + x;
      const rawLabel = labels[idx];
      if (rawLabel === 0) continue;
      const root = findRoot(rawLabel);

      let c = comps.get(root);
      if (!c) {
        c = {
          count: 0,
          sumX: 0,
          sumY: 0,
          minX: x,
          maxX: x,
          minY: y,
          maxY: y,
          perimeterPts: [],
        };
        comps.set(root, c);
      }

      c.count++;
      c.sumX += x;
      c.sumY += y;
      if (x < c.minX) c.minX = x;
      if (x > c.maxX) c.maxX = x;
      if (y < c.minY) c.minY = y;
      if (y > c.maxY) c.maxY = y;

      // Only collect boundary pixels for fast convex hull
      const isBoundary =
        x === 0 ||
        x === width - 1 ||
        y === 0 ||
        y === height - 1 ||
        mask[idx - 1] === 0 ||
        mask[idx + 1] === 0 ||
        mask[idx - width] === 0 ||
        mask[idx + width] === 0;
      if (isBoundary) {
        c.perimeterPts.push({ x, y });
      }
    }
  }

  const candidates: PatchCandidate[] = [];

  for (const c of comps.values()) {
    if (c.count < minArea || c.count > maxArea) continue;
    const bw = c.maxX - c.minX + 1;
    const bh = c.maxY - c.minY + 1;
    if (Math.min(bw, bh) < 6) continue;
    if (c.perimeterPts.length < 4) continue;

    // Subsample perimeter points if component is large
    const pts =
      c.perimeterPts.length > 400
        ? c.perimeterPts.filter(
            (_, idx) => idx % Math.ceil(c.perimeterPts.length / 400) === 0
          )
        : c.perimeterPts;

    const hull = convexHull(pts);
    if (hull.length < 4) continue;

    const hullArea = polygonArea(hull);
    if (hullArea < minArea) continue;

    const obb = minAreaObb(hull);
    const minSide = Math.min(obb.w, obb.h);
    const maxSide = Math.max(obb.w, obb.h);
    if (minSide < 6) continue;

    const aspect = maxSide / minSide;
    if (aspect > 1.55) continue;

    const obbArea = obb.w * obb.h;
    if (obbArea <= 0) continue;

    // Convex hull solidity vs OBB: resilient to printed interior text holes
    const hullRectFill = hullArea / obbArea;
    if (hullRectFill < 0.78) continue;

    // Pixel fill vs convex hull (allow up to ~40% interior text/shadow cutouts)
    const pixelHullFill = c.count / hullArea;
    if (pixelHullFill < 0.56) continue;

    const size = 0.5 * (obb.w + obb.h);
    const { rgb, stdDev } = sampleInteriorStats(
      rgba,
      width,
      height,
      obb.cx,
      obb.cy,
      0.35 * size
    );
    if (stdDev > 32) continue;

    candidates.push({
      cx: obb.cx,
      cy: obb.cy,
      w: obb.w,
      h: obb.h,
      size,
      angle: obb.angle,
      area: hullArea,
      rgb,
      stdDev,
    });
  }

  return candidates;
}

/**
 * Find square/quad color patch candidates across multiple adaptive-threshold scales.
 */
export function findPatchCandidates(
  rgba: Uint8ClampedArray,
  gray: Uint8Array,
  width: number,
  height: number
): PatchCandidate[] {
  const integral = buildIntegralImage(gray, width, height);
  const maxDim = Math.max(width, height);
  const totalPixels = width * height;

  const scales = [
    { radius: Math.max(10, Math.round(maxDim * 0.015)), offset: 5, erode: false },
    { radius: Math.max(24, Math.round(maxDim * 0.042)), offset: 6, erode: true },
    { radius: Math.max(52, Math.round(maxDim * 0.10)), offset: 7, erode: true },
  ];

  const minArea = Math.max(45, Math.round(totalPixels * 0.00004));
  const maxArea = Math.round(totalPixels * 0.06);

  const rawAll: PatchCandidate[] = [];
  for (const s of scales) {
    let mask = adaptiveThresholdMask(gray, integral, width, height, s.radius, s.offset, false);
    if (s.erode) {
      mask = erodeMask4(mask, width, height);
    }
    const found = extractCandidatesFromMask(
      mask,
      rgba,
      width,
      height,
      minArea,
      maxArea
    );
    rawAll.push(...found);
  }

  // Deduplicate candidates across scales (prefer lower stdDev / cleaner detection)
  rawAll.sort((a, b) => a.stdDev - b.stdDev);
  const deduped: PatchCandidate[] = [];
  for (const cand of rawAll) {
    let duplicate = false;
    for (const kept of deduped) {
      const dist = Math.hypot(cand.cx - kept.cx, cand.cy - kept.cy);
      const sizeRatio = Math.max(cand.size, kept.size) / Math.min(cand.size, kept.size);
      if (dist < 0.45 * Math.min(cand.size, kept.size) && sizeRatio < 1.55) {
        duplicate = true;
        break;
      }
    }
    if (!duplicate) {
      deduped.push(cand);
    }
  }

  return deduped;
}
