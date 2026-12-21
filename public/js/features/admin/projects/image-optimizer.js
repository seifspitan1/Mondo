/**
 * MONDO Admin — Client-Side Responsive Image Optimizer (Option B)
 *
 * Generates display-ready WebP derivatives in the browser before direct signed
 * TUS upload to Supabase Storage. Never modifies the editor's source file,
 * never uploads an unoptimized original when optimization fails, and releases
 * decoded bitmaps, object URLs, and canvas buffers in finally blocks.
 *
 * Limitations:
 * - Bounded header preflight inspects up to 512 KiB to reject known oversized
 *   or animated files before decoding. Post-decode dimensions are always
 *   re-checked, though client-side checks alone cannot guarantee protection
 *   against every theoretical malformed decompression stream.
 * - Animated PNG (APNG) and animated WebP inputs are rejected explicitly
 *   rather than silently flattened to a single frame.
 */

export const INPUT_MAX_BYTES = 12 * 1024 * 1024; // 12,582,912 bytes
export const MAX_DECODED_PIXELS = 36_000_000;
export const MAX_AXIS = 8192;
export const PRIMARY_WIDTH = 1600;
export const SECONDARY_WIDTH = 800;
export const WEBP_QUALITY = 0.84;
export const HEADER_PREFLIGHT_BYTES = 512 * 1024;
export const ALLOWED_IMAGE_MIME_TYPES = Object.freeze([
  'image/jpeg',
  'image/png',
  'image/webp'
]);

const MAX_PNG_CHUNKS = 64;
const MAX_WEBP_CHUNKS = 16;
const MAX_JPEG_MARKERS = 256;
const MAX_TIFF_ENTRIES = 64;

function createOptimizerError(message, code = 'OPTIMIZE_FAILED') {
  const err = new Error(message);
  err.code = code;
  return err;
}

