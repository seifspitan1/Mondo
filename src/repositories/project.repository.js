import { getSupabase } from '../config/supabase.js';
import { projectSchema, firstError } from '../schemas/project.schema.js';

const MEDIA_REF_FIELDS = ['image', 'imageSmall', 'video'];
export const PROJECT_SCAN_PAGE_SIZE = 500;
const MAX_PROJECT_SCAN_PAGES = 100;
export const PROJECT_ID_REGEX = /^[a-zA-Z0-9_-]+$/;
const MAX_PROJECT_ID_LENGTH = 100;

function createUnconfiguredError() {
  const error = new Error('Database service is not configured.');
  error.status = 503;
  error.code = 'UNCONFIGURED';
  return error;
}

function createIncompleteScanError(message) {
  const error = new Error(message || 'Project reference scan did not complete.');
  error.status = 500;
  error.code = 'INCOMPLETE_SCAN';
  return error;
}

function sanitizeIdForLog(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, 100) : null;
}

function extractRawMediaRefs(raw, targetSet) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
  for (const field of MEDIA_REF_FIELDS) {
    if (typeof raw[field] === 'string') {
      const trimmed = raw[field].trim();
      if (trimmed) targetSet.add(trimmed);
    }
  }
}

function recordInvalidProjectRow(invalidRecords, row, reason, issue) {
  const id = sanitizeIdForLog(row?.id);
  const slug = sanitizeIdForLog(row?.slug);
  const safeIssue = String(issue || reason).slice(0, 160);
  invalidRecords.push({ id, slug, reason, issue: safeIssue });
  console.warn('[project.repository] Skipping invalid project row:', { id, reason, issue: safeIssue });
}

/**
 * Fetches all persisted project records from mondo_projects with deterministic
 * pagination, per-row validation diagnostics, and raw media reference preservation
 * (including from invalid rows).
 * Preserves all valid sibling records when individual rows are malformed.
 * Fails closed with INCOMPLETE_SCAN if pagination or response count indicates truncation.
 * @param {object} [options]
 * @param {number} [options.pageSize]
 * @returns {Promise<{ projects: Map<string, object>, invalidRecords: Array<object>, rawMediaRefs: Set<string>, complete: true }>}
 */
