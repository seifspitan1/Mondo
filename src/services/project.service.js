import { isSupabaseConfigured } from '../config/supabase.js';
import { projectSchema, firstError } from '../schemas/project.schema.js';
import {
  findAllProjectsWithDiagnostics,
  insertProject,
  updateProjectById,
  deleteProjectById,
  isDefinitivePgRejection,
  PROJECT_ID_REGEX
} from '../repositories/project.repository.js';
import { verifyMediaVerificationToken } from './media.service.js';

export { PROJECT_ID_REGEX };

function isUniqueViolation(error) {
  return Boolean(error && typeof error === 'object' && String(error.code || '') === '23505');
}

function isUniqueSlugViolation(error) {
  if (!isUniqueViolation(error)) return false;
  const text = `${error.message || ''} ${error.details || ''} ${error.constraint || ''}`.toLowerCase();
  return /\bslug\b|mondo_projects_slug_key/.test(text);
}

function isUniqueIdViolation(error) {
  if (!isUniqueViolation(error)) return false;
  const text = `${error.message || ''} ${error.details || ''} ${error.constraint || ''}`.toLowerCase();
  return /mondo_projects_pkey|\bkey\s*\(id\)/.test(text);
}

function mapUniqueViolationError(error) {
  if (isUniqueSlugViolation(error)) {
    const conflictErr = new Error('This project URL is already in use.');
    conflictErr.status = 409;
    conflictErr.code = 'SLUG_CONFLICT';
    return conflictErr;
  }
  if (isUniqueIdViolation(error)) {
    const idErr = new Error('A project with this ID already exists.');
    idErr.status = 409;
    idErr.code = 'PROJECT_ID_CONFLICT';
    return idErr;
  }
  const genericErr = new Error('This project conflicts with an existing record.');
  genericErr.status = 409;
  genericErr.code = 'PROJECT_CONFLICT';
  return genericErr;
}

function createProjectNotFoundError() {
  const err = new Error('This project no longer exists. Refresh your project list before continuing.');
  err.status = 404;
  err.code = 'PROJECT_NOT_FOUND';
  return err;
}

function createProjectsUnavailableError(cause = null) {
  const error = new Error('Portfolio projects are temporarily unavailable.');
  error.status = 503;
  error.code = 'PROJECTS_UNAVAILABLE';
  if (cause) error.cause = cause;
  return error;
}

function sortAndFilterProjects(projectsMap, includeHidden) {
  return [...projectsMap.values()]
    .filter((p) => includeHidden || p.published)
    .sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
}

/**
 * Returns authoritative database project records with catalog completeness status.
 * Never falls back to hardcoded default projects.
 * - Complete scan, 0 invalid rows -> `{ projects, status: 'complete', invalidCount: 0 }`
 *   (an authoritative empty `[]` or 0-published result is valid and complete).
 * - Invalid rows present:
 *   - Strict (Admin): throws 500 `INVALID_PROJECT_RECORD` (fail closed).
 *   - Public: preserves valid published siblings with `status: 'partial'`, or throws
 *     503 `PROJECTS_UNAVAILABLE` if zero trustworthy published siblings remain.
 * - Database unconfigured, query error, or incomplete scan:
 *   - Strict (Admin): rethrows the original diagnostic error (`503 UNCONFIGURED`, `500 INCOMPLETE_SCAN`, etc.).
 *   - Public: throws 503 `PROJECTS_UNAVAILABLE`.
 *
 * @param {boolean} [includeHidden=false]
 * @param {object} [options]
 * @param {boolean} [options.strict=false]
 * @returns {Promise<{ projects: Array<object>, status: 'complete' | 'partial', invalidCount: number }>}
 */