function createAbortError(message = 'Upload was cancelled.') {
  if (typeof DOMException === 'function') {
    return new DOMException(message, 'AbortError');
  }
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

function throwIfAborted(signal) {
  if (signal && signal.aborted) {
    throw createAbortError();
  }
}

function readAscii(bytes, start, length) {
  let out = '';
  const end = Math.min(bytes.length, start + length);
  for (let i = start; i < end; i++) {
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

function readUint16BE(bytes, offset) {
  return (bytes[offset] << 8) | bytes[offset + 1];
}

function readUint16LE(bytes, offset) {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readUint24LE(bytes, offset) {
  return bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
}

function readUint32BE(bytes, offset) {
  return (
    ((bytes[offset] << 24) >>> 0) +
    ((bytes[offset + 1] << 16) >>> 0) +
    ((bytes[offset + 2] << 8) >>> 0) +
    bytes[offset + 3]
  );
}

function readUint32LE(bytes, offset) {
  return (
    (bytes[offset] +
      (bytes[offset + 1] << 8) +
      (bytes[offset + 2] << 16) +
      ((bytes[offset + 3] << 24) >>> 0)) >>> 0
  );
}

function parseExifOrientation(bytes, tiffStart, maxEnd) {
  if (tiffStart + 8 > maxEnd) return 1;
  const bo = readAscii(bytes, tiffStart, 2);
  const little = bo === 'II';
  if (!little && bo !== 'MM') return 1;

  const r16 = (off) => (little ? readUint16LE(bytes, off) : readUint16BE(bytes, off));
  const r32 = (off) => (little ? readUint32LE(bytes, off) : readUint32BE(bytes, off));

  if (r16(tiffStart + 2) !== 42) return 1;
  const ifdRel = r32(tiffStart + 4);
  const ifdStart = tiffStart + ifdRel;
  if (ifdStart + 2 > maxEnd) return 1;

  const entryCount = r16(ifdStart);
  if (entryCount > MAX_TIFF_ENTRIES) return 1;

  for (let i = 0; i < entryCount; i++) {
    const entryOff = ifdStart + 2 + i * 12;
    if (entryOff + 12 > maxEnd) break;
    const tag = r16(entryOff);
    if (tag === 0x0112) {
      const value = r16(entryOff + 8);
      return value >= 1 && value <= 8 ? value : 1;
    }
  }
  return 1;
}

function parsePngHeader(bytes) {
  if (bytes.length < 24) {
    return { mimeType: 'image/png', width: 0, height: 0, orientation: 1, isAnimated: false, dimensionsFromHeader: false };
  }
  const ihdrLen = readUint32BE(bytes, 8);
  const ihdrType = readAscii(bytes, 12, 4);
  if (ihdrType !== 'IHDR' || ihdrLen < 13) {
    throw createOptimizerError('Invalid or corrupted PNG image. Please export it again.', 'CORRUPT_IMAGE');
  }
  const width = readUint32BE(bytes, 16);
  const height = readUint32BE(bytes, 20);

  let isAnimated = false;
  let offset = 8 + 4 + 4 + ihdrLen + 4; // len + type + data + crc
  let chunks = 0;
  while (offset + 8 <= bytes.length && chunks < MAX_PNG_CHUNKS) {
    const len = readUint32BE(bytes, offset);
    const type = readAscii(bytes, offset + 4, 4);
    if (type === 'acTL') {
      isAnimated = true;
      break;
    }
    if (type === 'IDAT' || type === 'IEND') {
      break;
    }
    const next = offset + 12 + len;
    if (next <= offset || next > bytes.length + 12) break;
    offset = next;
    chunks++;
  }

  return {
    mimeType: 'image/png',
    width,
    height,
    orientation: 1,
    isAnimated,
    dimensionsFromHeader: true
  };
}

function parseWebpHeader(bytes) {
  if (bytes.length < 21) {
    return { mimeType: 'image/webp', width: 0, height: 0, orientation: 1, isAnimated: false, dimensionsFromHeader: false };
  }
  let width = 0;
  let height = 0;
  let isAnimated = false;
  let dimensionsFromHeader = false;
  let orientation = 1;

  const firstType = readAscii(bytes, 12, 4);
  const firstLen = readUint32LE(bytes, 16);

  if (firstType === 'VP8X') {
    if (bytes.length < 30 || firstLen < 10) {
      throw createOptimizerError('Invalid or corrupted WebP image. Please export it again.', 'CORRUPT_IMAGE');
    }
    const flags = bytes[20];
    if ((flags & 0x02) !== 0) {
      isAnimated = true;
    }
    width = 1 + readUint24LE(bytes, 24);
    height = 1 + readUint24LE(bytes, 27);
    dimensionsFromHeader = true;
  } else if (firstType === 'VP8 ') {
    if (bytes.length >= 30 && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      width = readUint16LE(bytes, 26) & 0x3fff;
      height = readUint16LE(bytes, 28) & 0x3fff;
      dimensionsFromHeader = true;
    }
  } else if (firstType === 'VP8L') {
    if (bytes.length >= 25 && bytes[20] === 0x2f) {
      const bits = readUint32LE(bytes, 21);
      width = (bits & 0x3fff) + 1;
      height = ((bits >> 14) & 0x3fff) + 1;
      dimensionsFromHeader = true;
    }
  }

  // Bounded scan for ANIM/ANMF chunks (defensive against missing VP8X flag) or EXIF orientation
  let offset = 12;
  let chunks = 0;
  while (offset + 8 <= bytes.length && chunks < MAX_WEBP_CHUNKS) {
    const type = readAscii(bytes, offset, 4);
    const len = readUint32LE(bytes, offset + 4);
    if (type === 'ANIM' || type === 'ANMF') {
      isAnimated = true;
      break;
    }
    if (type === 'EXIF') {
      const dataStart = offset + 8;
      const dataEnd = Math.min(bytes.length, dataStart + len);
      const exifStart = readAscii(bytes, dataStart, 6) === 'Exif\0\0' ? dataStart + 6 : dataStart;
      orientation = parseExifOrientation(bytes, exifStart, dataEnd);
    }
    const padded = len + (len & 1);
    const next = offset + 8 + padded;
    if (next <= offset || next > bytes.length) break;
    offset = next;
    chunks++;
  }

  return {
    mimeType: 'image/webp',
    width,
    height,
    orientation,
    isAnimated,
    dimensionsFromHeader
  };
}

function parseJpegHeader(bytes) {
  let width = 0;
  let height = 0;
  let orientation = 1;
  let dimensionsFromHeader = false;
  let offset = 2;
  let markers = 0;

  while (offset + 1 < bytes.length && markers < MAX_JPEG_MARKERS) {
    if (bytes[offset] !== 0xff) break;
    while (offset < bytes.length && bytes[offset] === 0xff) {
      offset++;
    }
    if (offset >= bytes.length) break;
    const marker = bytes[offset++];
    markers++;

    if (marker === 0xd9 || marker === 0xda) {
      // EOI or SOS — header metadata ends here
      break;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }
    if (offset + 2 > bytes.length) break;
    const segLen = readUint16BE(bytes, offset);
    if (segLen < 2) {
      throw createOptimizerError('Invalid or corrupted JPEG image. Please export it again.', 'CORRUPT_IMAGE');
    }
    const segDataStart = offset + 2;
    const segEnd = offset + segLen;
    if (segEnd > bytes.length) break;

    if (marker === 0xe1 && segLen >= 16 && readAscii(bytes, segDataStart, 6) === 'Exif\0\0') {
      orientation = parseExifOrientation(bytes, segDataStart + 6, segEnd);
    }

    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);

    if (isSof) {
      if (segLen >= 7 && segDataStart + 5 <= segEnd) {
        height = readUint16BE(bytes, segDataStart + 1);
        width = readUint16BE(bytes, segDataStart + 3);
        dimensionsFromHeader = true;
      }
      break;
    }
    offset = segEnd;
  }

  return {
    mimeType: 'image/jpeg',
    width,
    height,
    orientation,
    isAnimated: false,
    dimensionsFromHeader
  };
}

/**
 * Inspects a bounded leading byte prefix for format magic bytes, animation
 * flags, EXIF orientation, and natural dimensions prior to full decode.
 *
 * @param {Uint8Array} bytes
 * @returns {{ mimeType: string, width: number, height: number, orientation: number, isAnimated: boolean, dimensionsFromHeader: boolean }}
 */
export function inspectImageHeader(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 12) {
    throw createOptimizerError('Invalid or unsupported image file. Choose a JPG, PNG, or WebP file.', 'INVALID_HEADER');
  }

  let parsed;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    parsed = parseJpegHeader(bytes);
  } else if (
    bytes[0] === 137 &&
    readAscii(bytes, 1, 3) === 'PNG' &&
    bytes[4] === 13 &&
    bytes[5] === 10 &&
    bytes[6] === 26 &&
    bytes[7] === 10
  ) {
    parsed = parsePngHeader(bytes);
  } else if (readAscii(bytes, 0, 4) === 'RIFF' && readAscii(bytes, 8, 4) === 'WEBP') {
    parsed = parseWebpHeader(bytes);
  } else {
    throw createOptimizerError('Unsupported image format. Choose a JPG, PNG, or WebP file.', 'UNSUPPORTED_FORMAT');
  }

  if (parsed.isAnimated) {
    const label = parsed.mimeType === 'image/png' ? 'Animated PNG' : 'Animated WebP';
    throw createOptimizerError(
      `${label} images are not supported. Export a static JPG, PNG, or WebP image.`,
      'ANIMATED_UNSUPPORTED'
    );
  }

  if (parsed.dimensionsFromHeader) {
    validateImageDimensions(parsed.width, parsed.height);
    const swap = parsed.orientation >= 5 && parsed.orientation <= 8;
    return {
      ...parsed,
      orientedWidth: swap ? parsed.height : parsed.width,
      orientedHeight: swap ? parsed.width : parsed.height
    };
  }

  return {
    ...parsed,
    orientedWidth: 0,
    orientedHeight: 0
  };
}

/**
 * Enforces independent decoded-pixel and maximum-axis safety limits.
 * @param {number} width
 * @param {number} height
 */
export function validateImageDimensions(width, height) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw createOptimizerError('Could not read image dimensions. Please export it again.', 'INVALID_DIMENSIONS');
  }
  const w = Math.floor(width);
  const h = Math.floor(height);
  if (w > MAX_AXIS || h > MAX_AXIS) {
    throw createOptimizerError(
      `Image dimensions (${w}×${h} px) exceed the ${MAX_AXIS} px maximum. Resize the image and try again.`,
      'AXIS_LIMIT_EXCEEDED'
    );
  }
  if (w * h > MAX_DECODED_PIXELS) {
    throw createOptimizerError(
      'Image exceeds the 36 MP decoded pixel limit. Resize the image and try again.',
      'PIXEL_LIMIT_EXCEEDED'
    );
  }
}