export async function findAllProjectsWithDiagnostics({ pageSize = PROJECT_SCAN_PAGE_SIZE } = {}) {
  const supabase = getSupabase();
  if (!supabase) {
    throw createUnconfiguredError();
  }

  const effectivePageSize =
    Number.isInteger(pageSize) && pageSize > 0 ? pageSize : PROJECT_SCAN_PAGE_SIZE;

  const data = [];
  let totalExpected = null;

  try {
    const firstSelect = supabase
      .from('mondo_projects')
      .select('*', { count: 'exact' });
    const orderedFirst =
      firstSelect && typeof firstSelect.order === 'function'
        ? firstSelect.order('id', { ascending: true })
        : null;
    const supportsPagination = Boolean(
      orderedFirst && typeof orderedFirst.range === 'function'
    );

    if (!supportsPagination) {
      const res = await firstSelect;
      if (res?.error) {
        console.error('Failed to load projects from database:', res.error.message || res.error);
        const dbErr = new Error(res.error.message || 'Database query error while loading projects.');
        dbErr.status = 500;
        dbErr.code = res.error.code;
        throw dbErr;
      }
      if (!Array.isArray(res?.data)) {
        throw createIncompleteScanError('Project query returned an unexpected non-array result.');
      }
      if (typeof res.count === 'number' && Number.isFinite(res.count) && res.count > res.data.length) {
        throw createIncompleteScanError('Project query result was truncated before all rows could be read.');
      }
      data.push(...res.data);
    } else {
      let offset = 0;
      for (let pageIndex = 0; pageIndex < MAX_PROJECT_SCAN_PAGES; pageIndex += 1) {
        let pageQuery;
        if (pageIndex === 0) {
          pageQuery = orderedFirst.range(offset, offset + effectivePageSize - 1);
        } else {
          pageQuery = supabase
            .from('mondo_projects')
            .select('*', { count: 'exact' })
            .order('id', { ascending: true })
            .range(offset, offset + effectivePageSize - 1);
        }

        const res = await pageQuery;
        if (res?.error) {
          console.error('Failed to load projects from database:', res.error.message || res.error);
          const dbErr = new Error(res.error.message || 'Database query error while loading projects.');
          dbErr.status = 500;
          dbErr.code = res.error.code;
          throw dbErr;
        }
        if (!Array.isArray(res?.data)) {
          throw createIncompleteScanError('Project query page returned an unexpected non-array result.');
        }
        if (typeof res.count === 'number' && Number.isFinite(res.count) && res.count >= 0) {
          totalExpected = totalExpected === null ? res.count : Math.max(totalExpected, res.count);
        }

        const pageRows = res.data;
        if (pageRows.length === 0) {
          if (totalExpected !== null && data.length < totalExpected) {
            throw createIncompleteScanError('Project scan ended before all expected rows were read.');
          }
          break;
        }

        data.push(...pageRows);
        offset += pageRows.length;

        if (totalExpected !== null) {
          if (data.length >= totalExpected) {
            break;
          }
        } else if (pageRows.length < effectivePageSize) {
          break;
        }

        if (pageIndex === MAX_PROJECT_SCAN_PAGES - 1) {
          throw createIncompleteScanError('Project scan exceeded pagination safety limit.');
        }
      }
    }
  } catch (err) {
    if (err && err.status) {
      throw err;
    }
    console.error('Database transport failure while loading projects:', err.message || err);
    const transportErr = new Error('Failed to communicate with the database.');
    transportErr.status = 500;
    transportErr.cause = err;
    throw transportErr;
  }

  const projects = new Map();
  const rowTimestamps = new Map();
  const invalidRecords = [];
  const rawMediaRefs = new Set();

  for (const row of data) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) {
        recordInvalidProjectRow(invalidRecords, null, 'INVALID_ROW_OBJECT', 'Row is not an object.');
        continue;
      }

      let raw;
      if (typeof row.data === 'string') {
        try {
          raw = JSON.parse(row.data);
        } catch {
          recordInvalidProjectRow(invalidRecords, row, 'INVALID_JSON', 'Malformed JSON in project data column.');
          continue;
        }
      } else {
        raw = row.data;
      }

      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        recordInvalidProjectRow(invalidRecords, row, 'INVALID_SCHEMA', 'Project data is not a JSON object.');
        continue;
      }

      // Preserve raw media references even if row validation fails (used by storage safety guards).
      extractRawMediaRefs(raw, rawMediaRefs);

      const parsed = projectSchema.safeParse(raw);
      if (!parsed.success) {
        recordInvalidProjectRow(invalidRecords, row, 'INVALID_SCHEMA', firstError(parsed.error));
        continue;
      }

      if (typeof row.id !== 'string' || !row.id || row.id !== parsed.data.id) {
        recordInvalidProjectRow(invalidRecords, row, 'ID_MISMATCH', 'Row id does not match JSONB data.id.');
        continue;
      }

      // Real PostgreSQL select('*') rows always carry own property `slug` (TEXT NOT NULL).
      // Legacy unit-test mocks that omit the property are tolerated only when the key is absent.
      if (Object.prototype.hasOwnProperty.call(row, 'slug')) {
        if (typeof row.slug !== 'string' || !row.slug || row.slug !== parsed.data.slug) {
          recordInvalidProjectRow(invalidRecords, row, 'SLUG_MISMATCH', 'Row slug does not match JSONB data.slug.');
          continue;
        }
      }

      if (projects.has(row.id)) {
        recordInvalidProjectRow(invalidRecords, row, 'DUPLICATE_ID', 'Duplicate row id encountered.');
        continue;
      }

      projects.set(row.id, parsed.data);
      if (typeof row.updated_at === 'string' && row.updated_at) {
        rowTimestamps.set(row.id, row.updated_at);
      }
  }

  return { projects, rowTimestamps, invalidRecords, rawMediaRefs, complete: true };
}

