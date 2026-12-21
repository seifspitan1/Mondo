import jwt from 'jsonwebtoken';
import cookie from 'cookie';
import crypto from 'node:crypto';
import net from 'node:net';

export const COOKIE_NAME = 'mondo_admin_token';
export const TOKEN_EXPIRY_SECONDS = 24 * 60 * 60; // 24 hours (86,400 s)
export const MAX_LOGIN_ATTEMPT_ENTRIES = 1000;
export const MAX_CONCURRENT_AUTH_VERIFICATIONS = 2; // ~64 MiB peak working memory for scrypt N=32768,r=8,p=3
export const MAX_CONCURRENT_LOGIN_PER_IP = 1; // Prevents overlapping same-IP requests from bypassing the 5-fail threshold
export const LOGIN_FAILURE_THRESHOLD = 5;
export const LOGIN_LOCKOUT_MS = 15 * 60 * 1000; // 15 minutes
export const MAX_USERNAME_LENGTH = 128;
export const MAX_PASSWORD_LENGTH = 256;
export const MIN_JWT_SECRET_BYTES_DEV = 16;
export const MIN_JWT_SECRET_BYTES_PROD = 32;
const JWT_ISSUER = 'mondo-creative-studio';
const JWT_ALGORITHM = 'HS256';
// OWASP Password Storage Cheat Sheet approved profile (~32 MiB RAM, 3x CPU mixing vs p=1).
export const RECOMMENDED_SCRYPT_PROFILE = Object.freeze({ N: 32768, r: 8, p: 3, keylen: 32 });
const DEFAULT_SCRYPT_PROFILE = RECOMMENDED_SCRYPT_PROFILE;
const SCRYPT_SALT_MIN_BYTES = 16;
const SCRYPT_SALT_MAX_BYTES = 64;
const SCRYPT_MAXMEM_BYTES = 64 * 1024 * 1024;

// Strict allowlist of permitted scrypt KDF parameter profiles (prevents attacker/config CPU/RAM DoS).
// Older profiles (p=1) remain accepted strictly for migration compatibility; new hashes use p=3.
const ALLOWED_SCRYPT_PROFILES = Object.freeze([
  Object.freeze({ N: 16384, r: 8, p: 1, keylen: 32 }),
  Object.freeze({ N: 32768, r: 8, p: 1, keylen: 32 }),
  Object.freeze({ N: 32768, r: 8, p: 3, keylen: 32 })
]);

// Pre-allocated random dummy salt/hash used when username does not match so invalid-username
// requests perform equivalent verification work instead of returning early before hashing.
const DUMMY_SCRYPT_SALT = crypto.randomBytes(16);
const DUMMY_SCRYPT_HASH = crypto.scryptSync('mondo-dummy-constant-verification', DUMMY_SCRYPT_SALT, 32, {
  N: DEFAULT_SCRYPT_PROFILE.N,
  r: DEFAULT_SCRYPT_PROFILE.r,
  p: DEFAULT_SCRYPT_PROFILE.p,
  maxmem: SCRYPT_MAXMEM_BYTES
});
const DUMMY_SHA256_BYTES = crypto.createHash('sha256').update('mondo-dummy-sha256-constant').digest();

// In-memory bounded login throttling map: ip -> { count, expiresAt }
const loginAttempts = new Map();
// In-flight expensive verification tracking (bounded strictly by MAX_CONCURRENT_AUTH_VERIFICATIONS).
let activeAuthVerifications = 0;
const inFlightLoginByIp = new Map();
let lastCapacityWarnAt = 0;

function getClock(nowMs) {
  return typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now();
}

function getHeader(req, name) {
  if (!req || !req.headers) return null;
  if (typeof req.headers.get === 'function') {
    return req.headers.get(name);
  }
  return req.headers[name.toLowerCase()] ?? null;
}

/**
 * Returns true when running in a production-equivalent runtime (Vercel or NODE_ENV=production).
 * Avoids bypassing production constraints if NODE_ENV is omitted on Vercel.
 * @returns {boolean}
 */
export function isProductionRuntime() {
  return (
    process.env.NODE_ENV === 'production' ||
    process.env.VERCEL === '1' ||
    process.env.VERCEL_ENV === 'production' ||
    process.env.VERCEL_ENV === 'preview'
  );
}

/**
 * Removes all expired entries from the in-memory login throttle map.
 * @param {number} [nowMs]
 */
