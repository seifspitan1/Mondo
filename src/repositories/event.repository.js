import { getSupabase } from '../config/supabase.js';

/**
 * Inserts an analytics or completion event into mondo_events table.
 * @param {object} eventRecord
 * @returns {Promise<{ error: any }>}
 */
export async function insertEvent(eventRecord) {
  const supabase = getSupabase();
  if (!supabase) return { error: new Error('Supabase unconfigured') };

  return await supabase
    .from('mondo_events')
    .insert(eventRecord);
}
