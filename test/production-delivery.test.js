import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import app from '../server.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'public', 'dist');

test('Production Delivery Smoke Tests', async (t) => {
  let server;
  let baseUrl;

  await t.test('setup: start ephemeral Express server', async () => {
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    baseUrl = `http://localhost:${server.address().port}`;
  });

  await t.test('manifest.json exists and has valid bundle records', () => {
    const manifestPath = path.join(distDir, 'manifest.json');
    assert.ok(fs.existsSync(manifestPath), 'manifest.json must exist');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    assert.ok(manifest.generatedAt, 'manifest must have generatedAt');
    assert.ok(manifest.bundles['css/style.css'], 'manifest must map css/style.css');
    assert.ok(manifest.bundles['js/home.js'], 'manifest must map js/home.js');
    assert.ok(manifest.bundles['js/site.js'], 'manifest must map js/site.js');
    assert.ok(manifest.bundles['js/admin.js'], 'manifest must map js/admin.js');
  });

  await t.test('server delivers compiled CSS bundle for /css/style.css with caching headers', async () => {
    const res = await fetch(`${baseUrl}/css/style.css`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/css/);
    assert.match(res.headers.get('cache-control'), /public, max-age=0, must-revalidate/);
    const body = await res.text();
    assert.ok(body.length > 40000, 'Compiled CSS should be > 40KB minified');
  });

  await t.test('server delivers raw modular source for /css/style.css when ?source=1 is requested', async () => {
    const res = await fetch(`${baseUrl}/css/style.css?source=1`);
    assert.equal(res.status, 200);
    const body = await res.text();
    assert.ok(body.includes('@import'), 'Source style.css must contain @import declarations');
    assert.ok(body.includes('./components/mondo-surfaces.css'), 'Source style.css must aggregate component imports');
  });

  await t.test('server delivers compiled JS bundles for active entry points', async () => {
    const entries = ['home', 'site', 'intro', 'admin'];
    for (const entry of entries) {
      const res = await fetch(`${baseUrl}/js/${entry}.js`);
      assert.equal(res.status, 200, `Entry /js/${entry}.js must return 200`);
      assert.match(res.headers.get('content-type'), /javascript/);
      assert.match(res.headers.get('cache-control'), /public, max-age=0, must-revalidate/);
      const body = await res.text();
      assert.ok(body.length > 500, `${entry} bundle must have compiled content`);
    }

    const removedStartJs = await fetch(`${baseUrl}/js/start.js`);
    assert.equal(removedStartJs.status, 404);
    const removedWorkJs = await fetch(`${baseUrl}/js/work.js`);
    assert.equal(removedWorkJs.status, 404);
    const removedProjectJs = await fetch(`${baseUrl}/js/project.js`);
    assert.equal(removedProjectJs.status, 404);
  });

  await t.test('server delivers content-hashed immutable assets under /dist/', async () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(distDir, 'manifest.json'), 'utf8'));
    assert.equal(manifest.bundles['js/start.js'], undefined);
    const cssHashedUrl = manifest.bundles['css/style.css'].hashed;
    const res = await fetch(`${baseUrl}${cssHashedUrl}`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('cache-control'), /max-age=31536000|immutable/);
  });

  await t.test('clean URL rewrites resolve correctly and /start returns 404', async () => {
    const { _resetSupabaseClientForTesting } = await import('../src/config/supabase.js');
    const { TEST_PROJECTS } = await import('./fixtures/projects.fixture.js');
    const prevUrl = process.env.SUPABASE_URL;
    const prevKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const rows = TEST_PROJECTS.slice(0, 1).map((p) => ({
      id: p.id,
      slug: p.slug,
      data: JSON.stringify(p),
      updated_at: '2026-12-20T00:00:00.000Z'
    }));
    const mockDb = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1');
      if (u.pathname === '/rest/v1/mondo_projects') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Range': '0-0/1' });
        return res.end(JSON.stringify(rows));
      }
      res.writeHead(404);
      return res.end();
    });
    await new Promise((resolve) => mockDb.listen(0, '127.0.0.1', resolve));
    process.env.SUPABASE_URL = `http://127.0.0.1:${mockDb.address().port}`;
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'synthetic-prod-delivery-key-0123456789';
    _resetSupabaseClientForTesting();

    try {
      const routes = [
        { path: '/privacy', status: 200 },
        { path: '/admin', status: 200 }
      ];
      for (const r of routes) {
        const res = await fetch(`${baseUrl}${r.path}`);
        assert.equal(res.status, r.status, `Route ${r.path} must resolve with ${r.status}`);
        assert.match(res.headers.get('content-type'), /text\/html/);
      }

      const workRedir = await fetch(`${baseUrl}/work`, { redirect: 'manual' });
      assert.equal(workRedir.status, 301);
      assert.equal(workRedir.headers.get('location'), '/#work');

      const projRedir = await fetch(`${baseUrl}/work/rainbow-orchard`, { redirect: 'manual' });
      assert.equal(projRedir.status, 301);
      assert.equal(projRedir.headers.get('location'), '/#work');

      const startRes = await fetch(`${baseUrl}/start`);
      assert.equal(startRes.status, 404);
      assert.doesNotMatch(startRes.headers.get('content-type') || '', /text\/html/);
    } finally {
      await new Promise((resolve) => mockDb.close(resolve));
      process.env.SUPABASE_URL = prevUrl;
      process.env.SUPABASE_SERVICE_ROLE_KEY = prevKey;
      _resetSupabaseClientForTesting();
    }
  });

  await t.test('all 3 HTML pages reference compiled /dist/ bundles directly with zero duplicates (P09-FIX-A)', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(distDir, 'manifest.json'), 'utf8'));
    const validCanonical = new Set(Object.values(manifest.bundles).map((b) => b.canonical));
    const pageSpecs = [
      { file: 'public/index.html', css: ['/dist/css/style.bundle.css'], js: ['/dist/js/site.bundle.js', '/dist/js/home.bundle.js'] },
      { file: 'public/privacy/index.html', css: ['/dist/css/style.bundle.css'], js: ['/dist/js/site.bundle.js'] },
      { file: 'public/admin/index.html', css: ['/dist/css/style.bundle.css'], js: ['/dist/js/admin.bundle.js'] }
    ];

    for (const spec of pageSpecs) {
      const html = fs.readFileSync(path.join(rootDir, spec.file), 'utf8');
      const cssLinks = [...html.matchAll(/<link\b[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["']/gi)].map((m) => m[1]);
      const jsSrcs = [...html.matchAll(/<script\b[^>]*src=["']([^"']+)["']/gi)].map((m) => m[1]);

      assert.deepEqual(cssLinks, spec.css, `${spec.file} must load exact compiled CSS bundle once (no duplicates, no raw /css/style.css)`);
      assert.deepEqual(jsSrcs, spec.js, `${spec.file} must load exact compiled JS bundles in order without raw /js/*.js`);
      for (const ref of [...cssLinks, ...jsSrcs]) {
        assert.ok(validCanonical.has(ref), `${spec.file} bundle ref must exist in manifest.json: ${ref}`);
      }
      assert.equal(/["']\/css\/style\.css["']/.test(html), false, `${spec.file} must not reference raw /css/style.css`);
      assert.equal(/["']\/js\/(?:home|site|intro|work|project|admin)\.js["']/.test(html), false, `${spec.file} must not reference raw /js/*.js entry`);
    }
  });

  await t.test('teardown: close server', async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
  });
});