export function pruneExpiredLoginAttempts(nowMs) {
  const now = getClock(nowMs);
  for (const [ip, record] of loginAttempts) {
    if (!record || now >= record.expiresAt) {
      loginAttempts.delete(ip);
    }
  }
}

/**
 * Returns current login throttle map size (for diagnostics and isolated tests).
 * @returns {number}
 */
export function _getLoginAttemptsSizeForTesting() {
  return loginAttempts.size;
}

/**
 * Clears all login throttle and concurrency tracking state (strictly for isolated tests).
 */
export function _resetAllLoginAttemptsForTesting() {
  loginAttempts.clear();
  activeAuthVerifications = 0;
  inFlightLoginByIp.clear();
  lastCapacityWarnAt = 0;
}

/**
 * Returns live in-flight authentication concurrency state (strictly for isolated tests).
 * @returns {{ activeGlobal: number, activeByIpSize: number }}
 */
export function _getAuthConcurrencyStateForTesting() {
  return {
    activeGlobal: activeAuthVerifications,
    activeByIpSize: inFlightLoginByIp.size
  };
}

/**
 * Attempts to acquire a bounded per-process and per-IP authentication verification slot
 * with zero pending queue. Excess requests fail fast so concurrent floods cannot exhaust
 * memory or bypass the local 5-failure threshold before earlier scrypt calls complete.
 *
 * Caller MUST invoke the returned `release()` function inside a `finally` block.
 * @param {string} ip
 * @returns {{ acquired: true, release: () => void } | { acquired: false, reason: 'ip_busy' | 'global_busy' }}
 */
export function acquireAuthVerificationSlot(ip) {
  const key = typeof ip === 'string' && ip.trim() ? ip.trim().slice(0, 64) : 'unknown';
  const currentForIp = inFlightLoginByIp.get(key) || 0;
  if (currentForIp >= MAX_CONCURRENT_LOGIN_PER_IP) {
    return { acquired: false, reason: 'ip_busy' };
  }
  if (activeAuthVerifications >= MAX_CONCURRENT_AUTH_VERIFICATIONS) {
    return { acquired: false, reason: 'global_busy' };
  }
  activeAuthVerifications += 1;
  inFlightLoginByIp.set(key, currentForIp + 1);
  let released = false;
  return {
    acquired: true,
    release() {
      if (released) return;
      released = true;
      activeAuthVerifications = Math.max(0, activeAuthVerifications - 1);
      const remaining = (inFlightLoginByIp.get(key) || 1) - 1;
      if (remaining <= 0) {
        inFlightLoginByIp.delete(key);
      } else {
        inFlightLoginByIp.set(key, remaining);
      }
    }
  };
}

/**
 * Returns remaining lockout duration in whole seconds (0 if not throttled).
 * Passively prunes expired entries.
 * @param {string} ip
 * @param {number} [nowMs]
 * @returns {number}
 */
export function getAuthLockoutRetryAfterSeconds(ip, nowMs) {
  const now = getClock(nowMs);
  pruneExpiredLoginAttempts(now);
  const record = loginAttempts.get(ip);
  if (!record || record.count < LOGIN_FAILURE_THRESHOLD) return 0;
  const remainingMs = record.expiresAt - now;
  if (remainingMs <= 0) {
    loginAttempts.delete(ip);
    return 0;
  }
  return Math.max(1, Math.ceil(remainingMs / 1000));
}

/**
 * Checks if authentication attempts from an IP address are throttled.
 * Passively prunes expired entries without requiring the same IP to return.
 * @param {string} ip
 * @param {number} [nowMs]
 * @returns {boolean}
 */
export function isAuthThrottled(ip, nowMs) {
  return getAuthLockoutRetryAfterSeconds(ip, nowMs) > 0;
}

/**
 * Records a failed credential attempt for an IP address.
 * Throttles after 5 failed attempts for 15 minutes.
 * Bounds memory strictly to MAX_LOGIN_ATTEMPT_ENTRIES (1,000), preferring to evict
 * only unlocked entries and never dropping an active lockout.
 * @param {string} ip
 * @param {number} [nowMs]
 */
