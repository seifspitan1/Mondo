import { getMediaPublicUrl, MANAGED_MEDIA_KEY_REGEX } from '../../src/services/media.service.js';
import { isSupabaseConfigured } from '../../src/config/supabase.js';

export const MEDIA_REDIRECT_CACHE_CONTROL = 'public, max-age=60, s-maxage=300';
export const MEDIA_ERROR_CACHE_CONTROL = 'no-store';

function isPublicCacheableStorageUrl(publicUrl) {
  if (typeof publicUrl !== 'string' || !publicUrl) return false;
  try {
    const parsed = new URL(publicUrl);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    // Never publicly cache signed, expiring, query-bearing, or authenticated URLs
    if (parsed.search || parsed.pathname.includes('/object/sign/')) return false;
    return parsed.pathname.includes('/storage/v1/object/public/');
  } catch {
    return false;
  }
}

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    res.setHeader('Cache-Control', MEDIA_ERROR_CACHE_CONTROL);
    return res.status(405).json({ error: 'Method not allowed.' });
  }

  let rawKey = req.query?.key;
  if (rawKey === undefined && req.url) {
    const params = new URL(req.url, 'http://localhost').searchParams.getAll('key');
    rawKey = params.length === 1 ? params[0] : (params.length > 1 ? params : '');
  }
  if (Array.isArray(rawKey) || typeof rawKey !== 'string') {
    res.setHeader('Cache-Control', MEDIA_ERROR_CACHE_CONTROL);
    return res.status(404).send('Not found');
  }
  const key = rawKey;
  if (!key || key !== key.trim() || !MANAGED_MEDIA_KEY_REGEX.test(key)) {
    res.setHeader('Cache-Control', MEDIA_ERROR_CACHE_CONTROL);
    return res.status(404).send('Not found');
  }

  if (!isSupabaseConfigured()) {
    res.setHeader('Cache-Control', MEDIA_ERROR_CACHE_CONTROL);
    return res.status(404).send('Media storage not configured');
  }

  try {
    const publicUrl = getMediaPublicUrl(key);
    if (!publicUrl) {
      res.setHeader('Cache-Control', MEDIA_ERROR_CACHE_CONTROL);
      return res.status(404).send('Not found');
    }

    res.setHeader(
      'Cache-Control',
      isPublicCacheableStorageUrl(publicUrl) ? MEDIA_REDIRECT_CACHE_CONTROL : MEDIA_ERROR_CACHE_CONTROL
    );
    res.setHeader('Location', publicUrl);
    return res.status(302).end();
  } catch (err) {
    console.error('Media handler error:', err?.code || err?.message || 'MEDIA_ERROR');
    res.setHeader('Cache-Control', MEDIA_ERROR_CACHE_CONTROL);
    return res.status(500).send('Media retrieval error');
  }
}
