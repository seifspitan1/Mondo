import { z } from 'zod';

/**
 * Validates a web URL safely, rejecting credentials (username/password)
 * and optionally requiring HTTPS.
 */
export function webUrl(value, httpsOnly = false) {
  try {
    const url = new URL(value);
    return !!url.hostname && !url.username && !url.password && (url.protocol === 'https:' || (!httpsOnly && url.protocol === 'http:'));
  } catch {
    return false;
  }
}

export const safeUrl = z
  .string()
  .trim()
  .max(1000)
  .refine((v) => !v || webUrl(v, true), 'Use a full https:// link.');

export function isSafeMediaUrl(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 1000 || trimmed.includes('\\')) return false;
  if (trimmed.startsWith('/assets/')) {
    const rest = trimmed.slice('/assets/'.length);
    if (!rest) return false;
    return rest
      .split('/')
      .every((seg) => seg.length > 0 && seg !== '.' && seg !== '..' && /^[a-zA-Z0-9_.-]+$/.test(seg));
  }
  if (trimmed.startsWith('/media/')) {
    const rest = trimmed.slice('/media/'.length);
    return rest.length > 0 && !rest.includes('/') && rest !== '.' && rest !== '..' && /^[a-zA-Z0-9_.-]+$/.test(rest);
  }
  return webUrl(trimmed, true);
}

export const mediaUrl = z
  .string()
  .trim()
  .max(1000)
  .refine(
    (v) => !v || isSafeMediaUrl(v),
    'Use an uploaded file or a full HTTPS media link.'
  );

export function firstError(error) {
  return error?.issues?.[0]?.message || 'Please check the form.';
}
