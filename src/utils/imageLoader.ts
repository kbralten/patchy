const SUPPORTED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
]);

const SUPPORTED_EXTENSIONS = /\.(jpe?g|png|webp)$/i;

export function isSupportedImageFile(file: File): boolean {
  if (file.type && SUPPORTED_MIME_TYPES.has(file.type.toLowerCase())) {
    return true;
  }
  return SUPPORTED_EXTENSIONS.test(file.name);
}

/**
 * Decode an uploaded image file via native browser APIs while respecting EXIF orientation.
 */
export async function decodeImageFile(file: File): Promise<ImageBitmap> {
  if (!isSupportedImageFile(file)) {
    throw new Error(
      `Unsupported image format "${file.name}". Supported formats: JPEG, PNG, WebP.`
    );
  }
  return createImageBitmap(file, { imageOrientation: 'from-image' });
}

/**
 * Extract downsampled RGBA pixel buffer (max dimension <= maxDim) for worker CV analysis.
 */
export function extractProxyImageData(
  bitmap: ImageBitmap,
  maxDim = 1200
): { rgba: Uint8ClampedArray; width: number; height: number } {
  const maxSide = Math.max(bitmap.width, bitmap.height);
  const scale = maxSide > maxDim ? maxDim / maxSide : 1;
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    throw new Error('Failed to create 2D canvas context for proxy extraction.');
  }
  ctx.drawImage(bitmap, 0, 0, width, height);
  const imgData = ctx.getImageData(0, 0, width, height);
  return {
    rgba: imgData.data,
    width,
    height,
  };
}

/**
 * Generate a small object URL thumbnail for the batch queue strip.
 */
export async function createThumbnailUrl(
  bitmap: ImageBitmap,
  maxSide = 160
): Promise<string> {
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  ctx.drawImage(bitmap, 0, 0, w, h);

  return new Promise((resolve) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve(URL.createObjectURL(blob));
        } else {
          resolve('');
        }
      },
      'image/jpeg',
      0.8
    );
  });
}
