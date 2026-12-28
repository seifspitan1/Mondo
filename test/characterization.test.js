import { test } from 'node:test';
import assert from 'node:assert/strict';
import app from '../server.js';
import { escapeHtml, renderProjectCard } from '../public/js/site.js';
import { defaultSettings } from '../src/config/defaults.js';
import { TEST_PROJECTS } from './fixtures/projects.fixture.js';
import { getProjects, getProjectBySlug, getSettings } from '../lib/content.js';

let server;
let baseUrl;

test('setup characterization test server', async () => {
  await new Promise((resolve) => {
    server = app.listen(0, () => {
      const port = server.address().port;
      baseUrl = `http://127.0.0.1:${port}`;
      resolve();
    });
  });
});

// 1. HTTP 405 Method Not Allowed contracts on API endpoints
test('API handlers enforce HTTP method constraints with 405 and Allow header', async () => {
  const endpoints = [
    { url: '/api/v1/load', method: 'POST', allowed: 'GET' },
    { url: '/api/v1/login', method: 'GET', allowed: 'POST' },
    { url: '/api/v1/logout', method: 'GET', allowed: 'POST' },
    { url: '/api/v1/save', method: 'GET', allowed: 'POST, PUT' },
    { url: '/api/v1/upload', method: 'GET', allowed: 'POST' },
    { url: '/api/v1/events', method: 'GET', allowed: 'POST' },
    { url: '/api/v1/session', method: 'POST', allowed: 'GET' }
  ];

  for (const ep of endpoints) {
    const res = await fetch(`${baseUrl}${ep.url}`, { method: ep.method });
    assert.equal(res.status, 405, `Expected 405 for ${ep.method} ${ep.url}`);
    const allow = res.headers.get('allow');
    assert.ok(allow, `Missing Allow header for ${ep.url}`);
    assert.equal(allow, ep.allowed);
  }
});

// 2. HTTP 404 on removed /api/v1/enquiries endpoint after Phase 04B legacy removal
test('POST /api/v1/enquiries returns 404 after permanent endpoint removal', async () => {
  const res = await fetch(`${baseUrl}/api/v1/enquiries`, {
    method: 'POST',
    headers: {
      'Content-Type': 'text/plain',
      origin: baseUrl
    },
    body: 'plain-text'
  });
  assert.equal(res.status, 404);
  const json = await res.json();
  assert.match(json.error, /not found/i);
});

// 3. /api/v1/media rejects invalid or malformed keys with 404
test('GET /api/v1/media rejects invalid or missing keys with 404', async () => {
  const invalidKeys = [
    '',
    '../../etc/passwd',
    '../test.png',
    'invalid_format.exe',
    'non-hex-uuid.jpg'
  ];

  for (const key of invalidKeys) {
    const res = await fetch(`${baseUrl}/api/v1/media?key=${encodeURIComponent(key)}`);
    assert.equal(res.status, 404);
  }
});

// 4. Server 404 fallback route behavior
test('unknown non-existent routes return 404 status code', async () => {
  const res = await fetch(`${baseUrl}/non-existent-page-xyz-123`);
  assert.equal(res.status, 404);
});

// 5. escapeHtml characterization tests
test('escapeHtml safely escapes XML/HTML control characters', () => {
  assert.equal(escapeHtml('<script>alert("xss")</script>'), '&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
  assert.equal(escapeHtml("Tom & Jerry's"), 'Tom &amp; Jerry&#039;s');
  assert.equal(escapeHtml(null), '');
  assert.equal(escapeHtml(undefined), '');
  assert.equal(escapeHtml(12345), '12345');
});

// 6. renderProjectCard output characterization
test('renderProjectCard generates expected markup and metadata-driven srcset', () => {
  const localProject = TEST_PROJECTS[0]; // rainbow-orchard with explicit metadata
  const html = renderProjectCard(localProject, 0);

  assert.match(html, /class="project-card"/);
  assert.match(html, /data-slug="rainbow-orchard"/);
  assert.doesNotMatch(html, /href="\/work\//);
  assert.match(html, /rainbow-orchard-small\.webp 800w/);
  assert.match(html, /loading="eager"/); // index 0 is eager
  assert.doesNotMatch(html, /class="concept-label"/);

  const lazyProject = TEST_PROJECTS[4]; // 5th item
  const lazyHtml = renderProjectCard(lazyProject, 4);
  assert.match(lazyHtml, /loading="lazy"/);
});

// 7. Content repository read contracts (P06-FIX-C: projects fail closed 503; settings keep default fallback)
test('content module rejects projects with 503 when database is unconfigured while keeping settings fallback', async () => {
  await assert.rejects(
    () => getProjects(false),
    (err) => err.status === 503 && err.code === 'PROJECTS_UNAVAILABLE'
  );
  await assert.rejects(
    () => getProjectBySlug('cat-battle'),
    (err) => err.status === 503 && err.code === 'PROJECTS_UNAVAILABLE'
  );

  const settings = await getSettings();
  assert.equal(settings.packages.length, 6);
  assert.equal(settings.services.length, 3);
  assert.equal(settings.faqs.length, 6);
});

test('teardown characterization test server', async () => {
  await new Promise((resolve) => server.close(resolve));
});