/**
 * Fetches all persisted project records from mondo_projects table in Supabase.
 * Returns a map of id -> valid parsed project object, preserving valid sibling records.
 * @returns {Promise<Map<string, object>>}
 */
export async function findAllProjects() {
  const { projects } = await findAllProjectsWithDiagnostics();
  return projects;
}

const DEFINITIVE_PG_REJECTION_CODES = new Set([
  '23505', // unique_violation
  '23502', // not_null_violation
  '23503', // foreign_key_violation
  '23514', // check_violation
  '22P02', // invalid_text_representation
  '42501'  // insufficient_privilege
]);

export function isDefinitivePgRejection(error) {
  if (!error || typeof error !== 'object') return false;
  return DEFINITIVE_PG_REJECTION_CODES.has(String(error.code || '').trim());
}

function createUnknownOutcomeError(message, cause = null) {
  const err = new Error(message || 'Could not confirm the database mutation outcome.');
  err.status = 500;
  err.code = 'MUTATION_OUTCOME_UNKNOWN';
  if (cause) err.cause = cause;
  return err;
}

function assertValidProjectId(id) {
  if (
    typeof id !== 'string' ||
    id.length === 0 ||
    id.length > MAX_PROJECT_ID_LENGTH ||
    id !== id.trim() ||
    !PROJECT_ID_REGEX.test(id)
  ) {
    const err = new Error('Provide a valid project ID.');
    err.status = 400;
    err.code = 'INVALID_PROJECT_ID';
    throw err;
  }
}

/**
 * CREATE-only: inserts a brand-new project row in mondo_projects using parameterized INSERT.
 * Never uses UPSERT / ON CONFLICT DO UPDATE and never overwrites an existing project.
 * @param {object} project
 * @returns {Promise<{ inserted: boolean, count: 0 | 1, id: string | null, slug: string | null, error: any }>}
 */
export async function insertProject(project) {
  const supabase = getSupabase();
  if (!supabase) {
    throw createUnconfiguredError();
  }

  assertValidProjectId(project?.id);

  const row = {
    id: project.id,
    slug: project.slug,
    data: project,
    updated_at: new Date().toISOString()
  };

  let res;
  try {
    res = await supabase
      .from('mondo_projects')
      .insert(row)
      .select('id, slug');
  } catch (err) {
    if (err && err.status) throw err;
    console.error('Database transport failure while inserting project:', err?.message || err);
    throw createUnknownOutcomeError('Could not confirm project creation.', err);
  }

  if (res?.error) {
    return { inserted: false, count: 0, id: null, slug: null, error: res.error };
  }

  if (!Array.isArray(res?.data) || res.data.length !== 1 || res.data[0]?.id !== project.id) {
    console.error('Unexpected insert affected-row result for project:', {
      expectedId: project.id,
      returnedCount: Array.isArray(res?.data) ? res.data.length : 'non-array'
    });
    const unexpectedErr = new Error('Could not confirm project creation.');
    unexpectedErr.status = 500;
    unexpectedErr.code = 'UNEXPECTED_INSERT_RESULT';
    throw unexpectedErr;
  }

  return {
    inserted: true,
    count: 1,
    id: res.data[0].id,
    slug: res.data[0].slug ?? project.slug,
    error: null
  };
}

/**
 * UPDATE-only: updates an existing project row restricted strictly to its exact ID
 * (and optional `expectedUpdatedAt` guard for reorder/conditional writes).
 * Never uses UPSERT and never creates or recreates a missing/deleted row.
 * @param {object} project
 * @param {object} [options]
 * @param {string|null} [options.expectedUpdatedAt=null]
 * @returns {Promise<{ updated: boolean, count: 0 | 1, id: string | null, slug: string | null, error: any }>}
 */