export async function getProjectsWithStatus(includeHidden = false, { strict = false } = {}) {
  let result;
  try {
    result = await findAllProjectsWithDiagnostics();
  } catch (err) {
    if (strict) {
      throw err;
    }
    console.warn('Projects unavailable on public read:', err?.code || err?.message || err);
    throw createProjectsUnavailableError(err);
  }

  if (!result || result.complete !== true || !(result.projects instanceof Map)) {
    if (strict) {
      const incompleteErr = new Error('Project scan did not complete.');
      incompleteErr.status = 500;
      incompleteErr.code = 'INCOMPLETE_SCAN';
      throw incompleteErr;
    }
    console.warn('Projects unavailable on public read: INCOMPLETE_SCAN');
    throw createProjectsUnavailableError();
  }

  const invalidCount = Array.isArray(result.invalidRecords) ? result.invalidRecords.length : 0;
  if (invalidCount > 0) {
    if (strict) {
      const error = new Error(
        'Stored project records contain invalid data and must be repaired before modifying projects.'
      );
      error.status = 500;
      error.code = 'INVALID_PROJECT_RECORD';
      error.invalidCount = invalidCount;
      throw error;
    }
    const validProjects = sortAndFilterProjects(result.projects, includeHidden);
    if (validProjects.length === 0) {
      console.warn('Projects unavailable on public read: all records invalid or no valid published siblings');
      throw createProjectsUnavailableError();
    }
    return {
      projects: validProjects,
      status: 'partial',
      invalidCount
    };
  }

  return {
    projects: sortAndFilterProjects(result.projects, includeHidden),
    status: 'complete',
    invalidCount: 0
  };
}

/**
 * Authoritative read-only published project catalog for SEO endpoints (/sitemap.xml and
 * /work/:slug metadata injection). Reuses findAllProjectsWithDiagnostics() and attaches
 * persisted database updated_at timestamps without altering public API payloads.
 * @returns {Promise<{ projects: Array<object>, status: 'complete' | 'partial', invalidCount: number }>}
 */
export async function getPublishedProjectsForSeo() {
  let result;
  try {
    result = await findAllProjectsWithDiagnostics();
  } catch (err) {
    console.warn('Projects unavailable on SEO read:', err?.code || err?.message || err);
    throw createProjectsUnavailableError(err);
  }

  if (!result || result.complete !== true || !(result.projects instanceof Map)) {
    console.warn('Projects unavailable on SEO read: INCOMPLETE_SCAN');
    throw createProjectsUnavailableError();
  }

  const rowTimestamps = result.rowTimestamps instanceof Map ? result.rowTimestamps : new Map();
  const invalidCount = Array.isArray(result.invalidRecords) ? result.invalidRecords.length : 0;
  const projects = sortAndFilterProjects(result.projects, false).map((project) => ({
    ...project,
    updatedAt: rowTimestamps.get(project.id) ?? null
  }));

  if (invalidCount > 0) {
    if (projects.length === 0) {
      console.warn('Projects unavailable on SEO read: no valid published siblings remain');
      throw createProjectsUnavailableError();
    }
    return {
      projects,
      status: 'partial',
      invalidCount
    };
  }

  return {
    projects,
    status: 'complete',
    invalidCount: 0
  };
}

/**
 * Returns authoritative list of projects from Supabase (no hardcoded fallback).
 * @param {boolean} [includeHidden=false]
 * @param {object} [options]
 * @param {boolean} [options.strict=false]
 * @returns {Promise<Array<object>>}
 */
export async function getProjects(includeHidden = false, { strict = false } = {}) {
  const { projects } = await getProjectsWithStatus(includeHidden, { strict });
  return projects;
}

/**
 * Strict admin read: returns full project portfolio including hidden drafts.
 * Requires verified database access; throws if database is unconfigured or failing.
 * @returns {Promise<Array<object>>}
 */
export async function getAdminProjects() {
  return await getProjects(true, { strict: true });
}

/**
 * Finds a single project by its URL slug.
 * @param {string} slug
 * @param {boolean} includeHidden
 * @returns {Promise<object | null>}
 */
export async function getProjectBySlug(slug, includeHidden = false) {
  const list = await getProjects(includeHidden);
  return list.find((p) => p.slug === slug) || null;
}

