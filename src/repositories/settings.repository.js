import { getSupabase } from '../config/supabase.js';
import { settingsSchema } from '../schemas/settings.schema.js';

/**
 * Fetches the singleton studio settings record from mondo_settings table.
 * Returns parsed settings object or null if not found or on error.
 * @returns {Promise<object | null>}
 */
export async function findStudioSettings() {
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
      .from('mondo_settings')
      .select('data')
      .eq('key', 'studio')
      .maybeSingle();
    data = res.data;
    error = res.error;
  } catch (err) {
    console.error('Database transport failure while loading studio settings:', err.message || err);
    const transportErr = new Error('Failed to communicate with the database.');
    transportErr.status = 500;
    transportErr.cause = err;
    throw transportErr;
  }

  if (error) {
    console.error('Failed to load studio settings from database:', error.message || error);
    const dbErr = new Error(error.message || 'Database query error while loading studio settings.');
    dbErr.status = 500;
    dbErr.code = error.code;
    throw dbErr;
  }

  if (data?.data) {
    const raw = typeof data.data === 'string' ? JSON.parse(data.data) : data.data;
    const parsed = settingsSchema.safeParse(raw);
    if (parsed.success) {
      return parsed.data;
    }
  }

  return null;
}

/**
 * Upserts the singleton studio settings row into mondo_settings.
 * @param {object} settings
 * @returns {Promise<{ error: any }>}
 */
export async function upsertStudioSettings(settings) {
  const supabase = getSupabase();
  if (!supabase) {
    throw new Error('Supabase client is not available');
  }

  return await supabase
    .from('mondo_settings')
    .upsert(
      {
        key: 'studio',
        data: settings,
        updated_at: new Date().toISOString()
      },
      { onConflict: 'key' }
    );
}
