/**
 * Canonical same-origin CSRF validator.
 * Supports Fetch/Web Request objects and Express/Node IncomingMessage objects.
 *
 * Security rules:
 * - Compares full canonical origin: scheme + normalized hostname + effective port.
 * - Supports IPv4, localhost, and bracketed IPv6 hosts (`[::1]:3000`).
 * - Rejects `Origin: null`, malformed URLs, embedded credentials, paths, query strings,
 *   fragments, multiple/ambiguous Origin headers, and untrusted scheme/port mismatches.
 * - Trusts `x-forwarded-host` / `x-forwarded-proto` ONLY when `VERCEL === '1'` or
 *   `TRUST_PROXY === '1'`, and strictly requires single unambiguous well-formed values.
 * - Fails closed when Origin is present but trusted server origin cannot be determined.
 * - When Origin is absent: accepts only `Sec-Fetch-Site: same-origin`; rejects `cross-site`,
 *   `same-site`, `none`, unknown values, and metadata-free requests.
 */

function getHeader(req, name) {
  if (!req || !req.headers) return null;
  if (typeof req.headers.get === 'function') {
    return req.headers.get(name);
  }
  return req.headers[name.toLowerCase()] ?? null;
}

function isProductionRuntime() {
  return (
    process.env.NODE_ENV === 'production' ||
    process.env.VERCEL === '1' ||
    process.env.VERCEL_ENV === 'production' ||
    process.env.VERCEL_ENV === 'preview'
  );
}

function isTrustedProxyRuntime() {
  return process.env.VERCEL === '1' || process.env.TRUST_PROXY === '1';
}

function parseStrictOriginHeader(rawOrigin) {
  if (typeof rawOrigin !== 'string') return null;
  const trimmed = rawOrigin.trim();
  if (!trimmed || trimmed === 'null' || trimmed.includes(',') || /\s/.test(trimmed)) {
    return null;
  }
  if (trimmed.includes('\\')) return null;

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (!parsed.hostname) return null;
  // Reject embedded credentials, unexpected paths (beyond empty or bare "/"), query strings, or fragments.
  if (parsed.username || parsed.password) return null;
  if (parsed.search || parsed.hash) return null;
  if (parsed.pathname && parsed.pathname !== '/') return null;

  // Enforce canonical origin form with no path, trailing slash, query, or fragment.
  // Allow explicit equivalent default ports (:443 for https, :80 for http) and normalize them.
  if (trimmed.endsWith('?') || trimmed.endsWith('#')) return null;
  const defaultPortSuffix = parsed.protocol === 'https:' ? ':443' : ':80';
  const matchesCanonical =
    trimmed === parsed.origin || trimmed === `${parsed.origin}${defaultPortSuffix}`;
  if (!matchesCanonical) return null;

  return {
    origin: parsed.origin,
    protocol: parsed.protocol,
    hostname: parsed.hostname.toLowerCase(),
    port: parsed.port || (parsed.protocol === 'https:' ? '443' : '80')
  };
}

function parseStrictHostHeader(rawHost) {
  if (typeof rawHost !== 'string') return null;
  const trimmed = rawHost.trim();
  if (!trimmed || trimmed.includes(',') || /[\s/\\?#@]/.test(trimmed)) {
    return null;
  }
  try {
    const parsed = new URL(`http://${trimmed}`);
    if (!parsed.hostname || parsed.username || parsed.password || parsed.search || parsed.hash) {
      return null;
    }
    if (parsed.pathname && parsed.pathname !== '/') return null;
    const portMatch = trimmed.startsWith('[')
      ? /^\][^:]*:(\d+)$/.exec(trimmed.slice(trimmed.indexOf(']')))
      : /:(\d+)$/.exec(trimmed);
    const explicitPort = portMatch ? portMatch[1] : null;
    if (explicitPort !== null) {
      const portNum = Number(explicitPort);
      if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) return null;
    }
    return {
      hostname: parsed.hostname.toLowerCase(),
      explicitPort
    };
  } catch {
    return null;
  }
}

