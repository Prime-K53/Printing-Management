import { MAX_ITEM_IMAGE_DATA_URL_LENGTH, normalizeItemImageUrl } from '../shared/itemPicture';

const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
]);

const MAX_RAW_FILE_BYTES = 8 * 1024 * 1024;
const TARGET_MAX_DIMENSION = 640;

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Could not read the selected image file.'));
      }
    };
    reader.onerror = () => reject(new Error('Failed to read the selected image file.'));
    reader.readAsDataURL(file);
  });
}

function optimizeImageDataUrl(dataUrl: string, mimeType: string): Promise<string> {
  return new Promise((resolve) => {
    if (typeof Image === 'undefined' || typeof document === 'undefined') {
      resolve(dataUrl);
      return;
    }
    const img = new Image();
    img.onload = () => {
      try {
        const width = img.naturalWidth || img.width;
        const height = img.naturalHeight || img.height;
        if (!width || !height) {
          resolve(dataUrl);
          return;
        }
        const scale = Math.min(1, TARGET_MAX_DIMENSION / Math.max(width, height));
        const targetW = Math.max(1, Math.round(width * scale));
        const targetH = Math.max(1, Math.round(height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(dataUrl);
          return;
        }
        ctx.drawImage(img, 0, 0, targetW, targetH);

        const preferredOutType =
          mimeType === 'image/png' ? 'image/png' : 'image/webp';
        let nextUrl = canvas.toDataURL(preferredOutType, 0.84);
        if (!nextUrl.startsWith(`data:${preferredOutType}`) || nextUrl.length > MAX_ITEM_IMAGE_DATA_URL_LENGTH) {
          nextUrl = canvas.toDataURL('image/jpeg', 0.84);
        }
        if (nextUrl.length < dataUrl.length || dataUrl.length > MAX_ITEM_IMAGE_DATA_URL_LENGTH) {
          resolve(nextUrl);
        } else {
          resolve(dataUrl);
        }
      } catch {
        resolve(dataUrl);
      }
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

export async function readAndProcessItemImageFile(
  file: File,
  options: { autoOptimize?: boolean } = {}
): Promise<string> {
  const type = String(file.type || '').toLowerCase();
  if (type && !ALLOWED_IMAGE_MIME_TYPES.has(type)) {
    throw new Error('Unsupported image type. Please choose a PNG, JPEG, WebP, or GIF image.');
  }
  if (file.size > MAX_RAW_FILE_BYTES) {
    throw new Error('Selected image file is larger than 8 MB.');
  }

  let dataUrl = await readFileAsDataUrl(file);
  if (options.autoOptimize !== false && type !== 'image/gif') {
    dataUrl = await optimizeImageDataUrl(dataUrl, type || 'image/png');
  }

  const normalized = normalizeItemImageUrl(dataUrl);
  if (!normalized) {
    throw new Error('Selected image file appears empty.');
  }
  return normalized;
}
