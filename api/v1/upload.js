import { getAdminUserFromRequest } from '../../src/services/auth.service.js';
import { sameOrigin } from '../../src/utils/csrf.js';
import { handleFileUpload } from '../../src/services/media.service.js';

export const config = {
  api: {
    bodyParser: false
  }
};

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed.' });
  }

  if (!sameOrigin(req)) {
    return res.status(403).json({ error: 'Admin access required.' });
  }

  const adminUser = getAdminUserFromRequest(req);
  if (!adminUser) {
    return res.status(403).json({ error: 'Admin access required.' });
  }

  try {
    const result = await handleFileUpload(req, { adminSub: adminUser.sub || 'admin' });
    return res.status(200).json(result);
  } catch (err) {
    const status = Number.isInteger(err?.status) && err.status >= 400 && err.status <= 599 ? err.status : 500;
    const message = status < 500 || status === 503
      ? (err.message || 'Upload failed. Please try again.')
      : 'Upload failed. Please try again.';
    return res.status(status).json({ error: message });
  }
}
