import { getAdminUserFromRequest } from '../../src/services/auth.service.js';
import { sameOrigin } from '../../src/utils/csrf.js';
import { deleteProject, PROJECT_ID_REGEX } from '../../src/services/project.service.js';

const MAX_PROJECT_ID_LENGTH = 100;

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

const SAFE_DELETE_ERROR_CODES = new Set([
  'INVALID_PROJECT_ID',
  'PROJECT_NOT_FOUND',
  'UNCONFIGURED',
  'INVALID_PROJECT_RECORD',
  'INCOMPLETE_SCAN',
  'UNEXPECTED_DELETE_RESULT',
  'MUTATION_OUTCOME_UNKNOWN',
  'DB_ERROR'
]);

function sanitizeDeleteError(err) {
  const status = err?.status;
  const code = err?.code && SAFE_DELETE_ERROR_CODES.has(err.code) ? err.code : undefined;
  if (status === 400) {
    return { status: 400, error: err.message || 'Provide a valid project ID.', code };
  }
  if (status === 404) {
    return { status: 404, error: 'Project not found.', code: code || 'PROJECT_NOT_FOUND' };
  }
  if (status === 503) {
    return { status: 503, error: 'Database service is temporarily unavailable.', code };
  }
  if (status === 500 && err?.code === 'INVALID_PROJECT_RECORD') {
    return {
      status: 500,
      error: 'Stored project records contain invalid data and must be repaired before deleting projects.',
      code: 'INVALID_PROJECT_RECORD'
    };
  }
  if (status === 500 && err?.code === 'INCOMPLETE_SCAN') {
    return {
      status: 500,
      error: 'Project catalog could not be verified. Deletion was aborted.',
      code: 'INCOMPLETE_SCAN'
    };
  }
  if (status === 500 && err?.code === 'UNEXPECTED_DELETE_RESULT') {
    return {
      status: 500,
      error: 'Could not confirm project deletion.',
      code: 'UNEXPECTED_DELETE_RESULT'
    };
  }
  if (status === 500 && err?.code === 'MUTATION_OUTCOME_UNKNOWN') {
    return {
      status: 500,
      error: 'Could not confirm whether the project was deleted.',
      code: 'MUTATION_OUTCOME_UNKNOWN'
    };
  }
  if (status === 500 && err?.code === 'DB_ERROR') {
    return {
      status: 500,
      error: 'Could not delete the project. Please try again.',
      code: 'DB_ERROR'
    };
  }
  return { status: 500, error: 'Could not confirm whether the project was deleted.', code: 'MUTATION_OUTCOME_UNKNOWN' };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed.' });
  }

  if (!sameOrigin(req)) {
    return res.status(403).json({ error: 'Cross-site request blocked.' });
  }

  const adminUser = getAdminUserFromRequest(req);
  if (!adminUser) {
    return res.status(401).json({ error: 'Authentication required.' });
  }

  let body = req.body;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      return res.status(400).json({ error: 'Invalid JSON request body.' });
    }
  }

  if (!isPlainObject(body)) {
    return res.status(400).json({ error: 'Invalid request body.' });
  }

  const keys = Object.keys(body);
  if (keys.length !== 1 || keys[0] !== 'id') {
    return res.status(400).json({ error: 'Request must specify exactly one project ID.' });
  }

  const id = body.id;
  if (
    typeof id !== 'string' ||
    id.length === 0 ||
    id.length > MAX_PROJECT_ID_LENGTH ||
    id !== id.trim() ||
    !PROJECT_ID_REGEX.test(id)
  ) {
    return res.status(400).json({ error: 'Provide a valid project ID.' });
  }

  try {
    const result = await deleteProject(id);
    return res.status(200).json({ ok: true, id: result.id });
  } catch (err) {
    const safe = sanitizeDeleteError(err);
    const bodyOut = { error: safe.error };
    if (safe.code) {
      bodyOut.code = safe.code;
    }
    return res.status(safe.status).json(bodyOut);
  }
}