const MAX_VERIFICATION_TOKEN_MAP_ENTRIES = 4;
const MAX_VERIFICATION_TOKEN_LENGTH = 2048;
const CANONICAL_MANAGED_IMAGE_URL_REGEX =
  /^\/media\/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.(jpg|png|webp))$/;
const FORBIDDEN_MAP_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Strictly validates an optional plain-object map of canonical managed image URL
 * -> verification token strings. Fails closed on unexpected shapes, prototype keys,
 * non-canonical URLs, or excessive entry/token sizes.
 *
 * @param {unknown} rawMap
 * @returns {Map<string, string>}
 */
export function parseMediaVerificationTokens(rawMap) {
  const tokenMap = new Map();
  if (rawMap === undefined) {
    return tokenMap;
  }

  const invalidErr = () => {
    const error = new Error('Image upload verification data is invalid. Please upload the cover image again.');
    error.status = 400;
    return error;
  };

  if (rawMap === null || typeof rawMap !== 'object' || Array.isArray(rawMap)) {
    throw invalidErr();
  }

  const proto = Object.getPrototypeOf(rawMap);
  if (proto !== Object.prototype && proto !== null) {
    throw invalidErr();
  }

  const keys = Object.getOwnPropertyNames(rawMap);
  if (keys.length > MAX_VERIFICATION_TOKEN_MAP_ENTRIES) {
    throw invalidErr();
  }

  const seenCanonicalKeys = new Set();
  for (const key of keys) {
    if (FORBIDDEN_MAP_KEYS.has(key)) {
      throw invalidErr();
    }
    if (!CANONICAL_MANAGED_IMAGE_URL_REGEX.test(key)) {
      throw invalidErr();
    }
    const lowerKey = key.toLowerCase();
    if (seenCanonicalKeys.has(lowerKey)) {
      throw invalidErr();
    }
    seenCanonicalKeys.add(lowerKey);

    const value = rawMap[key];
    if (typeof value !== 'string') {
      throw invalidErr();
    }
    const trimmed = value.trim();
    if (!trimmed || trimmed !== value || trimmed.length > MAX_VERIFICATION_TOKEN_LENGTH) {
      throw invalidErr();
    }
    tokenMap.set(key, trimmed);
  }

  return tokenMap;
}

/**
 * Validates and persists a project record to Supabase with EXPLICIT mutation intent.
 * - `mode: 'create'` performs INSERT-only (never overwrites an existing project ID).
 * - `mode: 'update'` performs UPDATE-only (never creates or recreates a missing/deleted project).
 * Missing or unsupported `mode` is rejected with HTTP 400 (no legacy upsert fallback).
 * Enforces slug uniqueness, schema validation, and independent verification
 * of every newly attached managed image object.
 *
 * @param {object} projectInput
 * @param {object} [options]
 * @param {'create'|'update'} options.mode
 * @param {string} [options.mediaVerificationToken]
 * @param {object} [options.mediaVerificationTokens]
 * @param {string} [options.adminSub]
 * @param {Function} [options.isConfigured]
 * @param {Function} [options.loadAdminProjects]
 * @param {Function} [options.insertRow]
 * @param {Function} [options.updateRow]
 * @returns {Promise<{ ok: boolean, project: object, mode: 'create' | 'update' }>}
 */