export function recordFailedLogin(ip, nowMs) {
  if (typeof ip !== 'string' || !ip.trim()) return;
  const key = ip.trim().slice(0, 64);
  const now = getClock(nowMs);
  pruneExpiredLoginAttempts(now);

  const existing = loginAttempts.get(key);
  if (existing) {
    existing.count += 1;
    // Refresh insertion position only for active tracking consistency; keep window expiry fixed.
    if (existing.count === LOGIN_FAILURE_THRESHOLD) {
      existing.expiresAt = now + LOGIN_LOCKOUT_MS;
    }
    return;
  }

  if (loginAttempts.size >= MAX_LOGIN_ATTEMPT_ENTRIES) {
    // Evict oldest UNLOCKED entry only; never drop an active lockout to accept a new key.
    let evictedKey = null;
    for (const [candidateKey, record] of loginAttempts) {
      if (record.count < LOGIN_FAILURE_THRESHOLD) {
        evictedKey = candidateKey;
        break;
      }
    }
    if (evictedKey) {
      loginAttempts.delete(evictedKey);
    } else {
      if (now - lastCapacityWarnAt > 60_000) {
        lastCapacityWarnAt = now;
        console.warn('[auth.service] Login throttle map saturated with active lockouts; refusing unbounded growth.');
      }
      return;
    }
  }

  loginAttempts.set(key, { count: 1, expiresAt: now + LOGIN_LOCKOUT_MS });
}

/**
 * Resets failed login attempts for an IP address upon successful authentication.
 * @param {string} ip
 */
export function resetLoginAttempts(ip) {
  if (typeof ip !== 'string' || !ip.trim()) return;
  loginAttempts.delete(ip.trim().slice(0, 64));
}

function normalizeValidatedIp(raw) {
  if (typeof raw !== 'string') return null;
  let value = raw.trim();
  if (!value || value.length > 64) return null;
  // Strip bracketed IPv6 if present (e.g. "[::1]")
  if (value.startsWith('[') && value.endsWith(']')) {
    value = value.slice(1, -1);
  }
  // Normalize IPv4-mapped IPv6 addresses (e.g. "::ffff:127.0.0.1" -> "127.0.0.1")
  if (/^::ffff:\d+\.\d+\.\d+\.\d+$/i.test(value)) {
    value = value.slice('::ffff:'.length);
  }
  return net.isIP(value) ? value.toLowerCase() : null;
}

function extractIpFromHeaderList(headerValue, { fromRight = false } = {}) {
  if (typeof headerValue !== 'string') return null;
  const trimmed = headerValue.trim();
  if (!trimmed || trimmed.length > 512) return null;
  const parts = trimmed.split(',').map((s) => s.trim()).filter(Boolean);
  if (parts.length === 0) return null;
  const ordered = fromRight ? [...parts].reverse() : parts;
  for (const part of ordered) {
    const valid = normalizeValidatedIp(part);
    if (valid) return valid;
  }
  return null;
}

/**
 * Extracts client IP strictly from trusted proxy boundaries:
 * - On Vercel (`VERCEL === '1'`): prefers `x-vercel-forwarded-for`, then rightmost `x-forwarded-for`.
 *   (Deployed Vercel edge overwrite semantics remain to be confirmed in Phase 09.)
 * - When `TRUST_PROXY === '1'`: accepts rightmost valid IP from `x-forwarded-for`.
 * - Otherwise (local Express / direct Node): ignores `x-forwarded-for` and NEVER trusts
 *   `cf-connecting-ip` (MONDO does not proxy app routes through Cloudflare).
 * @param {object} req
 * @returns {string}
 */
export function getClientIp(req) {
  if (!req) return 'unknown';

  const isVercel = process.env.VERCEL === '1';
  const trustProxy = process.env.TRUST_PROXY === '1';

  if (isVercel) {
    const vercelIp = extractIpFromHeaderList(getHeader(req, 'x-vercel-forwarded-for'), { fromRight: false });
    if (vercelIp) return vercelIp;
    const xffIp = extractIpFromHeaderList(getHeader(req, 'x-forwarded-for'), { fromRight: true });
    if (xffIp) return xffIp;
  } else if (trustProxy) {
    const xffIp = extractIpFromHeaderList(getHeader(req, 'x-forwarded-for'), { fromRight: true });
    if (xffIp) return xffIp;
  }

  const socketIp = normalizeValidatedIp(req.socket?.remoteAddress);
  return socketIp || 'unknown';
}

/**
 * Reads JWT secret from environment, enforcing:
 * - >= 32 UTF-8 bytes in production/preview runtimes (VERCEL or NODE_ENV=production).
 * - >= 16 UTF-8 bytes in non-production/isolated test runtimes.
 * Note: byte length alone does not prove cryptographic entropy; use >= 256-bit random secrets.
 * @returns {string | null}
 */
