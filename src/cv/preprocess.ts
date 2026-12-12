export interface DownsampledImage {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
}

/**
 * Downsample RGBA buffer to fit within maxDim using area-averaged box filtering.
 */
export function downsampleRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  maxDim = 1200
): DownsampledImage {
  const maxSide = Math.max(width, height);
  if (maxSide <= maxDim) {
    return { rgba, width, height };
  }

  const scale = maxDim / maxSide;
  const dstW = Math.max(1, Math.round(width * scale));
  const dstH = Math.max(1, Math.round(height * scale));
  const out = new Uint8ClampedArray(dstW * dstH * 4);

  const xRatio = width / dstW;
  const yRatio = height / dstH;

  for (let dy = 0; dy < dstH; dy++) {
    const sy0 = Math.floor(dy * yRatio);
    const sy1 = Math.min(height, Math.max(sy0 + 1, Math.ceil((dy + 1) * yRatio)));
    for (let dx = 0; dx < dstW; dx++) {
      const sx0 = Math.floor(dx * xRatio);
      const sx1 = Math.min(width, Math.max(sx0 + 1, Math.ceil((dx + 1) * xRatio)));

      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let aSum = 0;
      let count = 0;

      for (let sy = sy0; sy < sy1; sy++) {
        let idx = (sy * width + sx0) * 4;
        for (let sx = sx0; sx < sx1; sx++) {
          rSum += rgba[idx];
          gSum += rgba[idx + 1];
          bSum += rgba[idx + 2];
          aSum += rgba[idx + 3];
          idx += 4;
          count++;
        }
      }

      const dstIdx = (dy * dstW + dx) * 4;
      out[dstIdx] = Math.round(rSum / count);
      out[dstIdx + 1] = Math.round(gSum / count);
      out[dstIdx + 2] = Math.round(bSum / count);
      out[dstIdx + 3] = Math.round(aSum / count);
    }
  }

  return { rgba: out, width: dstW, height: dstH };
}

export function rgbaToGray(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): Uint8Array {
  const n = width * height;
  const gray = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    gray[i] = Math.round(
      0.2126 * rgba[p] + 0.7152 * rgba[p + 1] + 0.0722 * rgba[p + 2]
    );
  }
  return gray;
}

/**
 * 2D integral image of size (width + 1) * (height + 1).
 */
export function buildIntegralImage(
  gray: Uint8Array,
  width: number,
  height: number
): Float64Array {
  const stride = width + 1;
  const integral = new Float64Array(stride * (height + 1));

  for (let y = 0; y < height; y++) {
    let rowSum = 0;
    const gRow = y * width;
    const iRow = (y + 1) * stride;
    const prevRow = y * stride;
    for (let x = 0; x < width; x++) {
      rowSum += gray[gRow + x];
      integral[iRow + x + 1] = integral[prevRow + x + 1] + rowSum;
    }
  }

  return integral;
}

/**
 * Binary adaptive threshold mask via integral image box mean.
 * If invert = false: foreground where gray > localMean - offset
 * If invert = true:  foreground where gray < localMean - offset
 */
export function adaptiveThresholdMask(
  gray: Uint8Array,
  integral: Float64Array,
  width: number,
  height: number,
  radius: number,
  offset: number,
  invert = false
): Uint8Array {
  const stride = width + 1;
  const mask = new Uint8Array(width * height);

  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(height, y + radius + 1);
    const i0 = y0 * stride;
    const i1 = y1 * stride;
    const rowOff = y * width;

    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(width, x + radius + 1);
      const area = (x1 - x0) * (y1 - y0);
      const sum =
        integral[i1 + x1] -
        integral[i0 + x1] -
        integral[i1 + x0] +
        integral[i0 + x0];
      const mean = sum / area;
      const val = gray[rowOff + x];
      if (invert) {
        mask[rowOff + x] = val < mean - offset ? 1 : 0;
      } else {
        mask[rowOff + x] = val > mean - offset ? 1 : 0;
      }
    }
  }

  return mask;
}

/**
 * 4-connected morphological erosion (1px) to cleanly split thin gutters between patches.
 */
export function erodeMask4(
  mask: Uint8Array,
  width: number,
  height: number
): Uint8Array {
  const out = new Uint8Array(width * height);
  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const idx = row + x;
      if (
        mask[idx] &&
        mask[idx - 1] &&
        mask[idx + 1] &&
        mask[idx - width] &&
        mask[idx + width]
      ) {
        out[idx] = 1;
      }
    }
  }
  return out;
}
