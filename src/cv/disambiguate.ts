import type {
  CardLayout,
  CardLayoutPreference,
  DetectionResult,
  Point2D,
  Vec3,
} from '../types/calibration';
import {
  deltaE2000,
  linearSrgbToLabD50,
  srgb255ToLinear,
} from '../color/colorSpaces';
import { getReferencePatches } from '../color/referenceCards';
import { computeNeutralWhiteBalance } from '../color/solver';
import { sampleCardFromCorners } from './sampler';

const ALL_LAYOUTS: CardLayout[] = ['standard', 'flipped-1-3'];

function rotateCorners(
  corners: [Point2D, Point2D, Point2D, Point2D],
  shift: number
): [Point2D, Point2D, Point2D, Point2D] {
  return [
    corners[shift % 4],
    corners[(shift + 1) % 4],
    corners[(shift + 2) % 4],
    corners[(shift + 3) % 4],
  ];
}

function evaluateCandidate(
  sampledSrgb: Vec3[],
  patchStdDevs: number[],
  layout: CardLayout
): {
  totalCost: number;
  meanPostWbDeltaE: number;
  neutralChroma: number;
  lumaInversions: number;
  meanStdDev: number;
} {
  const ref = getReferencePatches(layout);
  const wb = computeNeutralWhiteBalance(sampledSrgb, layout);

  const labs: Vec3[] = new Array(24);
  let sumDe = 0;
  for (let i = 0; i < 24; i++) {
    const lin = srgb255ToLinear(sampledSrgb[i]);
    const wbLin: Vec3 = [lin[0] * wb[0], lin[1] * wb[1], lin[2] * wb[2]];
    labs[i] = linearSrgbToLabD50(wbLin);
    sumDe += deltaE2000(labs[i], ref[i].lab);
  }

  const meanPostWbDeltaE = sumDe / 24;

  // Row 4 (indices 18..23) should be low-chroma neutrals decreasing from White (96) to Black (20)
  let chromaSum = 0;
  for (let k = 0; k < 6; k++) {
    const [, a, b] = labs[18 + k];
    chromaSum += Math.hypot(a, b);
  }
  const neutralChroma = chromaSum / 6;

  let lumaInversions = 0;
  for (let k = 0; k < 5; k++) {
    if (labs[18 + k][0] < labs[18 + k + 1][0] - 2.0) {
      lumaInversions++;
    }
  }
  const spanPenalty = labs[18][0] - labs[23][0] < 25 ? 25 : 0;

  let stdSum = 0;
  for (const s of patchStdDevs) stdSum += s;
  const meanStdDev = stdSum / 24;

  const totalCost =
    meanPostWbDeltaE +
    0.35 * neutralChroma +
    15 * lumaInversions +
    spanPenalty +
    0.15 * meanStdDev;

  return {
    totalCost,
    meanPostWbDeltaE,
    neutralChroma,
    lumaInversions,
    meanStdDev,
  };
}

/**
 * Disambiguate orientation (0/90/180/270) and card layout (standard vs flipped-1-3)
 * from raw quad corners in cyclic order [TL, TR, BR, BL] (can be landscape or portrait).
 */