export function getJwtSecret() {
  const raw = process.env.JWT_SECRET;
  if (typeof raw !== 'string') return null;
  const secret = raw.trim();
  if (!secret) return null;
  const minBytes = isProductionRuntime() ? MIN_JWT_SECRET_BYTES_PROD : MIN_JWT_SECRET_BYTES_DEV;
  if (Buffer.byteLength(secret, 'utf8') < minBytes) {
    return null;
  }
  return secret;
}

function findAllowedScryptProfile(N, r, p, keylen) {
  return (
    ALLOWED_SCRYPT_PROFILES.find(
      (profile) => profile.N === N && profile.r === r && profile.p === p && profile.keylen === keylen
    ) || null
  );
}

/**
 * Parses and validates a configured `ADMIN_PASSWORD_HASH` string.
 * Supported formats:
 * - Preferred: `scrypt$n=<N>,r=<r>,p=<p>$<saltHex>$<hashHex>` (allowlisted KDF profile, >=16B salt, 32B key)
 * - Legacy migration-only: 64-character lowercase or uppercase hexadecimal SHA-256 digest
 *
 * Returns `{ kind: 'invalid' }` for any malformed or unsupported value (never downgrades).
 * @param {string} rawHash
 * @returns {
 *   | { kind: 'scrypt', profile: { N: number, r: number, p: number, keylen: number }, salt: Buffer, hash: Buffer }
 *   | { kind: 'legacy-sha256', hashHex: string }
 *   | { kind: 'invalid' }
 * }
 */
export function parsePasswordHash(rawHash) {
  if (typeof rawHash !== 'string') return { kind: 'invalid' };
  const trimmed = rawHash.trim();
  if (!trimmed || trimmed.length > 512) return { kind: 'invalid' };

  if (trimmed.startsWith('scrypt$')) {
    const parts = trimmed.split('$');
    if (parts.length !== 4 || parts[0] !== 'scrypt') return { kind: 'invalid' };
    const paramMatch = /^n=(\d+),r=(\d+),p=(\d+)$/.exec(parts[1]);
    if (!paramMatch) return { kind: 'invalid' };

    const N = Number(paramMatch[1]);
    const r = Number(paramMatch[2]);
    const p = Number(paramMatch[3]);
    const saltHex = parts[2];
    const hashHex = parts[3];

    if (
      !/^[a-f0-9]+$/i.test(saltHex) ||
      saltHex.length % 2 !== 0 ||
      saltHex.length < SCRYPT_SALT_MIN_BYTES * 2 ||
      saltHex.length > SCRYPT_SALT_MAX_BYTES * 2
    ) {
      return { kind: 'invalid' };
    }
    if (!/^[a-f0-9]+$/i.test(hashHex) || hashHex.length !== 64) {
      return { kind: 'invalid' };
    }
    const keylen = hashHex.length / 2;
    const profile = findAllowedScryptProfile(N, r, p, keylen);
    if (!profile) {
      return { kind: 'invalid' };
    }
    return {
      kind: 'scrypt',
      profile,
      salt: Buffer.from(saltHex.toLowerCase(), 'hex'),
      hash: Buffer.from(hashHex.toLowerCase(), 'hex')
    };
  }

  // Legacy unsalted SHA-256 (migration compatibility only; accepts lower or uppercase hex).
  if (/^[a-f0-9]{64}$/i.test(trimmed)) {
    return { kind: 'legacy-sha256', hashHex: trimmed.toLowerCase() };
  }

  return { kind: 'invalid' };
}

/**
 * Generates a salted versioned scrypt password hash using Node.js built-in crypto.
 * @param {string} password
 * @param {object} [options]
 * @param {Buffer} [options.salt]
 * @returns {Promise<string>}
 */
