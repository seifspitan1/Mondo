import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  COOKIE_NAME,
  TOKEN_EXPIRY_SECONDS,
  MAX_LOGIN_ATTEMPT_ENTRIES,
  MAX_CONCURRENT_AUTH_VERIFICATIONS,
  MAX_CONCURRENT_LOGIN_PER_IP,
  RECOMMENDED_SCRYPT_PROFILE,
  LOGIN_FAILURE_THRESHOLD,
  LOGIN_LOCKOUT_MS,
  MAX_USERNAME_LENGTH,
  MAX_PASSWORD_LENGTH,
  isProductionRuntime,
  getJwtSecret,
  parsePasswordHash,
  hashPasswordScrypt,
  areAdminCredentialsConfigured,
  verifyAdminCredentials,
  verifyAdminCredentialsAsync,
  acquireAuthVerificationSlot,
  signAdminToken,
  verifyAdminToken,
  setAuthCookie,
  clearAuthCookie,
  getClientIp,
  getAuthLockoutRetryAfterSeconds,
  isAuthThrottled,
  recordFailedLogin,
  resetLoginAttempts,
  pruneExpiredLoginAttempts,
  _getLoginAttemptsSizeForTesting,
  _getAuthConcurrencyStateForTesting,
  _resetAllLoginAttemptsForTesting
} from '../src/services/auth.service.js';
import { sameOrigin } from '../src/utils/csrf.js';
import loginHandler from '../api/v1/login.js';
import logoutHandler from '../api/v1/logout.js';
import saveHandler from '../api/v1/save.js';
import deleteHandler from '../api/v1/delete.js';
import uploadHandler from '../api/v1/upload.js';
import uploadUrlHandler from '../api/v1/upload-url.js';
import uploadConfirmHandler from '../api/v1/upload-confirm.js';
import eventsHandler from '../api/v1/events.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const DEV_JWT = 'dev-synthetic-jwt-123456'; // 24 UTF-8 bytes (>=16 dev, <32 prod)
const PROD_JWT = 'prod-synthetic-jwt-secret-0123456789abcdef'; // 42 UTF-8 bytes
const ALT_PROD_JWT = 'rotated-synthetic-jwt-secret-fedcba9876543210';
const SYNTH_PASS = 'Synth-Only-Strong!Pass-2026';

const ENV_KEYS = [
  'NODE_ENV',
  'VERCEL',
  'VERCEL_ENV',
  'TRUST_PROXY',
  'JWT_SECRET',
  'ADMIN_USERNAME',
  'ADMIN_PASSWORD',
  'ADMIN_PASSWORD_HASH',
  'SUPABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY'
];

let savedEnv = {};

function makeRes() {
  const headers = {};
  const state = { statusCode: 200, body: undefined, ended: false, headers };
  return {
    state,
    setHeader(k, v) {
      headers[String(k).toLowerCase()] = v;
    },
    getHeader(k) {
      return headers[String(k).toLowerCase()];
    },
    status(c) {
      state.statusCode = c;
      return this;
    },
    json(payload) {
      state.body = payload;
      state.ended = true;
      return this;
    },
    send(payload) {
      state.body = payload;
      state.ended = true;
      return this;
    },
    end() {
      state.ended = true;
      return this;
    }
  };
}

function makeReq({
  method = 'POST',
  headers = {},
  body = undefined,
  url = '/api/v1/test',
  remoteAddress = '127.0.0.1',
  encrypted = false,
  protocol = undefined
} = {}) {
  const lower = {};
  for (const [k, v] of Object.entries(headers)) {
    lower[k.toLowerCase()] = v;
  }
  const req = {
    method,
    headers: lower,
    body,
    url,
    socket: { remoteAddress, encrypted }
  };
  if (protocol !== undefined) req.protocol = protocol;
  return req;
}

beforeEach(() => {
  savedEnv = {};
  for (const k of ENV_KEYS) {
    savedEnv[k] = Object.prototype.hasOwnProperty.call(process.env, k) ? process.env[k] : undefined;
  }
  process.env.NODE_ENV = 'test';
  delete process.env.VERCEL;
  delete process.env.VERCEL_ENV;
  delete process.env.TRUST_PROXY;
  delete process.env.ADMIN_USERNAME;
  delete process.env.ADMIN_PASSWORD;
  delete process.env.ADMIN_PASSWORD_HASH;
  delete process.env.JWT_SECRET;
  process.env.SUPABASE_URL = '';
  process.env.SUPABASE_SERVICE_ROLE_KEY = '';
  _resetAllLoginAttemptsForTesting();
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  _resetAllLoginAttemptsForTesting();
});

