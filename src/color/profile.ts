import type { CalibrationProfile, CardLayout, PatchMeasurement, Vec3 } from '../types/calibration';

export function serializeProfile(profile: CalibrationProfile): string {
  return JSON.stringify(profile, null, 2);
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isVec3(v: unknown): v is Vec3 {
  return Array.isArray(v) && v.length === 3 && v.every(isFiniteNumber);
}

function isValidLayout(v: unknown): v is CardLayout {
  return v === 'standard' || v === 'flipped-1-3';
}

export function parseAndValidateProfile(jsonText: string): CalibrationProfile {
  let raw: unknown;
  try {
    raw = JSON.parse(jsonText);
  } catch {
    throw new Error('Invalid JSON in profile file.');
  }

  if (typeof raw !== 'object' || raw === null) {
    throw new Error('Profile must be a JSON object.');
  }

  const obj = raw as Record<string, unknown>;

  if (obj.version !== 1) {
    throw new Error(`Unsupported profile version: ${String(obj.version)}`);
  }

  if (!isValidLayout(obj.layout)) {
    throw new Error(`Invalid card layout: ${String(obj.layout)}`);
  }

  if (!isVec3(obj.whiteBalance) || obj.whiteBalance.some((g) => g <= 0)) {
    throw new Error('Invalid whiteBalance gains: expected 3 positive finite numbers.');
  }

  if (
    !Array.isArray(obj.ccm) ||
    obj.ccm.length !== 9 ||
    !obj.ccm.every(isFiniteNumber)
  ) {
    throw new Error('Invalid CCM: expected 9 finite numbers.');
  }

  if (
    !Array.isArray(obj.toneLut) ||
    obj.toneLut.length !== 256 ||
    !obj.toneLut.every((v) => isFiniteNumber(v) && v >= 0 && v <= 1)
  ) {
    throw new Error('Invalid toneLut: expected 256 finite numbers in [0, 1].');
  }

  const statsObj = obj.stats as Record<string, unknown> | undefined;
  if (
    !statsObj ||
    typeof statsObj !== 'object' ||
    !isFiniteNumber(statsObj.meanDeltaEBefore) ||
    !isFiniteNumber(statsObj.maxDeltaEBefore) ||
    !isFiniteNumber(statsObj.meanDeltaEAfter) ||
    !isFiniteNumber(statsObj.maxDeltaEAfter)
  ) {
    throw new Error('Invalid or missing calibration stats.');
  }

  const patches: PatchMeasurement[] = Array.isArray(obj.patches)
    ? (obj.patches as PatchMeasurement[])
    : [];

  return {
    version: 1,
    id: typeof obj.id === 'string' && obj.id ? obj.id : `imported-${Date.now()}`,
    name: typeof obj.name === 'string' && obj.name ? obj.name : 'Imported Profile',
    createdAt: typeof obj.createdAt === 'string' ? obj.createdAt : new Date().toISOString(),
    layout: obj.layout,
    sourceImageName:
      typeof obj.sourceImageName === 'string' ? obj.sourceImageName : undefined,
    whiteBalance: obj.whiteBalance,
    ccm: obj.ccm,
    toneLut: obj.toneLut,
    stats: {
      meanDeltaEBefore: statsObj.meanDeltaEBefore,
      maxDeltaEBefore: statsObj.maxDeltaEBefore,
      meanDeltaEAfter: statsObj.meanDeltaEAfter,
      maxDeltaEAfter: statsObj.maxDeltaEAfter,
      meanDeltaEAfterMatrixOnly: isFiniteNumber(statsObj.meanDeltaEAfterMatrixOnly)
        ? statsObj.meanDeltaEAfterMatrixOnly
        : statsObj.meanDeltaEAfter,
      maxDeltaEAfterMatrixOnly: isFiniteNumber(statsObj.maxDeltaEAfterMatrixOnly)
        ? statsObj.maxDeltaEAfterMatrixOnly
        : statsObj.maxDeltaEAfter,
    },
    patches,
  };
}