export async function updateProjectById(project, { expectedUpdatedAt = null } = {}) {
  const supabase = getSupabase();
  if (!supabase) {
    throw createUnconfiguredError();
  }

  assertValidProjectId(project?.id);

  const patch = {
    slug: project.slug,
    data: project,
    updated_at: new Date().toISOString()
  };

  let res;
  try {
    let query = supabase
      .from('mondo_projects')
      .update(patch)
      .eq('id', project.id);
    if (typeof expectedUpdatedAt === 'string' && expectedUpdatedAt.trim()) {
      query = query.eq('updated_at', expectedUpdatedAt);
    }
    res = await query.select('id, slug');
  } catch (err) {
    if (err && err.status) throw err;
    console.error('Database transport failure while updating project:', err?.message || err);
    throw createUnknownOutcomeError('Could not confirm project update.', err);
  }

  if (res?.error) {
    return { updated: false, count: 0, id: null, slug: null, error: res.error };
  }

  if (!Array.isArray(res?.data)) {
    const unexpectedErr = new Error('Could not confirm project update.');
    unexpectedErr.status = 500;
    unexpectedErr.code = 'UNEXPECTED_UPDATE_RESULT';
    throw unexpectedErr;
  }

  if (res.data.length === 0) {
    return { updated: false, count: 0, id: null, slug: null, error: null };
  }

  if (res.data.length !== 1 || res.data[0]?.id !== project.id) {
    console.error('Unexpected update affected-row result for project:', {
      expectedId: project.id,
      returnedCount: res.data.length
    });
    const unexpectedErr = new Error('Could not confirm project update.');
    unexpectedErr.status = 500;
    unexpectedErr.code = 'UNEXPECTED_UPDATE_RESULT';
    throw unexpectedErr;
  }

  return {
    updated: true,
    count: 1,
    id: res.data[0].id,
    slug: res.data[0].slug ?? project.slug,
    error: null
  };
}

/**
 * Deletes at most one project row identified by its exact validated ID.
 * Uses parameterized `.eq('id', id).select('id')` to verify affected-row evidence.
 * Never performs unfiltered or bulk deletion, and never deletes storage/media/analytics.
 * @param {string} id
 * @returns {Promise<{ deleted: boolean, count: 0 | 1, id: string | null }>}
 */
export async function deleteProjectById(id) {
  const supabase = getSupabase();
  if (!supabase) {
    throw createUnconfiguredError();
  }

  assertValidProjectId(id);

  let res;
  try {
    res = await supabase
      .from('mondo_projects')
      .delete()
      .eq('id', id)
      .select('id');
  } catch (err) {
    if (err && err.status) {
      throw err;
    }
    console.error('Database transport failure while deleting project:', err?.message || err);
    throw createUnknownOutcomeError('Could not confirm project deletion.', err);
  }

  if (res?.error) {
    console.error('Failed to delete project from database:', res.error.code || 'DB_ERROR');
    if (isDefinitivePgRejection(res.error)) {
      const dbErr = new Error('Could not delete the project. Please try again.');
      dbErr.status = 500;
      dbErr.code = 'DB_ERROR';
      throw dbErr;
    }
    throw createUnknownOutcomeError('Could not confirm whether the project was deleted.');
  }

  if (!Array.isArray(res?.data)) {
    const unexpectedErr = new Error('Could not confirm project deletion.');
    unexpectedErr.status = 500;
    unexpectedErr.code = 'UNEXPECTED_DELETE_RESULT';
    throw unexpectedErr;
  }

  if (res.data.length === 0) {
    return { deleted: false, count: 0, id: null };
  }

  if (res.data.length !== 1 || res.data[0]?.id !== id) {
    console.error('Unexpected delete affected-row result for project:', {
      expectedId: id,
      returnedCount: res.data.length
    });
    const unexpectedErr = new Error('Could not confirm project deletion.');
    unexpectedErr.status = 500;
    unexpectedErr.code = 'UNEXPECTED_DELETE_RESULT';
    throw unexpectedErr;
  }

  return { deleted: true, count: 1, id: res.data[0].id };
}
