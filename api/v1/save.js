import { getAdminUserFromRequest } from '../../src/services/auth.service.js';
import { sameOrigin } from '../../src/utils/csrf.js';
import { saveProject, reorderProjects } from '../../src/services/project.service.js';
import { saveSettings } from '../../src/services/settings.service.js';

const SAFE_ERROR_CODES = new Set([
  'INVALID_MUTATION_MODE',
  'INVALID_PROJECT_RECORD',
  'INVALID_SETTINGS_RECORD',
  'INCOMPLETE_SCAN',
  'MUTATION_OUTCOME_UNKNOWN',
  'UNEXPECTED_INSERT_RESULT',
  'UNEXPECTED_UPDATE_RESULT',
  'PROJECT_NOT_FOUND',
  'PROJECT_ID_CONFLICT',
  'PROJECT_CONFLICT',
  'SLUG_CONFLICT',
  'REORDER_CONFLICT',
  'REORDER_PARTIAL_FAILURE',
  'DB_ERROR',
  'UNCONFIGURED'
]);
const MAX_PARTIAL_COUNT = 10000;

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'POST' && req.method !== 'PUT') {
    res.setHeader('Allow', 'POST, PUT');
    return res.status(405).json({ error: 'Method not allowed.' });
  }

  if (!sameOrigin(req)) {
    return res.status(403).json({ error: 'Admin access required.' });
  }
  const adminUser = getAdminUserFromRequest(req);
  if (!adminUser) {
    return res.status(403).json({ error: 'Admin access required.' });
  }

  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({ error: 'Unsupported save type.' });
  }

  try {
    const hasExplicitType = Object.prototype.hasOwnProperty.call(body, 'type') && body.type !== undefined;
    const isExplicitReorder = body.type === 'reorder';
    const isExplicitProject = body.type === 'project';
    const isExplicitSettings = body.type === 'settings';

    if (hasExplicitType && !isExplicitReorder && !isExplicitProject && !isExplicitSettings) {
      return res.status(400).json({ error: 'Unsupported save type.' });
    }

    const payload = body.data !== undefined ? body.data : body;

    if (isExplicitReorder) {
      const orderedIds = Array.isArray(payload?.orderedIds) ? payload.orderedIds : payload;
      const result = await reorderProjects(orderedIds);
      return res.status(200).json(result);
    }

    const isUntypedSettings =
      !hasExplicitType &&
      payload &&
      typeof payload === 'object' &&
      !Array.isArray(payload) &&
      Array.isArray(payload.packages) &&
      Array.isArray(payload.services);

    if (isExplicitSettings || isUntypedSettings) {
      const result = await saveSettings(payload);
      return res.status(200).json(result);
    }

    const isUntypedProject =
      !hasExplicitType &&
      payload &&
      typeof payload === 'object' &&
      !Array.isArray(payload) &&
      typeof payload.id === 'string' &&
      typeof payload.slug === 'string';

    if (isExplicitProject || isUntypedProject) {
      const mode = body.mode;
      if (mode !== 'create' && mode !== 'update') {
        return res.status(400).json({
          error: 'Project save mode must be "create" or "update".',
          code: 'INVALID_MUTATION_MODE'
        });
      }
      const mediaVerificationToken =
        typeof body.mediaVerificationToken === 'string' ? body.mediaVerificationToken.trim() : '';
      const hasTokenMap = Object.prototype.hasOwnProperty.call(body, 'mediaVerificationTokens');
      const result = await saveProject(payload, {
        mode,
        mediaVerificationToken,
        ...(hasTokenMap ? { mediaVerificationTokens: body.mediaVerificationTokens } : {}),
        adminSub: adminUser.sub || 'admin'
      });
      return res.status(200).json(result);
    }

    return res.status(400).json({ error: 'Unsupported save type.' });
  } catch (err) {
    const status = err?.status || 500;
    const safeMsg =
      status < 500 || SAFE_ERROR_CODES.has(err?.code)
        ? (err.message || 'Could not save your changes.')
        : 'Could not save your changes.';
    const bodyOut = { error: safeMsg };
    if (err?.code && SAFE_ERROR_CODES.has(err.code)) {
      bodyOut.code = err.code;
    }
    if (
      body?.type === 'reorder' &&
      typeof err?.partialCount === 'number' &&
      Number.isInteger(err.partialCount) &&
      err.partialCount >= 0 &&
      err.partialCount <= MAX_PARTIAL_COUNT
    ) {
      bodyOut.partialCount = err.partialCount;
    }
    return res.status(status).json(bodyOut);
  }
}