export async function saveProject(
  projectInput,
  {
    mode,
    mediaVerificationToken = '',
    mediaVerificationTokens,
    adminSub,
    isConfigured = isSupabaseConfigured,
    loadAdminProjects = getAdminProjects,
    insertRow = insertProject,
    updateRow = updateProjectById
  } = {}
) {
  if (!isConfigured()) {
    const error = new Error('Database service is not configured. Please set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.');
    error.status = 503;
    error.code = 'UNCONFIGURED';
    throw error;
  }

  if (mode !== 'create' && mode !== 'update') {
    const error = new Error('Project save mode must be "create" or "update".');
    error.status = 400;
    error.code = 'INVALID_MUTATION_MODE';
    throw error;
  }

  const parsed = projectSchema.safeParse(projectInput);
  if (!parsed.success) {
    const error = new Error(firstError(parsed.error));
    error.status = 400;
    throw error;
  }

  const project = parsed.data;
  const tokenMap = parseMediaVerificationTokens(mediaVerificationTokens);
  const existing = await loadAdminProjects();

  if (mode === 'create') {
    if (existing.some((x) => x.id === project.id)) {
      const error = new Error('A project with this ID already exists.');
      error.status = 409;
      error.code = 'PROJECT_ID_CONFLICT';
      throw error;
    }
    if (existing.some((x) => x.slug === project.slug)) {
      const error = new Error('This project URL is already in use.');
      error.status = 409;
      error.code = 'SLUG_CONFLICT';
      throw error;
    }
  } else {
    if (!existing.some((x) => x.id === project.id)) {
      throw createProjectNotFoundError();
    }
    if (existing.some((x) => x.slug === project.slug && x.id !== project.id)) {
      const error = new Error('This project URL is already in use.');
      error.status = 409;
      error.code = 'SLUG_CONFLICT';
      throw error;
    }
  }

  const legacyToken = typeof mediaVerificationToken === 'string' ? mediaVerificationToken.trim() : '';
  const managedImageUrls = [...new Set([project.image, project.imageSmall].filter(Boolean))];
  for (const imageUrl of managedImageUrls) {
    const mediaImageMatch = /^\/media\/([^/]+)$/i.exec(imageUrl);
    if (!mediaImageMatch) continue;

    // Only existing image references (image / imageSmall) authorize reuse — never video or unrelated fields.
    const isAlreadyReferenced = existing.some(
      (x) => x && (x.image === imageUrl || (x.imageSmall && x.imageSmall === imageUrl))
    );
    if (isAlreadyReferenced) continue;

    const requestedKey = mediaImageMatch[1];
    const token = tokenMap.get(imageUrl) || (imageUrl === project.image ? legacyToken : '');
    const verified = token
      ? verifyMediaVerificationToken(token, {
          key: requestedKey,
          adminSub
        })
      : null;
    if (!verified) {
      const error = new Error(
        token
          ? 'Image upload verification is invalid or expired. Please upload the cover image again.'
          : 'New uploaded cover images must be verified before saving.'
      );
      error.status = 400;
      throw error;
    }
  }

  if (mode === 'create') {
    const res = await insertRow(project);
    if (res?.error) {
      if (isUniqueViolation(res.error)) {
        throw mapUniqueViolationError(res.error);
      }
      console.error('Failed to insert project:', res.error.code || 'DB_ERROR');
      if (isDefinitivePgRejection(res.error)) {
        const err = new Error('Could not create the project. Please try again.');
        err.status = 500;
        err.code = 'DB_ERROR';
        throw err;
      }
      const err = new Error('Could not confirm project creation.');
      err.status = 500;
      err.code = 'MUTATION_OUTCOME_UNKNOWN';
      throw err;
    }
    if (!res || res.inserted !== true || res.count !== 1 || res.id !== project.id) {
      const err = new Error('Could not confirm project creation.');
      err.status = 500;
      err.code = 'UNEXPECTED_INSERT_RESULT';
      throw err;
    }
    return { ok: true, project, mode: 'create' };
  }

  const res = await updateRow(project);
  if (res?.error) {
    if (isUniqueViolation(res.error)) {
      throw mapUniqueViolationError(res.error);
    }
    console.error('Failed to update project:', res.error.code || 'DB_ERROR');
    if (isDefinitivePgRejection(res.error)) {
      const err = new Error('Could not save the project. Please try again.');
      err.status = 500;
      err.code = 'DB_ERROR';
      throw err;
    }
    const err = new Error('Could not confirm project update.');
    err.status = 500;
    err.code = 'MUTATION_OUTCOME_UNKNOWN';
    throw err;
  }
  if (!res || typeof res !== 'object') {
    const err = new Error('Could not confirm project update.');
    err.status = 500;
    err.code = 'UNEXPECTED_UPDATE_RESULT';
    throw err;
  }
  if (res.updated === false && res.count === 0) {
    throw createProjectNotFoundError();
  }
  if (res.updated !== true || res.count !== 1 || res.id !== project.id) {
    const err = new Error('Could not confirm project update.');
    err.status = 500;
    err.code = 'UNEXPECTED_UPDATE_RESULT';
    throw err;
  }

  return { ok: true, project, mode: 'update' };
}

