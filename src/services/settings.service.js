import { isSupabaseConfigured } from '../config/supabase.js';
import { defaultSettings } from '../config/defaults.js';
import { settingsSchema, firstError } from '../schemas/settings.schema.js';
import { findStudioSettings, upsertStudioSettings } from '../repositories/settings.repository.js';

/**
 * Returns studio settings.
 * For public reads (strict: false), gracefully falls back to canonical defaults on database errors.
 * For admin reads (strict: true), propagates database errors to prevent fabricated workspace state.
 * @param {object} options
 * @param {boolean} options.strict
 * @returns {Promise<object>}
 */
export async function getSettings({ strict = false } = {}) {
  try {
    const settings = await findStudioSettings({ strict });
    if (settings) {
      return settings;
    }
    // Database query succeeded with 0 overrides (or non-strict public invalid fallback): return defaultSettings
    return defaultSettings;
  } catch (err) {
    if (strict) {
      throw err;
    }
    // Public website fallback: log diagnostic and gracefully serve canonical defaults
    console.warn('Studio settings falling back to canonical defaults on public read:', err.message || err);
    return defaultSettings;
  }
}

/**
 * Strict admin read: returns studio settings.
 * Allows defaultSettings only when the studio settings row is absent (0 rows).
 * Throws if the database is unconfigured, failing, or the existing stored row is invalid.
 * @returns {Promise<object>}
 */
export async function getAdminSettings() {
  return await getSettings({ strict: true });
}

/**
 * Validates and persists studio settings into Supabase.
 * Fails closed before writing if an existing stored settings row is invalid
 * or cannot be verified, preventing accidental overwrite with defaults.
 * @param {object} settingsInput
 * @returns {Promise<{ ok: boolean, settings: object }>}
 */
export async function saveSettings(settingsInput) {
  if (!isSupabaseConfigured()) {
    const error = new Error('Database service is not configured. Please set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.');
    error.status = 503;
    error.code = 'UNCONFIGURED';
    throw error;
  }

  const parsed = settingsSchema.safeParse(settingsInput);
  if (!parsed.success) {
    const error = new Error(firstError(parsed.error));
    error.status = 400;
    throw error;
  }

  // Pre-write integrity guard: fail closed if an existing row is invalid or unreachable.
  await findStudioSettings({ strict: true });

  const { error } = await upsertStudioSettings(parsed.data);

  if (error) {
    console.error('Failed to save settings:', error);
    const err = new Error('Could not save your changes.');
    err.status = 500;
    throw err;
  }

  return { ok: true, settings: parsed.data };
}
