import type { CardLayout, ReferencePatch, Vec3 } from '../types/calibration';
import { labD50ToLinearSrgb, labD50ToSrgb255 } from './colorSpaces';

interface RawPatchDef {
  name: string;
  lab: Vec3;
}

// Standard 24-patch CIELAB (D50) table from PLAN.md Section 2.1 (6 columns x 4 rows)
const STANDARD_RAW_PATCHES: RawPatchDef[] = [
  // Row 1
  { name: 'Dark Skin', lab: [38, 14, 16] },
  { name: 'Light Skin', lab: [66, 16, 18] },
  { name: 'Blue Sky', lab: [50, -5, -22] },
  { name: 'Foliage', lab: [43, -14, 21] },
  { name: 'Blue Flower', lab: [55, 9, -25] },
  { name: 'Bluish Green', lab: [71, -32, 0] },
  // Row 2
  { name: 'Orange', lab: [62, 34, 60] },
  { name: 'Purplish Blue', lab: [40, 9, -43] },
  { name: 'Moderate Red', lab: [52, 48, 17] },
  { name: 'Purple', lab: [31, 21, -21] },
  { name: 'Yellow Green', lab: [72, -23, 57] },
  { name: 'Orange Yellow', lab: [73, 19, 68] },
  // Row 3
  { name: 'Dark Blue', lab: [29, 19, -54] },
  { name: 'Green', lab: [55, -39, 33] },
  { name: 'Red', lab: [42, 57, 29] },
  { name: 'Yellow', lab: [82, 4, 79] },
  { name: 'Magenta', lab: [51, 50, -13] },
  { name: 'Cyan', lab: [50, -28, -29] },
  // Row 4 (Neutral Grayscale Ramp)
  { name: 'White', lab: [96, 0, 0] },
  { name: 'Neutral 8', lab: [81, 0, 0] },
  { name: 'Neutral 6.5', lab: [66, 0, 0] },
  { name: 'Neutral 5', lab: [52, 0, 0] },
  { name: 'Neutral 3.5', lab: [35, 0, 0] },
  { name: 'Black', lab: [20, 0, 0] },
];

function buildLayoutPatches(layout: CardLayout): ReferencePatch[] {
  const result: ReferencePatch[] = [];
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 6; col++) {
      const index = row * 6 + col;
      // For flipped-1-3 (e.g. Datacolor SpyderCHECKR 24), Rows 0 and 2 (1-based Rows 1 & 3) are mirrored horizontally
      const srcCol =
        layout === 'flipped-1-3' && (row === 0 || row === 2) ? 5 - col : col;
      const raw = STANDARD_RAW_PATCHES[row * 6 + srcCol];
      const targetLinearRgb = labD50ToLinearSrgb(raw.lab);
      const targetSrgb = labD50ToSrgb255(raw.lab);
      result.push({
        index,
        row,
        col,
        name: raw.name,
        lab: [...raw.lab] as Vec3,
        targetLinearRgb,
        targetSrgb,
      });
    }
  }
  return result;
}

const STANDARD_PATCHES = buildLayoutPatches('standard');
const FLIPPED_PATCHES = buildLayoutPatches('flipped-1-3');

export function getReferencePatches(layout: CardLayout): ReferencePatch[] {
  return layout === 'flipped-1-3' ? FLIPPED_PATCHES : STANDARD_PATCHES;
}
