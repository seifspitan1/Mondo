import busboy from 'busboy';
import crypto from 'node:crypto';
import { getSupabase, isSupabaseConfigured, STORAGE_BUCKET } from '../config/supabase.js';
import { allowedMediaTypes, matchesSignature } from '../utils/signatures.js';
import { getJwtSecret } from './auth.service.js';
import { findAllProjects, findAllProjectsWithDiagnostics } from '../repositories/project.repository.js';
import { firstError } from '../schemas/common.js';
import {
  MAX_IMAGE_UPLOAD_BYTES,
  IMAGE_OBJECT_KEY_REGEX,
  uploadUrlRequestSchema,
  uploadConfirmRequestSchema
} from '../schemas/media.schema.js';

export const TUS_CHUNK_SIZE_BYTES = 6 * 1024 * 1024;
export const CONFIRM_TOKEN_TTL_SECONDS = 30 * 60; // 30 minutes
export const VERIFICATION_TOKEN_TTL_SECONDS = 60 * 60; // 60 minutes
export const IMAGE_CACHE_CONTROL_SECONDS = '31536000';
const SIGNATURE_READ_MAX_BYTES = 32;
const SIGNATURE_FETCH_TIMEOUT_MS = 8000;
const CONSUMED_JTI_MAX_ENTRIES = 1000;
// Strict RFC 4122 UUIDv4 contract for public media redirects & URL resolution (matches crypto.randomUUID()).
export const MANAGED_MEDIA_KEY_REGEX =
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.(jpg|png|webp|mp4|webm)$/i;
// Keep deletion reference classification conservatively broader (any 8-4-4-4-12 UUID).
const MANAGED_UUID_KEY_REGEX =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.(jpg|png|webp|mp4|webm)$/i;
const STORAGE_OBJECT_ROUTE_REGEX = /\/storage\/v1\/object\//i;
const STORAGE_PUBLIC_PREFIX = '/storage/v1/object/public/';
const PROJECT_MEDIA_FIELDS = ['image', 'imageSmall', 'video'];

// Best-effort same-instance replay guard (serverless cold starts/multi-instance are stateless).
const consumedConfirmJtis = new Map();

function createHttpError(status, message, code) {
  const err = new Error(message);
  err.status = status;
  if (code) err.code = code;
  return err;
}

function getMediaSigningKey() {
  const secret = getJwtSecret();
  if (!secret) {
    throw createHttpError(503, 'Upload authorization is not configured on the server.', 'UNCONFIGURED');
  }
  return crypto.createHmac('sha256', secret).update('mondo:media-upload:v1').digest();
}

function signMediaToken(claims) {
  const key = getMediaSigningKey();
  const payload = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', key).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyMediaToken(token, { expectedPurpose, expectedKey, expectedSub, nowSec = Math.floor(Date.now() / 1000) } = {}) {
  if (typeof token !== 'string' || !token.includes('.')) {
    return null;
  }
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return null;
  }

  let signingKey;
  try {
    signingKey = getMediaSigningKey();
  } catch {
    return null;
  }

  const expectedSig = crypto.createHmac('sha256', signingKey).update(parts[0]).digest();
  let providedSig;
  try {
    providedSig = Buffer.from(parts[1], 'base64url');
  } catch {
    return null;
  }
  if (expectedSig.length !== providedSig.length || !crypto.timingSafeEqual(expectedSig, providedSig)) {
    return null;
  }

  let claims;
  try {
    claims = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
  } catch {
    return null;
  }

  if (!claims || typeof claims !== 'object' || Array.isArray(claims)) return null;
  if (expectedPurpose && claims.purpose !== expectedPurpose) return null;
  if (typeof claims.exp !== 'number' || !Number.isFinite(claims.exp) || claims.exp <= nowSec) return null;
  if (typeof claims.iat !== 'number' || !Number.isFinite(claims.iat) || claims.iat > nowSec + 60) return null;
  if (typeof claims.key !== 'string' || !IMAGE_OBJECT_KEY_REGEX.test(claims.key)) return null;
  if (claims.bucket !== STORAGE_BUCKET) return null;
  if (expectedKey && claims.key.toLowerCase() !== String(expectedKey).toLowerCase()) return null;
  if (expectedSub && claims.sub !== expectedSub) return null;
  if (typeof claims.jti !== 'string' || claims.jti.length < 16) return null;

  return claims;
}

function pruneConsumedJtis(nowMs) {
  for (const [jti, expMs] of consumedConfirmJtis) {
    if (expMs <= nowMs) {
      consumedConfirmJtis.delete(jti);
    }
  }
  while (consumedConfirmJtis.size >= CONSUMED_JTI_MAX_ENTRIES) {
    const oldestKey = consumedConfirmJtis.keys().next().value;
    if (!oldestKey) break;
    consumedConfirmJtis.delete(oldestKey);
  }
}

function markConfirmJtiConsumed(jti, expSec, nowMs = Date.now()) {
  pruneConsumedJtis(nowMs);
  consumedConfirmJtis.set(jti, Math.max(nowMs + 1000, expSec * 1000));
}

