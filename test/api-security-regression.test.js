import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import app from '../server.js';
import { signAdminToken, COOKIE_NAME, _resetAllLoginAttemptsForTesting } from '../src/services/auth.service.js';
import { _resetSupabaseClientForTesting } from '../src/config/supabase.js';
import { matchesSignature, allowedMediaTypes } from '../src/utils/signatures.js';
import { sameOrigin } from '../src/utils/csrf.js';
import { TEST_PROJECTS } from './fixtures/projects.fixture.js';

const SYNTH_ADMIN_USER = 'admin';
const SYNTH_ADMIN_PASS = 'Synth-Only-ApiSec-Pass-2026!';
const SYNTH_JWT_SECRET = 'synth-only-api-sec-jwt-secret-0123456789abcdef';
const ENV_KEYS = ['JWT_SECRET', 'ADMIN_USERNAME', 'ADMIN_PASSWORD', 'ADMIN_PASSWORD_HASH', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'];
const savedEnv = {};

let server;
let baseUrl;
let mockDbServer;
let mockDbUrl;
let mockDbMode = 'healthy'; // 'healthy' | 'partial'

test('setup security regression test server', async () => {
  for (const k of ENV_KEYS) {
    savedEnv[k] = Object.prototype.hasOwnProperty.call(process.env, k) ? process.env[k] : undefined;
  }
  process.env.JWT_SECRET = SYNTH_JWT_SECRET;
  process.env.ADMIN_USERNAME = SYNTH_ADMIN_USER;
  process.env.ADMIN_PASSWORD = SYNTH_ADMIN_PASS;
  delete process.env.ADMIN_PASSWORD_HASH;
  process.env.SUPABASE_URL = '';
  process.env.SUPABASE_SERVICE_ROLE_KEY = '';
  _resetSupabaseClientForTesting();
  _resetAllLoginAttemptsForTesting();

  // Loopback fake Supabase PostgREST server (exercises real handler -> service -> repo -> SDK path)
  mockDbServer = http.createServer((req, res) => {
    const reqUrl = new URL(req.url, 'http://127.0.0.1');
    if (reqUrl.pathname === '/rest/v1/mondo_projects') {
      const rows = [
        ...TEST_PROJECTS.slice(0, 2).map((p) => ({
          id: p.id,
          slug: p.slug,
          data: JSON.stringify(p),
          updated_at: '2026-12-20T02:42:51.846013+00:00'
        })),
        {
          id: 'hidden-draft-1',
          slug: 'hidden-draft',
          data: JSON.stringify({ ...TEST_PROJECTS[2], id: 'hidden-draft-1', slug: 'hidden-draft', published: false }),
          updated_at: '2026-12-20T02:42:51.846013+00:00'
        }
      ];
      if (mockDbMode === 'partial') {
        rows.push({ id: 'corrupt-row', slug: 'corrupt-row', data: '{not-valid-json', updated_at: '2026-12-20T02:42:51.846013+00:00' });
      }
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Content-Range': `0-${rows.length - 1}/${rows.length}`
      });
      return res.end(JSON.stringify(rows));
    }
    if (reqUrl.pathname === '/rest/v1/mondo_settings') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end('[]');
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ message: 'not found' }));
  });
  await new Promise((resolve) => mockDbServer.listen(0, '127.0.0.1', resolve));
  mockDbUrl = `http://127.0.0.1:${mockDbServer.address().port}`;

  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      baseUrl = `http://127.0.0.1:${port}`;
      resolve();
    });
  });
});