describe('P07-FIX-A — Password Hashing & Authentication Hygiene (AUTH-01..17)', () => {
  it('AUTH-01..06: plaintext env password, salted scrypt, distinct salts, malformed/unsupported KDF rejection', async () => {
    process.env.JWT_SECRET = PROD_JWT;
    process.env.ADMIN_USERNAME = 'owner-test';
    process.env.ADMIN_PASSWORD = SYNTH_PASS;

    // AUTH-01: valid plaintext env password (sync & async)
    assert.equal(verifyAdminCredentials('owner-test', SYNTH_PASS).ok, true);
    assert.equal((await verifyAdminCredentialsAsync('OWNER-TEST', SYNTH_PASS)).ok, true);
    assert.equal((await verifyAdminCredentialsAsync('owner-test', 'wrong-pass')).ok, false);

    // AUTH-02 & AUTH-04: salted scrypt hashes use upgraded OWASP p=3 profile & differ across distinct salts
    const hashA = await hashPasswordScrypt(SYNTH_PASS);
    const hashB = await hashPasswordScrypt(SYNTH_PASS);
    assert.match(hashA, /^scrypt\$n=32768,r=8,p=3\$[a-f0-9]{32}\$[a-f0-9]{64}$/);
    assert.notEqual(hashA, hashB);

    delete process.env.ADMIN_PASSWORD;
    process.env.ADMIN_PASSWORD_HASH = hashA;
    const scryptOk = await verifyAdminCredentialsAsync('owner-test', SYNTH_PASS);
    assert.equal(scryptOk.ok, true);
    assert.equal(scryptOk.username, 'owner-test');
    assert.equal(verifyAdminCredentials('owner-test', SYNTH_PASS).ok, true);

    // AUTH-03: incorrect scrypt password rejected
    const scryptBad = await verifyAdminCredentialsAsync('owner-test', 'Wrong-Pass!123');
    assert.equal(scryptBad.ok, false);
    assert.equal(scryptBad.configError, undefined);

    // AUTH-05: malformed scrypt hash rejected safely (configError -> fail closed)
    for (const bad of [
      'scrypt$bad',
      'scrypt$n=32768,r=8,p=1$short$abcd',
      `scrypt$n=32768,r=8,p=1$${'a'.repeat(32)}$nothex`,
      `scrypt$n=32768,r=8,p=1$${'a'.repeat(31)}$${'b'.repeat(64)}`,
      `scrypt$n=32768,r=8,p=1$${'a'.repeat(130)}$${'b'.repeat(64)}`
    ]) {
      assert.equal(parsePasswordHash(bad).kind, 'invalid', `expected invalid for ${bad}`);
      process.env.ADMIN_PASSWORD_HASH = bad;
      assert.equal(areAdminCredentialsConfigured(), false);
      const r = await verifyAdminCredentialsAsync('owner-test', SYNTH_PASS);
      assert.equal(r.ok, false);
      assert.equal(r.configError, true);
    }

    // AUTH-06: unsupported KDF parameters (weak N or excessive CPU/RAM DoS N) rejected
    for (const badParam of [
      `scrypt$n=1024,r=8,p=1$${'a'.repeat(32)}$${'b'.repeat(64)}`,
      `scrypt$n=1048576,r=8,p=1$${'a'.repeat(32)}$${'b'.repeat(64)}`,
      `scrypt$n=32768,r=32,p=1$${'a'.repeat(32)}$${'b'.repeat(64)}`,
      `scrypt$n=32768,r=8,p=9$${'a'.repeat(32)}$${'b'.repeat(64)}`
    ]) {
      assert.equal(parsePasswordHash(badParam).kind, 'invalid');
    }

    // Owner helper script works cleanly via stdin without CLI args
    const helperRes = spawnSync(
      process.execPath,
      [path.join(ROOT_DIR, 'scripts', 'hash-admin-password.mjs')],
      { input: `${SYNTH_PASS}\n`, encoding: 'utf8' }
    );
    assert.equal(helperRes.status, 0);
    assert.match(helperRes.stdout.trim(), /^scrypt\$n=32768,r=8,p=3\$[a-f0-9]{32}\$[a-f0-9]{64}$/);
    assert.equal(helperRes.stdout.includes(SYNTH_PASS), false);

    // Rejects password passed as CLI argument
    const argRes = spawnSync(
      process.execPath,
      [path.join(ROOT_DIR, 'scripts', 'hash-admin-password.mjs'), SYNTH_PASS],
      { encoding: 'utf8' }
    );
    assert.equal(argRes.status, 1);
  });

  it('AUTH-07..12: legacy SHA-256 lower/upper hex, invalid legacy hash, missing creds, precedence, no silent fallback', async () => {
    process.env.JWT_SECRET = PROD_JWT;
    process.env.ADMIN_USERNAME = 'admin';
    const shaLower = crypto.createHash('sha256').update(SYNTH_PASS).digest('hex');
    const shaUpper = shaLower.toUpperCase();

    // AUTH-07: lowercase legacy SHA-256
    process.env.ADMIN_PASSWORD_HASH = shaLower;
    assert.equal((await verifyAdminCredentialsAsync('admin', SYNTH_PASS)).ok, true);

    // AUTH-08: uppercase legacy SHA-256
    process.env.ADMIN_PASSWORD_HASH = shaUpper;
    assert.equal((await verifyAdminCredentialsAsync('admin', SYNTH_PASS)).ok, true);

    // AUTH-09: invalid legacy hash format
    process.env.ADMIN_PASSWORD_HASH = 'deadbeef';
    assert.equal(parsePasswordHash('deadbeef').kind, 'invalid');
    assert.equal(areAdminCredentialsConfigured(), false);

    // AUTH-10: missing credentials fail closed
    delete process.env.ADMIN_PASSWORD_HASH;
    delete process.env.ADMIN_PASSWORD;
    assert.equal(areAdminCredentialsConfigured(), false);
    const missing = await verifyAdminCredentialsAsync('admin', SYNTH_PASS);
    assert.equal(missing.ok, false);
    assert.equal(missing.configError, true);

    // AUTH-11: ADMIN_PASSWORD_HASH takes deterministic precedence over ADMIN_PASSWORD
    process.env.ADMIN_PASSWORD = 'plaintext-fallback-pass';
    process.env.ADMIN_PASSWORD_HASH = await hashPasswordScrypt(SYNTH_PASS);
    assert.equal((await verifyAdminCredentialsAsync('admin', SYNTH_PASS)).ok, true);
    assert.equal((await verifyAdminCredentialsAsync('admin', 'plaintext-fallback-pass')).ok, false);

    // AUTH-12: malformed ADMIN_PASSWORD_HASH MUST NOT fall back to ADMIN_PASSWORD
    process.env.ADMIN_PASSWORD_HASH = 'scrypt$broken-hash';
    const noFallback = await verifyAdminCredentialsAsync('admin', 'plaintext-fallback-pass');
    assert.equal(noFallback.ok, false);
    assert.equal(noFallback.configError, true);
  });

  it('AUTH-13..17: consistent errors, invalid types, length bounds, timing-safe path, zero secret logging', async () => {
    process.env.JWT_SECRET = PROD_JWT;
    process.env.ADMIN_USERNAME = 'admin';
    process.env.ADMIN_PASSWORD_HASH = await hashPasswordScrypt(SYNTH_PASS);

    const origError = console.error;
    const origWarn = console.warn;
    const logged = [];
    console.error = (...a) => logged.push(a.join(' '));
    console.warn = (...a) => logged.push(a.join(' '));
    try {
      // AUTH-13: consistent error message & status on bad username vs bad password
      const badUser = await verifyAdminCredentialsAsync('nonexistent-user', SYNTH_PASS);
      const badPass = await verifyAdminCredentialsAsync('admin', 'incorrect-pass');
      assert.equal(badUser.error, badPass.error);
      assert.equal(badUser.configError, undefined);
      assert.equal(badPass.configError, undefined);

      // AUTH-14: invalid credential types rejected safely
      assert.equal((await verifyAdminCredentialsAsync(null, SYNTH_PASS)).ok, false);
      assert.equal((await verifyAdminCredentialsAsync(['admin'], SYNTH_PASS)).ok, false);
      assert.equal((await verifyAdminCredentialsAsync('admin', { toString: () => SYNTH_PASS })).ok, false);
      assert.equal((await verifyAdminCredentialsAsync('admin', '')).ok, false);

      // AUTH-15: excessive lengths rejected without truncation
      assert.equal((await verifyAdminCredentialsAsync('a'.repeat(MAX_USERNAME_LENGTH + 1), SYNTH_PASS)).ok, false);
      assert.equal((await verifyAdminCredentialsAsync('admin', 'x'.repeat(MAX_PASSWORD_LENGTH + 1))).ok, false);
      assert.equal((await verifyAdminCredentialsAsync('admin', `${SYNTH_PASS}EXTRA`)).ok, false);

      // AUTH-16: invalid username still runs dummy scrypt path (measurable work > 5 ms on scrypt N=32768)
      const t0 = performance.now();
      await verifyAdminCredentialsAsync('wrong-username', 'anything');
      const dtWrongUser = performance.now() - t0;
      const t1 = performance.now();
      await verifyAdminCredentialsAsync('admin', 'wrong-password');
      const dtWrongPass = performance.now() - t1;
      assert.ok(dtWrongUser > 5 && dtWrongPass > 5, `expected both scrypt paths to run (got ${dtWrongUser.toFixed(1)}ms, ${dtWrongPass.toFixed(1)}ms)`);

      // AUTH-17: no credentials/hashes appear in errors or logs
      const allText = `${logged.join('\n')} ${badUser.error} ${badPass.error}`;
      assert.equal(allText.includes(SYNTH_PASS), false);
      assert.equal(allText.includes(process.env.ADMIN_PASSWORD_HASH), false);
    } finally {
      console.error = origError;
      console.warn = origWarn;
    }
  });
});

