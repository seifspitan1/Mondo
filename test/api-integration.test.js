import http from 'node:http';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import app from '../server.js';
import { defaultSettings } from '../lib/defaults.js';
import { TEST_PROJECTS as defaultProjects } from './fixtures/projects.fixture.js';
import { signAdminToken, COOKIE_NAME } from '../lib/auth.js';
import { _resetSupabaseClientForTesting } from '../src/config/supabase.js';

let server;
let baseUrl;

async function startFakeSupabase(projects = defaultProjects) {
  const rows = projects.map((p) => ({
    id: p.id,
    slug: p.slug,
    data: p,
    updated_at: '2026-12-20T00:00:00.000Z'
  }));
  const mockServer = http.createServer((req, res) => {
    const reqUrl = new URL(req.url, 'http://127.0.0.1');
    if (reqUrl.pathname.startsWith('/rest/v1/mondo_projects')) {
      const total = rows.length;
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Content-Range': total > 0 ? `0-${total - 1}/${total}` : '*/0'
      });
      res.end(JSON.stringify(rows));
      return;
    }
    if (reqUrl.pathname.startsWith('/rest/v1/mondo_settings')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify([]));
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ message: 'Not found' }));
  });
  await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const port = mockServer.address().port;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => mockServer.close(resolve))
  };
}

test('setup express server for testing', async () => {
  await new Promise((resolve) => {
    server = app.listen(0, () => {
      const port = server.address().port;
      baseUrl = `http://127.0.0.1:${port}`;
      resolve();
    });
  });
});

test('GET / serves homepage HTML', async () => {
  const res = await fetch(`${baseUrl}/`);
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.match(text, /Make your[\s\S]*?game the[\s\S]*?next click\./);
  const packagesGridOpen = text.match(/<div\b[^>]*\bid="packages-grid"[^>]*>/i);
  assert.ok(packagesGridOpen, 'Homepage HTML must render #packages-grid');
  assert.match(packagesGridOpen[0], /\bdata-packages-state="loading"/);
  assert.match(packagesGridOpen[0], /\baria-busy="true"/);
  const packagesSectionTail = text.slice(packagesGridOpen.index);
  const packagesSectionEnd = packagesSectionTail.indexOf('</section>');
  assert.ok(packagesSectionEnd > 0, 'Homepage #packages section must close cleanly');
  const packagesGridRegion = packagesSectionTail.slice(0, packagesSectionEnd);
  const skeletonMatches = packagesGridRegion.match(/<div\b[^>]*\bclass="package-skeleton(?:\s+[^"]*)?"/g) || [];
  assert.equal(skeletonMatches.length, 3, 'Initial #packages-grid must render exactly 3 neutral package skeletons');
  assert.equal(packagesGridRegion.includes('class="package-card"'), false);
  const lowerPackagesRegion = packagesGridRegion.toLowerCase();
  for (const pkg of defaultSettings.packages) {
    assert.equal(
      lowerPackagesRegion.includes(pkg.name.toLowerCase()),
      false,
      `Initial #packages-grid must not contain default package name '${pkg.name}'`
    );
    assert.equal(
      lowerPackagesRegion.includes(pkg.price.toLowerCase()),
      false,
      `Initial #packages-grid must not contain default package price '${pkg.price}'`
    );
  }
  assert.equal(lowerPackagesRegion.includes("let's talk"), false);
  assert.match(text, /data-catalog-state="loading"/);
  assert.match(text, /class="work-skeleton"/);
  assert.equal(text.includes('class="project-card"'), false);
});

test('GET /work serves work portfolio HTML', async () => {
  const res = await fetch(`${baseUrl}/work`);
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.match(text, /Ideas that<br \s*\/?>\s*<span>play\s+bigger\.<\/span>/);
  assert.match(text, /data-catalog-state="loading"/);
  assert.match(text, /class="work-skeleton"/);
  assert.equal(text.includes('class="project-card"'), false);
});

