/**
 * Centralized HTTP security header definitions shared by local Express (`server.js`)
 * and mirrored in `vercel.json` for Vercel Edge parity.
 *
 * Notice:
 * - Baseline headers (`nosniff`, `Referrer-Policy`, `Permissions-Policy`) apply globally.
 * - `Strict-Transport-Security` uses max-age=31536000 WITHOUT `preload` or `includeSubDomains`,
 *   and is applied on production HTTPS responses only (never on local HTTP development).
 * - Admin framing protection (`X-Frame-Options: DENY` + `Content-Security-Policy: frame-ancestors 'none'`)
 *   is ENFORCED independently of the staged report-only CSP.
 * - Resource restrictions live in `Content-Security-Policy-Report-Only` for staged compatibility
 *   evaluation (zero `'unsafe-eval'`, zero broad `'unsafe-inline'` in `script-src`).
 */

export const REPORT_ONLY_CSP =
  "default-src 'self'; " +
  "script-src 'self' " +
  "'sha256-P7FOsPEoRy94mN38elxUjrz80X1J8mhP3SCOOx82Sd8=' " +
  "'sha256-iMpW+K2z/xaa5LrIVpspN1MCZ0RSFkuJnMz3nqe4y0w=' " +
  "'sha256-wDXyYvPu6LfNsnC0oJeFMruD6bb8HY6TlHzwEC0VHfM='; " +
  "style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data: blob: https:; " +
  "media-src 'self' blob: https:; " +
  "font-src 'self'; " +
  "connect-src 'self' https://*.storage.supabase.co https://*.supabase.co; " +
  "object-src 'none'; " +
  "base-uri 'self'; " +
  "form-action 'self'; " +
  "frame-ancestors 'none'; " +
  "worker-src 'self'";

export const BASELINE_SECURITY_HEADERS = Object.freeze([
  Object.freeze({ key: 'X-Content-Type-Options', value: 'nosniff' }),
  Object.freeze({ key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' }),
  Object.freeze({ key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' }),
  Object.freeze({ key: 'Content-Security-Policy-Report-Only', value: REPORT_ONLY_CSP })
]);

export const HSTS_HEADER = Object.freeze({
  key: 'Strict-Transport-Security',
  value: 'max-age=31536000'
});

export const ADMIN_FRAMING_HEADERS = Object.freeze([
  Object.freeze({ key: 'X-Frame-Options', value: 'DENY' }),
  Object.freeze({ key: 'Content-Security-Policy', value: "frame-ancestors 'none'" })
]);

export function isAdminDocumentPath(rawPath) {
  if (typeof rawPath !== 'string') return false;
  let normalized = rawPath;
  try {
    normalized = decodeURIComponent(rawPath);
  } catch {
    normalized = rawPath;
  }
  const lower = normalized.toLowerCase();
  return lower === '/admin' || lower.startsWith('/admin/');
}
