import {
  verifyAdminCredentialsAsync,
  signAdminToken,
  setAuthCookie,
  getClientIp,
  getAuthLockoutRetryAfterSeconds,
  acquireAuthVerificationSlot,
  recordFailedLogin,
  resetLoginAttempts
} from '../../src/services/auth.service.js';
import { sameOrigin } from '../../src/utils/csrf.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed.' });
  }

  if (!sameOrigin(req)) {
    return res.status(403).json({ error: 'Forbidden: Cross-origin request blocked.' });
  }

  const clientIp = getClientIp(req);
  const retryAfterSeconds = getAuthLockoutRetryAfterSeconds(clientIp);
  if (retryAfterSeconds > 0) {
    res.setHeader('Retry-After', String(retryAfterSeconds));
    return res.status(429).json({
      error: 'Too many failed login attempts. Please try again in 15 minutes.'
    });
  }

  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({ error: 'Invalid login request body.' });
  }
  const { username, password } = body;

  const slot = acquireAuthVerificationSlot(clientIp);
  if (!slot.acquired) {
    res.setHeader('Retry-After', '1');
    if (slot.reason === 'ip_busy') {
      return res.status(429).json({
        error: 'A login attempt is already in progress. Please wait a moment and try again.'
      });
    }
    return res.status(503).json({
      error: 'Authentication service is temporarily busy. Please try again shortly.'
    });
  }

  let result;
  try {
    result = await verifyAdminCredentialsAsync(username, password);
  } catch (err) {
    console.error('Authentication verification error:', err?.code || 'AUTH_VERIFY_ERROR');
    return res.status(500).json({ error: 'Authentication service is temporarily unavailable.' });
  } finally {
    slot.release();
  }

  if (!result.ok) {
    if (result.configError) {
      return res.status(503).json({ error: result.error });
    }
    recordFailedLogin(clientIp);
    return res.status(401).json({ error: result.error });
  }

  resetLoginAttempts(clientIp);

  try {
    const token = signAdminToken(result.username);
    setAuthCookie(res, token);
    return res.status(200).json({ ok: true, username: result.username });
  } catch (err) {
    console.error('Failed to issue admin token:', err?.code || 'TOKEN_SIGN_ERROR');
    return res.status(500).json({ error: 'Failed to issue authentication session.' });
  }
}