export async function hashPasswordScrypt(password, { salt = null } = {}) {
  if (typeof password !== 'string' || password.length === 0 || password.length > MAX_PASSWORD_LENGTH) {
    throw new Error('Password must be a non-empty string within the allowed length.');
  }
  const actualSalt = salt ? Buffer.from(salt) : crypto.randomBytes(SCRYPT_SALT_MIN_BYTES);
  if (actualSalt.length < SCRYPT_SALT_MIN_BYTES || actualSalt.length > SCRYPT_SALT_MAX_BYTES) {
    throw new Error('Salt length must be between 16 and 64 bytes.');
  }
  const derived = await scryptAsync(password, actualSalt, DEFAULT_SCRYPT_PROFILE);
  return `scrypt$n=${DEFAULT_SCRYPT_PROFILE.N},r=${DEFAULT_SCRYPT_PROFILE.r},p=${DEFAULT_SCRYPT_PROFILE.p}$${actualSalt.toString('hex')}$${derived.toString('hex')}`;
}

function scryptAsync(password, salt, profile) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(
      password,
      salt,
      profile.keylen,
      { N: profile.N, r: profile.r, p: profile.p, maxmem: SCRYPT_MAXMEM_BYTES },
      (err, derivedKey) => {
        if (err) reject(err);
        else resolve(derivedKey);
      }
    );
  });
}

/**
 * Resolves configured credential mode with deterministic precedence:
 * 1. If `ADMIN_PASSWORD_HASH` is set (non-empty after trim), it is used EXCLUSIVELY.
 *    If malformed/unsupported, returns `{ ok: false, reason: 'invalid_hash' }` — never
 *    silently falls back to `ADMIN_PASSWORD`.
 * 2. Otherwise, if `ADMIN_PASSWORD` is set (non-empty after trim), uses plaintext env secret.
 * 3. Otherwise, returns `{ ok: false, reason: 'missing' }`.
 * No default password exists.
 */
function resolveConfiguredCredential() {
  const secret = getJwtSecret();
  if (!secret) {
    return { ok: false, reason: 'missing_jwt_secret' };
  }

  const rawHash = typeof process.env.ADMIN_PASSWORD_HASH === 'string'
    ? process.env.ADMIN_PASSWORD_HASH.trim()
    : '';
  if (rawHash.length > 0) {
    const parsed = parsePasswordHash(rawHash);
    if (parsed.kind === 'invalid') {
      return { ok: false, reason: 'invalid_hash' };
    }
    return { ok: true, mode: parsed.kind, parsedHash: parsed };
  }

  const rawPass = typeof process.env.ADMIN_PASSWORD === 'string'
    ? process.env.ADMIN_PASSWORD.trim()
    : '';
  if (rawPass.length > 0) {
    return { ok: true, mode: 'plaintext', expectedPass: rawPass };
  }

  return { ok: false, reason: 'missing' };
}

/**
 * Checks if admin credentials and a compliant JWT secret are validly configured.
 * There is NO default password.
 * @returns {boolean}
 */
export function areAdminCredentialsConfigured() {
  return resolveConfiguredCredential().ok;
}

function normalizeCredentialInputs(username, password) {
  if (typeof username !== 'string' || typeof password !== 'string') {
    return { ok: false };
  }
  const trimmedUser = username.trim().toLowerCase();
  if (!trimmedUser || trimmedUser.length > MAX_USERNAME_LENGTH) {
    return { ok: false };
  }
  if (password.length === 0 || password.length > MAX_PASSWORD_LENGTH) {
    return { ok: false };
  }
  return { ok: true, providedUser: trimmedUser, providedPass: password };
}

function safeEqualStrings(a, b) {
  const b1 = Buffer.from(a, 'utf8');
  const b2 = Buffer.from(b, 'utf8');
  const h1 = crypto.createHash('sha256').update(b1).digest();
  const h2 = crypto.createHash('sha256').update(b2).digest();
  return crypto.timingSafeEqual(h1, h2) && b1.length === b2.length;
}

function configErrorResult() {
  return {
    ok: false,
    error: 'Admin credentials are not configured on the server.',
    configError: true
  };
}

function invalidCredsResult() {
  return { ok: false, error: 'Invalid username or password.' };
}

/**
 * Synchronous credential verifier preserved for backward compatibility with sync callers.
 * For production HTTP login requests, prefer `verifyAdminCredentialsAsync()` so `crypto.scrypt`
 * does not block the Node.js event loop.
 * @param {string} username
 * @param {string} password
 * @returns {{ ok: boolean, username?: string, error?: string, configError?: boolean }}
 */
