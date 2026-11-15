import { getSupabase } from '../config/supabase.js';

/**
 * Finds an enquiry record by id to support idempotency checks.
 * @param {string} id
 * @returns {Promise<{ data: object | null, error: any }>}
 */
export async function findEnquiryById(id) {
  const supabase = getSupabase();
  if (!supabase) return { data: null, error: new Error('Supabase unconfigured') };

  return await supabase
    .from('mondo_enquiries')
    .select('id, email, goal')
    .eq('id', id)
    .maybeSingle();
}

/**
 * Inserts a new customer brief record into mondo_enquiries.
 * @param {object} row
 * @returns {Promise<{ error: any }>}
 */
export async function insertEnquiry(row) {
  const supabase = getSupabase();
  if (!supabase) return { error: new Error('Supabase unconfigured') };

  return await supabase
    .from('mondo_enquiries')
    .insert(row);
}

/**
 * Loads recent enquiry records ordered by newest first.
 * @param {number} limit
 * @returns {Promise<Array<object>>}
 */
export async function findEnquiries(limit = 500) {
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
      .from('mondo_enquiries')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(limit);
    data = res.data;
    error = res.error;
  } catch (err) {
    console.error('Database transport failure while loading enquiries:', err.message || err);
    const transportErr = new Error('Failed to communicate with the database.');
    transportErr.status = 500;
    transportErr.cause = err;
    throw transportErr;
  }

  if (error) {
    console.error('Failed to load enquiries from database:', error.message || error);
    const dbErr = new Error(error.message || 'Database query error while loading enquiries.');
    dbErr.status = 500;
    dbErr.code = error.code;
    throw dbErr;
  }

  return (data || []).map((row) => ({
    id: row.id,
    name: row.name,
    email: row.email,
    discord: row.discord || '',
    gameUrl: row.game_url || '',
    service: row.service,
    packageName: row.package_name || '',
    goal: row.goal,
    budget: row.budget || '',
    deadline: row.deadline || '',
    status: row.status,
    createdAt: row.created_at
  }));
}

/**
 * Updates the workflow status of an enquiry.
 * @param {string} id
 * @param {string} status
 * @returns {Promise<{ data: any, error: any }>}
 */
export async function updateEnquiryStatusInDb(id, status) {
  const supabase = getSupabase();
  if (!supabase) return { data: null, error: new Error('Supabase unconfigured') };

  return await supabase
    .from('mondo_enquiries')
    .update({ status })
    .eq('id', id)
    .select('id');
}

/**
 * Deletes an enquiry record by id.
 * @param {string} id
 * @returns {Promise<{ error: any }>}
 */
export async function deleteEnquiryFromDb(id) {
  const supabase = getSupabase();
  if (!supabase) return { error: new Error('Supabase unconfigured') };

  return await supabase
    .from('mondo_enquiries')
    .delete()
    .eq('id', id);
}