function isConfirmJtiConsumed(jti, nowMs = Date.now()) {
  const expMs = consumedConfirmJtis.get(jti);
  if (!expMs) return false;
  if (expMs <= nowMs) {
    consumedConfirmJtis.delete(jti);
    return false;
  }
  return true;
}

export function _resetConsumedConfirmTokensForTesting() {
  consumedConfirmJtis.clear();
}

/**
 * Verifies a server-issued confirmation token for attaching a newly uploaded image to a project.
 * @param {string} token
 * @param {object} [options]
 * @param {string} [options.key]
 * @param {string} [options.adminSub]
 * @param {number} [options.nowSec]
 * @returns {object | null}
 */
export function verifyMediaVerificationToken(token, { key, adminSub, nowSec } = {}) {
  const claims = verifyMediaToken(token, {
    expectedPurpose: 'media-verified',
    expectedKey: key,
    expectedSub: adminSub,
    nowSec
  });
  if (!claims) return null;
  const typeConfig = allowedMediaTypes[claims.mimeType];
  if (!typeConfig || !typeConfig.isImage) return null;
  if (!claims.key.toLowerCase().endsWith(`.${typeConfig.ext}`)) return null;
  if (!Number.isInteger(claims.sizeBytes) || claims.sizeBytes <= 0 || claims.sizeBytes > MAX_IMAGE_UPLOAD_BYTES) {
    return null;
  }
  return claims;
}

/**
 * Derives the direct Supabase Storage signed TUS resumable upload endpoint from SUPABASE_URL.
 * Uses the dedicated storage hostname for standard *.supabase.co projects.
 * Signed uploads using the `x-signature` header must target `/storage/v1/upload/resumable/sign`.
 * @param {string} supabaseUrl
 * @returns {string}
 */
export function deriveResumableEndpoint(supabaseUrl) {
  const parsed = new URL(String(supabaseUrl || '').trim());
  const hostMatch = /^([a-z0-9-]+)\.supabase\.co$/i.exec(parsed.hostname);
  if (hostMatch) {
    return `https://${hostMatch[1]}.storage.supabase.co/storage/v1/upload/resumable/sign`;
  }
  return `${parsed.origin}/storage/v1/upload/resumable/sign`;
}

