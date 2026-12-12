import type { Point2D } from '../types/calibration';
import { applyHomography, computeHomography, type Homography } from './homography';
import type { PatchCandidate } from './patchFinder';

export interface QuadHypothesis {
  corners: [Point2D, Point2D, Point2D, Point2D]; // normalized [0..1]
  inlierCount: number;
  residual: number;
}

interface PlacedNode {
  candIdx: number;
  gx: number;
  gy: number;
}

function normAngleDiff(a: number, b: number): number {
  let d = ((a - b) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
  if (d > Math.PI) d -= 2 * Math.PI;
  return Math.abs(d);
}

/**
 * Fit 6x4 / 4x6 projective lattices from patch candidates and produce candidate outer card quads.
 */
export function fitGridHypotheses(
  candidates: PatchCandidate[],
  width: number,
  height: number
): QuadHypothesis[] {
  const n = candidates.length;
  if (n < 6) return [];

  // Build neighbor graph: compatible size + ~1.05..2.05 * avgSize spacing
  const neighbors: number[][] = Array.from({ length: n }, () => []);
  for (let i = 0; i < n; i++) {
    const a = candidates[i];
    for (let j = i + 1; j < n; j++) {
      const b = candidates[j];
      const sizeRatio = Math.max(a.size, b.size) / Math.min(a.size, b.size);
      if (sizeRatio > 1.55) continue;
      const avgSize = 0.5 * (a.size + b.size);
      const dist = Math.hypot(a.cx - b.cx, a.cy - b.cy);
      if (dist >= 1.02 * avgSize && dist <= 1.95 * avgSize) {
        neighbors[i].push(j);
        neighbors[j].push(i);
      }
    }
  }

  // Find good seed pairs (i with two roughly orthogonal neighbors u, v)
  interface Seed {
    i: number;
    u: number;
    v: number;
    score: number;
  }
  const seeds: Seed[] = [];
  for (let i = 0; i < n; i++) {
    const nbrs = neighbors[i];
    if (nbrs.length < 2) continue;
    const ci = candidates[i];

    for (let a = 0; a < nbrs.length; a++) {
      const u = nbrs[a];
      const cu = candidates[u];
      const du = Math.hypot(cu.cx - ci.cx, cu.cy - ci.cy);
      const au = Math.atan2(cu.cy - ci.cy, cu.cx - ci.cx);

      for (let b = a + 1; b < nbrs.length; b++) {
        const v = nbrs[b];
        const cv = candidates[v];
        const dv = Math.hypot(cv.cx - ci.cx, cv.cy - ci.cy);
        const av = Math.atan2(cv.cy - ci.cy, cv.cx - ci.cx);

        const ang = normAngleDiff(au, av);
        if (ang < (55 * Math.PI) / 180 || ang > (125 * Math.PI) / 180) {
          continue;
        }
        const pitchRatio = Math.max(du, dv) / Math.min(du, dv);
        if (pitchRatio > 1.4) continue;

        const orthoErr = Math.abs(ang - Math.PI / 2);
        const score = (nbrs.length + neighbors[u].length + neighbors[v].length) - 2 * orthoErr;
        seeds.push({ i, u, v, score });
      }
    }
  }

  seeds.sort((a, b) => b.score - a.score);
  const maxSeeds = Math.min(50, seeds.length);

  const hypotheses: QuadHypothesis[] = [];
  const usedSignatures = new Set<string>();

  for (let sIdx = 0; sIdx < maxSeeds; sIdx++) {
    const { i, u, v } = seeds[sIdx];

    // Orient u as +X (1,0) and v as +Y (0,1) ensuring right-handed frame
    const ci = candidates[i];
    const cu = candidates[u];
    const cv = candidates[v];
    const crossProd =
      (cu.cx - ci.cx) * (cv.cy - ci.cy) - (cu.cy - ci.cy) * (cv.cx - ci.cx);

    const xNbr = crossProd >= 0 ? u : v;
    const yNbr = crossProd >= 0 ? v : u;

    const placedMap = new Map<string, PlacedNode>();
    const usedCand = new Set<number>();
    const queue: PlacedNode[] = [];

    const addNode = (candIdx: number, gx: number, gy: number) => {
      const key = `${gx},${gy}`;
      if (placedMap.has(key) || usedCand.has(candIdx)) return;
      const node: PlacedNode = { candIdx, gx, gy };
      placedMap.set(key, node);
      usedCand.add(candIdx);
      queue.push(node);
    };

    addNode(i, 0, 0);
    addNode(xNbr, 1, 0);
    addNode(yNbr, 0, 1);

    const baseVecX = {
      x: candidates[xNbr].cx - ci.cx,
      y: candidates[xNbr].cy - ci.cy,
    };
    const baseVecY = {
      x: candidates[yNbr].cx - ci.cx,
      y: candidates[yNbr].cy - ci.cy,
    };
    const basePitch = 0.5 * (Math.hypot(baseVecX.x, baseVecX.y) + Math.hypot(baseVecY.x, baseVecY.y));

    const dirs: [number, number][] = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ];

    let head = 0;
    while (head < queue.length && placedMap.size < 32) {
      const cur = queue[head++];
      const curCand = candidates[cur.candIdx];

      for (const [dx, dy] of dirs) {
        const ngx = cur.gx + dx;
        const ngy = cur.gy + dy;
        const nKey = `${ngx},${ngy}`;
        if (placedMap.has(nKey)) continue;

        // Predict target position using local finite difference if possible
        let predX: number;
        let predY: number;
        const prevNode = placedMap.get(`${cur.gx - dx},${cur.gy - dy}`);
        if (prevNode) {
          const prevCand = candidates[prevNode.candIdx];
          predX = 2 * curCand.cx - prevCand.cx;
          predY = 2 * curCand.cy - prevCand.cy;
        } else {
          // Try orthogonal neighbor step transfer
          const orthoA = placedMap.get(`${cur.gx + dy},${cur.gy - dx}`);
          const orthoB = placedMap.get(`${ngx + dy},${ngy - dx}`);
          if (orthoA && orthoB) {
            predX = curCand.cx + (candidates[orthoB.candIdx].cx - candidates[orthoA.candIdx].cx);
            predY = curCand.cy + (candidates[orthoB.candIdx].cy - candidates[orthoA.candIdx].cy);
          } else {
            predX = curCand.cx + dx * baseVecX.x + dy * baseVecY.x;
            predY = curCand.cy + dx * baseVecX.y + dy * baseVecY.y;
          }
        }

        // Find closest unused candidate near predicted position
        let bestCand = -1;
        let bestDist = 0.38 * basePitch;
        for (let k = 0; k < n; k++) {
          if (usedCand.has(k)) continue;
          const ck = candidates[k];
          const sizeRatio = Math.max(ck.size, curCand.size) / Math.min(ck.size, curCand.size);
          if (sizeRatio > 1.55) continue;
          const d = Math.hypot(ck.cx - predX, ck.cy - predY);
          if (d < bestDist) {
            bestDist = d;
            bestCand = k;
          }
        }

        if (bestCand !== -1) {
          addNode(bestCand, ngx, ngy);
        }
      }
    }

    if (placedMap.size < 8) continue;

    // Normalize bounding box of placed nodes
    const nodes = Array.from(placedMap.values());
    let minGx = Infinity;
    let maxGx = -Infinity;
    let minGy = Infinity;
    let maxGy = -Infinity;
    for (const nd of nodes) {
      if (nd.gx < minGx) minGx = nd.gx;
      if (nd.gx > maxGx) maxGx = nd.gx;
      if (nd.gy < minGy) minGy = nd.gy;
      if (nd.gy > maxGy) maxGy = nd.gy;
    }

    const spanX = maxGx - minGx + 1;
    const spanY = maxGy - minGy + 1;

    // Determine target grid dimensions (6x4 or 4x6)
    const configs: { cols: number; rows: number }[] = [];
    if (spanX <= 6 && spanY <= 4) configs.push({ cols: 6, rows: 4 });
    if (spanX <= 4 && spanY <= 6) configs.push({ cols: 4, rows: 6 });
    if (configs.length === 0) {
      // Slide a 6x4 or 4x6 window if extra clutter node attached
      if (spanX >= 5 && spanY >= 3) configs.push({ cols: 6, rows: 4 });
      if (spanX >= 3 && spanY >= 5) configs.push({ cols: 4, rows: 6 });
    }
    if (configs.length === 0) continue;

    for (const cfg of configs) {
      // Enumerate valid shifts inside the target (cols x rows) grid
      const shiftXs = spanX < cfg.cols ? [0, cfg.cols - spanX] : [0];
      const shiftYs = spanY < cfg.rows ? [0, cfg.rows - spanY] : [0];

      // Limit shifts if grid already spans tightly
      const uniqueShiftXs = Array.from(new Set(shiftXs)).slice(0, 2);
      const uniqueShiftYs = Array.from(new Set(shiftYs)).slice(0, 2);

      for (const sx of uniqueShiftXs) {
        for (const sy of uniqueShiftYs) {
          const srcPts: Point2D[] = [];
          const dstPts: Point2D[] = [];

          for (const nd of nodes) {
            const gx = nd.gx - minGx + sx;
            const gy = nd.gy - minGy + sy;
            if (gx >= 0 && gx < cfg.cols && gy >= 0 && gy < cfg.rows) {
              srcPts.push({ x: gx + 0.5, y: gy + 0.5 });
              dstPts.push({
                x: candidates[nd.candIdx].cx,
                y: candidates[nd.candIdx].cy,
              });
            }
          }

          if (srcPts.length < 8) continue;

          let H: Homography | null = computeHomography(srcPts, dstPts);
          if (!H) continue;

          // Re-associate all candidates against projected cell centers (RANSAC-style refinement)
          const refinedSrc: Point2D[] = [];
          const refinedDst: Point2D[] = [];
          const takenCands = new Set<number>();
          let residualSum = 0;

          for (let gy = 0; gy < cfg.rows; gy++) {
            for (let gx = 0; gx < cfg.cols; gx++) {
              const proj = applyHomography(H, { x: gx + 0.5, y: gy + 0.5 });
              let bestK = -1;
              let bestD = 0.35 * basePitch;
              for (let k = 0; k < n; k++) {
                if (takenCands.has(k)) continue;
                const d = Math.hypot(
                  candidates[k].cx - proj.x,
                  candidates[k].cy - proj.y
                );
                if (d < bestD) {
                  bestD = d;
                  bestK = k;
                }
              }
              if (bestK !== -1) {
                takenCands.add(bestK);
                refinedSrc.push({ x: gx + 0.5, y: gy + 0.5 });
                refinedDst.push({
                  x: candidates[bestK].cx,
                  y: candidates[bestK].cy,
                });
                residualSum += bestD;
              }
            }
          }

          if (refinedSrc.length < 8) continue;
          const H2 = computeHomography(refinedSrc, refinedDst);
          if (H2) H = H2;

          // Compute normalized outer card corners
          const c0 = applyHomography(H, { x: 0, y: 0 });
          const c1 = applyHomography(H, { x: cfg.cols, y: 0 });
          const c2 = applyHomography(H, { x: cfg.cols, y: cfg.rows });
          const c3 = applyHomography(H, { x: 0, y: cfg.rows });

          const normCorners: [Point2D, Point2D, Point2D, Point2D] = [
            { x: c0.x / width, y: c0.y / height },
            { x: c1.x / width, y: c1.y / height },
            { x: c2.x / width, y: c2.y / height },
            { x: c3.x / width, y: c3.y / height },
          ];

          // Reject wild/out-of-bounds projections
          const outOfBounds = normCorners.some(
            (p) => p.x < -0.25 || p.x > 1.25 || p.y < -0.25 || p.y > 1.25
          );
          if (outOfBounds) continue;

          // Check convexity
          const sArea =
            (normCorners[1].x - normCorners[0].x) *
              (normCorners[2].y - normCorners[0].y) -
            (normCorners[1].y - normCorners[0].y) *
              (normCorners[2].x - normCorners[0].x);
          if (Math.abs(sArea) < 0.002) continue;

          // Signature deduplication based on sorted quantized corners
          const sig = [...normCorners]
            .sort((a, b) => (a.x !== b.x ? a.x - b.x : a.y - b.y))
            .map((p) => `${Math.round(p.x * 40)},${Math.round(p.y * 40)}`)
            .join('|');
          if (usedSignatures.has(sig)) continue;
          usedSignatures.add(sig);

          hypotheses.push({
            corners: normCorners,
            inlierCount: refinedSrc.length,
            residual: residualSum / refinedSrc.length,
          });
        }
      }
    }
  }

  hypotheses.sort((a, b) => {
    if (b.inlierCount !== a.inlierCount) return b.inlierCount - a.inlierCount;
    return a.residual - b.residual;
  });

  return hypotheses.slice(0, 12);
}