/**
 * Computes aspect-ratio-preserving target dimensions without ever upscaling.
 * @param {number} sourceWidth
 * @param {number} sourceHeight
 * @param {number} maxWidth
 * @returns {{ width: number, height: number, resized: boolean }}
 */
export function computeTargetDimensions(sourceWidth, sourceHeight, maxWidth) {
  if (sourceWidth <= maxWidth) {
    return { width: Math.round(sourceWidth), height: Math.round(sourceHeight), resized: false };
  }
  const scale = maxWidth / sourceWidth;
  return {
    width: Math.round(sourceWidth * scale),
    height: Math.max(1, Math.round(sourceHeight * scale)),
    resized: true
  };
}

export function isBrowserImageOptimizerAvailable() {
  const hasBitmap = typeof createImageBitmap === 'function';
  const hasImgAndDom = typeof document !== 'undefined' && typeof Image === 'function' && typeof URL?.createObjectURL === 'function';
  const hasCanvas =
    (typeof document !== 'undefined' && typeof document.createElement === 'function') ||
    typeof OffscreenCanvas !== 'undefined';
  return hasCanvas && (hasBitmap || hasImgAndDom);
}

async function decodeWithImageElement(blob, signal) {
  throwIfAborted(signal);
  if (typeof URL?.createObjectURL !== 'function' || typeof Image !== 'function') {
    throw createOptimizerError('Image decoding is unavailable in this browser.', 'DECODE_UNAVAILABLE');
  }

  const objectUrl = URL.createObjectURL(blob);
  const img = new Image();
  img.decoding = 'async';

  return await new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      img.onload = null;
      img.onerror = null;
      if (signal && typeof signal.removeEventListener === 'function') {
        signal.removeEventListener('abort', onAbort);
      }
      try {
        URL.revokeObjectURL(objectUrl);
      } catch {
        /* ignore */
      }
    };

    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      try { img.src = ''; } catch { /* ignore */ }
      reject(err);
    };

    const onAbort = () => fail(createAbortError());

    if (signal && typeof signal.addEventListener === 'function') {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    img.onload = () => {
      if (settled) return;
      settled = true;
      cleanup();
      const width = img.naturalWidth || img.width || 0;
      const height = img.naturalHeight || img.height || 0;
      resolve({
        source: img,
        width,
        height,
        release: () => {
          try { img.src = ''; } catch { /* ignore */ }
        }
      });
    };

    img.onerror = () => {
      fail(createOptimizerError('Could not decode this image. The file may be corrupt or unsupported.', 'DECODE_FAILED'));
    };

    img.src = objectUrl;
  });
}

