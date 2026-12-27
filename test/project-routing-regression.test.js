import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import app from '../server.js';
import { getSlugFromPath } from '../public/js/features/project/project-page.js';
import { TEST_PROJECTS } from './fixtures/projects.fixture.js';
import { DEFAULT_HYBRID_PILOT_ENABLED, isHybridPilotEnabled } from '../public/js/features/navigation/coordinator-binding.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

const VALID_PROJECT_SLUGS = [
  'rainbow-orchard',
  'cat-battle',
  'cosmic-egg',
  'dragon-escape',
  'legendary-orchard'
];

test('P0 Project Routing Regression: vercel.json cleanUrls & rewrite contract', () => {
  const vercelJsonPath = path.join(rootDir, 'vercel.json');
  assert.ok(fs.existsSync(vercelJsonPath), 'vercel.json must exist');

  const vercelConfig = JSON.parse(fs.readFileSync(vercelJsonPath, 'utf8'));
  assert.equal(vercelConfig.cleanUrls, true, 'cleanUrls must be true');
  assert.ok(Array.isArray(vercelConfig.rewrites), 'rewrites must be an array');

  // Verify that with cleanUrls: true, NO rewrite destination ends with .html
  for (const rule of vercelConfig.rewrites) {
    if (typeof rule.destination === 'string') {
      assert.equal(
        rule.destination.endsWith('.html'),
        false,
        `Rewrite destination must NOT end in .html when cleanUrls is true: ${rule.source} -> ${rule.destination}`
      );
    }
  }

  // Specifically verify the /work/:slug and /sitemap.xml SEO rules
  const projectRewrite = vercelConfig.rewrites.find((r) => r.source === '/work/:slug');
  assert.ok(projectRewrite, 'Rewrite rule for /work/:slug must exist');
  assert.equal(
    projectRewrite.destination,
    '/api/seo?__seo_route=project&__seo_slug=:slug',
    'Destination for /work/:slug must route through api/seo.js for initial-HTML metadata and HTTP status parity'
  );

  const sitemapRewrite = vercelConfig.rewrites.find((r) => r.source === '/sitemap.xml');
  assert.ok(sitemapRewrite, 'Rewrite rule for /sitemap.xml must exist');
  assert.equal(sitemapRewrite.destination, '/api/seo?__seo_route=sitemap');

  // Verify clean URL target exists on disk in public and standalone archive is removed
  const targetHtmlPath = path.join(rootDir, 'public', 'work', 'project.html');
  assert.ok(
    fs.existsSync(targetHtmlPath),
    'Clean URL /work/project must correspond to public/work/project.html on disk'
  );
  assert.equal(
    fs.existsSync(path.join(rootDir, 'public', 'work', 'index.html')),
    false,
    'Standalone /work archive HTML must remain removed (MAINTENANCE-04A-FIX-02)'
  );
  assert.ok(Array.isArray(vercelConfig.redirects), 'redirects must be an array');
  for (const src of ['/work', '/work/', '/work/index.html', '/work/index']) {
    const redir = vercelConfig.redirects.find((r) => r.source === src);
    assert.ok(redir, `vercel.json must redirect legacy archive route ${src}`);
    assert.equal(redir.destination, '/#work');
    assert.equal(redir.permanent, true);
  }
  assert.equal(
    vercelConfig.redirects.some((r) => String(r.source || '').includes(':slug')),
    false,
    'Legacy archive redirects must never match /work/:slug'
  );
});

test('P0 Project Routing Regression: Hybrid Navigation lockdown strictly maintained', () => {
  assert.equal(
    DEFAULT_HYBRID_PILOT_ENABLED,
    false,
    'DEFAULT_HYBRID_PILOT_ENABLED must remain false in production runtime'
  );
  assert.equal(
    isHybridPilotEnabled(),
    false,
    'isHybridPilotEnabled() without explicit local opt-in must evaluate to false'
  );
  // Non-local hostnames must strictly reject opt-in
  const mockProdWin = {
    location: { hostname: 'mondo-studio.vercel.app', search: '?hybrid=1' },
    sessionStorage: { getItem: () => '1' }
  };
  assert.equal(
    isHybridPilotEnabled({ window: mockProdWin }),
    false,
    'isHybridPilotEnabled() on production hostname must evaluate to false even with ?hybrid=1'
  );
});