function resolveExpectedProtocol(req) {
  if (isTrustedProxyRuntime()) {
    const xfp = getHeader(req, 'x-forwarded-proto');
    if (typeof xfp === 'string' && xfp.trim()) {
      const trimmed = xfp.trim().toLowerCase();
      if (trimmed !== 'http' && trimmed !== 'https') return { valid: false, protocol: null };
      return { valid: true, protocol: `${trimmed}:` };
    }
  }

  if (req && typeof req.url === 'string' && (req.url.startsWith('http://') || req.url.startsWith('https://'))) {
    try {
      const u = new URL(req.url);
      return { valid: true, protocol: u.protocol };
    } catch {
      return { valid: false, protocol: null };
    }
  }

  if (req && typeof req.protocol === 'string') {
    const p = req.protocol.trim().toLowerCase();
    if (p === 'http' || p === 'https') {
      return { valid: true, protocol: `${p}:` };
    }
  }

  if (req?.socket && typeof req.socket === 'object' && 'encrypted' in req.socket) {
    return { valid: true, protocol: req.socket.encrypted ? 'https:' : 'http:' };
  }

  // No protocol signal on synthetic request object:
  // In production, require https:; in non-production synthetic unit tests, mark unknown so host+port still enforce strictly.
  if (isProductionRuntime()) {
    return { valid: true, protocol: 'https:' };
  }
  return { valid: true, protocol: null };
}

function resolveExpectedOrigin(req) {
  const protoResult = resolveExpectedProtocol(req);
  if (!protoResult.valid) return null;

  const rawHostHeader = isTrustedProxyRuntime()
    ? (getHeader(req, 'x-forwarded-host') || getHeader(req, 'host'))
    : getHeader(req, 'host');

  if (rawHostHeader !== null && rawHostHeader !== undefined) {
    const hostInfo = parseStrictHostHeader(rawHostHeader);
    if (!hostInfo) return null;
    if (protoResult.protocol) {
      const effectivePort = hostInfo.explicitPort || (protoResult.protocol === 'https:' ? '443' : '80');
      return {
        protocol: protoResult.protocol,
        hostname: hostInfo.hostname,
        port: effectivePort
      };
    }
    return {
      protocol: null,
      hostname: hostInfo.hostname,
      port: hostInfo.explicitPort
    };
  }

  if (req && typeof req.url === 'string' && (req.url.startsWith('http://') || req.url.startsWith('https://'))) {
    try {
      const targetUrl = new URL(req.url);
      if (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:') return null;
      return {
        protocol: targetUrl.protocol,
        hostname: targetUrl.hostname.toLowerCase(),
        port: targetUrl.port || (targetUrl.protocol === 'https:' ? '443' : '80')
      };
    } catch {
      return null;
    }
  }

  // Fail closed when no trusted host or absolute URL can be established.
  return null;
}

/**
 * Validates same-origin request for CSRF protection.
 * @param {object} req
 * @returns {boolean}
 */
export function sameOrigin(req) {
  if (!req) return false;

  const rawOrigin = getHeader(req, 'origin');
  if (rawOrigin === null || rawOrigin === undefined || rawOrigin === '') {
    const rawFetchSite = getHeader(req, 'sec-fetch-site');
    if (typeof rawFetchSite !== 'string') return false;
    const fetchSite = rawFetchSite.trim().toLowerCase();
    // Accept only explicit browser-verified same-origin metadata when Origin is omitted.
    return fetchSite === 'same-origin';
  }

  // Reject array/non-string multi-value Origin headers safely.
  if (Array.isArray(rawOrigin) || typeof rawOrigin !== 'string') {
    return false;
  }

  const originInfo = parseStrictOriginHeader(rawOrigin);
  if (!originInfo) return false;

  const expected = resolveExpectedOrigin(req);
  if (!expected) return false;

  if (originInfo.hostname !== expected.hostname) return false;
  if (expected.protocol !== null) {
    return originInfo.protocol === expected.protocol && originInfo.port === expected.port;
  }
  // Synthetic test object without any protocol signal (non-production only):
  // still enforce explicit port equality when a port was given on Host.
  if (expected.port !== null) {
    return originInfo.port === expected.port;
  }
  const isDefaultPort =
    (originInfo.protocol === 'https:' && originInfo.port === '443') ||
    (originInfo.protocol === 'http:' && originInfo.port === '80');
  return isDefaultPort;
}