async function readBoundedHeadBytes(storageUrl, serviceRoleKey, key, fetchFn) {
  const objectUrl = `${storageUrl.replace(/\/+$/, '')}/storage/v1/object/${encodeURIComponent(STORAGE_BUCKET)}/${encodeURIComponent(key)}`;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), SIGNATURE_FETCH_TIMEOUT_MS);

  try {
    const res = await fetchFn(objectUrl, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${serviceRoleKey}`,
        apikey: serviceRoleKey,
        Range: `bytes=0-${SIGNATURE_READ_MAX_BYTES - 1}`
      },
      signal: controller.signal
    });

    if (res.status === 404) {
      throw createHttpError(404, 'Uploaded image was not found in storage.', 'OBJECT_NOT_FOUND');
    }
    if (res.status !== 206 && res.status !== 200) {
      throw createHttpError(502, 'Could not inspect uploaded image content. Please retry.', 'RANGE_READ_FAILED');
    }

    if (res.status === 206 && res.headers && typeof res.headers.get === 'function') {
      const contentRange = res.headers.get('content-range') || '';
      if (contentRange && !/^bytes\s+0-\d+\/(?:\d+|\*)$/i.test(contentRange.trim())) {
        throw createHttpError(400, 'Uploaded image header range could not be verified.', 'BAD_RANGE');
      }
    }

    let bytes;
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      const chunks = [];
      let total = 0;
      try {
        while (total < SIGNATURE_READ_MAX_BYTES) {
          const { done, value } = await reader.read();
          if (done || !value) break;
          const remaining = SIGNATURE_READ_MAX_BYTES - total;
          const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
          chunks.push(slice);
          total += slice.byteLength;
          if (total >= SIGNATURE_READ_MAX_BYTES) {
            try {
              await reader.cancel();
            } catch {
              /* ignore */
            }
            break;
          }
        }
      } finally {
        try {
          reader.releaseLock();
        } catch {
          /* ignore */
        }
      }
      bytes = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
    } else if (typeof res.arrayBuffer === 'function') {
      const buf = new Uint8Array(await res.arrayBuffer());
      bytes = buf.subarray(0, SIGNATURE_READ_MAX_BYTES);
    } else {
      throw createHttpError(502, 'Could not inspect uploaded image content. Please retry.', 'UNREADABLE_BODY');
    }

    return bytes;
  } catch (err) {
    if (err && err.status) throw err;
    throw createHttpError(502, 'Could not inspect uploaded image content. Please retry.', 'RANGE_FETCH_ERROR');
  } finally {
    clearTimeout(timeoutId);
  }
}

function parseConfiguredHttpsOrigin(supabaseUrl) {
  if (typeof supabaseUrl !== 'string') return null;
  const trimmed = supabaseUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password) {
      return null;
    }
    return {
      origin: parsed.origin,
      hostname: parsed.hostname.toLowerCase()
    };
  } catch {
    return null;
  }
}

function keysMatchForProtection(refKey, targetKey) {
  if (typeof refKey !== 'string' || typeof targetKey !== 'string') return false;
  if (!refKey || !targetKey) return false;
  if (refKey === targetKey) return true;
  if (MANAGED_UUID_KEY_REGEX.test(targetKey) && MANAGED_UUID_KEY_REGEX.test(refKey)) {
    return refKey.toLowerCase() === targetKey.toLowerCase();
  }
  return false;
}

function safeDecodeSegmentOnce(segment) {
  if (typeof segment !== 'string' || !segment) {
    return { ok: false };
  }
  if (
    segment.includes('/') ||
    segment.includes('\\') ||
    /%25|%2f|%5c/i.test(segment)
  ) {
    return { ok: false };
  }
  let decoded;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    return { ok: false };
  }
  if (!decoded || decoded === '.' || decoded === '..' || /[/\\\0]/.test(decoded)) {
    return { ok: false };
  }
  return { ok: true, value: decoded };
}

function extractRawHttpsPathname(trimmed) {
  const match = /^https:\/\/[^/?#\\]+(\/[^?#]*)?/i.exec(trimmed);
  if (!match) return null;
  return match[1] || '/';
}

/**
 * Conservatively classifies whether a stored media reference string matches or
 * ambiguously targets a deletion candidate object key inside the configured
 * Supabase Storage origin and bucket.
 *
 * Never fetches URLs, never lowercases non-UUID keys, and never decodes repeatedly.
 * @param {unknown} rawRef
 * @param {string} targetKey
 * @param {object} [options]
 * @param {string} [options.supabaseUrl]
 * @param {string} [options.bucket]
 * @returns {'match' | 'ambiguous' | 'none'}
 */
export function classifyStorageReference(
  rawRef,
  targetKey,
  { supabaseUrl = process.env.SUPABASE_URL, bucket = STORAGE_BUCKET } = {}
) {
  if (typeof rawRef !== 'string' || typeof targetKey !== 'string' || !targetKey) {
    return 'none';
  }
  const trimmed = rawRef.trim();
  if (!trimmed) return 'none';

  // Canonical internal route: /media/<key> (supports optional ?query/#fragment conservatively).
  if (/^\/media\//i.test(trimmed)) {
    const rest = trimmed.slice('/media/'.length);
    const pathPart = rest.split(/[?#]/, 1)[0];
    if (
      !pathPart ||
      pathPart === '.' ||
      pathPart === '..' ||
      pathPart.includes('/') ||
      pathPart.includes('\\') ||
      pathPart.includes('%')
    ) {
      return 'ambiguous';
    }
    return keysMatchForProtection(pathPart, targetKey) ? 'match' : 'none';
  }

  // Local static assets cannot target managed Supabase Storage objects.
  if (trimmed.startsWith('/assets/')) {
    return 'none';
  }

  const configured = parseConfiguredHttpsOrigin(supabaseUrl);
  const mentionsStorageRoute = STORAGE_OBJECT_ROUTE_REGEX.test(trimmed);

  // Protocol-relative URL targeting configured storage host.
  if (trimmed.startsWith('//')) {
    if (!configured || !mentionsStorageRoute) return 'none';
    try {
      const parsedRel = new URL(`https:${trimmed}`);
      return parsedRel.hostname.toLowerCase() === configured.hostname ? 'ambiguous' : 'none';
    } catch {
      return 'ambiguous';
    }
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    if (mentionsStorageRoute) return 'ambiguous';
    if (configured && trimmed.toLowerCase().includes(configured.hostname)) return 'ambiguous';
    return 'none';
  }

  if (parsed.protocol !== 'https:') {
    if (configured && parsed.hostname.toLowerCase() === configured.hostname && mentionsStorageRoute) {
      return 'ambiguous';
    }
    return 'none';
  }

  // Without a valid configured HTTPS origin, fail closed on any storage-route URL.
  if (!configured) {
    return mentionsStorageRoute ? 'ambiguous' : 'none';
  }

  if (parsed.origin !== configured.origin) {
    return 'none';
  }

  // Embedded credentials on configured storage origin route are treated as ambiguous.
  if (parsed.username || parsed.password) {
    return mentionsStorageRoute ? 'ambiguous' : 'none';
  }

  // Reject backslashes anywhere in a same-origin storage URL.
  if (trimmed.includes('\\')) {
    return mentionsStorageRoute ? 'ambiguous' : 'none';
  }

  const rawPath = extractRawHttpsPathname(trimmed);
  if (rawPath === null) {
    return mentionsStorageRoute ? 'ambiguous' : 'none';
  }

  // Handle canonical public object route strictly at segment boundaries.
  if (rawPath.startsWith(STORAGE_PUBLIC_PREFIX)) {
    const afterPrefix = rawPath.slice(STORAGE_PUBLIC_PREFIX.length);
    if (!afterPrefix) return 'ambiguous';

    const rawSegments = afterPrefix.split('/');
    if (rawSegments.length < 2) {
      return 'ambiguous';
    }

    // Validate all segments for traversal/encoding before comparing bucket identity so
    // "/public/other/../<bucket>/<key>" fails closed instead of exiting early on "other".
    const decodedSegments = [];
    for (let i = 0; i < rawSegments.length; i += 1) {
      const segResult = safeDecodeSegmentOnce(rawSegments[i]);
      if (!segResult.ok) {
        return 'ambiguous';
      }
      decodedSegments.push(segResult.value);
    }

    if (decodedSegments[0] !== bucket) {
      return 'none';
    }

    const decodedObjectSegments = decodedSegments.slice(1);
    if (decodedObjectSegments.length !== 1) {
      return 'none';
    }

    return keysMatchForProtection(decodedObjectSegments[0], targetKey) ? 'match' : 'none';
  }

  // Conservatively protect non-public routes (e.g. sign/authenticated) pointing at configured bucket + key.
  if (rawPath.startsWith('/storage/v1/object/')) {
    const afterObject = rawPath.slice('/storage/v1/object/'.length);
    const segments = afterObject.split('/');
    const hasScopedMode = segments[0] === 'sign' || segments[0] === 'authenticated' || segments[0] === 'public';
    const bucketIdx = hasScopedMode ? 1 : 0;
    if (segments.length <= bucketIdx + 1) {
      return 'ambiguous';
    }
    const decodedSegments = [];
    for (let i = 0; i < segments.length; i += 1) {
      const segResult = safeDecodeSegmentOnce(segments[i]);
      if (!segResult.ok) {
        return 'ambiguous';
      }
      decodedSegments.push(segResult.value);
    }
    if (decodedSegments[bucketIdx] !== bucket) {
      return 'none';
    }
    const decodedObjectSegments = decodedSegments.slice(bucketIdx + 1);
    if (decodedObjectSegments.length !== 1) {
      return 'none';
    }
    return keysMatchForProtection(decodedObjectSegments[0], targetKey) ? 'ambiguous' : 'none';
  }

  // Misleading paths that embed "/storage/v1/object/" after another prefix do not match the route.
  return 'none';
}

function inspectCandidateRefs(refs, targetKey, refOptions) {
  let sawAmbiguous = false;
  for (const ref of refs) {
    const verdict = classifyStorageReference(ref, targetKey, refOptions);
    if (verdict === 'match') {
      return 'match';
    }
    if (verdict === 'ambiguous') {
      sawAmbiguous = true;
    }
  }
  return sawAmbiguous ? 'ambiguous' : 'none';
}

function collectProjectMediaRefs(projectsIterable) {
  const refs = [];
  if (!projectsIterable) return refs;
  for (const project of projectsIterable) {
    if (!project || typeof project !== 'object') continue;
    for (const field of PROJECT_MEDIA_FIELDS) {
      if (typeof project[field] === 'string' && project[field].trim()) {
        refs.push(project[field]);
      }
    }
  }
  return refs;
}

export async function safeDeleteUnreferencedObject(
  supabase,
  key,
  findAllProjectsFn,
  { supabaseUrl = process.env.SUPABASE_URL, bucket = STORAGE_BUCKET } = {}
) {
  const refOptions = { supabaseUrl, bucket };
  try {
    let diag;
    if (findAllProjectsFn === findAllProjects) {
      diag = await findAllProjectsWithDiagnostics();
    } else {
      const result = await findAllProjectsFn();
      if (result instanceof Map) {
        diag = {
          projects: result,
          invalidRecords: [],
          rawMediaRefs: new Set(),
          complete: true
        };
      } else if (result && typeof result === 'object' && result.projects instanceof Map) {
        diag = {
          projects: result.projects,
          invalidRecords: Array.isArray(result.invalidRecords) ? result.invalidRecords : [],
          rawMediaRefs: result.rawMediaRefs instanceof Set ? result.rawMediaRefs : new Set(),
          complete: result.complete !== false
        };
      } else {
        console.warn('Skipping unverified image delete because project reference scan returned an unexpected result.');
        return { deleted: false, reason: 'incomplete_scan' };
      }
    }

    if (diag.complete !== true) {
      console.warn('Skipping unverified image delete because project reference scan was incomplete.');
      return { deleted: false, reason: 'incomplete_scan' };
    }

    if (diag.invalidRecords.length > 0) {
      console.warn('Skipping unverified image delete because project records contain invalid data:', {
        invalidCount: diag.invalidRecords.length
      });
      return { deleted: false, reason: 'invalid_records' };
    }

    const candidates = [
      ...diag.rawMediaRefs,
      ...collectProjectMediaRefs(diag.projects.values())
    ];
    const verdict = inspectCandidateRefs(candidates, key, refOptions);
    if (verdict === 'match') {
      return { deleted: false, reason: 'referenced' };
    }
    if (verdict === 'ambiguous') {
      console.warn('Skipping unverified image delete because a same-storage reference could not be safely interpreted.');
      return { deleted: false, reason: 'ambiguous_reference' };
    }
  } catch (err) {
    if (err && err.code === 'INCOMPLETE_SCAN') {
      console.warn('Skipping unverified image delete because project reference scan did not complete.');
      return { deleted: false, reason: 'incomplete_scan' };
    }
    console.warn('Skipping unverified image delete because project references could not be checked:', err.message || err);
    return { deleted: false, reason: 'lookup_failed' };
  }

  try {
    const { error } = await supabase.storage.from(bucket).remove([key]);
    if (error) {
      console.warn('Failed to remove rejected image object:', error.message || error);
      return { deleted: false, reason: 'remove_error' };
    }
    return { deleted: true };
  } catch (err) {
    console.warn('Exception removing rejected image object:', err.message || err);
    return { deleted: false, reason: 'remove_exception' };
  }
}

/**
 * Authorizes a direct browser-to-Supabase resumable TUS image upload (max 12 MiB).
 * Never exposes service_role credentials and strictly enforces upsert: false.
 *
 * @param {object} input
 * @param {object} [deps]
 */
export async function issueSignedImageUpload(input, {
  adminSub = 'admin',
  isConfigured = isSupabaseConfigured,
  supabaseClient = null,
  supabaseUrl = process.env.SUPABASE_URL,
  nowSec = Math.floor(Date.now() / 1000)
} = {}) {
  const parsed = uploadUrlRequestSchema.safeParse(input);
  if (!parsed.success) {
    throw createHttpError(400, firstError(parsed.error), 'INVALID_UPLOAD_REQUEST');
  }

  const { mimeType, sizeBytes } = parsed.data;
  const typeConfig = allowedMediaTypes[mimeType];
  if (!typeConfig || !typeConfig.isImage) {
    throw createHttpError(400, 'Unsupported image format. Choose a JPG, PNG, or WebP file.', 'UNSUPPORTED_MIME');
  }

  if (!isConfigured()) {
    throw createHttpError(503, 'Supabase storage is not configured. Please set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.', 'UNCONFIGURED');
  }

  // Fail closed before calling storage if signing secret is missing.
  getMediaSigningKey();

  const supabase = supabaseClient || getSupabase();
  if (!supabase) {
    throw createHttpError(503, 'Supabase storage is not configured.', 'UNCONFIGURED');
  }

  const key = `${crypto.randomUUID()}.${typeConfig.ext}`;
  let data;
  let error;
  try {
    ({ data, error } = await supabase.storage
      .from(STORAGE_BUCKET)
      .createSignedUploadUrl(key, { upsert: false }));
  } catch (err) {
    console.error('Supabase createSignedUploadUrl exception:', err);
    throw createHttpError(502, 'Could not authorize image upload. Please try again.', 'STORAGE_AUTH_ERROR');
  }

  if (error || !data?.token) {
    console.error('Supabase createSignedUploadUrl error:', error);
    throw createHttpError(502, 'Could not authorize image upload. Please try again.', 'STORAGE_AUTH_ERROR');
  }

  let resumableEndpoint;
  try {
    resumableEndpoint = deriveResumableEndpoint(supabaseUrl);
  } catch {
    throw createHttpError(503, 'Supabase storage URL is invalid.', 'INVALID_SUPABASE_URL');
  }

  const confirmToken = signMediaToken({
    purpose: 'upload-confirm',
    jti: crypto.randomUUID(),
    key,
    bucket: STORAGE_BUCKET,
    mimeType,
    sizeBytes,
    sub: adminSub,
    iat: nowSec,
    exp: nowSec + CONFIRM_TOKEN_TTL_SECONDS
  });

  return {
    ok: true,
    key,
    bucket: STORAGE_BUCKET,
    mimeType,
    sizeBytes,
    maxBytes: MAX_IMAGE_UPLOAD_BYTES,
    token: data.token,
    resumableEndpoint,
    chunkSize: TUS_CHUNK_SIZE_BYTES,
    cacheControl: IMAGE_CACHE_CONTROL_SECONDS,
    confirmToken,
    expiresIn: CONFIRM_TOKEN_TTL_SECONDS
  };
}

/**
 * Verifies a directly uploaded image against its signed confirmation token,
 * stored metadata (size & MIME), extension compatibility, and bounded Range 0-31 magic bytes.
 * Rejects mismatched objects and safely deletes only unreferenced objects.
 *
 * @param {object} input
 * @param {object} [deps]
 */
export async function confirmSignedImageUpload(input, {
  adminSub = 'admin',
  isConfigured = isSupabaseConfigured,
  supabaseClient = null,
  supabaseUrl = process.env.SUPABASE_URL,
  serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY,
  fetchFn = fetch,
  findAllProjectsFn = findAllProjects,
  nowMs = Date.now()
} = {}) {
  const parsed = uploadConfirmRequestSchema.safeParse(input);
  if (!parsed.success) {
    throw createHttpError(400, firstError(parsed.error), 'INVALID_CONFIRM_REQUEST');
  }

  const nowSec = Math.floor(nowMs / 1000);
  const { confirmToken, key: clientKey } = parsed.data;

  const claims = verifyMediaToken(confirmToken, {
    expectedPurpose: 'upload-confirm',
    expectedSub: adminSub,
    nowSec
  });
  if (!claims) {
    throw createHttpError(403, 'Upload confirmation is invalid or expired. Please upload the image again.', 'INVALID_CONFIRM_TOKEN');
  }

  if (clientKey && clientKey.toLowerCase() !== claims.key.toLowerCase()) {
    throw createHttpError(400, 'Upload confirmation does not match the requested image key.', 'KEY_MISMATCH');
  }

  const typeConfig = allowedMediaTypes[claims.mimeType];
  if (!typeConfig || !typeConfig.isImage || !claims.key.toLowerCase().endsWith(`.${typeConfig.ext}`)) {
    throw createHttpError(400, 'Upload confirmation references an unsupported image format.', 'UNSUPPORTED_MIME');
  }

  if (!Number.isInteger(claims.sizeBytes) || claims.sizeBytes <= 0 || claims.sizeBytes > MAX_IMAGE_UPLOAD_BYTES) {
    throw createHttpError(400, 'Upload confirmation size is invalid.', 'INVALID_SIZE');
  }

  if (isConfirmJtiConsumed(claims.jti, nowMs)) {
    throw createHttpError(409, 'This upload confirmation has already been processed.', 'REPLAYED_CONFIRM_TOKEN');
  }

  if (!isConfigured()) {
    throw createHttpError(503, 'Supabase storage is not configured.', 'UNCONFIGURED');
  }

  const supabase = supabaseClient || getSupabase();
  if (!supabase) {
    throw createHttpError(503, 'Supabase storage is not configured.', 'UNCONFIGURED');
  }

  let infoData;
  let infoError;
  try {
    ({ data: infoData, error: infoError } = await supabase.storage.from(STORAGE_BUCKET).info(claims.key));
  } catch (err) {
    console.error('Supabase storage info exception:', err);
    throw createHttpError(502, 'Could not verify uploaded image metadata. Please retry.', 'STORAGE_INFO_ERROR');
  }

  if (infoError || !infoData) {
    const statusCode = Number(infoError?.statusCode || infoError?.status || 0);
    const msg = String(infoError?.message || '');
    if (statusCode === 404 || /not found/i.test(msg)) {
      throw createHttpError(404, 'Uploaded image was not found in storage.', 'OBJECT_NOT_FOUND');
    }
    throw createHttpError(502, 'Could not verify uploaded image metadata. Please retry.', 'STORAGE_INFO_ERROR');
  }

  const rawSize = infoData.size ?? infoData.metadata?.size;
  const actualSize =
    typeof rawSize === 'string' && /^\d+$/.test(rawSize.trim())
      ? Number(rawSize.trim())
      : (typeof rawSize === 'number' ? rawSize : NaN);

  const rawMime = infoData.contentType ?? infoData.metadata?.mimetype ?? '';
  const actualMime = String(rawMime).split(';')[0].trim().toLowerCase();

  if (!Number.isInteger(actualSize) || actualSize <= 0 || actualSize > MAX_IMAGE_UPLOAD_BYTES || actualSize !== claims.sizeBytes) {
    await safeDeleteUnreferencedObject(supabase, claims.key, findAllProjectsFn, { supabaseUrl, bucket: STORAGE_BUCKET });
    markConfirmJtiConsumed(claims.jti, claims.exp, nowMs);
    throw createHttpError(400, 'Uploaded image size does not match the authorized upload.', 'SIZE_MISMATCH');
  }

  if (!actualMime || actualMime !== claims.mimeType || !allowedMediaTypes[actualMime]?.isImage) {
    await safeDeleteUnreferencedObject(supabase, claims.key, findAllProjectsFn, { supabaseUrl, bucket: STORAGE_BUCKET });
    markConfirmJtiConsumed(claims.jti, claims.exp, nowMs);
    throw createHttpError(400, 'Uploaded image MIME type does not match the authorized format.', 'MIME_MISMATCH');
  }

  const firstBytes = await readBoundedHeadBytes(supabaseUrl, serviceRoleKey, claims.key, fetchFn);
  if (!matchesSignature(claims.mimeType, firstBytes)) {
    await safeDeleteUnreferencedObject(supabase, claims.key, findAllProjectsFn, { supabaseUrl, bucket: STORAGE_BUCKET });
    markConfirmJtiConsumed(claims.jti, claims.exp, nowMs);
    throw createHttpError(400, 'The file content does not match its type. Please export it again.', 'SIGNATURE_MISMATCH');
  }

  markConfirmJtiConsumed(claims.jti, claims.exp, nowMs);

  const verificationToken = signMediaToken({
    purpose: 'media-verified',
    jti: crypto.randomUUID(),
    key: claims.key,
    bucket: STORAGE_BUCKET,
    mimeType: claims.mimeType,
    sizeBytes: actualSize,
    sub: adminSub,
    iat: nowSec,
    exp: nowSec + VERIFICATION_TOKEN_TTL_SECONDS
  });

  return {
    ok: true,
    url: `/media/${claims.key}`,
    key: claims.key,
    sizeBytes: actualSize,
    mimeType: claims.mimeType,
    verificationToken
  };
}

/**
 * Handles legacy multipart file upload using busboy and uploads to Supabase storage.
 * NOTE: On Vercel, server-proxied requests are limited to 4.5 MB by default.
 * Admin image uploads now use the direct 3-stage signed TUS flow instead.
 * @param {import('http').IncomingMessage} req
 * @param {object} [options]
 * @param {string} [options.adminSub]
 * @returns {Promise<{ ok: boolean, url: string, key: string, verificationToken?: string }>}
 */
export function handleFileUpload(req, {
  adminSub = 'admin',
  isConfigured = isSupabaseConfigured,
  supabaseClient = null,
  bucket = STORAGE_BUCKET
} = {}) {
  return new Promise((resolve, reject) => {
    const contentLength = Number(req?.headers?.['content-length'] || 0);
    if (Number.isFinite(contentLength) && contentLength > 85 * 1024 * 1024) {
      return reject(createHttpError(413, 'Choose a file smaller than 80 MB.', 'PAYLOAD_TOO_LARGE'));
    }

    let bb;
    try {
      bb = busboy({
        headers: req.headers,
        limits: {
          files: 1,
          fields: 5,
          parts: 6,
          fieldSize: 8 * 1024,
          fileSize: 80 * 1024 * 1024
        }
      });
    } catch {
      return reject(createHttpError(400, 'Invalid multipart form data.', 'INVALID_MULTIPART'));
    }

    let settled = false;
    let rejected = false;
    let fileFound = false;
    let fileTruncated = false;
    let fileBufferChunks = [];
    let currentSize = 0;
    let fileMimeType = '';
    let activeStream = null;
    let onStreamData = null;
    let onStreamLimit = null;
    let onStreamError = null;

    const detachActiveStream = () => {
      if (!activeStream) return;
      if (onStreamData) activeStream.removeListener('data', onStreamData);
      if (onStreamLimit) activeStream.removeListener('limit', onStreamLimit);
      if (onStreamError) activeStream.removeListener('error', onStreamError);
      try {
        activeStream.resume();
      } catch {
        /* ignore */
      }
      activeStream = null;
      onStreamData = null;
      onStreamLimit = null;
      onStreamError = null;
    };

    const onReqAborted = () => {
      fail(createHttpError(400, 'Upload was interrupted before completing.', 'UPLOAD_ABORTED'));
    };

    const onReqError = () => {
      fail(createHttpError(400, 'Upload stream failed.', 'UPLOAD_STREAM_ERROR'));
    };

    const onReqClose = () => {
      if (!settled && req.complete === false) {
        fail(createHttpError(400, 'Upload was interrupted before completing.', 'UPLOAD_ABORTED'));
      }
    };

    const cleanupListeners = () => {
      detachActiveStream();
      if (typeof req?.removeListener === 'function') {
        req.removeListener('aborted', onReqAborted);
        req.removeListener('error', onReqError);
        req.removeListener('close', onReqClose);
      }
      if (typeof req?.unpipe === 'function') {
        try {
          req.unpipe(bb);
        } catch {
          /* ignore */
        }
      }
      bb.removeAllListeners();
    };

    const fail = (err) => {
      rejected = true;
      fileBufferChunks = [];
      if (settled) return;
      settled = true;
      cleanupListeners();
      reject(err);
    };

    const succeed = (payload) => {
      if (settled || rejected) return;
      settled = true;
      fileBufferChunks = [];
      cleanupListeners();
      resolve(payload);
    };

    if (typeof req?.on === 'function') {
      req.on('aborted', onReqAborted);
      req.on('error', onReqError);
      req.on('close', onReqClose);
    }

    bb.on('filesLimit', () => {
      fail(createHttpError(400, 'Only one file may be uploaded per request.', 'TOO_MANY_FILES'));
    });

    bb.on('fieldsLimit', () => {
      fail(createHttpError(400, 'Too many form fields in upload request.', 'TOO_MANY_FIELDS'));
    });

    bb.on('partsLimit', () => {
      fail(createHttpError(400, 'Too many multipart parts in upload request.', 'TOO_MANY_PARTS'));
    });

    bb.on('file', (name, stream, info) => {
      void name;
      if (settled || rejected) {
        try { stream.resume(); } catch { /* ignore */ }
        return;
      }
      fileFound = true;
      fileMimeType = String(info?.mimeType || '').split(';')[0].trim().toLowerCase();

      const typeConfig = allowedMediaTypes[fileMimeType];
      if (!typeConfig) {
        try { stream.resume(); } catch { /* ignore */ }
        fail(createHttpError(400, 'Choose a JPG, PNG, WebP, MP4, or WebM file.', 'UNSUPPORTED_MIME'));
        return;
      }

      activeStream = stream;

      onStreamLimit = () => {
        fileTruncated = true;
        fail(
          createHttpError(
            413,
            typeConfig.isImage ? 'Images must be under 12 MB.' : 'Videos must be under 80 MB.',
            'FILE_TOO_LARGE'
          )
        );
      };

      onStreamData = (data) => {
        if (settled || rejected) {
          detachActiveStream();
          return;
        }
        currentSize += data.length;
        if (currentSize > typeConfig.maxBytes) {
          fileTruncated = true;
          fail(
            createHttpError(
              413,
              typeConfig.isImage ? 'Images must be under 12 MB.' : 'Videos must be under 80 MB.',
              'FILE_TOO_LARGE'
            )
          );
          return;
        }
        fileBufferChunks.push(data);
      };

      onStreamError = () => {
        fail(createHttpError(400, 'Upload stream failed.', 'UPLOAD_STREAM_ERROR'));
      };

      stream.on('limit', onStreamLimit);
      stream.on('data', onStreamData);
      stream.on('error', onStreamError);
      stream.on('end', () => {
        if (stream.truncated) {
          fileTruncated = true;
          fail(
            createHttpError(
              413,
              typeConfig.isImage ? 'Images must be under 12 MB.' : 'Videos must be under 80 MB.',
              'FILE_TRUNCATED'
            )
          );
        }
      });
    });

    bb.on('finish', async () => {
      if (settled || rejected) return;
      if (fileTruncated) {
        fail(createHttpError(413, 'Upload exceeded the maximum allowed file size.', 'FILE_TRUNCATED'));
        return;
      }
      if (!fileFound || fileBufferChunks.length === 0 || currentSize <= 0) {
        fail(createHttpError(400, 'No file was uploaded.', 'NO_FILE'));
        return;
      }

      const fileBuffer = Buffer.concat(fileBufferChunks);
      fileBufferChunks = [];
      const typeConfig = allowedMediaTypes[fileMimeType];
      if (!typeConfig) {
        fail(createHttpError(400, 'Choose a JPG, PNG, WebP, MP4, or WebM file.', 'UNSUPPORTED_MIME'));
        return;
      }

      const firstBytes = new Uint8Array(fileBuffer.subarray(0, 32));
      if (!matchesSignature(fileMimeType, firstBytes)) {
        fail(createHttpError(400, 'The file content does not match its type. Please export it again.', 'SIGNATURE_MISMATCH'));
        return;
      }

      if (!isConfigured()) {
        fail(createHttpError(503, 'Supabase storage is not configured. Please set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.', 'UNCONFIGURED'));
        return;
      }

      try {
        const supabase = supabaseClient || getSupabase();
        if (!supabase) {
          fail(createHttpError(503, 'Supabase storage is not configured.', 'UNCONFIGURED'));
          return;
        }
        const key = `${crypto.randomUUID()}.${typeConfig.ext}`;

        const { error } = await supabase.storage
          .from(bucket)
          .upload(key, fileBuffer, {
            contentType: fileMimeType,
            cacheControl: IMAGE_CACHE_CONTROL_SECONDS,
            upsert: false
          });

        if (error) {
          const statusCode = Number(error?.statusCode || error?.status || 0);
          const msg = String(error?.message || '');
          if (statusCode === 409 || /already exists|duplicate/i.test(msg)) {
            fail(createHttpError(409, 'Upload conflict occurred. Please retry.', 'UPLOAD_CONFLICT'));
            return;
          }
          console.error('Supabase storage upload error:', error?.code || statusCode || 'STORAGE_ERROR');
          fail(createHttpError(500, 'Upload failed. Please try again.', 'STORAGE_UPLOAD_ERROR'));
          return;
        }

        const responsePayload = {
          ok: true,
          url: '/media/' + key,
          key
        };
        if (typeConfig.isImage && getJwtSecret()) {
          const nowSec = Math.floor(Date.now() / 1000);
          responsePayload.verificationToken = signMediaToken({
            purpose: 'media-verified',
            jti: crypto.randomUUID(),
            key,
            bucket,
            mimeType: fileMimeType,
            sizeBytes: fileBuffer.length,
            sub: adminSub,
            iat: nowSec,
            exp: nowSec + VERIFICATION_TOKEN_TTL_SECONDS
          });
        }
        succeed(responsePayload);
      } catch (uploadErr) {
        console.error('Upload exception:', uploadErr?.code || 'STORAGE_UPLOAD_EXCEPTION');
        fail(createHttpError(500, 'Upload failed. Please try again.', 'STORAGE_UPLOAD_ERROR'));
      }
    });

    bb.on('error', () => {
      fail(createHttpError(400, 'Invalid multipart form data.', 'INVALID_MULTIPART'));
    });

    if (typeof req?.pipe !== 'function') {
      fail(createHttpError(400, 'Invalid multipart form data.', 'INVALID_MULTIPART'));
      return;
    }

    try {
      req.pipe(bb);
    } catch {
      fail(createHttpError(400, 'Invalid multipart form data.', 'INVALID_MULTIPART'));
    }
  });
}

/**
 * Resolves the public CDN delivery URL for a stored media key.
 * @param {string} key
 * @returns {string | null}
 */
export function getMediaPublicUrl(key) {
  if (typeof key !== 'string' || !key || key !== key.trim() || !MANAGED_MEDIA_KEY_REGEX.test(key)) {
    return null;
  }
  if (!isSupabaseConfigured()) {
    return null;
  }

  try {
    const supabase = getSupabase();
    const { data } = supabase.storage.from(STORAGE_BUCKET).getPublicUrl(key);
    return data?.publicUrl || null;
  } catch {
    return null;
  }
}