export function verifyAdminCredentials(username, password) {
  const config = resolveConfiguredCredential();
  if (!config.ok) {
    return configErrorResult();
  }

  const input = normalizeCredentialInputs(username, password);
  if (!input.ok) {
    return invalidCredsResult();
  }

  const expectedUser = (process.env.ADMIN_USERNAME || 'admin').trim().toLowerCase();
  const userMatches = safeEqualStrings(input.providedUser, expectedUser);

  let passwordMatches = false;
  if (config.mode === 'scrypt') {
    const { profile, salt, hash } = config.parsedHash;
    const dummyRef =
      profile.N === DEFAULT_SCRYPT_PROFILE.N &&
      profile.r === DEFAULT_SCRYPT_PROFILE.r &&
      profile.p === DEFAULT_SCRYPT_PROFILE.p
        ? DUMMY_SCRYPT_HASH
        : Buffer.alloc(profile.keylen, 0);
    const derived = crypto.scryptSync(
      input.providedPass,
      userMatches ? salt : DUMMY_SCRYPT_SALT,
      profile.keylen,
      { N: profile.N, r: profile.r, p: profile.p, maxmem: SCRYPT_MAXMEM_BYTES }
    );
    passwordMatches = crypto.timingSafeEqual(derived, userMatches ? hash : dummyRef);
  } else if (config.mode === 'legacy-sha256') {
    const providedDigest = crypto.createHash('sha256').update(input.providedPass).digest();
    const expectedDigest = Buffer.from(config.parsedHash.hashHex, 'hex');
    passwordMatches = crypto.timingSafeEqual(
      providedDigest,
      userMatches ? expectedDigest : DUMMY_SHA256_BYTES
    );
  } else {
    const b1 = crypto.createHash('sha256').update(input.providedPass).digest();
    const b2 = crypto.createHash('sha256').update(config.expectedPass).digest();
    passwordMatches = crypto.timingSafeEqual(b1, userMatches ? b2 : DUMMY_SHA256_BYTES);
  }

  if (!userMatches || !passwordMatches) {
    return invalidCredsResult();
  }
  return { ok: true, username: expectedUser };
}

/**
 * Asynchronous credential verifier using non-blocking `crypto.scrypt` when scrypt hashes are used.
 * Always performs dummy verification work on username mismatch to reduce timing variance.
 * Never logs passwords, hashes, or derived keys.
 * @param {string} username
 * @param {string} password
 * @returns {Promise<{ ok: boolean, username?: string, error?: string, configError?: boolean }>}
 */
export async function verifyAdminCredentialsAsync(username, password) {
  const config = resolveConfiguredCredential();
  if (!config.ok) {
    return configErrorResult();
  }

  const input = normalizeCredentialInputs(username, password);
  if (!input.ok) {
    return invalidCredsResult();
  }

  const expectedUser = (process.env.ADMIN_USERNAME || 'admin').trim().toLowerCase();
  const userMatches = safeEqualStrings(input.providedUser, expectedUser);

  let passwordMatches = false;
  if (config.mode === 'scrypt') {
    const { profile, salt, hash } = config.parsedHash;
    const dummyRef =
      profile.N === DEFAULT_SCRYPT_PROFILE.N &&
      profile.r === DEFAULT_SCRYPT_PROFILE.r &&
      profile.p === DEFAULT_SCRYPT_PROFILE.p
        ? DUMMY_SCRYPT_HASH
        : Buffer.alloc(profile.keylen, 0);
    const derived = await scryptAsync(
      input.providedPass,
      userMatches ? salt : DUMMY_SCRYPT_SALT,
      profile
    );
    passwordMatches = crypto.timingSafeEqual(derived, userMatches ? hash : dummyRef);
  } else if (config.mode === 'legacy-sha256') {
    const providedDigest = crypto.createHash('sha256').update(input.providedPass).digest();
    const expectedDigest = Buffer.from(config.parsedHash.hashHex, 'hex');
    passwordMatches = crypto.timingSafeEqual(
      providedDigest,
      userMatches ? expectedDigest : DUMMY_SHA256_BYTES
    );
  } else {
    const b1 = crypto.createHash('sha256').update(input.providedPass).digest();
    const b2 = crypto.createHash('sha256').update(config.expectedPass).digest();
    passwordMatches = crypto.timingSafeEqual(b1, userMatches ? b2 : DUMMY_SHA256_BYTES);
  }

  if (!userMatches || !passwordMatches) {
    return invalidCredsResult();
  }
  return { ok: true, username: expectedUser };
}

/**
 * Issues a signed HS256 admin JWT token with a 24-hour lifetime (86,400 s).
 * @param {string} username
 * @returns {string}
 */
