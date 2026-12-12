import { describe, expect, it } from 'vitest';
import type { CardLayout, Point2D, Vec3 } from '../../types/calibration';
import {
  deltaE2000,
  labToXyzD50,
  linearSrgbToXyzD65,
  linearToSrgb,
  srgbToLinear,
  xyzD50ToLab,
  xyzD50ToXyzD65,
  xyzD65ToLinearSrgb,
  xyzD65ToXyzD50,
} from '../colorSpaces';
import { getReferencePatches } from '../referenceCards';
import { parseAndValidateProfile, serializeProfile } from '../profile';
import { solveCalibrationProfile } from '../solver';
import { disambiguateAndScore } from '../../cv/disambiguate';
import { applyHomography, computeHomography } from '../../cv/homography';

describe('colorSpaces', () => {
  it('round-trips sRGB <-> Linear <-> XYZ (D65) <-> XYZ (D50) <-> CIELAB within 1e-4', () => {
    const testLabs: Vec3[] = [
      [38, 14, 16],
      [66, 16, 18],
      [50, -5, -22],
      [71, -32, 0],
      [82, 4, 79],
      [96, 0, 0],
      [20, 0, 0],
    ];

    for (const lab of testLabs) {
      const xyz50 = labToXyzD50(lab);
      const xyz65 = xyzD50ToXyzD65(xyz50);
      const lin = xyzD65ToLinearSrgb(xyz65);
      const srgb = lin.map(linearToSrgb) as Vec3;
      const linBack = srgb.map(srgbToLinear) as Vec3;
      const xyz65Back = linearSrgbToXyzD65(linBack);
      const xyz50Back = xyzD65ToXyzD50(xyz65Back);
      const labBack = xyzD50ToLab(xyz50Back);

      expect(Math.abs(labBack[0] - lab[0])).toBeLessThan(1e-4);
      expect(Math.abs(labBack[1] - lab[1])).toBeLessThan(1e-4);
      expect(Math.abs(labBack[2] - lab[2])).toBeLessThan(1e-4);
    }
  });

  it('computes exact CIEDE2000 values matching Sharma, Wu, Dalal (2005)', () => {
    expect(deltaE2000([50, 0, 0], [50, 0, 0])).toBe(0);

    const de1 = deltaE2000(
      [50.0, 2.6772, -79.7751],
      [50.0, 0.0, -82.7485]
    );
    expect(de1).toBeCloseTo(2.0425, 4);

    const de2 = deltaE2000(
      [50.0, 3.1571, -77.2803],
      [50.0, 0.0, -82.7485]
    );
    expect(de2).toBeCloseTo(2.8615, 4);
  });
});

describe('referenceCards', () => {
  it('mirrors rows 1 and 3 for flipped-1-3 while preserving rows 2 and 4', () => {
    const std = getReferencePatches('standard');
    const flp = getReferencePatches('flipped-1-3');
    expect(std).toHaveLength(24);
    expect(flp).toHaveLength(24);

    // Row 1 (index 0..5) mirrored
    expect(flp[0].name).toBe(std[5].name);
    expect(flp[5].name).toBe(std[0].name);
    // Row 2 (index 6..11) unchanged
    expect(flp[6].name).toBe(std[6].name);
    expect(flp[11].name).toBe(std[11].name);
    // Row 3 (index 12..17) mirrored
    expect(flp[12].name).toBe(std[17].name);
    expect(flp[17].name).toBe(std[12].name);
    // Row 4 (index 18..23) unchanged
    expect(flp[18].name).toBe('White');
    expect(flp[23].name).toBe('Black');
  });
});