export function disambiguateAndScore(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  rawCorners: [Point2D, Point2D, Point2D, Point2D],
  layoutPreference: CardLayoutPreference = 'auto'
): DetectionResult {
  const layouts: CardLayout[] =
    layoutPreference === 'auto' ? ALL_LAYOUTS : [layoutPreference];

  let best: {
    cost: number;
    layout: CardLayout;
    corners: [Point2D, Point2D, Point2D, Point2D];
    sample: ReturnType<typeof sampleCardFromCorners>;
    evalRes: ReturnType<typeof evaluateCandidate>;
  } | null = null;

  let secondBestDiffLayoutCost = Infinity;

  // Try both clockwise and counter-clockwise winding in case rawCorners came in inverted
  const windings: [Point2D, Point2D, Point2D, Point2D][] = [
    rawCorners,
    [rawCorners[0], rawCorners[3], rawCorners[2], rawCorners[1]],
  ];

  // Ensure canonical orientation matches visual aspect: try all 4 cyclic shifts
  for (const winding of windings) {
    // Check signed area to pick positive (CW in image Y-down coords) winding first
    const area2 =
      (winding[1].x - winding[0].x) * (winding[2].y - winding[0].y) -
      (winding[1].y - winding[0].y) * (winding[2].x - winding[0].x);
    if (area2 < 0) continue;

    for (let shift = 0; shift < 4; shift++) {
      const rotCorners = rotateCorners(winding, shift);
      // Verify edge aspect ratio roughly matches 6:4 (landscape) when mapping to 6x4 canonical space
      const topLen = Math.hypot(
        (rotCorners[1].x - rotCorners[0].x) * width,
        (rotCorners[1].y - rotCorners[0].y) * height
      );
      const leftLen = Math.hypot(
        (rotCorners[3].x - rotCorners[0].x) * width,
        (rotCorners[3].y - rotCorners[0].y) * height
      );
      if (topLen < 8 || leftLen < 8) continue;

      const sample = sampleCardFromCorners(rgba, width, height, rotCorners);

      for (const layout of layouts) {
        const evalRes = evaluateCandidate(
          sample.sampledSrgb,
          sample.patchStdDevs,
          layout
        );

        // Penalize mapping the shorter edge to 6 columns if aspect is strongly non-square
        const ratio = topLen / leftLen;
        const aspectPenalty =
          ratio < 0.9 ? 30 * (0.9 - ratio) : ratio > 2.2 ? 15 * (ratio - 2.2) : 0;
        const cost = evalRes.totalCost + aspectPenalty;

        if (!best || cost < best.cost) {
          if (best && best.layout !== layout) {
            secondBestDiffLayoutCost = Math.min(
              secondBestDiffLayoutCost,
              best.cost
            );
          }
          best = {
            cost,
            layout,
            corners: rotCorners,
            sample,
            evalRes,
          };
        } else if (layout !== best.layout) {
          secondBestDiffLayoutCost = Math.min(secondBestDiffLayoutCost, cost);
        }
      }
    }
  }

  if (!best) {
    return {
      detected: false,
      confidence: 0,
      layout: layoutPreference === 'auto' ? 'standard' : layoutPreference,
      corners: rawCorners,
      patchCenters: [],
      patchQuads: [],
      sampledSrgb: [],
      patchStdDevs: [],
      meanPostWbDeltaE: 999,
      reason: 'Degenerate corner geometry',
    };
  }

  const de = best.evalRes.meanPostWbDeltaE;
  const deScore = Math.max(0, Math.min(1, 1 - (de - 3) / 22));
  const monoScore = best.evalRes.lumaInversions === 0 ? 1 : 0.4;
  const stdScore = Math.max(0, Math.min(1, 1 - best.evalRes.meanStdDev / 35));
  const marginBonus =
    secondBestDiffLayoutCost < Infinity
      ? Math.min(0.1, Math.max(0, (secondBestDiffLayoutCost - best.cost) / 40))
      : 0.05;

  const confidence = Math.max(
    0,
    Math.min(1, 0.65 * deScore + 0.2 * monoScore + 0.1 * stdScore + marginBonus)
  );
  const detected = confidence >= 0.45 && de < 22 && best.evalRes.lumaInversions <= 1;

  return {
    detected,
    confidence,
    layout: best.layout,
    corners: best.corners,
    patchCenters: best.sample.patchCenters,
    patchQuads: best.sample.patchQuads,
    sampledSrgb: best.sample.sampledSrgb,
    patchStdDevs: best.sample.patchStdDevs,
    meanPostWbDeltaE: de,
    reason: detected
      ? undefined
      : `Low match confidence (${(confidence * 100).toFixed(0)}%, ΔE=${de.toFixed(1)})`,
  };
}