/**
 * Validates a complete ordered project ID list and persists recalculated numeric
 * order values (0..n-1) strictly via UPDATE-only per-row writes guarded by
 * `expectedUpdatedAt` when available.
 * Never uses UPSERT and never creates or recreates missing/deleted rows.
 * Note: multiple PostgREST UPDATE statements are not a single SQL transaction;
 * on concurrent deletion/modification, reports `409 REORDER_CONFLICT` honestly.
 *
 * @param {Array<string>} orderedIds
 * @param {object} [deps]
 * @returns {Promise<{ ok: boolean, projects: Array<object> }>}
 */
export async function reorderProjects(orderedIds, {
  isConfigured = isSupabaseConfigured,
  loadProjectsWithDiagnostics = findAllProjectsWithDiagnostics,
  updateOrderRow = updateProjectById
} = {}) {
  if (!isConfigured()) {
    const error = new Error('Database service is not configured. Please set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.');
    error.status = 503;
    error.code = 'UNCONFIGURED';
    throw error;
  }

  if (!Array.isArray(orderedIds) || orderedIds.length === 0 || !orderedIds.every((id) => typeof id === 'string' && id.trim().length > 0)) {
    const error = new Error('Provide a valid ordered list of project IDs.');
    error.status = 400;
    throw error;
  }

  const normalizedIds = orderedIds.map((id) => id.trim());
  const uniqueIds = new Set(normalizedIds);
  if (uniqueIds.size !== normalizedIds.length) {
    const error = new Error('Duplicate project IDs are not allowed in reorder.');
    error.status = 400;
    throw error;
  }

  const scan = await loadProjectsWithDiagnostics();
  if (!scan || scan.complete !== true || !(scan.projects instanceof Map)) {
    const incompleteErr = new Error('Project scan did not complete.');
    incompleteErr.status = 500;
    incompleteErr.code = 'INCOMPLETE_SCAN';
    throw incompleteErr;
  }
  const invalidCount = Array.isArray(scan.invalidRecords) ? scan.invalidRecords.length : 0;
  if (invalidCount > 0) {
    const invalidErr = new Error(
      'Stored project records contain invalid data and must be repaired before modifying projects.'
    );
    invalidErr.status = 500;
    invalidErr.code = 'INVALID_PROJECT_RECORD';
    invalidErr.invalidCount = invalidCount;
    throw invalidErr;
  }

  const existingById = scan.projects;
  const rowTimestamps = scan.rowTimestamps instanceof Map ? scan.rowTimestamps : new Map();

  if (normalizedIds.length !== existingById.size || !normalizedIds.every((id) => existingById.has(id))) {
    const error = new Error('Project order list must include every existing project.');
    error.status = 400;
    throw error;
  }

  const reorderedProjects = normalizedIds.map((id, index) => {
    const record = existingById.get(id);
    return projectSchema.parse({
      ...record,
      order: index
    });
  });

  let updatedCount = 0;
  for (const project of reorderedProjects) {
    const prev = existingById.get(project.id);
    if (prev && prev.order === project.order) {
      continue;
    }
    const expectedUpdatedAt = rowTimestamps.get(project.id) ?? null;
    let res;
    try {
      res = await updateOrderRow(project, { expectedUpdatedAt });
    } catch (caught) {
      if (caught?.status === 503 || caught?.code === 'UNCONFIGURED') {
        caught.partialCount = updatedCount;
        throw caught;
      }
      const err = new Error(
        updatedCount > 0
          ? 'Order update stopped partway through. Refresh to see the latest order.'
          : 'Could not confirm project order update.'
      );
      err.status = 500;
      err.code = caught?.code === 'UNEXPECTED_UPDATE_RESULT'
        ? 'UNEXPECTED_UPDATE_RESULT'
        : 'MUTATION_OUTCOME_UNKNOWN';
      err.partialCount = updatedCount;
      err.cause = caught;
      throw err;
    }
    if (res?.error) {
      if (isUniqueViolation(res.error)) {
        const conflictErr = mapUniqueViolationError(res.error);
        conflictErr.partialCount = updatedCount;
        throw conflictErr;
      }
      console.error('Failed to reorder project row:', res.error.code || 'DB_ERROR');
      const definitive = isDefinitivePgRejection(res.error);
      const err = new Error(
        updatedCount > 0
          ? 'Order update stopped partway through. Refresh to see the latest order.'
          : (definitive ? 'Could not save project order. Please try again.' : 'Could not confirm project order update.')
      );
      err.status = 500;
      err.code = definitive
        ? (updatedCount > 0 ? 'REORDER_PARTIAL_FAILURE' : 'DB_ERROR')
        : 'MUTATION_OUTCOME_UNKNOWN';
      err.partialCount = updatedCount;
      throw err;
    }
    if (!res || typeof res !== 'object') {
      const err = new Error(
        updatedCount > 0
          ? 'Order update stopped partway through. Refresh to see the latest order.'
          : 'Could not confirm project order update.'
      );
      err.status = 500;
      err.code = 'UNEXPECTED_UPDATE_RESULT';
      err.partialCount = updatedCount;
      throw err;
    }
    if (res.updated === false && res.count === 0) {
      const conflictErr = new Error(
        updatedCount > 0
          ? 'Project list changed partway through reordering. Refresh to see the latest order.'
          : 'Project list changed while reordering. Refresh to see the latest order.'
      );
      conflictErr.status = 409;
      conflictErr.code = 'REORDER_CONFLICT';
      conflictErr.partialCount = updatedCount;
      throw conflictErr;
    }
    if (res.updated !== true || res.count !== 1 || res.id !== project.id) {
      const err = new Error('Could not confirm project order update.');
      err.status = 500;
      err.code = 'UNEXPECTED_UPDATE_RESULT';
      err.partialCount = updatedCount;
      throw err;
    }
    updatedCount += 1;
  }

  return { ok: true, projects: reorderedProjects };
}