export function signAdminToken(username) {
  const secret = getJwtSecret();
  if (!secret) throw new Error('JWT_SECRET is not configured.');
  if (typeof username !== 'string' || !username.trim() || username.trim().length > MAX_USERNAME_LENGTH) {
    throw new Error('Valid username is required to issue an admin token.');
  }
  return jwt.sign(
    {
      sub: username.trim(),
      role: 'admin',
      iss: JWT_ISSUER
    },
    secret,
    { algorithm: JWT_ALGORITHM, expiresIn: TOKEN_EXPIRY_SECONDS }
  );
}

/**
 * Validates and decodes an admin JWT token with strict HS256 algorithm and claim enforcement.
 * Returns null if invalid, expired, missing required claims, or wrong role/subject/issuer.
 * Migration note: pre-existing valid 7-day tokens issued before P07-FIX-A remain accepted
 * until their original `exp` unless `JWT_SECRET` is rotated by the owner.
 * @param {string} token
 * @returns {object | null}
 */
export function verifyAdminToken(token) {
  const secret = getJwtSecret();
  if (!secret || typeof token !== 'string' || !token) return null;
  try {
    const decoded = jwt.verify(token, secret, {
      algorithms: [JWT_ALGORITHM],
      issuer: JWT_ISSUER
    });
    if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) return null;
    if (decoded.iss !== JWT_ISSUER) return null;
    if (decoded.role !== 'admin') return null;
    if (typeof decoded.sub !== 'string' || decoded.sub.trim().length === 0 || decoded.sub.trim().length > MAX_USERNAME_LENGTH) {
      return null;
    }
    if (typeof decoded.exp !== 'number' || !Number.isFinite(decoded.exp)) return null;
    if (typeof decoded.iat !== 'number' || !Number.isFinite(decoded.iat)) return null;
    return decoded;
  } catch {
    return null;
  }
}

/**
 * Extracts raw cookie header from request.
 * @param {object} req
 * @returns {string}
 */
export function getCookieHeader(req) {
  if (!req) return '';
  if (typeof req.headers?.get === 'function') {
    return req.headers.get('cookie') || '';
  }
  return req.headers?.cookie || '';
}

/**
 * Extracts and verifies the authenticated admin user from the request cookie.
 * @param {object} req
 * @returns {object | null}
 */
export function getAdminUserFromRequest(req) {
  const rawCookie = getCookieHeader(req);
  if (!rawCookie) return null;
  const parsed = cookie.parse(rawCookie);
  const token = parsed[COOKIE_NAME];
  if (!token) return null;
  return verifyAdminToken(token);
}

/**
 * Authorization guard: returns true if request carries a valid admin session token.
 * @param {object} req
 * @returns {boolean}
 */
export function isAdmin(req) {
  return Boolean(getAdminUserFromRequest(req));
}

/**
 * Sets HttpOnly, SameSite=Lax admin authentication cookie on the response (24-hour Max-Age).
 * @param {object} res
 * @param {string} token
 */
export function setAuthCookie(res, token) {
  const isProd = isProductionRuntime();
  const cookieString = cookie.serialize(COOKIE_NAME, token, {
    httpOnly: true,
    secure: isProd,
    sameSite: 'lax',
    path: '/',
    maxAge: TOKEN_EXPIRY_SECONDS
  });

  if (typeof res.setHeader === 'function') {
    res.setHeader('Set-Cookie', cookieString);
  } else if (res.headers && typeof res.headers.set === 'function') {
    res.headers.set('Set-Cookie', cookieString);
  }
}

/**
 * Clears the admin authentication cookie using the exact same scope attributes as `setAuthCookie`.
 * Note: clearing the browser cookie does not revoke a previously copied JWT before its `exp`;
 * rotate `JWT_SECRET` for immediate server-side session invalidation.
 * @param {object} res
 */
export function clearAuthCookie(res) {
  const isProd = isProductionRuntime();
  const cookieString = cookie.serialize(COOKIE_NAME, '', {
    httpOnly: true,
    secure: isProd,
    sameSite: 'lax',
    path: '/',
    expires: new Date(0),
    maxAge: 0
  });

  if (typeof res.setHeader === 'function') {
    res.setHeader('Set-Cookie', cookieString);
  } else if (res.headers && typeof res.headers.set === 'function') {
    res.headers.set('Set-Cookie', cookieString);
  }
}
