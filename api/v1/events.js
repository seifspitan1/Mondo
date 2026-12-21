import { sameOrigin } from '../../src/utils/csrf.js';
import { getClientIp } from '../../src/services/auth.service.js';
import {
  recordEvent,
  checkAndConsumeEventRateLimit
} from '../../src/services/activity.service.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed.' });
  }

  if (!sameOrigin(req)) {
    return res.status(403).json({ error: 'Forbidden.' });
  }

  const clientIp = getClientIp(req);
  const limitResult = checkAndConsumeEventRateLimit(clientIp);
  if (!limitResult.allowed) {
    res.setHeader('Retry-After', String(limitResult.retryAfterSeconds));
    return res.status(429).json({ error: 'Too many events. Please slow down.' });
  }

  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};

  try {
    await recordEvent(body.type, body.slug);
    return res.status(204).end();
  } catch (err) {
    const status = Number.isInteger(err?.status) && err.status >= 400 && err.status <= 599 ? err.status : 500;
    const message = status === 400 ? 'Invalid event payload.' : 'Could not record event.';
    return res.status(status).json({ error: message });
  }
}
