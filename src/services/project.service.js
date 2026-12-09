import { isSupabaseConfigured } from '../config/supabase.js';
import { defaultProjects } from '../config/defaults.js';
import { projectSchema, firstError } from '../schemas/project.schema.js';
import { findAllProjects, upsertProject, upsertProjects } from '../repositories/project.repository.js';

/**
 * Returns list of projects, merging database overrides onto defaults.
 * For public reads (strict: false), gracefully falls back to canonical defaults on database errors.
 * For admin reads (strict: true), propagates database errors to prevent fabricated workspace state.
 * @param {boolean} includeHidden
 * @param {object} options
 * @param {boolean} options.strict
 * @returns {Promise<Array<object>>}
 */
export async function getProjects(includeHidden = false, { strict = false } = {}) {
  const merged = new Map(defaultProjects.map((p) => [p.id, { ...p }]));

  try {
    const overrides = await findAllProjects();
    for (const [id, project] of overrides) {
      merged.set(id, project);
    }
  } catch (err) {
    if (strict) {
      throw err;
    }
    // Public website fallback: log diagnostic and gracefully serve canonical defaults
    console.warn('Projects falling back to canonical defaults on public read:', err.message || err);
  }

  return [...merged.values()]
    .filter((p) => includeHidden || p.published)
    .sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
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

/**
 * Validates and saves a project record to Supabase.
 * Enforces slug uniqueness and schema validation.
 * @param {object} projectInput
 * @returns {Promise<{ ok: boolean, project: object }>}
 */
export async function saveProject(projectInput) {
  if (!isSupabaseConfigured()) {
    const error = new Error('Database service is not configured. Please set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.');
    error.status = 503;
    throw error;
  }

  const parsed = projectSchema.safeParse(projectInput);
  if (!parsed.success) {
    const error = new Error(firstError(parsed.error));
    error.status = 400;
    throw error;
  }

  const project = parsed.data;
  const existing = await getAdminProjects();
  if (existing.some((x) => x.slug === project.slug && x.id !== project.id)) {
    const error = new Error('This project URL is already in use.');
    error.status = 409;
    throw error;
  }

  const { error } = await upsertProject(project);

  if (error) {
    console.error('Failed to save project:', error);
    const err = new Error('Could not save the project. Please try again.');
    err.status = 500;
    throw err;
  }

  return { ok: true, project };
}

/**
 * Validates a complete ordered project ID list and atomically persists recalculated
 * numeric order values (0..n-1) across all projects in a single multi-row upsert.
 * @param {Array<string>} orderedIds
 * @param {object} [deps]
 * @returns {Promise<{ ok: boolean, projects: Array<object> }>}
 */
export async function reorderProjects(orderedIds, {
  isConfigured = isSupabaseConfigured,
  loadAdminProjects = getAdminProjects,
  bulkUpsert = upsertProjects
} = {}) {
  if (!isConfigured()) {
    const error = new Error('Database service is not configured. Please set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.');
    error.status = 503;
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

  const existing = await loadAdminProjects();
  const existingById = new Map(existing.map((p) => [p.id, p]));

  if (normalizedIds.length !== existing.length || !normalizedIds.every((id) => existingById.has(id))) {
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

  const { error } = await bulkUpsert(reorderedProjects);
  if (error) {
    console.error('Failed to reorder projects:', error);
    const err = new Error('Could not save project order. Please try again.');
    err.status = 500;
    throw err;
  }

  return { ok: true, projects: reorderedProjects };
}
