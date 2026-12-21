import { z } from 'zod';
import { allowedMediaTypes } from '../utils/signatures.js';

export const MAX_IMAGE_UPLOAD_BYTES = 12 * 1024 * 1024;
export const ALLOWED_IMAGE_MIME_TYPES = Object.freeze(
  Object.keys(allowedMediaTypes).filter((mime) => allowedMediaTypes[mime].isImage)
);
export const IMAGE_OBJECT_KEY_REGEX = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.(jpg|png|webp)$/i;

export const uploadUrlRequestSchema = z.strictObject({
    kind: z.literal('image').default('image'),
    mimeType: z
      .string()
      .trim()
      .toLowerCase()
      .refine((v) => ALLOWED_IMAGE_MIME_TYPES.includes(v), {
        message: 'Unsupported image format. Choose a JPG, PNG, or WebP file.'
      }),
    sizeBytes: z
      .number({
        error: (issue) => (issue.input === undefined ? 'Required' : 'File size must be a positive integer.')
      })
      .int('File size must be a positive integer.')
      .positive('Selected file is empty.')
      .max(MAX_IMAGE_UPLOAD_BYTES, 'Images must be under 12 MB.')
  });

export const uploadConfirmRequestSchema = z.strictObject({
    confirmToken: z.string().trim().min(1, 'Upload confirmation token is required.').max(2048),
    key: z
      .string()
      .trim()
      .regex(IMAGE_OBJECT_KEY_REGEX, 'Invalid image object key.')
      .optional()
  });