describe('P07-FIX-A — JWT & Session Security (JWT-01..21)', () => {
  it('JWT-01..10: strict HS256 algorithm and claim enforcement', () => {
    process.env.JWT_SECRET = PROD_JWT;
    const tok = signAdminToken('admin');
    const valid = verifyAdminToken(tok);
    assert.ok(valid);
    assert.equal(valid.sub, 'admin');
    assert.equal(valid.role, 'admin');
    assert.equal(valid.iss, 'mondo-creative-studio');

    // JWT-02: unexpected signing algorithm (HS512 / HS384) rejected
    const hs512Tok = jwt.sign(
      { sub: 'admin', role: 'admin', iss: 'mondo-creative-studio' },
      PROD_JWT,
      { algorithm: 'HS512', expiresIn: 3600 }
    );
    assert.equal(verifyAdminToken(hs512Tok), null);

    // JWT-03: unsigned alg:none token rejected
    const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const unsigned = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({
      sub: 'admin',
      role: 'admin',
      iss: 'mondo-creative-studio',
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 3600
    })}.`;
    assert.equal(verifyAdminToken(unsigned), null);

    // JWT-04: tampered signature rejected
    const tampered = tok.slice(0, -2) + (tok.endsWith('AA') ? 'BB' : 'AA');
    assert.equal(verifyAdminToken(tampered), null);

    // JWT-05: wrong issuer rejected
    const wrongIss = jwt.sign(
      { sub: 'admin', role: 'admin', iss: 'other-issuer' },
      PROD_JWT,
      { algorithm: 'HS256', expiresIn: 3600 }
    );
    assert.equal(verifyAdminToken(wrongIss), null);

    // JWT-06: expired token rejected
    const expired = jwt.sign(
      { sub: 'admin', role: 'admin', iss: 'mondo-creative-studio', iat: 1000, exp: 1001 },
      PROD_JWT,
      { algorithm: 'HS256' }
    );
    assert.equal(verifyAdminToken(expired), null);

    // JWT-07: missing role rejected
    const noRole = jwt.sign(
      { sub: 'admin', iss: 'mondo-creative-studio' },
      PROD_JWT,
      { algorithm: 'HS256', expiresIn: 3600 }
    );
    assert.equal(verifyAdminToken(noRole), null);

    // JWT-08: incorrect role rejected
    const badRole = jwt.sign(
      { sub: 'admin', role: 'editor', iss: 'mondo-creative-studio' },
      PROD_JWT,
      { algorithm: 'HS256', expiresIn: 3600 }
    );
    assert.equal(verifyAdminToken(badRole), null);

    // JWT-09: missing or invalid subject rejected
    for (const sub of ['', '   ', 12345, null, 'a'.repeat(MAX_USERNAME_LENGTH + 1)]) {
      const badSub = jwt.sign(
        { sub, role: 'admin', iss: 'mondo-creative-studio' },
        PROD_JWT,
        { algorithm: 'HS256', expiresIn: 3600 }
      );
      assert.equal(verifyAdminToken(badSub), null);
    }

    // JWT-10: missing expiration rejected
    const noExp = jwt.sign(
      { sub: 'admin', role: 'admin', iss: 'mondo-creative-studio' },
      PROD_JWT,
      { algorithm: 'HS256' }
    );
    assert.equal(verifyAdminToken(noExp), null);
  });

  it('JWT-11..13: production 32-byte secret boundary (including VERCEL=1 without NODE_ENV) & dev compatibility', () => {
    // Dev allows 16..31 byte secret
    process.env.NODE_ENV = 'test';
    process.env.JWT_SECRET = DEV_JWT;
    assert.equal(isProductionRuntime(), false);
    assert.ok(getJwtSecret());

    // Production rejects <32-byte secret when NODE_ENV=production
    process.env.NODE_ENV = 'production';
    assert.equal(isProductionRuntime(), true);
    assert.equal(getJwtSecret(), null);

    // Production cannot be bypassed when NODE_ENV is omitted on Vercel
    delete process.env.NODE_ENV;
    process.env.VERCEL = '1';
    assert.equal(isProductionRuntime(), true);
    assert.equal(getJwtSecret(), null);

    // Multi-byte UTF-8 counts by bytes, valid 32+ byte secret accepted
    process.env.JWT_SECRET = PROD_JWT;
    assert.equal(getJwtSecret(), PROD_JWT);
    delete process.env.VERCEL;
    process.env.NODE_ENV = 'test';
  });

  it('JWT-14..21: 24h lifetime, matching cookie Max-Age, Secure/HttpOnly/SameSite, logout, legacy 7d token & rotation', () => {
    process.env.JWT_SECRET = PROD_JWT;
    assert.equal(TOKEN_EXPIRY_SECONDS, 86400);

    const tok = signAdminToken('admin');
    const decoded = verifyAdminToken(tok);
    assert.equal(decoded.exp - decoded.iat, 86400);

    // Non-prod cookie
    process.env.NODE_ENV = 'test';
    const rDev = makeRes();
    setAuthCookie(rDev, tok);
    const devCookie = rDev.state.headers['set-cookie'];
    assert.match(devCookie, /Max-Age=86400/i);
    assert.match(devCookie, /HttpOnly/i);
    assert.match(devCookie, /SameSite=Lax/i);
    assert.match(devCookie, /Path=\//i);
    assert.doesNotMatch(devCookie, /;\s*Secure\b/i);

    // Prod cookie
    process.env.NODE_ENV = 'production';
    const rProd = makeRes();
    setAuthCookie(rProd, tok);
    const prodCookie = rProd.state.headers['set-cookie'];
    assert.match(prodCookie, /Max-Age=86400/i);
    assert.match(prodCookie, /;\s*Secure\b/i);
    assert.match(prodCookie, /HttpOnly/i);
    assert.match(prodCookie, /SameSite=Lax/i);

    // Logout clears exact same scope
    const rOut = makeRes();
    clearAuthCookie(rOut);
    const clearCookie = rOut.state.headers['set-cookie'];
    assert.match(clearCookie, new RegExp(`^${COOKIE_NAME}=;`));
    assert.match(clearCookie, /Max-Age=0/i);
    assert.match(clearCookie, /Path=\//i);
    assert.match(clearCookie, /HttpOnly/i);
    assert.match(clearCookie, /SameSite=Lax/i);
    assert.match(clearCookie, /;\s*Secure\b/i);

    // JWT-20: documented migration compatibility — previously issued valid 7d token remains accepted until its original exp
    const legacy7d = jwt.sign(
      { sub: 'admin', role: 'admin', iss: 'mondo-creative-studio' },
      PROD_JWT,
      { algorithm: 'HS256', expiresIn: 7 * 24 * 60 * 60 }
    );
    assert.ok(verifyAdminToken(legacy7d));

    // JWT-21: secret rotation immediately invalidates previously signed tokens
    process.env.JWT_SECRET = ALT_PROD_JWT;
    assert.equal(verifyAdminToken(tok), null);
    assert.equal(verifyAdminToken(legacy7d), null);
  });
});

describe('P07-FIX-A — Login Rate Limiting & Proxy Trust (RATE-01..12)', () => {
  it('RATE-01..05: 5-fail/15m lockout, deterministic expiry, login reset, 503 & malformed body do not count', async () => {
    const ip = '198.51.100.42';
    const base = 1_700_000_000_000;

    // 4 fails -> still allowed
    for (let i = 0; i < LOGIN_FAILURE_THRESHOLD - 1; i++) {
      recordFailedLogin(ip, base + i * 1000);
      assert.equal(isAuthThrottled(ip, base + i * 1000), false);
    }
    // 5th fail -> locked for 15 minutes
    recordFailedLogin(ip, base + 4000);
    assert.equal(isAuthThrottled(ip, base + 4000), true);
    assert.equal(getAuthLockoutRetryAfterSeconds(ip, base + 4000), 900);
    // Just before expiry still locked
    assert.equal(isAuthThrottled(ip, base + 4000 + LOGIN_LOCKOUT_MS - 1000), true);
    // At expiry unlocked & pruned
    assert.equal(isAuthThrottled(ip, base + 4000 + LOGIN_LOCKOUT_MS + 1), false);
    assert.equal(_getLoginAttemptsSizeForTesting(), 0);

    // RATE-03: successful login resets failures
    recordFailedLogin(ip, base);
    recordFailedLogin(ip, base);
    resetLoginAttempts(ip);
    assert.equal(_getLoginAttemptsSizeForTesting(), 0);

    // RATE-04: HTTP 503 unconfigured does NOT count toward lockout
    delete process.env.JWT_SECRET;
    for (let i = 0; i < 8; i++) {
      const r = makeRes();
      await loginHandler(
        makeReq({ headers: { origin: 'http://127.0.0.1:3000', host: '127.0.0.1:3000' }, body: { username: 'admin', password: 'x' }, remoteAddress: ip }),
        r
      );
      assert.equal(r.state.statusCode, 503);
    }
    assert.equal(_getLoginAttemptsSizeForTesting(), 0);

    // RATE-05: malformed body returns 400 and does NOT count
    const rBadBody = makeRes();
    await loginHandler(
      makeReq({ headers: { origin: 'http://127.0.0.1:3000', host: '127.0.0.1:3000' }, body: null, remoteAddress: ip }),
      rBadBody
    );
    assert.equal(rBadBody.state.statusCode, 400);
    assert.equal(_getLoginAttemptsSizeForTesting(), 0);

    // Real 401 failures DO lock and return Retry-After
    process.env.JWT_SECRET = PROD_JWT;
    process.env.ADMIN_USERNAME = 'admin';
    process.env.ADMIN_PASSWORD = SYNTH_PASS;
    for (let i = 0; i < 5; i++) {
      const r = makeRes();
      await loginHandler(
        makeReq({ headers: { origin: 'http://127.0.0.1:3000', host: '127.0.0.1:3000' }, body: { username: 'admin', password: 'wrong' }, remoteAddress: ip }),
        r
      );
      assert.equal(r.state.statusCode, 401);
    }
    const rLocked = makeRes();
    await loginHandler(
      makeReq({ headers: { origin: 'http://127.0.0.1:3000', host: '127.0.0.1:3000' }, body: { username: 'admin', password: SYNTH_PASS }, remoteAddress: ip }),
      rLocked
    );
    assert.equal(rLocked.state.statusCode, 429);
    assert.ok(Number(rLocked.state.headers['retry-after']) >= 1);
  });

  it('RATE-06..08: passive expiry pruning, bounded 1,000-entry Map, active lockouts preserved under saturation', () => {
    const base = 1_700_000_000_000;

    // Seed expired entries from distinct IPs
    for (let i = 0; i < 20; i++) {
      recordFailedLogin(`198.51.100.${i}`, base);
    }
    assert.equal(_getLoginAttemptsSizeForTesting(), 20);
    // Checking a completely different IP passively prunes the 20 expired entries
    assert.equal(isAuthThrottled('203.0.113.250', base + LOGIN_LOCKOUT_MS + 10), false);
    assert.equal(_getLoginAttemptsSizeForTesting(), 0);

    // Fill all 1,000 slots with ACTIVE lockouts
    const lockedTarget = '203.0.113.1';
    for (let i = 0; i < MAX_LOGIN_ATTEMPT_ENTRIES; i++) {
      const ip = `10.${Math.floor(i / 256)}.${i % 256}.1`;
      for (let f = 0; f < LOGIN_FAILURE_THRESHOLD; f++) {
        recordFailedLogin(i === 0 ? lockedTarget : ip, base);
      }
    }
    assert.equal(_getLoginAttemptsSizeForTesting(), MAX_LOGIN_ATTEMPT_ENTRIES);

    // Attempt to flood 50 additional keys: map stays strictly bounded AND original lockout stays intact!
    const origWarn = console.warn;
    console.warn = () => {};
    try {
      for (let j = 0; j < 50; j++) {
        recordFailedLogin(`192.0.2.${j}`, base + 100);
      }
    } finally {
      console.warn = origWarn;
    }
    assert.equal(_getLoginAttemptsSizeForTesting(), MAX_LOGIN_ATTEMPT_ENTRIES);
    assert.equal(isAuthThrottled(lockedTarget, base + 200), true);

    // When unlocked entries exist, oldest unlocked entry is evicted to keep bounded size
    _resetAllLoginAttemptsForTesting();
    recordFailedLogin('192.0.2.10', base); // 1 fail (unlocked)
    for (let i = 1; i < MAX_LOGIN_ATTEMPT_ENTRIES; i++) {
      recordFailedLogin(`100.64.${Math.floor(i / 256)}.${i % 256}`, base);
    }
    assert.equal(_getLoginAttemptsSizeForTesting(), MAX_LOGIN_ATTEMPT_ENTRIES);
    recordFailedLogin('198.51.100.200', base + 10);
    assert.equal(_getLoginAttemptsSizeForTesting(), MAX_LOGIN_ATTEMPT_ENTRIES);
  });

  it('RATE-09..12: IPv4/IPv6 validation, untrusted local headers ignored, Vercel/proxy boundary, per-instance reset', () => {
    // Untrusted direct local Express: ignores spoofed X-Forwarded-For and CF-Connecting-IP!
    const localReq = makeReq({
      headers: {
        'x-forwarded-for': '203.0.113.99, 198.51.100.5',
        'cf-connecting-ip': '192.0.2.77'
      },
      remoteAddress: '::ffff:127.0.0.1'
    });
    assert.equal(getClientIp(localReq), '127.0.0.1');

    // Valid IPv6 socket normalized
    assert.equal(getClientIp(makeReq({ remoteAddress: '2001:DB8::1' })), '2001:db8::1');

    // Malformed forwarded headers rejected safely under TRUST_PROXY=1
    process.env.TRUST_PROXY = '1';
    assert.equal(
      getClientIp(makeReq({ headers: { 'x-forwarded-for': 'not-an-ip, <bad>' }, remoteAddress: '10.0.0.1' })),
      '10.0.0.1'
    );
    // Uses rightmost valid IP rather than client-spoofed leftmost entry
    assert.equal(
      getClientIp(makeReq({ headers: { 'x-forwarded-for': '203.0.113.1, 198.51.100.22' }, remoteAddress: '10.0.0.1' })),
      '198.51.100.22'
    );

    // Vercel edge marker prefers x-vercel-forwarded-for
    delete process.env.TRUST_PROXY;
    process.env.VERCEL = '1';
    assert.equal(
      getClientIp(makeReq({ headers: { 'x-vercel-forwarded-for': '198.51.100.88', 'x-forwarded-for': '203.0.113.1' }, remoteAddress: '10.0.0.1' })),
      '198.51.100.88'
    );

    // RATE-12: explicitly demonstrate per-instance reset boundary
    delete process.env.VERCEL;
    for (let i = 0; i < 5; i++) recordFailedLogin('198.51.100.55');
    assert.equal(isAuthThrottled('198.51.100.55'), true);
    _resetAllLoginAttemptsForTesting(); // simulates cold start / second serverless instance
    assert.equal(isAuthThrottled('198.51.100.55'), false);
  });
});

describe('P07-FIX-A — Canonical CSRF & Origin Validation (CSRF-01..27)', () => {
  it('CSRF-01..15: canonical origin, IPv4/IPv6, scheme/port, default-port normalization, malformed rejection', () => {
    // CSRF-01: valid prod HTTPS
    assert.equal(sameOrigin(makeReq({ headers: { origin: 'https://mondo.studio', host: 'mondo.studio' }, encrypted: true })), true);
    // CSRF-02: valid localhost HTTP
    assert.equal(sameOrigin(makeReq({ headers: { origin: 'http://localhost:3000', host: 'localhost:3000' }, encrypted: false })), true);
    // CSRF-03: valid IPv4 local
    assert.equal(sameOrigin(makeReq({ headers: { origin: 'http://127.0.0.1:3000', host: '127.0.0.1:3000' }, encrypted: false })), true);
    // CSRF-04: valid bracketed IPv6 local
    assert.equal(sameOrigin(makeReq({ headers: { origin: 'http://[::1]:3000', host: '[::1]:3000' }, encrypted: false })), true);
    // CSRF-05: foreign hostname
    assert.equal(sameOrigin(makeReq({ headers: { origin: 'https://evil.example', host: 'mondo.studio' }, encrypted: true })), false);
    // CSRF-06: sibling subdomain
    assert.equal(sameOrigin(makeReq({ headers: { origin: 'https://sub.mondo.studio', host: 'mondo.studio' }, encrypted: true })), false);
    // CSRF-07: scheme mismatch
    assert.equal(sameOrigin(makeReq({ headers: { origin: 'http://mondo.studio', host: 'mondo.studio' }, encrypted: true })), false);
    assert.equal(sameOrigin(makeReq({ headers: { origin: 'https://localhost:3000', host: 'localhost:3000' }, encrypted: false })), false);
    // CSRF-08: non-default port mismatch
    assert.equal(sameOrigin(makeReq({ headers: { origin: 'http://localhost:8080', host: 'localhost:3000' }, encrypted: false })), false);
    // CSRF-09: equivalent default ports normalized
    assert.equal(sameOrigin(makeReq({ headers: { origin: 'https://mondo.studio:443', host: 'mondo.studio' }, encrypted: true })), true);
    assert.equal(sameOrigin(makeReq({ headers: { origin: 'http://mondo.studio:80', host: 'mondo.studio' }, encrypted: false })), true);
    // CSRF-10: Origin null
    assert.equal(sameOrigin(makeReq({ headers: { origin: 'null', host: 'mondo.studio' }, encrypted: true })), false);
    // CSRF-11: malformed Origin
    assert.equal(sameOrigin(makeReq({ headers: { origin: 'not-a-url', host: 'mondo.studio' }, encrypted: true })), false);
    // CSRF-12: embedded credentials
    assert.equal(sameOrigin(makeReq({ headers: { origin: 'https://u:p@mondo.studio', host: 'mondo.studio' }, encrypted: true })), false);
    // CSRF-13: unexpected path / trailing slash
    assert.equal(sameOrigin(makeReq({ headers: { origin: 'https://mondo.studio/path', host: 'mondo.studio' }, encrypted: true })), false);
    assert.equal(sameOrigin(makeReq({ headers: { origin: 'https://mondo.studio/', host: 'mondo.studio' }, encrypted: true })), false);
    // CSRF-14: query and fragment
    assert.equal(sameOrigin(makeReq({ headers: { origin: 'https://mondo.studio?a=1', host: 'mondo.studio' }, encrypted: true })), false);
    assert.equal(sameOrigin(makeReq({ headers: { origin: 'https://mondo.studio#x', host: 'mondo.studio' }, encrypted: true })), false);
    // CSRF-15: multiple ambiguous Origin values
    assert.equal(sameOrigin(makeReq({ headers: { origin: 'https://mondo.studio, https://evil.example', host: 'mondo.studio' }, encrypted: true })), false);
    assert.equal(sameOrigin({ method: 'POST', headers: { origin: ['https://mondo.studio', 'https://evil.example'], host: 'mondo.studio' }, socket: { encrypted: true } }), false);
  });

  it('CSRF-16..23: fail-closed missing origin, malformed Host, untrusted forwarded headers, Fetch Metadata policy', () => {
    // CSRF-16: missing Host + relative req.url fails closed
    assert.equal(sameOrigin(makeReq({ headers: { origin: 'https://mondo.studio' }, url: '/api/v1/save' })), false);
    // CSRF-17: malformed Host rejected
    assert.equal(sameOrigin(makeReq({ headers: { origin: 'https://mondo.studio', host: 'mondo.studio/evil' }, encrypted: true })), false);
    assert.equal(sameOrigin(makeReq({ headers: { origin: 'https://mondo.studio', host: 'mondo.studio:99999' }, encrypted: true })), false);
    // CSRF-18: untrusted x-forwarded-host ignored when not VERCEL/TRUST_PROXY
    assert.equal(sameOrigin(makeReq({ headers: { origin: 'https://evil.example', 'x-forwarded-host': 'evil.example', host: 'mondo.studio' }, encrypted: true })), false);
    // CSRF-19: untrusted x-forwarded-proto ignored when not VERCEL/TRUST_PROXY
    assert.equal(sameOrigin(makeReq({ headers: { origin: 'https://localhost:3000', 'x-forwarded-proto': 'https', host: 'localhost:3000' }, encrypted: false })), false);
    // When VERCEL=1, valid x-forwarded-host/proto honored and comma list rejected
    process.env.VERCEL = '1';
    assert.equal(sameOrigin(makeReq({ headers: { origin: 'https://mondo.studio', 'x-forwarded-host': 'mondo.studio', 'x-forwarded-proto': 'https', host: 'internal.local' } })), true);
    assert.equal(sameOrigin(makeReq({ headers: { origin: 'https://mondo.studio', 'x-forwarded-host': 'mondo.studio, evil.example', 'x-forwarded-proto': 'https' } })), false);
    delete process.env.VERCEL;
    // CSRF-20: cross-site Fetch Metadata rejected
    assert.equal(sameOrigin(makeReq({ headers: { host: 'mondo.studio', 'sec-fetch-site': 'cross-site' } })), false);
    // CSRF-21: same-site (non-same-origin) Fetch Metadata rejected
    assert.equal(sameOrigin(makeReq({ headers: { host: 'mondo.studio', 'sec-fetch-site': 'same-site' } })), false);
    // CSRF-22: missing Origin + sec-fetch-site: same-origin accepted; none rejected
    assert.equal(sameOrigin(makeReq({ headers: { host: 'mondo.studio', 'sec-fetch-site': 'same-origin' } })), true);
    assert.equal(sameOrigin(makeReq({ headers: { host: 'mondo.studio', 'sec-fetch-site': 'none' } })), false);
    // CSRF-23: missing ALL origin/fetch metadata fails closed
    assert.equal(sameOrigin(makeReq({ headers: { host: 'mondo.studio' } })), false);
  });

  it('CSRF-24..27: all 8 sameOrigin consumers reject cross-origin with zero side effects & allow valid same-origin', async () => {
    process.env.JWT_SECRET = PROD_JWT;
    process.env.ADMIN_USERNAME = 'admin';
    process.env.ADMIN_PASSWORD = SYNTH_PASS;
    const tok = signAdminToken('admin');
    const badHeaders = {
      origin: 'https://attacker.example',
      host: 'localhost:3000',
      cookie: `${COOKIE_NAME}=${tok}`
    };
    const goodHeaders = {
      origin: 'http://localhost:3000',
      host: 'localhost:3000',
      cookie: `${COOKIE_NAME}=${tok}`
    };

    // CSRF-26 & CSRF-27: all 8 consumers reject foreign origin with 403 before any DB/storage work
    const consumers = [
      ['login', loginHandler, { username: 'admin', password: SYNTH_PASS }],
      ['logout', logoutHandler, undefined],
      ['save', saveHandler, { type: 'project', mode: 'create', data: { id: 'p1', slug: 'p1' } }],
      ['delete', deleteHandler, { id: 'concept-orchard' }],
      ['upload', uploadHandler, undefined],
      ['uploadUrl', uploadUrlHandler, { mimeType: 'image/webp', sizeBytes: 100 }],
      ['uploadConfirm', uploadConfirmHandler, { confirmToken: 'x' }],
      ['events', eventsHandler, { type: 'project_open', slug: 'cat-battle' }]
    ];
    for (const [name, fn, body] of consumers) {
      const r = makeRes();
      await fn(makeReq({ method: 'POST', headers: badHeaders, body }), r);
      assert.equal(r.state.statusCode, 403, `${name} must block cross-origin with 403`);
    }

    // CSRF-24: valid same-origin login + logout succeed
    const rLogin = makeRes();
    await loginHandler(makeReq({ headers: { origin: 'http://localhost:3000', host: 'localhost:3000' }, body: { username: 'admin', password: SYNTH_PASS } }), rLogin);
    assert.equal(rLogin.state.statusCode, 200);
    assert.match(rLogin.state.headers['set-cookie'], /Max-Age=86400/i);

    const rLogout = makeRes();
    await logoutHandler(makeReq({ headers: goodHeaders }), rLogout);
    assert.equal(rLogout.state.statusCode, 200);

    // CSRF-25: valid same-origin public analytics succeeds (204)
    const rEvt = makeRes();
    await eventsHandler(makeReq({ headers: { origin: 'http://localhost:3000', host: 'localhost:3000' }, body: { type: 'project_open', slug: 'cat-battle' } }), rEvt);
    assert.equal(rEvt.state.statusCode, 204);
  });
});

describe('P07-FIX-B — Scrypt Parameter Upgrade & Concurrency Protection (AUTH-B01..B14)', () => {
  it('AUTH-B01..B05: stronger OWASP scrypt p=3 generation/verify, legacy p=1 migration compatibility, unsupported rejected', async () => {
    process.env.JWT_SECRET = PROD_JWT;
    process.env.ADMIN_USERNAME = 'admin';
    assert.deepEqual(RECOMMENDED_SCRYPT_PROFILE, { N: 32768, r: 8, p: 3, keylen: 32 });

    // AUTH-B01..B03: generate & verify p=3, reject wrong password
    const strongHash = await hashPasswordScrypt(SYNTH_PASS);
    assert.match(strongHash, /^scrypt\$n=32768,r=8,p=3\$[a-f0-9]{32}\$[a-f0-9]{64}$/);
    process.env.ADMIN_PASSWORD_HASH = strongHash;
    assert.equal((await verifyAdminCredentialsAsync('admin', SYNTH_PASS)).ok, true);
    assert.equal((await verifyAdminCredentialsAsync('admin', 'wrong-pass')).ok, false);
    assert.equal((await verifyAdminCredentialsAsync('other-user', SYNTH_PASS)).ok, false);

    // AUTH-B04: previously supported p=1 profiles (N=32768 & N=16384) remain migration-compatible
    for (const oldProf of [{ N: 32768, r: 8, p: 1 }, { N: 16384, r: 8, p: 1 }]) {
      const salt = crypto.randomBytes(16);
      const dk = crypto.scryptSync(SYNTH_PASS, salt, 32, { ...oldProf, maxmem: 64 * 1024 * 1024 });
      process.env.ADMIN_PASSWORD_HASH = `scrypt$n=${oldProf.N},r=${oldProf.r},p=${oldProf.p}$${salt.toString('hex')}$${dk.toString('hex')}`;
      assert.equal((await verifyAdminCredentialsAsync('admin', SYNTH_PASS)).ok, true);
      assert.equal((await verifyAdminCredentialsAsync('admin', 'wrong-pass')).ok, false);
      assert.equal((await verifyAdminCredentialsAsync('wrong-user', SYNTH_PASS)).ok, false);
    }

    // AUTH-B05: unsupported profiles rejected fail-closed
    for (const bad of [
      `scrypt$n=32768,r=8,p=2$${'a'.repeat(32)}$${'b'.repeat(64)}`,
      `scrypt$n=32768,r=8,p=4$${'a'.repeat(32)}$${'b'.repeat(64)}`,
      `scrypt$n=65536,r=8,p=3$${'a'.repeat(32)}$${'b'.repeat(64)}`
    ]) {
      assert.equal(parsePasswordHash(bad).kind, 'invalid');
    }
  });

  it('AUTH-B06..B14: bounded concurrency, no queue, same-IP overlap blocked, no false fail count, release on error & recovery', async () => {
    process.env.JWT_SECRET = PROD_JWT;
    process.env.ADMIN_USERNAME = 'admin';
    process.env.ADMIN_PASSWORD_HASH = await hashPasswordScrypt(SYNTH_PASS);
    assert.equal(MAX_CONCURRENT_AUTH_VERIFICATIONS, 2);
    assert.equal(MAX_CONCURRENT_LOGIN_PER_IP, 1);

    const sameOriginHdr = { origin: 'http://127.0.0.1:3000', host: '127.0.0.1:3000' };

    // AUTH-B06 & AUTH-B11: 6 overlapping same-IP wrong requests -> 1 executes (401), 5 rejected immediately (429 Retry-After: 1) without counting extra fails!
    const sameIpResults = await Promise.all(
      Array.from({ length: 6 }, () => {
        const r = makeRes();
        return loginHandler(
          makeReq({ headers: sameOriginHdr, body: { username: 'admin', password: 'wrong' }, remoteAddress: '198.51.100.10' }),
          r
        ).then(() => r.state);
      })
    );
    const sameIpStatuses = sameIpResults.map((s) => s.statusCode).sort((a, b) => a - b);
    assert.deepEqual(sameIpStatuses, [401, 429, 429, 429, 429, 429]);
    for (const s of sameIpResults.filter((x) => x.statusCode === 429)) {
      assert.equal(s.headers['retry-after'], '1');
    }
    assert.equal(isAuthThrottled('198.51.100.10'), false); // only 1 real failure counted, NOT 6
    assert.deepEqual(_getAuthConcurrencyStateForTesting(), { activeGlobal: 0, activeByIpSize: 0 });

    // AUTH-B07..B09 & AUTH-B11: 5 overlapping distinct-IP requests -> at most 2 global scrypt calls run; 3 rejected immediately (503 Retry-After: 1)
    const distinctResults = await Promise.all(
      Array.from({ length: 5 }, (_, i) => {
        const r = makeRes();
        return loginHandler(
          makeReq({ headers: sameOriginHdr, body: { username: 'admin', password: 'wrong' }, remoteAddress: `198.51.100.${20 + i}` }),
          r
        ).then(() => r.state);
      })
    );
    const n401 = distinctResults.filter((s) => s.statusCode === 401).length;
    const n503 = distinctResults.filter((s) => s.statusCode === 503).length;
    assert.equal(n401, 2);
    assert.equal(n503, 3);
    assert.deepEqual(_getAuthConcurrencyStateForTesting(), { activeGlobal: 0, activeByIpSize: 0 });

    // AUTH-B10: slot released cleanly even on idempotent double-release & internal error
    const slotA = acquireAuthVerificationSlot('192.0.2.5');
    assert.equal(slotA.acquired, true);
    assert.equal(acquireAuthVerificationSlot('192.0.2.5').reason, 'ip_busy');
    const slotB = acquireAuthVerificationSlot('192.0.2.6');
    assert.equal(slotB.acquired, true);
    assert.equal(acquireAuthVerificationSlot('192.0.2.7').reason, 'global_busy');
    slotA.release();
    slotA.release(); // idempotent
    slotB.release();
    assert.deepEqual(_getAuthConcurrencyStateForTesting(), { activeGlobal: 0, activeByIpSize: 0 });

    // AUTH-B10b: login handler releases slot when configError occurs (malformed hash -> 503) without incrementing failure counter
    process.env.ADMIN_PASSWORD_HASH = 'scrypt$broken';
    const rCfg = makeRes();
    await loginHandler(makeReq({ headers: sameOriginHdr, body: { username: 'admin', password: SYNTH_PASS }, remoteAddress: '192.0.2.8' }), rCfg);
    assert.equal(rCfg.state.statusCode, 503);
    assert.deepEqual(_getAuthConcurrencyStateForTesting(), { activeGlobal: 0, activeByIpSize: 0 });
    assert.equal(isAuthThrottled('192.0.2.8'), false);

    // AUTH-B12..B14: legitimate authentication succeeds cleanly once capacity is available, preserving 24h JWT/cookie & origin check
    process.env.ADMIN_PASSWORD_HASH = await hashPasswordScrypt(SYNTH_PASS);
    const rOk = makeRes();
    await loginHandler(makeReq({ headers: sameOriginHdr, body: { username: 'admin', password: SYNTH_PASS }, remoteAddress: '198.51.100.10' }), rOk);
    assert.equal(rOk.state.statusCode, 200);
    assert.match(rOk.state.headers['set-cookie'], /Max-Age=86400/i);
    // Reset deletes ONLY 198.51.100.10; the 2 distinct IPs that genuinely failed in AUTH-B07..09 remain tracked.
    assert.equal(_getLoginAttemptsSizeForTesting(), 2);
    assert.equal(isAuthThrottled('198.51.100.10'), false);
    const rXorg = makeRes();
    await loginHandler(makeReq({ headers: { origin: 'https://evil.example', host: '127.0.0.1:3000' }, body: { username: 'admin', password: SYNTH_PASS } }), rXorg);
    assert.equal(rXorg.state.statusCode, 403);
  });
});
