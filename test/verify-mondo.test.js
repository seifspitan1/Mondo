import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultSettings } from '../lib/defaults.js';
import { TEST_PROJECTS as defaultProjects } from './fixtures/projects.fixture.js';
import {
  projectSchema,
  settingsSchema,
  eventSchema,
  matchesSignature,
  allowedMediaTypes,
  sameOrigin
} from '../lib/validation.js';
import {
  verifyAdminCredentials,
  signAdminToken,
  verifyAdminToken,
  isAuthThrottled,
  recordFailedLogin,
  resetLoginAttempts,
  areAdminCredentialsConfigured
} from '../lib/auth.js';
import { getProjects, getSettings } from '../lib/content.js';
import loadHandler from '../api/v1/load.js';
import eventsHandler from '../api/v1/events.js';

// 1. Creative records and package quantities
test('default creative records and editable package data validate', async () => {
  assert.equal(defaultProjects.length, 5);
  for (const p of defaultProjects) {
    const res = projectSchema.safeParse(p);
    assert.equal(res.success, true, `Project ${p.id} failed validation`);
  }

  const sRes = settingsSchema.safeParse(defaultSettings);
  assert.equal(sRes.success, true, 'Default settings failed validation');

  const monthlyPacks = defaultSettings.packages.filter((p) => p.monthly);
  assert.equal(monthlyPacks.length, 3);
  assert.deepEqual(
    monthlyPacks.map((p) => p.features.slice(0, 2)),
    [
      ['2 thumbnails every week', '1 game trailer every month'],
      ['4 thumbnails every week', '2 game trailers every month'],
      ['7 thumbnails every week', '4 game trailers every month']
    ]
  );

  // Check no published trailers lack video
  assert.equal(defaultProjects.some((p) => p.category === 'Trailers' && p.published && !p.video), false);
});

// 3. Same-origin check
test('same-origin CSRF verification behaves correctly', () => {
  const matchingReq = {
    headers: {
      origin: 'https://mondo.test',
      host: 'mondo.test'
    }
  };
  assert.equal(sameOrigin(matchingReq), true);

  const crossOriginReq = {
    headers: {
      origin: 'https://evil.test',
      host: 'mondo.test'
    }
  };
  assert.equal(sameOrigin(crossOriginReq), false);
});

// 4. Admin authentication and JWT token verification
test('admin login requires configured credentials and produces valid JWT', () => {
  // Test with no credentials set
  const origPass = process.env.ADMIN_PASSWORD;
  const origSecret = process.env.JWT_SECRET;

  delete process.env.ADMIN_PASSWORD;
  delete process.env.JWT_SECRET;
  assert.equal(areAdminCredentialsConfigured(), false);
  assert.equal(verifyAdminCredentials('admin', 'anything').ok, false);

  // Configure test credentials
  process.env.ADMIN_USERNAME = 'mondo-admin';
  process.env.ADMIN_PASSWORD = 'super-secret-password-123';
  process.env.JWT_SECRET = 'a-very-long-and-secure-jwt-secret-key-32chars';

  assert.equal(areAdminCredentialsConfigured(), true);

  // Wrong password
  const failRes = verifyAdminCredentials('mondo-admin', 'wrong');
  assert.equal(failRes.ok, false);

  // Correct credentials
  const successRes = verifyAdminCredentials('mondo-admin', 'super-secret-password-123');
  assert.equal(successRes.ok, true);
  assert.equal(successRes.username, 'mondo-admin');

  // Sign token
  const token = signAdminToken('mondo-admin');
  assert.equal(typeof token, 'string');

  // Verify token
  const decoded = verifyAdminToken(token);
  assert.equal(decoded.sub, 'mondo-admin');
  assert.equal(decoded.role, 'admin');

  // Invalid token
  assert.equal(verifyAdminToken('invalid.jwt.token'), null);

  // Cleanup env
  if (origPass) process.env.ADMIN_PASSWORD = origPass;
  else delete process.env.ADMIN_PASSWORD;
  if (origSecret) process.env.JWT_SECRET = origSecret;
  else delete process.env.JWT_SECRET;
});

// 5. Auth throttling
test('login throttling blocks IP after 5 failed attempts', () => {
  const testIp = '198.51.100.42';
  resetLoginAttempts(testIp);
  assert.equal(isAuthThrottled(testIp), false);

  for (let i = 0; i < 5; i++) {
    recordFailedLogin(testIp);
  }
  assert.equal(isAuthThrottled(testIp), true);

  resetLoginAttempts(testIp);
  assert.equal(isAuthThrottled(testIp), false);
});

