import type { Vec3 } from '../types/calibration';

// Reference white points (CIE 1931 2-degree standard observer)
export const D50_WHITE: Vec3 = [0.96422, 1.0, 0.82521];
export const D65_WHITE: Vec3 = [0.95047, 1.0, 1.08883];

type Mat3 = [Vec3, Vec3, Vec3];

function mat3MulVec3(m: Mat3, v: Vec3): Vec3 {
  return [
    m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
    m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
    m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2],
  ];
}

function mat3Mul(a: Mat3, b: Mat3): Mat3 {
  const res: Mat3 = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      res[i][j] = a[i][0] * b[0][j] + a[i][1] * b[1][j] + a[i][2] * b[2][j];
    }
  }
  return res;
}

function invertMat3(m: Mat3): Mat3 {
  const [a, b, c] = m[0];
  const [d, e, f] = m[1];
  const [g, h, i] = m[2];
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const D = -(b * i - c * h);
  const E = a * i - c * g;
  const F = -(a * h - b * g);
  const G = b * f - c * e;
  const H = -(a * f - c * d);
  const I = a * e - b * d;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-15) {
    throw new Error('Singular 3x3 matrix');
  }
  const invDet = 1 / det;
  return [
    [A * invDet, D * invDet, G * invDet],
    [B * invDet, E * invDet, H * invDet],
    [C * invDet, F * invDet, I * invDet],
  ];
}

// IEC 61966-2-1 Linear sRGB -> XYZ (D65)
const M_LINEAR_SRGB_TO_XYZ_D65: Mat3 = [
  [0.4124564, 0.3575761, 0.1804375],
  [0.2126729, 0.7151522, 0.0721750],
  [0.0193339, 0.1191920, 0.9503041],
];

const M_XYZ_D65_TO_LINEAR_SRGB: Mat3 = invertMat3(M_LINEAR_SRGB_TO_XYZ_D65);

// Bradford cone response matrix
const M_BRADFORD: Mat3 = [
  [0.8951, 0.2664, -0.1614],
  [-0.7502, 1.7135, 0.0367],
  [0.0389, -0.0685, 1.0296],
];

const M_BRADFORD_INV: Mat3 = invertMat3(M_BRADFORD);

function buildBradfordAdaptation(srcWhite: Vec3, dstWhite: Vec3): Mat3 {
  const srcCone = mat3MulVec3(M_BRADFORD, srcWhite);
  const dstCone = mat3MulVec3(M_BRADFORD, dstWhite);
  const scale: Mat3 = [
    [dstCone[0] / srcCone[0], 0, 0],
    [0, dstCone[1] / srcCone[1], 0],
    [0, 0, dstCone[2] / srcCone[2]],
  ];
  return mat3Mul(M_BRADFORD_INV, mat3Mul(scale, M_BRADFORD));
}

const M_D50_TO_D65 = buildBradfordAdaptation(D50_WHITE, D65_WHITE);
const M_D65_TO_D50 = invertMat3(M_D50_TO_D65);

export function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

export function clamp255(x: number): number {
  return x < 0 ? 0 : x > 255 ? 255 : x;
}

/**
 * IEC 61966-2-1 inverse sRGB companding (sRGB [0..1] -> linear [0..1]).
 */
export function srgbToLinear(c: number): number {
  if (c <= 0) return 0;
  if (c <= 0.04045) return c / 12.92;
  return Math.pow((c + 0.055) / 1.055, 2.4);
}

/**
 * IEC 61966-2-1 forward sRGB companding (linear [0..1] -> sRGB [0..1]).
 */
export function linearToSrgb(c: number): number {
  if (c <= 0) return 0;
  if (c <= 0.0031308) return 12.92 * c;
  const v = 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return v > 1 ? 1 : v;
}

export function srgbVecToLinear(rgb01: Vec3): Vec3 {
  return [srgbToLinear(rgb01[0]), srgbToLinear(rgb01[1]), srgbToLinear(rgb01[2])];
}

export function linearVecToSrgb(lin: Vec3): Vec3 {
  return [linearToSrgb(lin[0]), linearToSrgb(lin[1]), linearToSrgb(lin[2])];
}

export function srgb255ToLinear(rgb255: Vec3): Vec3 {
  return [
    srgbToLinear(rgb255[0] / 255),
    srgbToLinear(rgb255[1] / 255),
    srgbToLinear(rgb255[2] / 255),
  ];
}

export function linearToSrgb255(lin: Vec3): Vec3 {
  return [
    clamp255(linearToSrgb(lin[0]) * 255),
    clamp255(linearToSrgb(lin[1]) * 255),
    clamp255(linearToSrgb(lin[2]) * 255),
  ];
}

export function linearSrgbToXyzD65(lin: Vec3): Vec3 {
  return mat3MulVec3(M_LINEAR_SRGB_TO_XYZ_D65, lin);
}

export function xyzD65ToLinearSrgb(xyz: Vec3): Vec3 {
  return mat3MulVec3(M_XYZ_D65_TO_LINEAR_SRGB, xyz);
}

export function xyzD50ToXyzD65(xyz: Vec3): Vec3 {
  return mat3MulVec3(M_D50_TO_D65, xyz);
}

export function xyzD65ToXyzD50(xyz: Vec3): Vec3 {
  return mat3MulVec3(M_D65_TO_D50, xyz);
}

const LAB_EPSILON = 216 / 24389;
const LAB_KAPPA = 24389 / 27;