async function defaultDecodeImage(blob, signal, deps = {}) {
  const bitmapFn = deps.createImageBitmapFn !== undefined
    ? deps.createImageBitmapFn
    : (typeof createImageBitmap === 'function' ? createImageBitmap : null);
  const imgFallbackFn = deps.decodeWithImageElementFn || decodeWithImageElement;

  throwIfAborted(signal);
  if (bitmapFn) {
    try {
      const bitmap = await bitmapFn(blob, { imageOrientation: 'from-image' });
      if (signal && signal.aborted) {
        try { bitmap?.close?.(); } catch { /* ignore */ }
        throw createAbortError();
      }
      if (!bitmap || typeof bitmap.width !== 'number' || typeof bitmap.height !== 'number') {
        try { bitmap?.close?.(); } catch { /* ignore */ }
        throw createOptimizerError('Could not decode this image. Please export it again.', 'DECODE_FAILED');
      }
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        release: () => {
          try { bitmap.close?.(); } catch { /* ignore */ }
        }
      };
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      // Only fall back to <img> when the runtime rejects the options/API surface;
      // genuinely corrupt image data still fails cleanly if <img> also rejects.
      if (err?.code === 'DECODE_FAILED') throw err;
      if (typeof imgFallbackFn === 'function') {
        try {
          return await imgFallbackFn(blob, signal);
        } catch (fallbackErr) {
          if (fallbackErr?.name === 'AbortError') throw fallbackErr;
          throw createOptimizerError(
            'Could not decode this image. The file may be corrupt or unsupported.',
            'DECODE_FAILED'
          );
        }
      }
      throw createOptimizerError('Could not decode this image. The file may be corrupt or unsupported.', 'DECODE_FAILED');
    }
  }

  return await imgFallbackFn(blob, signal);
}