// 6. Public vs admin data separation
test('public content endpoint fails closed when unconfigured and never exposes hidden projects or enquiries when configured', async () => {
  const callLoad = async () => {
    let status = 0;
    let jsonResult = null;
    const mockReq = { method: 'GET', headers: {} };
    const mockRes = {
      setHeader: () => {},
      status: (s) => {
        status = s;
        return {
          json: (data) => {
            jsonResult = data;
          }
        };
      }
    };
    await loadHandler(mockReq, mockRes);
    return { status, jsonResult };
  };

  // Unconfigured DB-only contract: 503 PROJECTS_UNAVAILABLE
  const unconf = await callLoad();
  assert.equal(unconf.status, 503);
  assert.equal(unconf.jsonResult.ok, false);
  assert.equal(unconf.jsonResult.code, 'PROJECTS_UNAVAILABLE');
  assert.equal(unconf.jsonResult.projects, undefined);

  // Configured loopback Supabase mock: 200 published-only, no enquiries/credentials
  const http = await import('node:http');
  const { _resetSupabaseClientForTesting } = await import('../src/config/supabase.js');
  const prevUrl = process.env.SUPABASE_URL;
  const prevKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const rows = [
    { id: defaultProjects[0].id, slug: defaultProjects[0].slug, data: JSON.stringify(defaultProjects[0]), updated_at: '2026-12-20T00:00:00.000Z' },
    { id: 'hidden-x', slug: 'hidden-x', data: JSON.stringify({ ...defaultProjects[1], id: 'hidden-x', slug: 'hidden-x', published: false }), updated_at: '2026-12-20T00:00:00.000Z' }
  ];
  const mockDb = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname === '/rest/v1/mondo_projects') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Range': `0-${rows.length - 1}/${rows.length}` });
      return res.end(JSON.stringify(rows));
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end('[]');
  });
  await new Promise((resolve) => mockDb.listen(0, '127.0.0.1', resolve));
  try {
    process.env.SUPABASE_URL = `http://127.0.0.1:${mockDb.address().port}`;
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'synthetic-local-service-role-key-0123456789';
    _resetSupabaseClientForTesting();
    const okRes = await callLoad();
    assert.equal(okRes.status, 200);
    assert.equal(okRes.jsonResult.ok, true);
    assert.equal(Array.isArray(okRes.jsonResult.projects), true);
    assert.equal(okRes.jsonResult.projects.length, 1);
    assert.equal(okRes.jsonResult.projects.every((p) => p.published), true);
    assert.equal(okRes.jsonResult.enquiries, undefined);
    assert.equal(okRes.jsonResult.credentials, undefined);
  } finally {
    await new Promise((resolve) => mockDb.close(resolve));
    process.env.SUPABASE_URL = prevUrl;
    process.env.SUPABASE_SERVICE_ROLE_KEY = prevKey;
    _resetSupabaseClientForTesting();
  }
});

// 7. File signature validation
test('file signature validation accurately matches PNG, JPEG, WebP, MP4, WebM', () => {
  // Valid PNG signature
  const validPng = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
  assert.equal(matchesSignature('image/png', validPng), true);

  // Disguised file (text/html labeled as PNG)
  const fakePng = new Uint8Array([60, 104, 116, 109, 108, 62, 0, 0, 0, 0, 0, 0]);
  assert.equal(matchesSignature('image/png', fakePng), false);

  // Valid JPEG signature
  const validJpeg = new Uint8Array([255, 216, 255, 224, 0, 16, 74, 70, 73, 70, 0, 1]);
  assert.equal(matchesSignature('image/jpeg', validJpeg), true);

  // Valid WebP signature: RIFF....WEBP
  const validWebp = new Uint8Array([82, 73, 70, 70, 0, 0, 0, 0, 87, 69, 66, 80]);
  assert.equal(matchesSignature('image/webp', validWebp), true);

  // Valid MP4 signature: ....ftyp
  const validMp4 = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 105, 115, 111, 109]);
  assert.equal(matchesSignature('video/mp4', validMp4), true);

  // Valid WebM signature: 0x1A 0x45 0xDF 0xA3
  const validWebm = new Uint8Array([26, 69, 223, 163, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(matchesSignature('video/webm', validWebm), true);
});

// 8. Event tracking validation
test('analytics events validate active types and reject retired form_start and enquiry_submitted', async () => {
  assert.equal(eventSchema.safeParse({ type: 'project_open', slug: 'cat-battle' }).success, true);
  assert.equal(eventSchema.safeParse({ type: 'trailer_play', slug: '' }).success, true);

  // Retired legacy form events must be rejected
  assert.equal(eventSchema.safeParse({ type: 'form_start', slug: '' }).success, false);
  assert.equal(eventSchema.safeParse({ type: 'enquiry_submitted', slug: '' }).success, false);
});