function labF(t: number): number {
  return t > LAB_EPSILON ? Math.cbrt(t) : (LAB_KAPPA * t + 16) / 116;
}

function labFInv(f: number): number {
  const f3 = f * f * f;
  return f3 > LAB_EPSILON ? f3 : (116 * f - 16) / LAB_KAPPA;
}

export function xyzD50ToLab(xyz: Vec3): Vec3 {
  const fx = labF(xyz[0] / D50_WHITE[0]);
  const fy = labF(xyz[1] / D50_WHITE[1]);
  const fz = labF(xyz[2] / D50_WHITE[2]);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

export function labToXyzD50(lab: Vec3): Vec3 {
  const fy = (lab[0] + 16) / 116;
  const fx = lab[1] / 500 + fy;
  const fz = fy - lab[2] / 200;
  return [
    labFInv(fx) * D50_WHITE[0],
    labFInv(fy) * D50_WHITE[1],
    labFInv(fz) * D50_WHITE[2],
  ];
}

export function labD50ToLinearSrgb(lab: Vec3): Vec3 {
  return xyzD65ToLinearSrgb(xyzD50ToXyzD65(labToXyzD50(lab)));
}

export function linearSrgbToLabD50(lin: Vec3): Vec3 {
  return xyzD50ToLab(xyzD65ToXyzD50(linearSrgbToXyzD65(lin)));
}

export function labD50ToSrgb255(lab: Vec3): Vec3 {
  const lin = labD50ToLinearSrgb(lab);
  return [
    clamp255(linearToSrgb(clamp01(lin[0])) * 255),
    clamp255(linearToSrgb(clamp01(lin[1])) * 255),
    clamp255(linearToSrgb(clamp01(lin[2])) * 255),
  ];
}

export function srgb255ToLabD50(rgb255: Vec3): Vec3 {
  return linearSrgbToLabD50(srgb255ToLinear(rgb255));
}

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const POW25_7 = Math.pow(25, 7);

function atan2Deg(y: number, x: number): number {
  if (y === 0 && x === 0) return 0;
  const deg = Math.atan2(y, x) * RAD_TO_DEG;
  return deg >= 0 ? deg : deg + 360;
}

/**
 * Exact CIEDE2000 color difference (Sharma, Wu, Dalal 2005) with kL = kC = kH = 1.
 */
export function deltaE2000(lab1: Vec3, lab2: Vec3): number {
  const [L1, a1, b1] = lab1;
  const [L2, a2, b2] = lab2;

  const C1 = Math.hypot(a1, b1);
  const C2 = Math.hypot(a2, b2);
  const Cbar = 0.5 * (C1 + C2);
  const Cbar7 = Math.pow(Cbar, 7);
  const G = 0.5 * (1 - Math.sqrt(Cbar7 / (Cbar7 + POW25_7)));

  const a1p = (1 + G) * a1;
  const a2p = (1 + G) * a2;
  const C1p = Math.hypot(a1p, b1);
  const C2p = Math.hypot(a2p, b2);

  const h1p = C1p === 0 ? 0 : atan2Deg(b1, a1p);
  const h2p = C2p === 0 ? 0 : atan2Deg(b2, a2p);

  const dLp = L2 - L1;
  const dCp = C2p - C1p;

  let dhp = 0;
  const Cprod = C1p * C2p;
  if (Cprod !== 0) {
    const diff = h2p - h1p;
    if (Math.abs(diff) <= 180) {
      dhp = diff;
    } else if (diff > 180) {
      dhp = diff - 360;
    } else {
      dhp = diff + 360;
    }
  }

  const dHp = 2 * Math.sqrt(Cprod) * Math.sin(0.5 * dhp * DEG_TO_RAD);

  const Lbarp = 0.5 * (L1 + L2);
  const Cbarp = 0.5 * (C1p + C2p);

  let hbarp: number;
  if (Cprod === 0) {
    hbarp = h1p + h2p;
  } else if (Math.abs(h1p - h2p) <= 180) {
    hbarp = 0.5 * (h1p + h2p);
  } else if (h1p + h2p < 360) {
    hbarp = 0.5 * (h1p + h2p + 360);
  } else {
    hbarp = 0.5 * (h1p + h2p - 360);
  }

  const T =
    1 -
    0.17 * Math.cos((hbarp - 30) * DEG_TO_RAD) +
    0.24 * Math.cos(2 * hbarp * DEG_TO_RAD) +
    0.32 * Math.cos((3 * hbarp + 6) * DEG_TO_RAD) -
    0.20 * Math.cos((4 * hbarp - 63) * DEG_TO_RAD);

  const dTheta = 30 * Math.exp(-Math.pow((hbarp - 275) / 25, 2));
  const Cbarp7 = Math.pow(Cbarp, 7);
  const RC = 2 * Math.sqrt(Cbarp7 / (Cbarp7 + POW25_7));

  const LbarMinus50Sq = Math.pow(Lbarp - 50, 2);
  const SL = 1 + (0.015 * LbarMinus50Sq) / Math.sqrt(20 + LbarMinus50Sq);
  const SC = 1 + 0.045 * Cbarp;
  const SH = 1 + 0.015 * Cbarp * T;
  const RT = -Math.sin(2 * dTheta * DEG_TO_RAD) * RC;

  const termL = dLp / SL;
  const termC = dCp / SC;
  const termH = dHp / SH;

  return Math.sqrt(termL * termL + termC * termC + termH * termH + RT * termC * termH);
}