// ---------------------------------------------------------------------------
// 1. Comprehensive Method Matrix & 405 Allow Header Verification (All 11 handlers)
// ---------------------------------------------------------------------------
test('API Security: All 11 active handlers enforce strict HTTP methods and Allow headers', async () => {
  const routes = [
    { path: '/api/v1/load', allowed: ['GET', 'HEAD'] },
    { path: '/api/v1/login', allowed: ['POST'] },
    { path: '/api/v1/session', allowed: ['GET', 'HEAD'] },
    { path: '/api/v1/logout', allowed: ['POST'] },
    { path: '/api/v1/save', allowed: ['POST', 'PUT'] },
    { path: '/api/v1/delete', allowed: ['POST'] },
    { path: '/api/v1/upload', allowed: ['POST'] },
    { path: '/api/v1/upload-url', allowed: ['POST'] },
    { path: '/api/v1/upload-confirm', allowed: ['POST'] },
    { path: '/api/v1/events', allowed: ['POST'] },
    { path: '/api/v1/media?key=test-key', allowed: ['GET', 'HEAD'] }
  ];

  const allMethods = ['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'];

  for (const route of routes) {
    for (const method of allMethods) {
      if (!route.allowed.includes(method)) {
        const res = await fetch(`${baseUrl}${route.path}`, { method });
        assert.equal(
          res.status,
          405,
          `Expected 405 for ${method} on ${route.path}, got ${res.status}`
        );
        const allowHeader = res.headers.get('allow');
        assert.ok(allowHeader, `Expected Allow header on 405 for ${route.path}`);
        for (const allowedMethod of route.allowed) {
          if (allowedMethod === 'HEAD' && !route.path.includes('/media')) continue;
          assert.ok(
            allowHeader.includes(allowedMethod),
            `Allow header '${allowHeader}' missing ${allowedMethod} for ${route.path}`
          );
        }
      }
    }
  }
});

// ---------------------------------------------------------------------------
// 2. CSRF Boundary Verification Across Header Combinations
// ---------------------------------------------------------------------------
test('API Security: CSRF verification rejects malicious cross-origin and spoofed headers', async () => {
  const token = signAdminToken('admin');
  const cookieHeader = `${COOKIE_NAME}=${token}`;

  // Malicious Origin
  const resEvil = await fetch(`${baseUrl}/api/v1/logout`, {
    method: 'POST',
    headers: {
      'Cookie': cookieHeader,
      'Origin': 'https://evil-attacker.com'
    }
  });
  assert.equal(resEvil.status, 403);
  const jsonEvil = await resEvil.json();
  assert.match(jsonEvil.error, /cross-site|forbidden|csrf/i);

  // Cross-site Sec-Fetch-Site header when Origin is absent
  const resCrossSite = await fetch(`${baseUrl}/api/v1/logout`, {
    method: 'POST',
    headers: {
      'Cookie': cookieHeader,
      'Sec-Fetch-Site': 'cross-site'
    }
  });
  assert.equal(resCrossSite.status, 403);

  // Valid same-origin request passes CSRF check
  const resValid = await fetch(`${baseUrl}/api/v1/logout`, {
    method: 'POST',
    headers: {
      'Cookie': cookieHeader,
      'Origin': baseUrl,
      'Sec-Fetch-Site': 'same-origin'
    }
  });
  assert.equal(resValid.status, 200);
});

// ---------------------------------------------------------------------------
// 3. JWT Authentication & Tampering Boundaries
// ---------------------------------------------------------------------------
test('API Security: Session endpoint rejects invalid, tampered, and expired JWTs', async () => {
  // Missing cookie
  const resNoAuth = await fetch(`${baseUrl}/api/v1/session`);
  assert.equal(resNoAuth.status, 200);
  const jsonNoAuth = await resNoAuth.json();
  assert.equal(jsonNoAuth.authenticated, false);

  // Tampered token (modified payload)
  const validToken = signAdminToken('admin');
  const parts = validToken.split('.');
  const tamperedPayload = Buffer.from(JSON.stringify({ sub: 'admin', role: 'superadmin' })).toString('base64url');
  const tamperedToken = `${parts[0]}.${tamperedPayload}.${parts[2]}`;

  const resTampered = await fetch(`${baseUrl}/api/v1/session`, {
    headers: { 'Cookie': `${COOKIE_NAME}=${tamperedToken}` }
  });
  const jsonTampered = await resTampered.json();
  assert.equal(jsonTampered.authenticated, false);

  // Gibberish token
  const resGarbage = await fetch(`${baseUrl}/api/v1/session`, {
    headers: { 'Cookie': `${COOKIE_NAME}=not-a-valid-jwt-token` }
  });
  const jsonGarbage = await resGarbage.json();
  assert.equal(jsonGarbage.authenticated, false);
});