function createWorkingCanvas(width, height, deps = {}) {
  if (typeof deps.createCanvasFn === 'function') {
    return deps.createCanvasFn(width, height);
  }
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }
  if (typeof OffscreenCanvas !== 'undefined') {
    return new OffscreenCanvas(width, height);
  }
  throw createOptimizerError('Image optimization is unavailable in this browser.', 'CANVAS_UNAVAILABLE');
}

async function encodeCanvasToWebp(canvas, quality) {
  let blob = null;
  if (typeof canvas.toBlob === 'function') {
    blob = await new Promise((resolve) => {
      try {
        canvas.toBlob((result) => resolve(result || null), 'image/webp', quality);
      } catch {
        resolve(null);
      }
    });
  } else if (typeof canvas.convertToBlob === 'function') {
    try {
      blob = await canvas.convertToBlob({ type: 'image/webp', quality });
    } catch {
      blob = null;
    }
  } else {
    throw createOptimizerError('Your browser does not support WebP image encoding.', 'WEBP_UNSUPPORTED');
  }

  if (!blob || blob.type !== 'image/webp' || blob.size <= 0) {
    throw createOptimizerError(
      'Your browser could not encode this image as WebP. Try a recent version of Chrome, Edge, Firefox, or Safari.',
      'WEBP_UNSUPPORTED'
    );
  }
  if (blob.size > INPUT_MAX_BYTES) {
    throw createOptimizerError(
      'Optimized image exceeds the 12 MB maximum size. Resize or simplify the image and try again.',
      'OUTPUT_TOO_LARGE'
    );
  }
  return blob;
}

function releaseCanvas(canvas) {
  if (!canvas) return;
  try {
    canvas.width = 0;
    canvas.height = 0;
  } catch {
    /* ignore */
  }
}

async function renderDerivative(decodedSource, width, height, quality, signal, deps = {}) {
  throwIfAborted(signal);
  let canvas = null;
  try {
    canvas = createWorkingCanvas(width, height, deps);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw createOptimizerError('Could not initialize image canvas context.', 'CANVAS_CONTEXT_FAILED');
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    if (typeof ctx.clearRect === 'function') {
      ctx.clearRect(0, 0, width, height);
    }
    ctx.drawImage(decodedSource, 0, 0, width, height);
    const blob = await encodeCanvasToWebp(canvas, quality);
    throwIfAborted(signal);
    return blob;
  } finally {
    releaseCanvas(canvas);
    canvas = null;
  }
}

/**
 * Validates, decodes, and generates sequential WebP responsive derivatives
 * (primary <= 1600w, secondary <= 800w only when oriented width > 800px).
 *
 * @param {File|Blob} file
 * @param {object} [options]
 * @param {number} [options.quality=WEBP_QUALITY]
 * @param {AbortSignal} [options.signal]
 * @param {Function} [options.createImageBitmapFn]
 * @param {Function} [options.decodeWithImageElementFn]
 * @param {Function} [options.createCanvasFn]
 * @returns {Promise<{
 *   primary: { role: 'primary', blob: Blob, mimeType: 'image/webp', sizeBytes: number, width: number, height: number, reusedOriginal: boolean },
 *   secondary: null | { role: 'secondary', blob: Blob, mimeType: 'image/webp', sizeBytes: number, width: number, height: number, reusedOriginal: false },
 *   source: { mimeType: string, sizeBytes: number, width: number, height: number, orientation: number }
 * }>}
 */
