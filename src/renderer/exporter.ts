import JSZip from 'jszip';
import type {
  BatchItem,
  CalibrationProfile,
  ExportOptions,
  RenderSettings,
} from '../types/calibration';
import { applyCalibrationToSrgb01 } from '../color/solver';
import { decodeImageFile } from '../utils/imageLoader';
import { WebGLCalibrator } from './webglCalibrator';

function encodeCanvasToBlob(
  canvas: HTMLCanvasElement,
  options: ExportOptions
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve(blob);
        } else {
          reject(new Error(`Failed to encode image as ${options.format}`));
        }
      },
      options.format,
      options.format === 'image/png' ? undefined : options.quality
    );
  });
}

function renderFullResCpu(
  bitmap: ImageBitmap,
  profile: CalibrationProfile,
  settings: RenderSettings
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Failed to create 2D export canvas');
  ctx.drawImage(bitmap, 0, 0);

  if (settings.strength <= 0) return canvas;

  // Process in horizontal strips to keep peak temporary allocations modest
  const stripHeight = 256;
  for (let y = 0; y < bitmap.height; y += stripHeight) {
    const h = Math.min(stripHeight, bitmap.height - y);
    const imgData = ctx.getImageData(0, y, bitmap.width, h);
    const data = imgData.data;
    for (let i = 0; i < data.length; i += 4) {
      const [r, g, b] = applyCalibrationToSrgb01(
        [data[i] / 255, data[i + 1] / 255, data[i + 2] / 255],
        profile,
        settings
      );
      data[i] = Math.round(r * 255);
      data[i + 1] = Math.round(g * 255);
      data[i + 2] = Math.round(b * 255);
    }
    ctx.putImageData(imgData, 0, y);
  }

  return canvas;
}

/**
 * Render an ImageBitmap at full original resolution and encode as PNG, JPEG, or WebP.
 */
export async function exportCalibratedImage(
  bitmap: ImageBitmap,
  profile: CalibrationProfile,
  settings: RenderSettings,
  options: ExportOptions
): Promise<Blob> {
  const canvas = document.createElement('canvas');
  const calibrator = new WebGLCalibrator(canvas);

  try {
    const maxTex = calibrator.getMaxTextureSize();
    if (
      calibrator.isWebGL2Available() &&
      bitmap.width <= maxTex &&
      bitmap.height <= maxTex
    ) {
      calibrator.setImage(bitmap, bitmap.width, bitmap.height);
      calibrator.render(profile, settings);
      return await encodeCanvasToBlob(canvas, options);
    }
  } finally {
    calibrator.dispose();
  }

  // Fallback for oversized images or environments without WebGL2
  const cpuCanvas = renderFullResCpu(bitmap, profile, settings);
  return encodeCanvasToBlob(cpuCanvas, options);
}

export function getExtensionForFormat(format: ExportOptions['format']): string {
  switch (format) {
    case 'image/jpeg':
      return 'jpg';
    case 'image/webp':
      return 'webp';
    case 'image/png':
    default:
      return 'png';
  }
}

export function buildCalibratedFilename(
  originalName: string,
  format: ExportOptions['format']
): string {
  const base = originalName.replace(/\.[^.]+$/, '');
  return `${base}_calibrated.${getExtensionForFormat(format)}`;
}

/**
 * Export all batch items calibrated with the active profile into a single .zip archive.
 */
export async function exportBatchZip(
  items: BatchItem[],
  profile: CalibrationProfile,
  settings: RenderSettings,
  options: ExportOptions,
  onProgress?: (completed: number, total: number, currentName: string) => void
): Promise<Blob> {
  const zip = new JSZip();
  const usedNames = new Map<string, number>();

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    onProgress?.(i, items.length, item.name);

    const bitmap = await decodeImageFile(item.file);
    try {
      const blob = await exportCalibratedImage(bitmap, profile, settings, options);
      let outName = buildCalibratedFilename(item.name, options.format);
      const count = usedNames.get(outName) ?? 0;
      usedNames.set(outName, count + 1);
      if (count > 0) {
        const dotIdx = outName.lastIndexOf('.');
        outName = `${outName.slice(0, dotIdx)}_${count + 1}${outName.slice(dotIdx)}`;
      }
      zip.file(outName, blob);
    } finally {
      bitmap.close();
    }
  }

  onProgress?.(items.length, items.length, 'Packaging ZIP...');
  return zip.generateAsync({ type: 'blob' });
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