test('P0 Project Routing Regression: pure getSlugFromPath helper accuracy', () => {
  for (const slug of VALID_PROJECT_SLUGS) {
    assert.equal(
      getSlugFromPath(`/work/${slug}`),
      slug,
      `getSlugFromPath(/work/${slug}) must resolve to ${slug}`
    );
    assert.equal(
      getSlugFromPath(`/work/${slug}/`),
      slug,
      `getSlugFromPath with trailing slash /work/${slug}/ must resolve to ${slug}`
    );
  }

  // Legacy fallback via search parameter
  assert.equal(
    getSlugFromPath('/work/project.html', '?slug=rainbow-orchard'),
    'rainbow-orchard',
    'getSlugFromPath must support ?slug= query param on project.html'
  );

  // Verify all 5 migrated fixture slugs are valid complete project records
  for (const slug of VALID_PROJECT_SLUGS) {
    const proj = TEST_PROJECTS.find((p) => p.slug === slug);
    assert.ok(proj, `Migrated project fixture for slug "${slug}" must exist`);
    assert.ok(proj.title, `Project "${slug}" must have a title`);
    assert.ok(proj.description, `Project "${slug}" must have a description`);
    assert.ok(proj.objective, `Project "${slug}" must have an objective`);
    assert.ok(proj.hook, `Project "${slug}" must have a hook`);
  }
});

