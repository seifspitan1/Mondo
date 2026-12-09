import crypto from 'node:crypto';
import { isSupabaseConfigured } from '../config/supabase.js';
import { eventSchema } from '../schemas/event.schema.js';
import { insertEvent } from '../repositories/event.repository.js';

/**
 * Validates and records a public engagement event (`project_open` or `trailer_play`).
 * @param {string} type
 * @param {string} slug
 * @returns {Promise<{ ok: boolean }>}
 */
export async function recordEvent(type, slug = '') {
  const parsed = eventSchema.safeParse({ type, slug });
  if (!parsed.success) {
    const error = new Error('Invalid event payload.');
    error.status = 400;
    throw error;
  }

  if (!isSupabaseConfigured()) {
    return { ok: true };
  }

  const { error } = await insertEvent({
    id: crypto.randomUUID(),
    type: parsed.data.type,
    slug: parsed.data.slug,
    created_at: new Date().toISOString()
  });

  if (error) {
    console.error('Failed to record event:', error);
  }

  return { ok: true };
}