export async function optimizeProjectImage(file, options = {}) {
  const {
    quality = WEBP_QUALITY,
    signal,
    createImageBitmapFn,
    decodeWithImageElementFn,
    createCanvasFn
  } = options;

  throwIfAborted(signal);
  if (!file || typeof file.size !== 'number' || typeof file.slice !== 'function') {
    throw createOptimizerError('No valid image file selected.', 'INVALID_FILE');
  }
  if (file.size <= 0) {
    throw createOptimizerError('Selected file is empty.', 'EMPTY_FILE');
  }
  if (file.size > INPUT_MAX_BYTES) {
    throw createOptimizerError('Image exceeds the 12 MB maximum size.', 'INPUT_TOO_LARGE');
  }

  const claimedMime = typeof file.type === 'string' ? file.type.trim().toLowerCase() : '';
  if (claimedMime && !ALLOWED_IMAGE_MIME_TYPES.includes(claimedMime)) {
    throw createOptimizerError('Unsupported image format. Choose a JPG, PNG, or WebP file.', 'UNSUPPORTED_FORMAT');
  }

  // Stage 1: bounded header preflight before full decode
  const prefixLen = Math.min(file.size, HEADER_PREFLIGHT_BYTES);
  const prefixBuf = await file.slice(0, prefixLen).arrayBuffer();
  throwIfAborted(signal);
  const header = inspectImageHeader(new Uint8Array(prefixBuf));

  // Stage 2: decode image with EXIF orientation applied exactly once
  const decoded = await defaultDecodeImage(file, signal, {
    createImageBitmapFn,
    decodeWithImageElementFn
  });

  try {
    throwIfAborted(signal);
    const actualW = Math.floor(decoded.width);
    const actualH = Math.floor(decoded.height);
    // Stage 3: re-validate actual decoded dimensions
    validateImageDimensions(actualW, actualH);

    // Stage 4: generate primary derivative (<= 1600w, never upscaled)
    const primaryDims = computeTargetDimensions(actualW, actualH, PRIMARY_WIDTH);
    let primaryBlob = await renderDerivative(
      decoded.source,
      primaryDims.width,
      primaryDims.height,
      quality,
      signal,
      { createCanvasFn }
    );
    let reusedOriginal = false;

    // Safe reuse: if an already-optimized, static, upright WebP at target dimensions
    // became larger after re-encoding, reuse the original validated Blob through the
    // exact same signed upload & server verification flow.
    if (
      header.mimeType === 'image/webp' &&
      !header.isAnimated &&
      !primaryDims.resized &&
      (!header.orientation || header.orientation === 1) &&
      primaryBlob.size >= file.size &&
      file.size <= INPUT_MAX_BYTES
    ) {
      primaryBlob = file.type === 'image/webp' ? file : file.slice(0, file.size, 'image/webp');
      reusedOriginal = true;
    }

    const primary = {
      role: 'primary',
      blob: primaryBlob,
      mimeType: 'image/webp',
      sizeBytes: primaryBlob.size,
      width: primaryDims.width,
      height: primaryDims.height,
      reusedOriginal
    };

    // Stage 5: sequential secondary derivative only when oriented width > 800px
    let secondary = null;
    if (actualW > SECONDARY_WIDTH) {
      const secondaryDims = computeTargetDimensions(actualW, actualH, SECONDARY_WIDTH);
      const secondaryBlob = await renderDerivative(
        decoded.source,
        secondaryDims.width,
        secondaryDims.height,
        quality,
        signal,
        { createCanvasFn }
      );
      secondary = {
        role: 'secondary',
        blob: secondaryBlob,
        mimeType: 'image/webp',
        sizeBytes: secondaryBlob.size,
        width: secondaryDims.width,
        height: secondaryDims.height,
        reusedOriginal: false
      };
    }

    return {
      primary,
      secondary,
      source: {
        mimeType: header.mimeType,
        sizeBytes: file.size,
        width: actualW,
        height: actualH,
        orientation: header.orientation || 1
      }
    };
  } finally {
    decoded.release();
  }
}
