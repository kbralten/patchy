import type { Point2D } from '../types/calibration';

/** 3x3 Homography matrix in row-major order (length 9) */
export type Homography = [
  number, number, number,
  number, number, number,
  number, number, number
];

function normalizePoints(pts: Point2D[]): {
  normPts: Point2D[];
  T: Homography;
} {
  const n = pts.length;
  let mx = 0;
  let my = 0;
  for (const p of pts) {
    mx += p.x;
    my += p.y;
  }
  mx /= n;
  my /= n;

  let meanDist = 0;
  for (const p of pts) {
    meanDist += Math.hypot(p.x - mx, p.y - my);
  }
  meanDist /= n;

  const scale = meanDist > 1e-8 ? Math.SQRT2 / meanDist : 1;
  const T: Homography = [
    scale, 0, -scale * mx,
    0, scale, -scale * my,
    0, 0, 1,
  ];

  const normPts = pts.map((p) => ({
    x: scale * (p.x - mx),
    y: scale * (p.y - my),
  }));

  return { normPts, T };
}

function mul3x3(A: Homography, B: Homography): Homography {
  return [
    A[0] * B[0] + A[1] * B[3] + A[2] * B[6],
    A[0] * B[1] + A[1] * B[4] + A[2] * B[7],
    A[0] * B[2] + A[1] * B[5] + A[2] * B[8],

    A[3] * B[0] + A[4] * B[3] + A[5] * B[6],
    A[3] * B[1] + A[4] * B[4] + A[5] * B[7],
    A[3] * B[2] + A[4] * B[5] + A[5] * B[8],

    A[6] * B[0] + A[7] * B[3] + A[8] * B[6],
    A[6] * B[1] + A[7] * B[4] + A[8] * B[7],
    A[6] * B[2] + A[7] * B[5] + A[8] * B[8],
  ];
}

export function invertHomography(H: Homography): Homography | null {
  const [a, b, c, d, e, f, g, h, i] = H;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const D = -(b * i - c * h);
  const E = a * i - c * g;
  const F = -(a * h - b * g);
  const G = b * f - c * e;
  const Hc = -(a * f - c * d);
  const I = a * e - b * d;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-15) return null;
  const inv = 1 / det;
  return [
    A * inv, D * inv, G * inv,
    B * inv, E * inv, Hc * inv,
    C * inv, F * inv, I * inv,
  ];
}

/**
 * Find the unit eigenvector corresponding to the smallest eigenvalue
 * of a symmetric 9x9 matrix using cyclic Jacobi rotations.
 */
function smallestEigenvector9x9(S: Float64Array): number[] {
  const n = 9;
  const A = new Float64Array(S);
  const V = new Float64Array(n * n);
  for (let i = 0; i < n; i++) V[i * n + i] = 1;

  for (let sweep = 0; sweep < 25; sweep++) {
    let offDiagSum = 0;
    for (let p = 0; p < n - 1; p++) {
      for (let q = p + 1; q < n; q++) {
        const apq = A[p * n + q];
        offDiagSum += Math.abs(apq);
        if (Math.abs(apq) < 1e-14) continue;

        const app = A[p * n + p];
        const aqq = A[q * n + q];
        const tau = (aqq - app) / (2 * apq);
        const t =
          tau >= 0
            ? 1 / (tau + Math.sqrt(1 + tau * tau))
            : -1 / (-tau + Math.sqrt(1 + tau * tau));
        const c = 1 / Math.sqrt(1 + t * t);
        const s = t * c;

        A[p * n + p] = app - t * apq;
        A[q * n + q] = aqq + t * apq;
        A[p * n + q] = 0;
        A[q * n + p] = 0;

        for (let r = 0; r < n; r++) {
          if (r === p || r === q) continue;
          const arp = A[r * n + p];
          const arq = A[r * n + q];
          A[r * n + p] = c * arp - s * arq;
          A[p * n + r] = A[r * n + p];
          A[r * n + q] = s * arp + c * arq;
          A[q * n + r] = A[r * n + q];
        }

        for (let r = 0; r < n; r++) {
          const vrp = V[r * n + p];
          const vrq = V[r * n + q];
          V[r * n + p] = c * vrp - s * vrq;
          V[r * n + q] = s * vrp + c * vrq;
        }
      }
    }
    if (offDiagSum < 1e-12) break;
  }

  let minCol = 0;
  let minVal = A[0];
  for (let i = 1; i < n; i++) {
    if (A[i * n + i] < minVal) {
      minVal = A[i * n + i];
      minCol = i;
    }
  }

  const vec = new Array<number>(9);
  for (let r = 0; r < 9; r++) {
    vec[r] = V[r * n + minCol];
  }
  return vec;
}

/**
 * Compute 3x3 planar homography mapping srcPts -> dstPts using Hartley-normalized DLT.
 */
export function computeHomography(
  srcPts: Point2D[],
  dstPts: Point2D[]
): Homography | null {
  const n = srcPts.length;
  if (n < 4 || dstPts.length !== n) return null;

  const { normPts: sNorm, T: Ts } = normalizePoints(srcPts);
  const { normPts: dNorm, T: Td } = normalizePoints(dstPts);

  // Build A^T A (9x9 symmetric matrix) directly from the 2*N DLT equations
  const AtA = new Float64Array(81);

  for (let k = 0; k < n; k++) {
    const x = sNorm[k].x;
    const y = sNorm[k].y;
    const u = dNorm[k].x;
    const v = dNorm[k].y;

    const r1 = [-x, -y, -1, 0, 0, 0, u * x, u * y, u];
    const r2 = [0, 0, 0, -x, -y, -1, v * x, v * y, v];

    for (let i = 0; i < 9; i++) {
      for (let j = i; j < 9; j++) {
        const val = r1[i] * r1[j] + r2[i] * r2[j];
        AtA[i * 9 + j] += val;
      }
    }
  }

  for (let i = 0; i < 9; i++) {
    for (let j = 0; j < i; j++) {
      AtA[i * 9 + j] = AtA[j * 9 + i];
    }
  }

  const h = smallestEigenvector9x9(AtA);
  const Hnorm: Homography = [
    h[0], h[1], h[2],
    h[3], h[4], h[5],
    h[6], h[7], h[8],
  ];

  const TdInv = invertHomography(Td);
  if (!TdInv) return null;

  const H = mul3x3(TdInv, mul3x3(Hnorm, Ts));
  const scale = Math.abs(H[8]) > 1e-8 ? H[8] : 1;
  return H.map((v) => v / scale) as Homography;
}

export function applyHomography(H: Homography, p: Point2D): Point2D {
  const w = H[6] * p.x + H[7] * p.y + H[8];
  const denom = Math.abs(w) > 1e-8 ? w : 1e-8;
  return {
    x: (H[0] * p.x + H[1] * p.y + H[2]) / denom,
    y: (H[3] * p.x + H[4] * p.y + H[5]) / denom,
  };
}