describe('solver & profile', () => {
  it('recovers synthetic WB + 3x3 cross-talk + gamma distortion to ΔE00 < 2.0', () => {
    const ref = getReferencePatches('standard');

    // Distort reference patches with a warm cast, channel cross-talk, and gamma shift
    const wbDistort: Vec3 = [1.22, 0.96, 0.68];
    const mDistort = [
      [0.92, 0.08, 0.02],
      [0.04, 0.95, 0.05],
      [0.01, 0.06, 0.90],
    ];

    const distortedSrgb: Vec3[] = ref.map((p) => {
      const [r, g, b] = p.targetLinearRgb;
      const lr = Math.pow(
        Math.max(
          0,
          (mDistort[0][0] * r + mDistort[0][1] * g + mDistort[0][2] * b) *
            wbDistort[0]
        ),
        1.15
      );
      const lg = Math.pow(
        Math.max(
          0,
          (mDistort[1][0] * r + mDistort[1][1] * g + mDistort[1][2] * b) *
            wbDistort[1]
        ),
        1.15
      );
      const lb = Math.pow(
        Math.max(
          0,
          (mDistort[2][0] * r + mDistort[2][1] * g + mDistort[2][2] * b) *
            wbDistort[2]
        ),
        1.15
      );
      return [
        linearToSrgb(Math.min(1, lr)) * 255,
        linearToSrgb(Math.min(1, lg)) * 255,
        linearToSrgb(Math.min(1, lb)) * 255,
      ];
    });

    const profile = solveCalibrationProfile(distortedSrgb, 'standard', {
      sourceImageName: 'synthetic.png',
    });

    expect(profile.stats.meanDeltaEBefore).toBeGreaterThan(8);
    expect(profile.stats.meanDeltaEAfter).toBeLessThan(2.0);
    expect(profile.stats.maxDeltaEAfter).toBeLessThan(5.0);

    // JSON serialization round-trip
    const json = serializeProfile(profile);
    const parsed = parseAndValidateProfile(json);
    expect(parsed.layout).toBe('standard');
    expect(parsed.toneLut).toHaveLength(256);
    expect(parsed.ccm).toHaveLength(9);

    // Validation errors
    expect(() => parseAndValidateProfile('not json')).toThrow();
    expect(() =>
      parseAndValidateProfile(JSON.stringify({ ...profile, version: 2 }))
    ).toThrow();
    expect(() =>
      parseAndValidateProfile(
        JSON.stringify({ ...profile, toneLut: [0, 1] })
      )
    ).toThrow();
  });

  it('disambiguates all 4 rotations x 2 layouts accurately', () => {
    const W = 480;
    const H = 480;

    for (const layout of ['standard', 'flipped-1-3'] as CardLayout[]) {
      const ref = getReferencePatches(layout);

      for (const rotDeg of [0, 90, 180, 270] as const) {
        const rgba = new Uint8ClampedArray(W * H * 4);
        // Dark background
        for (let i = 0; i < W * H; i++) {
          rgba[i * 4] = 32;
          rgba[i * 4 + 1] = 32;
          rgba[i * 4 + 2] = 32;
          rgba[i * 4 + 3] = 255;
        }

        // Canonical outer card corners placed in rotated orientation inside WxH
        // Center (240, 240), landscape size 300x200 before rotation
        const cx = 240;
        const cy = 240;
        const rad = (rotDeg * Math.PI) / 180;
        const cos = Math.cos(rad);
        const sin = Math.sin(rad);
        const rotPt = (dx: number, dy: number): Point2D => ({
          x: cx + dx * cos - dy * sin,
          y: cy + dx * sin + dy * cos,
        });

        const trueCornersPx = [
          rotPt(-150, -100), // TL (Dark Skin)
          rotPt(150, -100),  // TR
          rotPt(150, 100),   // BR (Black)
          rotPt(-150, 100),  // BL (White)
        ];

        const Hcard = computeHomography(
          [
            { x: 0, y: 0 },
            { x: 6, y: 0 },
            { x: 6, y: 4 },
            { x: 0, y: 4 },
          ],
          trueCornersPx
        )!;

        // Paint each patch
        for (let r = 0; r < 4; r++) {
          for (let c = 0; c < 6; c++) {
            const patch = ref[r * 6 + c];
            const rgb = patch.targetSrgb;
            const p0 = applyHomography(Hcard, { x: c + 0.08, y: r + 0.08 });
            const p2 = applyHomography(Hcard, { x: c + 0.92, y: r + 0.92 });
            const xMin = Math.max(0, Math.floor(Math.min(p0.x, p2.x)));
            const xMax = Math.min(W - 1, Math.ceil(Math.max(p0.x, p2.x)));
            const yMin = Math.max(0, Math.floor(Math.min(p0.y, p2.y)));
            const yMax = Math.min(H - 1, Math.ceil(Math.max(p0.y, p2.y)));

            for (let y = yMin; y <= yMax; y++) {
              for (let x = xMin; x <= xMax; x++) {
                const idx = (y * W + x) * 4;
                rgba[idx] = Math.round(rgb[0]);
                rgba[idx + 1] = Math.round(rgb[1]);
                rgba[idx + 2] = Math.round(rgb[2]);
              }
            }
          }
        }

        // Pass normalized corners in an arbitrary cyclic order (simulating raw detector quad)
        const normCorners = trueCornersPx.map((p) => ({
          x: p.x / W,
          y: p.y / H,
        })) as [Point2D, Point2D, Point2D, Point2D];

        const result = disambiguateAndScore(rgba, W, H, normCorners, 'auto');
        expect(result.detected).toBe(true);
        expect(result.layout).toBe(layout);
        // Canonical TL corner should match trueCornersPx[0]
        expect(result.corners[0].x * W).toBeCloseTo(trueCornersPx[0].x, 0);
        expect(result.corners[0].y * H).toBeCloseTo(trueCornersPx[0].y, 0);
      }
    }
  });
});