test('P0 Project Routing Regression: Express server route-to-document delivery', async (t) => {
  const { _resetSupabaseClientForTesting } = await import('../src/config/supabase.js');
  const prevUrl = process.env.SUPABASE_URL;
  const prevKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  const mockRows = TEST_PROJECTS.map((p) => ({
    id: p.id,
    slug: p.slug,
    data: JSON.stringify(p),
    updated_at: '2026-12-20T00:00:00.000Z'
  }));
  const mockDb = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname === '/rest/v1/mondo_projects') {
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Content-Range': `0-${mockRows.length - 1}/${mockRows.length}`
      });
      return res.end(JSON.stringify(mockRows));
    }
    res.writeHead(404);
    return res.end();
  });
  await new Promise((resolve) => mockDb.listen(0, '127.0.0.1', resolve));
  process.env.SUPABASE_URL = `http://127.0.0.1:${mockDb.address().port}`;
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'synthetic-routing-service-role-key-0123456789';
  _resetSupabaseClientForTesting();

  let server;
  let baseUrl;

  await new Promise((resolve) => {
    server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      baseUrl = `http://127.0.0.1:${port}`;
      resolve();
    });
  });

  t.after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    await new Promise((resolve) => mockDb.close(resolve));
    if (prevUrl !== undefined) process.env.SUPABASE_URL = prevUrl;
    else delete process.env.SUPABASE_URL;
    if (prevKey !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = prevKey;
    else delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    _resetSupabaseClientForTesting();
  });

  for (const slug of VALID_PROJECT_SLUGS) {
    const fixture = TEST_PROJECTS.find((p) => p.slug === slug);
    await t.test(`Route /work/${slug} delivers Project Details HTML with project-specific SEO metadata, NOT Homepage`, async () => {
      const res = await fetch(`${baseUrl}/work/${slug}`);
      assert.equal(res.status, 200, `HTTP status must be 200 for /work/${slug}`);
      assert.match(res.headers.get('content-type'), /text\/html/);

      const html = await res.text();

      // Document identity & SEO metadata assertions
      assert.match(html, new RegExp(`<title>${fixture.title} — MONDO<\\/title>`), 'Page title must match project title');
      assert.match(html, new RegExp(`<link rel="canonical" href="https://www\\.mondo-studio\\.org/work/${slug}" />`));
      assert.match(html, /id="project-main"/, 'Must contain #project-main container');
      assert.match(html, /id="project-intro-wrap"/, 'Must contain #project-intro-wrap');
      assert.match(html, /id="project-media"/, 'Must contain #project-media');
      assert.match(html, /id="project-story"/, 'Must contain #project-story');
      assert.match(html, /id="explore-grid"/, 'Must contain #explore-grid');
      assert.match(html, /src="\/dist\/js\/project\.bundle\.js"/, 'Must load compiled project.bundle.js module');

      // STRICT NEGATIVE ASSERTIONS: Must NEVER contain Homepage Hero
      assert.doesNotMatch(html, /Make your<br \/>game the<br \/><span>next click\.<\/span>/, 'Must NOT contain Homepage hero headline');
      assert.doesNotMatch(html, /class="hero"/, 'Must NOT contain Homepage .hero class');
      assert.doesNotMatch(html, /src="\/(?:dist\/)?js\/home(?:\.bundle)?\.js"/, 'Must NOT load home.js or home.bundle.js');
    });
  }

  await t.test('Unknown project slug returns HTTP 404 with Project Details template (noindex), NOT Homepage', async () => {
    const res = await fetch(`${baseUrl}/work/non-existent-mystery-slug-xyz`);
    assert.equal(res.status, 404);
    assert.match(res.headers.get('content-type'), /text\/html/);
    assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow');

    const html = await res.text();
    assert.match(html, /<title>Project not found — MONDO<\/title>/);
    assert.match(html, /<meta name="robots" content="noindex, nofollow" \/>/);
    assert.doesNotMatch(html, /rel="canonical"/i);
    assert.match(html, /id="project-main"/);
    assert.match(html, /id="project-error-host"/);
    assert.doesNotMatch(html, /Make your<br \/>game the<br \/><span>next click\.<\/span>/);
    assert.doesNotMatch(html, /src="\/(?:dist\/)?js\/home(?:\.bundle)?\.js"/);
  });

  await t.test('Non-project routes retain their expected document identities', async () => {
    // Homepage
    const homeRes = await fetch(`${baseUrl}/`);
    assert.equal(homeRes.status, 200);
    const homeHtml = await homeRes.text();
    assert.match(homeHtml, /<title>MONDO — Game Creative Studio<\/title>/);
    assert.match(homeHtml, /src="\/dist\/js\/home\.bundle\.js"/);

    // Legacy standalone /work archive redirects permanently to /#work (preserving query params)
    for (const [legacyPath, expectedLocation] of [
      ['/work', '/#work'],
      ['/work/', '/#work'],
      ['/work/index', '/#work'],
      ['/work/index.html', '/#work'],
      ['/work?utm_source=legacy&ref=1', '/?utm_source=legacy&ref=1#work']
    ]) {
      const workRes = await fetch(`${baseUrl}${legacyPath}`, { redirect: 'manual' });
      assert.equal(workRes.status, 301, `${legacyPath} must return 301 redirect`);
      assert.equal(workRes.headers.get('location'), expectedLocation, `${legacyPath} redirect target mismatch`);
    }

    // Removed start enquiry route returns 404 without application HTML
    const startRes = await fetch(`${baseUrl}/start`);
    assert.equal(startRes.status, 404);
    const startBody = await startRes.text();
    assert.doesNotMatch(startBody, /<!doctype html>|<form\b|id="enquiry-form"/i);

    // Privacy
    const privRes = await fetch(`${baseUrl}/privacy`);
    assert.equal(privRes.status, 200);
    const privHtml = await privRes.text();
    assert.match(privHtml, /<title>Privacy notice — MONDO<\/title>/);
  });
});
