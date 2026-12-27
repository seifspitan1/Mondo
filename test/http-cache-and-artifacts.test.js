import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import app from '../server.js';
import { DEFAULT_HYBRID_PILOT_ENABLED } from '../public/js/features/navigation/coordinator-binding.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'public', 'dist');

test('MONDO Phase 5D-C.1C: HTTP Cache-Control, CDN Headers & Artifact Safety', async (t) => {
  let server;
  let baseUrl;

  await t.test('setup: start ephemeral Express server for cache verification', async () => {
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    baseUrl = `http://localhost:${server.address().port}`;
  });

  // 1. VERCEL.JSON CONFIGURATION INTEGRITY
  await t.test('TEST-01: vercel.json configuration preserves cleanUrls and rewrite contracts', () => {
    const vercelConfig = JSON.parse(fs.readFileSync(path.join(rootDir, 'vercel.json'), 'utf8'));
    assert.equal(vercelConfig.version, 2, 'vercel.json version must be 2');
    assert.equal(vercelConfig.cleanUrls, true, 'cleanUrls must remain true');
    assert.ok(Array.isArray(vercelConfig.rewrites), 'rewrites must be an array');
    assert.equal(vercelConfig.rewrites.length, 9, 'All 9 required active rewrite rules must be present');

    const sitemapRewrite = vercelConfig.rewrites.find((r) => r.source === '/sitemap.xml');
    assert.ok(sitemapRewrite, 'Rewrite for /sitemap.xml must exist');
    assert.equal(sitemapRewrite.destination, '/api/seo?__seo_route=sitemap', 'Destination must route to unified SEO handler');

    const projectRewrite = vercelConfig.rewrites.find((r) => r.source === '/work/:slug');
    assert.ok(projectRewrite, 'Rewrite for /work/:slug must exist');
    assert.equal(projectRewrite.destination, '/api/seo?__seo_route=project&__seo_slug=:slug', 'Destination must route to unified SEO handler for dynamic metadata & HTTP status');

    assert.equal(
      vercelConfig.functions?.['api/seo.js']?.includeFiles,
      'public/work/project.html',
      'api/seo.js must bundle public/work/project.html template'
    );

    for (const r of vercelConfig.rewrites) {
      if (typeof r.destination === 'string') {
        assert.equal(
          r.destination.endsWith('.html'),
          false,
          `Rewrite destination must NOT end in .html with cleanUrls: true (${r.source} -> ${r.destination})`
        );
      }
    }
  });

  await t.test('TEST-02: vercel.json configures safe, non-immutable headers for /sw.js', () => {
    const vercelConfig = JSON.parse(fs.readFileSync(path.join(rootDir, 'vercel.json'), 'utf8'));
    const swHeaderRule = vercelConfig.headers.find((h) => h.source === '/sw.js');
    assert.ok(swHeaderRule, '/sw.js header rule must exist in vercel.json');

    const cc = swHeaderRule.headers.find((h) => h.key.toLowerCase() === 'cache-control');
    assert.ok(cc, 'Cache-Control header must be defined for /sw.js');
    assert.equal(cc.value, 'public, max-age=0, must-revalidate', '/sw.js must revalidate immediately');
    assert.ok(!cc.value.includes('immutable'), '/sw.js must NEVER be immutable');

    const swAllowed = swHeaderRule.headers.find((h) => h.key.toLowerCase() === 'service-worker-allowed');
    assert.ok(swAllowed, 'Service-Worker-Allowed header must be defined for /sw.js');
    assert.equal(swAllowed.value, '/');
  });

  await t.test('TEST-03: vercel.json distinguishes hashed immutable from unhashed mutable dist assets', () => {
    const vercelConfig = JSON.parse(fs.readFileSync(path.join(rootDir, 'vercel.json'), 'utf8'));

    // General unhashed dist rule
    const generalDist = vercelConfig.headers.find((h) => h.source === '/dist/(.*)');
    assert.ok(generalDist, '/dist/(.*) rule must exist');
    const generalCc = generalDist.headers.find((h) => h.key.toLowerCase() === 'cache-control');
    assert.equal(generalCc.value, 'public, max-age=0, must-revalidate');
    assert.ok(!generalCc.value.includes('immutable'), 'General dist bundles must NOT be immutable');

    // Hashed dist rule
    const hashedDist = vercelConfig.headers.find((h) => h.source.includes('[0-9a-f]{8}'));
    assert.ok(hashedDist, 'Content-hashed asset rule must exist');
    const hashedCc = hashedDist.headers.find((h) => h.key.toLowerCase() === 'cache-control');
    assert.match(hashedCc.value, /immutable/, 'Hashed assets must specify immutable');
    assert.match(hashedCc.value, /max-age=31536000/, 'Hashed assets must specify 1-year max-age');
  });

  await t.test('TEST-04: vercel.json configures revalidation headers for public HTML documents', () => {
    const vercelConfig = JSON.parse(fs.readFileSync(path.join(rootDir, 'vercel.json'), 'utf8'));
    const htmlRoutes = ['/', '/work/:slug', '/privacy'];

    for (const route of htmlRoutes) {
      const rule = vercelConfig.headers.find((h) => h.source === route);
      assert.ok(rule, `HTML route header rule for "${route}" must exist in vercel.json`);
      const cc = rule.headers.find((h) => h.key.toLowerCase() === 'cache-control');
      assert.equal(cc.value, 'public, max-age=0, must-revalidate', `${route} must require revalidation`);
    }
    assert.equal(vercelConfig.headers.find((h) => h.source === '/start'), undefined);
  });

  await t.test('TEST-05: vercel.json protects admin workspace from shared and browser caching', () => {
    const vercelConfig = JSON.parse(fs.readFileSync(path.join(rootDir, 'vercel.json'), 'utf8'));
    const adminRule = vercelConfig.headers.find((h) => h.source.startsWith('/admin'));
    assert.ok(adminRule, 'Admin header rule must exist in vercel.json');

    const cc = adminRule.headers.find((h) => h.key.toLowerCase() === 'cache-control');
    assert.equal(cc.value, 'private, no-cache, no-store, must-revalidate');
  });

  // 2. SERVER.JS RUNTIME CACHE-CONTROL VERIFICATION
  await t.test('TEST-06: Server delivers /sw.js with revalidation and Service-Worker-Allowed headers', async () => {
    const res = await fetch(`${baseUrl}/sw.js`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /application\/javascript/);
    assert.equal(res.headers.get('cache-control'), 'public, max-age=0, must-revalidate');
    assert.equal(res.headers.get('service-worker-allowed'), '/');
  });

  await t.test('TEST-07: Server delivers content-hashed bundles with immutable caching', async () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(distDir, 'manifest.json'), 'utf8'));
    const cssHashed = manifest.bundles['css/style.css'].hashed;
    const siteHashed = manifest.bundles['js/site.js'].hashed;

    const resCss = await fetch(`${baseUrl}${cssHashed}`);
    assert.equal(resCss.status, 200);
    assert.match(resCss.headers.get('cache-control'), /public, max-age=31536000, immutable/);

    const resSite = await fetch(`${baseUrl}${siteHashed}`);
    assert.equal(resSite.status, 200);
    assert.match(resSite.headers.get('cache-control'), /public, max-age=31536000, immutable/);
  });

  await t.test('TEST-08: Server delivers unhashed bundles with immediate revalidation, NOT stale caching', async () => {
    const resCss = await fetch(`${baseUrl}/dist/css/style.bundle.css`);
    assert.equal(resCss.status, 200);
    const ccCss = resCss.headers.get('cache-control');
    assert.equal(ccCss, 'public, max-age=0, must-revalidate');
    assert.ok(!ccCss.includes('immutable'), 'Unhashed style.bundle.css must NOT be immutable');

    const resSite = await fetch(`${baseUrl}/dist/js/site.bundle.js`);
    assert.equal(resSite.status, 200);
    const ccSite = resSite.headers.get('cache-control');
    assert.equal(ccSite, 'public, max-age=0, must-revalidate');
    assert.ok(!ccSite.includes('immutable'), 'Unhashed site.bundle.js must NOT be immutable');

    const resRootCss = await fetch(`${baseUrl}/css/style.css`);
    assert.equal(resRootCss.status, 200);
    assert.equal(resRootCss.headers.get('cache-control'), 'public, max-age=0, must-revalidate');

    const resRootJs = await fetch(`${baseUrl}/js/site.js`);
    assert.equal(resRootJs.status, 200);
    assert.equal(resRootJs.headers.get('cache-control'), 'public, max-age=0, must-revalidate');
  });

  await t.test('TEST-09: Server delivers active HTML routes with revalidation headers, /work/:slug via SEO handler, and returns 404 on /start', async () => {
    const routes = [
      { path: '/', expectedStatus: 200 },
      { path: '/privacy', expectedStatus: 200 }
    ];
    for (const r of routes) {
      const res = await fetch(`${baseUrl}${r.path}`);
      assert.equal(res.status, r.expectedStatus, `Route ${r.path} must return ${r.expectedStatus}`);
      assert.match(res.headers.get('content-type'), /text\/html/);
      assert.equal(
        res.headers.get('cache-control'),
        'public, max-age=0, must-revalidate',
        `${r.path} must have revalidation header`
      );
    }

    const workRedir = await fetch(`${baseUrl}/work`, { redirect: 'manual' });
    assert.equal(workRedir.status, 301, 'Legacy /work archive must return 301 redirect');
    assert.equal(workRedir.headers.get('location'), '/#work');

    const { _resetSupabaseClientForTesting } = await import('../src/config/supabase.js');
    const { TEST_PROJECTS } = await import('./fixtures/projects.fixture.js');
    const prevUrl = process.env.SUPABASE_URL;
    const prevKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

    // Unconfigured DB returns 503 no-store with X-Robots-Tag: noindex, nofollow (never soft 200 or false 404)
    process.env.SUPABASE_URL = '';
    process.env.SUPABASE_SERVICE_ROLE_KEY = '';
    _resetSupabaseClientForTesting();
    const projUnconf = await fetch(`${baseUrl}/work/rainbow-orchard`);
    assert.equal(projUnconf.status, 503);
    assert.match(projUnconf.headers.get('content-type'), /text\/html/);
    assert.equal(projUnconf.headers.get('cache-control'), 'no-store');
    assert.equal(projUnconf.headers.get('x-robots-tag'), 'noindex, nofollow');

    // Configured DB returns 200 with bounded Edge SWR caching for valid published project
    const mockDb = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1');
      if (u.pathname === '/rest/v1/mondo_projects') {
        const rows = TEST_PROJECTS.slice(0, 2).map((p) => ({
          id: p.id,
          slug: p.slug,
          data: JSON.stringify(p),
          updated_at: '2026-12-20T02:42:51.846013+00:00'
        }));
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Content-Range': `0-${rows.length - 1}/${rows.length}`
        });
        return res.end(JSON.stringify(rows));
      }
      res.writeHead(404);
      return res.end();
    });
    await new Promise((resolve) => mockDb.listen(0, '127.0.0.1', resolve));
    try {
      process.env.SUPABASE_URL = `http://127.0.0.1:${mockDb.address().port}`;
      process.env.SUPABASE_SERVICE_ROLE_KEY = 'synthetic-local-service-role-key-0123456789';
      _resetSupabaseClientForTesting();

      const projOk = await fetch(`${baseUrl}/work/rainbow-orchard`);
      assert.equal(projOk.status, 200);
      assert.match(projOk.headers.get('content-type'), /text\/html/);
      assert.equal(projOk.headers.get('cache-control'), 'public, max-age=0, s-maxage=60, stale-while-revalidate=300');
    } finally {
      await new Promise((resolve) => mockDb.close(resolve));
      process.env.SUPABASE_URL = prevUrl;
      process.env.SUPABASE_SERVICE_ROLE_KEY = prevKey;
      _resetSupabaseClientForTesting();
    }

    const resStart = await fetch(`${baseUrl}/start`);
    assert.equal(resStart.status, 404);
    assert.equal(resStart.headers.get('cache-control'), 'no-store');
    assert.doesNotMatch(resStart.headers.get('content-type') || '', /text\/html/);
  });

  await t.test('TEST-10: Server delivers /admin with private no-store headers', async () => {
    const res = await fetch(`${baseUrl}/admin`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('cache-control'), /private/);
    assert.match(res.headers.get('cache-control'), /no-store/);
  });

  // 3. API CACHE-CONTROL VERIFICATION
  await t.test('TEST-11: GET /api/v1/load returns 503 no-store when unconfigured and 200 60s SWR when healthy DB is available', async () => {
    const { _resetSupabaseClientForTesting } = await import('../src/config/supabase.js');
    const { TEST_PROJECTS } = await import('./fixtures/projects.fixture.js');
    const prevUrl = process.env.SUPABASE_URL;
    const prevKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

    // A. Unconfigured DB-only contract: 503 no-store (zero defaultProjects fallback)
    process.env.SUPABASE_URL = '';
    process.env.SUPABASE_SERVICE_ROLE_KEY = '';
    _resetSupabaseClientForTesting();
    const unconfRes = await fetch(`${baseUrl}/api/v1/load`);
    assert.equal(unconfRes.status, 503);
    assert.equal(unconfRes.headers.get('cache-control'), 'no-store');

    // B. Healthy configured loopback Supabase PostgREST mock: 200 60s shared CDN cache + SWR
    let mode = 'healthy';
    const mockDb = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1');
      if (u.pathname === '/rest/v1/mondo_projects') {
        const rows = TEST_PROJECTS.slice(0, 2).map((p) => ({
          id: p.id,
          slug: p.slug,
          data: JSON.stringify(p),
          updated_at: '2026-12-20T02:42:51.846013+00:00'
        }));
        if (mode === 'partial') {
          rows.push({ id: 'bad', slug: 'bad', data: '{corrupt', updated_at: '2026-12-20T02:42:51.846013+00:00' });
        }
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Content-Range': `0-${rows.length - 1}/${rows.length}`
        });
        return res.end(JSON.stringify(rows));
      }
      if (u.pathname === '/rest/v1/mondo_settings') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end('[]');
      }
      res.writeHead(404);
      return res.end();
    });
    await new Promise((resolve) => mockDb.listen(0, '127.0.0.1', resolve));
    try {
      process.env.SUPABASE_URL = `http://127.0.0.1:${mockDb.address().port}`;
      process.env.SUPABASE_SERVICE_ROLE_KEY = 'synthetic-local-service-role-key-0123456789';
      _resetSupabaseClientForTesting();

      const res = await fetch(`${baseUrl}/api/v1/load`);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('cache-control'), 'public, s-maxage=60, stale-while-revalidate=300');
      const body = await res.json();
      assert.equal(body.ok, true);
      assert.ok(Array.isArray(body.projects), 'projects array must be returned');
      assert.equal(body.projects.length, 2);
      assert.ok(body.settings, 'settings object must be returned');

      // C. Partial catalog: 200 no-store
      mode = 'partial';
      const partialRes = await fetch(`${baseUrl}/api/v1/load`);
      assert.equal(partialRes.status, 200);
      assert.equal(partialRes.headers.get('cache-control'), 'no-store');
      const partialBody = await partialRes.json();
      assert.equal(partialBody.projectsStatus, 'partial');
    } finally {
      await new Promise((resolve) => mockDb.close(resolve));
      process.env.SUPABASE_URL = prevUrl;
      process.env.SUPABASE_SERVICE_ROLE_KEY = prevKey;
      _resetSupabaseClientForTesting();
    }
  });

  await t.test('TEST-12: Private API endpoints return private, uncacheable headers and removed enquiries returns 404', async () => {
    const resSession = await fetch(`${baseUrl}/api/v1/session`);
    assert.match(resSession.headers.get('cache-control'), /private/);
    assert.match(resSession.headers.get('cache-control'), /no-store/);

    const resEnquiries = await fetch(`${baseUrl}/api/v1/enquiries`);
    assert.equal(resEnquiries.status, 404);
    assert.match(resEnquiries.headers.get('cache-control'), /no-store/);
  });

  // 4. BUILD ARTIFACT SAFETY & PRUNING VERIFICATION
  await t.test('TEST-13: public/dist contains zero stale, unreferenced historical hashed bundles', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(distDir, 'manifest.json'), 'utf8'));
    const activeFiles = new Set(['manifest.json']);

    for (const b of Object.values(manifest.bundles)) {
      if (b.canonical) activeFiles.add(path.basename(b.canonical));
      if (b.hashed) activeFiles.add(path.basename(b.hashed));
    }

    const cssFiles = fs.readdirSync(path.join(distDir, 'css'));
    for (const f of cssFiles) {
      assert.ok(activeFiles.has(f), `Unexpected CSS file in dist: ${f}`);
    }

    const jsFiles = fs.readdirSync(path.join(distDir, 'js'));
    for (const f of jsFiles) {
      assert.ok(activeFiles.has(f), `Unexpected JS file in dist: ${f}`);
    }

    // Verify exactly 1 CSS canonical + 1 CSS hashed
    assert.equal(cssFiles.length, 2, 'Must have exactly 2 CSS bundles in public/dist/css');
    // Verify exactly 5 JS canonical + 5 JS hashed (work.bundle removed in FIX-02)
    assert.equal(jsFiles.length, 10, 'Must have exactly 10 JS bundles in public/dist/js');
  });

  await t.test('TEST-14: Service Worker transition allowlist assets are all reachable with safe headers', async () => {
    const allowlist = [
      '/assets/intro/mondo-white.png',
      '/css/style.css',
      '/js/site.js',
      '/assets/mondo-wordmark.svg',
      '/assets/facet-button-left.svg',
      '/assets/facet-button-right.svg',
      '/assets/facet-button-secondary-left.svg',
      '/assets/facet-button-sec.svg',
      '/assets/mondo-mark.webp'
    ];

    for (const assetPath of allowlist) {
      const res = await fetch(`${baseUrl}${assetPath}`);
      assert.equal(res.status, 200, `Allowlist asset ${assetPath} must be accessible (200)`);
      const cc = res.headers.get('cache-control');
      assert.ok(cc, `Allowlist asset ${assetPath} must have Cache-Control header`);
      assert.ok(!cc.includes('no-store'), `Allowlist asset ${assetPath} must not be no-store`);
    }
  });

  await t.test('TEST-15: DEFAULT_HYBRID_PILOT_ENABLED remains strictly false', () => {
    assert.equal(DEFAULT_HYBRID_PILOT_ENABLED, false);
  });

  await t.test('teardown: close server', async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
  });
});