test('GET /work/:slug serves project detail HTML with project metadata when DB is configured and 503 when unconfigured', async () => {
  const origUrl = process.env.SUPABASE_URL;
  const origKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  _resetSupabaseClientForTesting();

  let fakeDb = null;
  try {
    const unconfRes = await fetch(`${baseUrl}/work/rainbow-orchard`);
    assert.equal(unconfRes.status, 503);
    assert.equal(unconfRes.headers.get('cache-control'), 'no-store');
    assert.equal(unconfRes.headers.get('x-robots-tag'), 'noindex, nofollow');
    const unconfText = await unconfRes.text();
    assert.match(unconfText, /id="project-main"/);
    assert.match(unconfText, /\/dist\/js\/project\.bundle\.js/);

    fakeDb = await startFakeSupabase(defaultProjects);
    process.env.SUPABASE_URL = fakeDb.url;
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'synthetic-service-role-key-api-integration';
    _resetSupabaseClientForTesting();

    const res = await fetch(`${baseUrl}/work/rainbow-orchard`);
    assert.equal(res.status, 200);
    const text = await res.text();
    assert.match(text, /Rainbow Orchard — MONDO/);
    assert.match(text, /<link rel="canonical" href="https:\/\/www\.mondo-studio\.org\/work\/rainbow-orchard" \/>/);
    assert.match(text, /\/dist\/js\/project\.bundle\.js/);
  } finally {
    if (fakeDb) await fakeDb.close();
    if (origUrl !== undefined) process.env.SUPABASE_URL = origUrl;
    else delete process.env.SUPABASE_URL;
    if (origKey !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = origKey;
    else delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    _resetSupabaseClientForTesting();
  }
});

test('GET /start returns 404 without application or form HTML', async () => {
  const res = await fetch(`${baseUrl}/start`);
  assert.equal(res.status, 404);
  const text = await res.text();
  assert.doesNotMatch(text, /<form\b|id="enquiry-form"|Send my project brief|<!doctype html>/i);
});

test('GET /privacy serves privacy notice HTML', async () => {
  const res = await fetch(`${baseUrl}/privacy`);
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.match(text, /Privacy/);
  assert.match(text, /plain and simple/);
});

test('GET /admin serves admin panel HTML', async () => {
  const res = await fetch(`${baseUrl}/admin`);
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.match(text, /Studio Workspace — MONDO/);
  assert.match(text, /admin(\.bundle)?\.js/);
});

test('GET /api/v1/load fails closed when unconfigured and returns published projects without private data when configured', async () => {
  const origUrl = process.env.SUPABASE_URL;
  const origKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  _resetSupabaseClientForTesting();

  let fakeDb = null;
  try {
    const unconfRes = await fetch(`${baseUrl}/api/v1/load`);
    assert.equal(unconfRes.status, 503);
    assert.equal(unconfRes.headers.get('cache-control'), 'no-store');
    const unconfData = await unconfRes.json();
    assert.equal(unconfData.ok, false);

    fakeDb = await startFakeSupabase(defaultProjects);
    process.env.SUPABASE_URL = fakeDb.url;
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'synthetic-service-role-key-api-integration';
    _resetSupabaseClientForTesting();

    const res = await fetch(`${baseUrl}/api/v1/load`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'public, s-maxage=60, stale-while-revalidate=300');
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(Array.isArray(data.projects), true);
    assert.equal(data.projects.length, 5);
    assert.equal(data.enquiries, undefined);
    assert.equal(data.settings.tagline, defaultSettings.tagline);
  } finally {
    if (fakeDb) await fakeDb.close();
    if (origUrl !== undefined) process.env.SUPABASE_URL = origUrl;
    else delete process.env.SUPABASE_URL;
    if (origKey !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = origKey;
    else delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    _resetSupabaseClientForTesting();
  }
});

test('POST /api/v1/events records activity events with 204 status', async () => {
  const res = await fetch(`${baseUrl}/api/v1/events`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      origin: baseUrl
    },
    body: JSON.stringify({ type: 'project_open', slug: 'cat-battle' })
  });
  assert.equal(res.status, 204);
});

test('unauthenticated admin operations are strictly rejected with 403', async () => {
  // Save project without token
  const saveRes = await fetch(`${baseUrl}/api/v1/save`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      origin: baseUrl
    },
    body: JSON.stringify(defaultProjects[0])
  });
  assert.equal(saveRes.status, 403);

  // Removed enquiry endpoint returns 404 across methods
  const getEnquiriesRes = await fetch(`${baseUrl}/api/v1/enquiries`, {
    headers: { origin: baseUrl }
  });
  assert.equal(getEnquiriesRes.status, 404);

  const patchRes = await fetch(`${baseUrl}/api/v1/enquiries`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      origin: baseUrl
    },
    body: JSON.stringify({ id: crypto.randomUUID(), status: 'Quoted' })
  });
  assert.equal(patchRes.status, 404);

  // Upload without token
  const uploadRes = await fetch(`${baseUrl}/api/v1/upload`, {
    method: 'POST',
    headers: { origin: baseUrl }
  });
  assert.equal(uploadRes.status, 403);
});

test('GET /api/v1/session returns authenticated: false when no cookie is sent', async () => {
  const res = await fetch(`${baseUrl}/api/v1/session`);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.authenticated, false);
});

test('GET /api/v1/session returns full dashboard data when valid admin token is present and DB is configured', async () => {
  const origJwt = process.env.JWT_SECRET;
  const origUrl = process.env.SUPABASE_URL;
  const origKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  process.env.JWT_SECRET = 'a-secure-jwt-secret-for-session-testing-32chars';
  const token = signAdminToken('test-admin');

  let fakeDb = null;
  try {
    fakeDb = await startFakeSupabase(defaultProjects);
    process.env.SUPABASE_URL = fakeDb.url;
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'synthetic-service-role-key-api-integration';
    _resetSupabaseClientForTesting();

    const res = await fetch(`${baseUrl}/api/v1/session`, {
      headers: {
        cookie: `${COOKIE_NAME}=${token}`
      }
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.authenticated, true);
    assert.equal(data.user.username, 'test-admin');
    assert.equal(Array.isArray(data.projects), true);
    assert.equal(data.projects.length, 5);
    assert.equal(data.enquiries, undefined);
    assert.equal(data.activity, undefined);
    assert.deepEqual(data.availability, { projects: 'available', settings: 'available' });
  } finally {
    if (fakeDb) await fakeDb.close();
    if (origJwt !== undefined) process.env.JWT_SECRET = origJwt;
    else delete process.env.JWT_SECRET;
    if (origUrl !== undefined) process.env.SUPABASE_URL = origUrl;
    else delete process.env.SUPABASE_URL;
    if (origKey !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = origKey;
    else delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    _resetSupabaseClientForTesting();
  }
});

test('teardown server', async () => {
  await new Promise((resolve) => server.close(resolve));
});