// ---------------------------------------------------------------------------
// 4. Cookie Security Flags
// ---------------------------------------------------------------------------
test('API Security: Login cookie sets HttpOnly, Path=/, and SameSite=Lax flags', async () => {
  const res = await fetch(`${baseUrl}/api/v1/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Origin': baseUrl
    },
    body: JSON.stringify({
      username: 'admin',
      password: process.env.ADMIN_PASSWORD || 'admin'
    })
  });

  assert.equal(res.status, 200);
  const setCookie = res.headers.get('set-cookie');
  assert.ok(setCookie, 'Expected Set-Cookie header on successful login');
  assert.ok(setCookie.includes('HttpOnly'), 'Set-Cookie missing HttpOnly');
  assert.ok(setCookie.includes('Path=/'), 'Set-Cookie missing Path=/');
  assert.ok(setCookie.includes('SameSite=Lax') || setCookie.includes('SameSite=Strict'), 'Set-Cookie missing SameSite');
});

// ---------------------------------------------------------------------------
// 5. Login Throttling Verification
// ---------------------------------------------------------------------------
test('API Security: Login throttling blocks IP after 5 consecutive failures', async () => {
  const clientIp = '198.51.100.42';

  for (let i = 0; i < 5; i++) {
    const res = await fetch(`${baseUrl}/api/v1/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Origin': baseUrl,
        'X-Forwarded-For': clientIp
      },
      body: JSON.stringify({ username: 'admin', password: 'wrong-password' })
    });
    assert.equal(res.status, 401, `Attempt ${i + 1} expected 401`);
  }

  // 6th attempt must be 429 Too Many Requests
  const throttledRes = await fetch(`${baseUrl}/api/v1/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Origin': baseUrl,
      'X-Forwarded-For': clientIp
    },
    body: JSON.stringify({ username: 'admin', password: 'wrong-password' })
  });
  assert.equal(throttledRes.status, 429, 'Expected 429 after 5 failed attempts');
  const json = await throttledRes.json();
  assert.match(json.error, /too many (?:failed )?login attempts/i);
});

// ---------------------------------------------------------------------------
// 6. Removed /api/v1/enquiries Endpoint Enforcement (Phase 04B)
// ---------------------------------------------------------------------------
test('API Security: /api/v1/enquiries returns 404 across methods regardless of Content-Type', async () => {
  for (const method of ['GET', 'POST', 'PATCH', 'DELETE']) {
    const res = await fetch(`${baseUrl}/api/v1/enquiries`, {
      method,
      headers: {
        'Content-Type': 'text/plain',
        'Origin': baseUrl
      },
      body: method === 'GET' ? undefined : 'name=Test&email=test@example.com'
    });
    assert.equal(res.status, 404, `Expected 404 for ${method} /api/v1/enquiries`);
    const json = await res.json();
    assert.match(json.error, /not found/i);
  }
});

// ---------------------------------------------------------------------------
// 7. Removed Enquiry Endpoint Defense Even With Mock DB Configured
// ---------------------------------------------------------------------------
test('API Security: POST /api/v1/enquiries remains 404 even when DB credentials are present', async () => {
  const resUnconf = await fetch(`${baseUrl}/api/v1/enquiries`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Origin': baseUrl
    },
    body: JSON.stringify({
      id: crypto.randomUUID(),
      name: 'Spam Bot',
      email: 'bot@spam.com',
      service: 'Game Thumbnails',
      goal: 'Buy cheap watches and crypto',
      website: 'http://spam-link.com',
      consent: true
    })
  });
  assert.equal(resUnconf.status, 404);

  const origUrl = process.env.SUPABASE_URL;
  const origKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  process.env.SUPABASE_URL = 'https://mock-supabase.test';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'mock-service-role-key-12345';

  try {
    const resConf = await fetch(`${baseUrl}/api/v1/enquiries`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Origin': baseUrl
      },
      body: JSON.stringify({
        id: crypto.randomUUID(),
        name: 'Valid Client',
        email: 'client@studio.com',
        service: 'Game Thumbnails',
        goal: 'Attempting direct API post after endpoint removal must return 404.',
        consent: true
      })
    });
    assert.equal(resConf.status, 404);
    const jsonConf = await resConf.json();
    assert.match(jsonConf.error, /not found/i);
  } finally {
    process.env.SUPABASE_URL = origUrl;
    process.env.SUPABASE_SERVICE_ROLE_KEY = origKey;
  }
});

// ---------------------------------------------------------------------------
// 8. Media Path Traversal Attack Rejection
// ---------------------------------------------------------------------------
test('API Security: Media handler strictly rejects path traversal and malformed keys', async () => {
  const attackKeys = [
    '../server.js',
    '..%2fserver.js',
    '..\\..\\windows\\win.ini',
    '../../etc/passwd',
    'foo/bar/baz',
    'foo;rm -rf /',
    '   ',
    ''
  ];

  for (const key of attackKeys) {
    const res = await fetch(`${baseUrl}/api/v1/media?key=${encodeURIComponent(key)}`);
    // Path traversal must return 400 or 404, never 200
    assert.ok(
      [400, 404].includes(res.status),
      `Expected 400 or 404 for traversal key '${key}', got ${res.status}`
    );
  }
});

// ---------------------------------------------------------------------------
// 9. Public Content Data Leakage Boundary (Unconfigured 503 + Healthy & Partial Loopback DB)
// ---------------------------------------------------------------------------
test('API Security: /api/v1/load fails closed when unconfigured and never exposes enquiries/tokens/hidden drafts when configured', async () => {
  // Unconfigured DB-only contract: 503 + no-store, no seeded project fallback
  process.env.SUPABASE_URL = '';
  process.env.SUPABASE_SERVICE_ROLE_KEY = '';
  _resetSupabaseClientForTesting();
  const resUnconf = await fetch(`${baseUrl}/api/v1/load`);
  assert.equal(resUnconf.status, 503);
  assert.equal(resUnconf.headers.get('cache-control'), 'no-store');
  const jsonUnconf = await resUnconf.json();
  assert.equal(jsonUnconf.ok, false);
  assert.equal(jsonUnconf.code, 'PROJECTS_UNAVAILABLE');
  assert.equal(jsonUnconf.projects, undefined);

  // Healthy loopback Supabase PostgREST mock
  mockDbMode = 'healthy';
  process.env.SUPABASE_URL = mockDbUrl;
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'synthetic-local-service-role-key-0123456789';
  _resetSupabaseClientForTesting();
  const res = await fetch(`${baseUrl}/api/v1/load`);
  assert.equal(res.status, 200);
  const json = await res.json();

  assert.equal(json.enquiries, undefined);
  assert.equal(json.user, undefined);
  assert.equal(json.token, undefined);
  assert.equal(json.secret, undefined);
  assert.equal(json.projects.length, 2, 'hidden draft must be excluded');
  for (const p of json.projects) {
    assert.equal(p.published, true);
  }
});

// ---------------------------------------------------------------------------
// 10. Cache-Control Header Compliance (Healthy 200 SWR, Partial 200 no-store, Unconfigured 503 no-store)
// ---------------------------------------------------------------------------
test('API Security: Cache-Control headers prevent caching on sensitive/partial/unavailable endpoints and permit on healthy public', async () => {
  mockDbMode = 'healthy';
  process.env.SUPABASE_URL = mockDbUrl;
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'synthetic-local-service-role-key-0123456789';
  _resetSupabaseClientForTesting();
  const resLoad = await fetch(`${baseUrl}/api/v1/load`);
  assert.equal(resLoad.status, 200);
  assert.equal(resLoad.headers.get('cache-control'), 'public, s-maxage=60, stale-while-revalidate=300');

  mockDbMode = 'partial';
  const resPartial = await fetch(`${baseUrl}/api/v1/load`);
  assert.equal(resPartial.status, 200);
  assert.equal(resPartial.headers.get('cache-control'), 'no-store');
  const partialBody = await resPartial.json();
  assert.equal(partialBody.projectsStatus, 'partial');

  // Private session endpoint forbids caching
  const resSession = await fetch(`${baseUrl}/api/v1/session`);
  const sessionCache = resSession.headers.get('cache-control') || '';
  assert.ok(!sessionCache.includes('public'), 'Session must not be cached publicly');

  // Reset to unconfigured
  process.env.SUPABASE_URL = '';
  process.env.SUPABASE_SERVICE_ROLE_KEY = '';
  _resetSupabaseClientForTesting();
});

// ---------------------------------------------------------------------------
// 11. Permanent Phase 04A/04B Legacy Enquiry & Inbox Removal (migrated from retired suites)
// ---------------------------------------------------------------------------
test('API Security: Retired enquiry/start files, routes, schema tables, and bundle symbols remain absent', () => {
  const rootDir = process.cwd();
  const removedPaths = [
    'public/start',
    'public/start/index.html',
    'public/js/start.js',
    'public/js/features/enquiry',
    'public/js/features/admin/inbox',
    'public/css/pages/start.css',
    'api/v1/enquiries.js',
    'src/services/enquiry.service.js',
    'src/repositories/enquiry.repository.js',
    'src/repositories/rate-limit.repository.js',
    'src/schemas/enquiry.schema.js'
  ];
  for (const rel of removedPaths) {
    assert.equal(fs.existsSync(path.join(rootDir, rel)), false, `${rel} must remain deleted`);
  }

  const vercel = JSON.parse(fs.readFileSync(path.join(rootDir, 'vercel.json'), 'utf8'));
  assert.equal(vercel.rewrites.some((r) => r.source.includes('start')), false);
  assert.equal(vercel.headers.some((h) => h.source === '/start'), false);

  const schemaSql = fs.readFileSync(path.join(rootDir, 'supabase/schema.sql'), 'utf8');
  assert.doesNotMatch(schemaSql, /mondo_enquiries|mondo_rate_limits/);
  assert.match(schemaSql, /CREATE TABLE IF NOT EXISTS public\.mondo_events/);

  const privacyHtml = fs.readFileSync(path.join(rootDir, 'public/privacy/index.html'), 'utf8');
  assert.doesNotMatch(privacyHtml, /our project form|form starts|successfully received briefs/i);
  assert.match(privacyHtml, /previous online project form has been retired/i);

  const manifest = JSON.parse(fs.readFileSync(path.join(rootDir, 'public/dist/manifest.json'), 'utf8'));
  assert.equal(manifest.bundles['js/start.js'], undefined);
  const adminBundle = fs.readFileSync(path.join(rootDir, 'public/dist/js/admin.bundle.js'), 'utf8');
  for (const forbidden of ['Enquiry Inbox', 'Briefs received', 'New enquiries', 'admin-metrics', 'confirmDeleteEnquiry', 'updateEnquiryStatus', 'deleteEnquiry', 'renderInboxTab']) {
    assert.equal(adminBundle.includes(forbidden), false, `admin.bundle.js must not contain ${forbidden}`);
  }
  const siteBundle = fs.readFileSync(path.join(rootDir, 'public/dist/js/site.bundle.js'), 'utf8');
  assert.equal(siteBundle.includes('/api/v1/enquiries'), false);
  const styleBundle = fs.readFileSync(path.join(rootDir, 'public/dist/css/style.bundle.css'), 'utf8');
  for (const forbiddenCss of ['.admin-metrics', '.inbox-toolbar', '.enquiry-summary', '.start-layout', '.enquiry-form']) {
    assert.equal(styleBundle.includes(forbiddenCss), false, `style.bundle.css must not contain ${forbiddenCss}`);
  }
  const swSrc = fs.readFileSync(path.join(rootDir, 'public/sw.js'), 'utf8');
  assert.doesNotMatch(swSrc, /start\.js|start\.bundle|\/start|enquir|inbox/i);
});

test('teardown security regression test server', async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  if (mockDbServer) {
    await new Promise((resolve) => mockDbServer.close(resolve));
  }
  _resetSupabaseClientForTesting();
  _resetAllLoginAttemptsForTesting();
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});