/**
 * Deletes a single project record strictly from public.mondo_projects.
 * Fails closed on unconfigured DB, invalid records, incomplete scans, or unexpected
 * affected-row results. Never deletes images, videos, storage objects, analytics, or settings.
 * @param {string} projectId
 * @param {object} [deps]
 * @returns {Promise<{ ok: true, id: string }>}
 */
export async function deleteProject(projectId, {
  isConfigured = isSupabaseConfigured,
  loadProjectsWithDiagnostics = findAllProjectsWithDiagnostics,
  deleteRow = deleteProjectById
} = {}) {
  if (!isConfigured()) {
    const error = new Error('Database service is not configured.');
    error.status = 503;
    error.code = 'UNCONFIGURED';
    throw error;
  }

  if (
    typeof projectId !== 'string' ||
    projectId.length === 0 ||
    projectId.length > 100 ||
    projectId !== projectId.trim() ||
    !PROJECT_ID_REGEX.test(projectId)
  ) {
    const error = new Error('Provide a valid project ID.');
    error.status = 400;
    error.code = 'INVALID_PROJECT_ID';
    throw error;
  }

  let scan;
  try {
    scan = await loadProjectsWithDiagnostics();
  } catch (err) {
    if (err?.status === 503 || err?.code === 'UNCONFIGURED') {
      const unavailableErr = new Error('Database service is temporarily unavailable.');
      unavailableErr.status = 503;
      unavailableErr.code = 'UNCONFIGURED';
      unavailableErr.cause = err;
      throw unavailableErr;
    }
    if (err?.code === 'INCOMPLETE_SCAN') {
      const incompleteErr = new Error('Project catalog could not be verified. Deletion was aborted.');
      incompleteErr.status = 500;
      incompleteErr.code = 'INCOMPLETE_SCAN';
      incompleteErr.cause = err;
      throw incompleteErr;
    }
    console.error('Failed to inspect project catalog before deletion:', err?.code || 'DB_ERROR');
    const failErr = new Error('Could not verify project catalog before deletion.');
    failErr.status = 500;
    failErr.code = err?.code || 'DB_ERROR';
    failErr.cause = err;
    throw failErr;
  }

  if (!scan || scan.complete !== true || !(scan.projects instanceof Map)) {
    const incompleteErr = new Error('Project catalog could not be verified. Deletion was aborted.');
    incompleteErr.status = 500;
    incompleteErr.code = 'INCOMPLETE_SCAN';
    throw incompleteErr;
  }

  const invalidCount = Array.isArray(scan.invalidRecords) ? scan.invalidRecords.length : 0;
  if (invalidCount > 0) {
    const invalidErr = new Error(
      'Stored project records contain invalid data and must be repaired before deleting projects.'
    );
    invalidErr.status = 500;
    invalidErr.code = 'INVALID_PROJECT_RECORD';
    invalidErr.invalidCount = invalidCount;
    throw invalidErr;
  }

  if (!scan.projects.has(projectId)) {
    const notFoundErr = new Error('Project not found.');
    notFoundErr.status = 404;
    notFoundErr.code = 'PROJECT_NOT_FOUND';
    throw notFoundErr;
  }

  let delResult;
  try {
    delResult = await deleteRow(projectId);
  } catch (err) {
    if (err?.status === 503 || err?.code === 'UNCONFIGURED') {
      const unavailableErr = new Error('Database service is temporarily unavailable.');
      unavailableErr.status = 503;
      unavailableErr.code = 'UNCONFIGURED';
      unavailableErr.cause = err;
      throw unavailableErr;
    }
    if (err?.status === 400 && err?.code === 'INVALID_PROJECT_ID') {
      throw err;
    }
    if (err?.code === 'UNEXPECTED_DELETE_RESULT') {
      const unexpectedErr = new Error('Could not confirm project deletion.');
      unexpectedErr.status = 500;
      unexpectedErr.code = 'UNEXPECTED_DELETE_RESULT';
      unexpectedErr.cause = err;
      throw unexpectedErr;
    }
    if (err?.code === 'DB_ERROR') {
      const dbErr = new Error('Could not delete the project. Please try again.');
      dbErr.status = 500;
      dbErr.code = 'DB_ERROR';
      dbErr.cause = err;
      throw dbErr;
    }
    console.error('Failed to execute single-project deletion:', err?.code || 'MUTATION_OUTCOME_UNKNOWN');
    const failErr = new Error('Could not confirm whether the project was deleted.');
    failErr.status = 500;
    failErr.code = 'MUTATION_OUTCOME_UNKNOWN';
    failErr.cause = err;
    throw failErr;
  }

  if (!delResult || typeof delResult !== 'object') {
    const unexpectedErr = new Error('Could not confirm project deletion.');
    unexpectedErr.status = 500;
    unexpectedErr.code = 'UNEXPECTED_DELETE_RESULT';
    throw unexpectedErr;
  }

  if (delResult.deleted === false && delResult.count === 0) {
    const notFoundErr = new Error('Project not found.');
    notFoundErr.status = 404;
    notFoundErr.code = 'PROJECT_NOT_FOUND';
    throw notFoundErr;
  }

  if (delResult.deleted !== true || delResult.count !== 1 || delResult.id !== projectId) {
    const unexpectedErr = new Error('Could not confirm project deletion.');
    unexpectedErr.status = 500;
    unexpectedErr.code = 'UNEXPECTED_DELETE_RESULT';
    throw unexpectedErr;
  }

  return { ok: true, id: projectId };
}
