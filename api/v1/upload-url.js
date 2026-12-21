import { getAdminUserFromRequest } from '../../src/services/auth.service.js';
import { sameOrigin } from '../../src/utils/csrf.js';
import { issueSignedImageUpload } from '../../src/services/media.service.js';

const SAFE_5XX_CODES = new Set(['UNCONFIGURED', 'INVALID_SUPABASE_URL', 'STORAGE_AUTH_ERROR']);

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed.' });
  }

  if (!sameOrigin(req)) {
    return res.status(403).json({ error: 'Cross-site request blocked.' });
  }

  const adminUser = getAdminUserFromRequest(req);
  if (!adminUser) {
    return res.status(403).json({ error: 'Admin access required.' });
  }

  try {
    let body = req.body;
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body);
      } catch {
        return res.status(400).json({ error: 'Invalid JSON request body.' });
      }
    }

    const result = await issueSignedImageUpload(body || {}, {
      adminSub: adminUser.sub || 'admin'
    });
    return res.status(200).json(result);
  } catch (err) {
    const status = Number.isInteger(err?.status) && err.status >= 400 && err.status <= 599 ? err.status : 500;
    const message = status < 500 || SAFE_5XX_CODES.has(err?.code)
      ? (err.message || 'Could not authorize image upload.')
      : 'Could not authorize image upload.';
    return res.status(status).json({ error: message });
  }
}
