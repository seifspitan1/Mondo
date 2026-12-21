/**
 * Fail-closed, command-scoped isolation preload for local-only Node test runs.
 *
 * Guarantees (command-scoped — NOT an OS-level sandbox):
 * - Rejects pre-seeded non-empty sensitive credentials/tokens at startup (never prints values).
 * - Disables dotenv.config() / dotenv.configDotenv() so importing server.js cannot read .env.
 * - Pre-seeds empty strings for sensitive app/deployment keys so module-load reads never fall back.
 * - Blocks non-loopback outbound HTTP(S) via globalThis.fetch, node:http, and node:https.
 *
 * Explicitly NOT sandboxed:
 * - Raw OS sockets (node:net / node:tls / node:dgram) and spawned child processes.
 * - Intentional live/child-process integration tests remain strictly excluded via test-manifest.json.
 */

import { createRequire, syncBuiltinESMExports } from 'node:module';
import http from 'node:http';
import https from 'node:https';

const require = createRequire(import.meta.url);

export const FAIL_CLOSED_CREDENTIAL_KEYS = Object.freeze([
  'SUPABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY',
  'SUPABASE_ANON_KEY',
  'ADMIN_PASSWORD',
  'ADMIN_PASSWORD_HASH',
  'JWT_SECRET',
  'R2_ACCESS_KEY_ID',
  'R2_SECRET_ACCESS_KEY',
  'CLOUDFLARE_API_TOKEN',
  'VERCEL_OIDC_TOKEN'
]);

export const SENSITIVE_ENV_KEYS = Object.freeze([
  'SUPABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY',
  'SUPABASE_ANON_KEY',
  'SUPABASE_STORAGE_BUCKET',
  'JWT_SECRET',
  'ADMIN_USERNAME',
  'ADMIN_PASSWORD',
  'ADMIN_PASSWORD_HASH',
  'R2_ACCESS_KEY_ID',
  'R2_SECRET_ACCESS_KEY',
  'R2_ACCOUNT_ID',
  'R2_BUCKET',
  'R2_PUBLIC_URL',
  'CLOUDFLARE_API_TOKEN',
  'CLOUDFLARE_ACCOUNT_ID',
  'VERCEL',
  'VERCEL_ENV',
  'VERCEL_URL',
  'VERCEL_PROJECT_ID',
  'VERCEL_ORG_ID',
  'VERCEL_OIDC_TOKEN',
  'TRUST_PROXY',
  'FORCE_SECURE_COOKIE'
]);

const SENSITIVE_PREFIX_RE = /^(SUPABASE_|R2_|CLOUDFLARE_|VERCEL_|ADMIN_PASSWORD|JWT_SECRET)/i;

// 1. Fail closed if caller environment injected non-empty credentials before isolation began.
for (const key of FAIL_CLOSED_CREDENTIAL_KEYS) {
  const val = process.env[key];
  if (typeof val === 'string' && val.trim().length > 0) {
    throw new Error(
      `ISOLATION_FAIL_CLOSED: Non-empty ${key} detected in isolated test environment. Remove live credentials or run via scripts/run-isolated-tests.mjs.`
    );
  }
}
for (const key of Object.keys(process.env)) {
  if (SENSITIVE_PREFIX_RE.test(key) && !SENSITIVE_ENV_KEYS.includes(key)) {
    const val = process.env[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      throw new Error(
        `ISOLATION_FAIL_CLOSED: Non-empty sensitive environment key ${key} detected in isolated test environment.`
      );
    }
  }
}

// 2. Neutralize dotenv so importing server.js never reads <cwd>/.env during isolated tests.
const dotenv = require('dotenv');
const noopDotenv = () => ({ parsed: {} });
dotenv.config = noopDotenv;
if (typeof dotenv.configDotenv === 'function') {
  dotenv.configDotenv = noopDotenv;
}
const dotenvMainPath = require.resolve('dotenv');
if (require.cache[dotenvMainPath]?.exports) {
  require.cache[dotenvMainPath].exports.config = noopDotenv;
  if (typeof require.cache[dotenvMainPath].exports.configDotenv === 'function') {
    require.cache[dotenvMainPath].exports.configDotenv = noopDotenv;
  }
}

// 3. Pre-seed empty strings so module-scope process.env checks stay strictly unconfigured.
for (const key of SENSITIVE_ENV_KEYS) {
  process.env[key] = '';
}
for (const key of Object.keys(process.env)) {
  if (SENSITIVE_PREFIX_RE.test(key)) {
    process.env[key] = '';
  }
}
process.env.MONDO_TEST_ISOLATION = '1';

// 4. Block outbound non-loopback network requests across fetch, http, and https.
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

function isAllowedHost(hostname) {
  if (!hostname) return false;
  return LOOPBACK_HOSTS.has(String(hostname).toLowerCase());
}

function stripPort(host) {
  const s = String(host || '').trim();
  if (s.startsWith('[')) {
    const end = s.indexOf(']');
    return end === -1 ? s : s.slice(0, end + 1);
  }
  return s.replace(/:\d+$/, '');
}

function assertLoopbackUrl(rawUrl, kind) {
  if (!rawUrl) return;
  const urlStr = typeof rawUrl === 'string' ? rawUrl : (rawUrl.href || rawUrl.url || String(rawUrl));
  if (urlStr.startsWith('data:') || urlStr.startsWith('blob:')) return;
  let parsed;
  try {
    parsed = new URL(urlStr);
  } catch {
    throw new Error(`ISOLATION_BLOCKED_OUTBOUND_${kind}: unparseable URL`);
  }
  if (!isAllowedHost(parsed.hostname)) {
    throw new Error(`ISOLATION_BLOCKED_OUTBOUND_${kind}: ${parsed.hostname}`);
  }
}

function assertLoopbackOptionsObject(obj, kind) {
  if (!obj || typeof obj !== 'object') return false;
  if (obj.socketPath) return true;
  if (obj.hostname || obj.host) {
    const cleanHost = stripPort(obj.hostname || obj.host);
    if (!isAllowedHost(cleanHost)) {
      throw new Error(`ISOLATION_BLOCKED_OUTBOUND_${kind}: ${cleanHost}`);
    }
    return true;
  }
  return false;
}

function assertLoopbackHttpArgs(args, defaultProtocol, kind) {
  const first = args[0];
  const second = args[1];
  if (typeof first === 'string' || first instanceof URL) {
    assertLoopbackUrl(first, kind);
    // Guard against overriding URL host via second options object.
    assertLoopbackOptionsObject(second, kind);
    return;
  }
  if (first && typeof first === 'object') {
    assertLoopbackOptionsObject(first, kind);
    return;
  }
  void defaultProtocol;
}

if (typeof globalThis.fetch === 'function') {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const raw = typeof input === 'string' || input instanceof URL ? input : input?.url;
    assertLoopbackUrl(raw, 'FETCH');
    return realFetch(input, init);
  };
}

for (const [mod, proto] of [[http, 'http:'], [https, 'https:']]) {
  const origReq = mod.request;
  const origGet = mod.get;
  mod.request = function isolatedRequest(...args) {
    assertLoopbackHttpArgs(args, proto, 'HTTP');
    return origReq.apply(this, args);
  };
  mod.get = function isolatedGet(...args) {
    assertLoopbackHttpArgs(args, proto, 'HTTP');
    return origGet.apply(this, args);
  };
}
syncBuiltinESMExports();
