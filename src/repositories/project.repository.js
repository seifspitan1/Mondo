import { getSupabase } from '../config/supabase.js';
import { projectSchema } from '../schemas/project.schema.js';

/**
 * Fetches all persisted project records from mondo_projects table in Supabase.
 * Returns a map of id -> valid parsed project object, or empty map if unavailable/error.
 * @returns {Promise<Map<string, object>>}
 */
export async function findAllProjects() {
  const supabase = getSupabase();
  if (!supabase) {
    const error = new Error('Database service is not configured.');
    error.status = 503;
    error.code = 'UNCONFIGURED';
    throw error;
  }

  let data;
  let error;
  try {
    const res = await supabase
      .from('mondo_projects')
      .select('*');
    data = res.data;
    error = res.error;
  } catch (err) {
    console.error('Database transport failure while loading projects:', err.message || err);
    const transportErr = new Error('Failed to communicate with the database.');
    transportErr.status = 500;
    transportErr.cause = err;
    throw transportErr;
  }

  if (error) {
    console.error('Failed to load projects from database:', error.message || error);
    const dbErr = new Error(error.message || 'Database query error while loading projects.');
    dbErr.status = 500;
    dbErr.code = error.code;
    throw dbErr;
  }

  const map = new Map();
  if (Array.isArray(data)) {
    for (const row of data) {
      const raw = typeof row.data === 'string' ? JSON.parse(row.data) : row.data;
      const parsed = projectSchema.safeParse(raw);
      if (parsed.success) {
        map.set(row.id, parsed.data);
      }
    }
  }

  return map;
}

/**
 * Upserts a project row in the mondo_projects table.
 * @param {object} project
 * @returns {Promise<{ error: any }>}
 */
export async function upsertProject(project) {
  const supabase = getSupabase();
  if (!supabase) {
    throw new Error('Supabase client is not available');
  }

  const row = {
    id: project.id,
    slug: project.slug,
    data: project,
    updated_at: new Date().toISOString()
  };

  return await supabase
    .from('mondo_projects')
    .upsert(row, { onConflict: 'id' });
}

/**
 * Atomically upserts multiple project rows in a single statement in the mondo_projects table.
 * @param {Array<object>} projects
 * @returns {Promise<{ error: any }>}
 */
export async function upsertProjects(projects) {
  const supabase = getSupabase();
  if (!supabase) {
    throw new Error('Supabase client is not available');
  }

  const now = new Date().toISOString();
  const rows = projects.map((project) => ({
    id: project.id,
    slug: project.slug,
    data: project,
    updated_at: now
  }));

  return await supabase
    .from('mondo_projects')
    .upsert(rows, { onConflict: 'id' });
}
