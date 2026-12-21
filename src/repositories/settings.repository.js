import { getSupabase } from '../config/supabase.js';
import {
  settingsSchema,
  discordStudioUrlSchema,
  xStudioUrlSchema,
  firstError
} from '../schemas/settings.schema.js';

function createUnconfiguredError() {
  const error = new Error('Database service is not configured.');
  error.status = 503;
  error.code = 'UNCONFIGURED';
  return error;
}

function createInvalidSettingsError(issue) {
  const error = new Error('Stored studio settings contain invalid data and must be repaired before saving.');
  error.status = 500;
  error.code = 'INVALID_SETTINGS_RECORD';
  error.issue = String(issue || 'Invalid settings record.').slice(0, 160);
  return error;
}

/**
 * Normalizes only invalid legacy `xUrl` / `discordUrl` values in a shallow
 * in-memory copy before read-time schema validation so legacy links cannot
 * discard persisted custom packages, FAQs, services, or tagline.
 * Never mutates `raw` and is never used on write paths.
 * @param {*} raw
 * @returns {*}
 */
export function normalizeLegacyStudioLinksForRead(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return raw;
  }
  const candidate = { ...raw };
  if (candidate.xUrl !== undefined && !xStudioUrlSchema.safeParse(candidate.xUrl).success) {
    candidate.xUrl = '';
  }
  if (candidate.discordUrl !== undefined && !discordStudioUrlSchema.safeParse(candidate.discordUrl).success) {
    candidate.discordUrl = '';
  }
  return candidate;
}

/**
 * Fetches the singleton studio settings record from mondo_settings table.
 * - Absent row (`0` rows): returns `null`.
 * - Valid row (including legacy invalid `xUrl`/`discordUrl` normalized in memory): returns parsed settings.
 * - Existing invalid row (malformed JSON or unrelated schema error): logs sanitized warning and
 *   throws `INVALID_SETTINGS_RECORD` (500) when `strict: true`, or returns `null` when `strict: false`.
 * @param {object} [options]
 * @param {boolean} [options.strict=false]
 * @returns {Promise<object | null>}
 */
export async function findStudioSettings({ strict = false } = {}) {
  const supabase = getSupabase();
  if (!supabase) {
    throw createUnconfiguredError();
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

  if (!data) {
    return null;
  }

  let raw;
  if (typeof data.data === 'string') {
    try {
      raw = JSON.parse(data.data);
    } catch {
      console.warn('[settings.repository] Invalid studio settings record:', {
        key: 'studio',
        reason: 'INVALID_JSON'
      });
      if (strict) {
        throw createInvalidSettingsError('Malformed JSON in studio settings data column.');
      }
      return null;
    }
  } else {
    raw = data.data;
  }

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    console.warn('[settings.repository] Invalid studio settings record:', {
      key: 'studio',
      reason: 'INVALID_SCHEMA',
      issue: 'Settings data is not a JSON object.'
    });
    if (strict) {
      throw createInvalidSettingsError('Settings data is not a JSON object.');
    }
    return null;
  }

  const candidate = normalizeLegacyStudioLinksForRead(raw);
  const parsed = settingsSchema.safeParse(candidate);
  if (parsed.success) {
    return parsed.data;
  }

  const issue = firstError(parsed.error);
  console.warn('[settings.repository] Invalid studio settings record:', {
    key: 'studio',
    reason: 'INVALID_SCHEMA',
    issue: String(issue).slice(0, 160)
  });
  if (strict) {
    throw createInvalidSettingsError(issue);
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
    throw createUnconfiguredError();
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
