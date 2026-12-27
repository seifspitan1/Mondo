/**
 * MAINTENANCE-03 — Official Domain, SEO & Search Readiness Suite.
 *
 * Covers isolated offline verification of:
 * - Static public HTML indexing, canonical URLs, Open Graph, and Twitter/X metadata
 * - Admin & internal template noindex / X-Robots-Tag exclusion
 * - Genuine /robots.txt response and exclusions
 * - Dynamic /sitemap.xml generation, XML escaping, deduplication, lastmod accuracy, 503 fail-closed
 * - Dynamic /work/:slug initial-HTML metadata (no JS required), published/unpublished/missing/DB-unavailable/partial handling
 * - Method guards (GET/HEAD allowed, others 405) & invalid slug rejection
 * - Service Worker non-interception & Vercel configuration parity
 */

import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import app from '../server.js';
import { _resetSupabaseClientForTesting } from '../src/config/supabase.js';
import { ENFORCED_CSP } from '../src/utils/security-headers.js';
import {
  CANONICAL_ORIGIN,
  DEFAULT_OG_IMAGE_URL,
  isValidProjectSlug,
  escapeHtml,
  escapeXml,
  normalizeMetaDescription,
  buildCanonicalUrl,
  resolveAbsoluteOgImageUrl,
  formatLastMod,
  buildProjectHeadMarkup,
  buildSitemapXml
} from '../src/utils/seo.js';
import seoHandler, {
  SEO_READ_TIMEOUT_MS,
  resolveSeoDispatch,
  handleSitemapRequest,
  handleProjectDocumentRequest
} from '../api/seo.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

const SAVED_ENV = {
  SUPABASE_URL: process.env.SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY
};

afterEach(() => {
  if (SAVED_ENV.SUPABASE_URL === undefined) delete process.env.SUPABASE_URL;
  else process.env.SUPABASE_URL = SAVED_ENV.SUPABASE_URL;
  if (SAVED_ENV.SUPABASE_SERVICE_ROLE_KEY === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  else process.env.SUPABASE_SERVICE_ROLE_KEY = SAVED_ENV.SUPABASE_SERVICE_ROLE_KEY;
  _resetSupabaseClientForTesting();
});

function createFixtureServer(rows) {
  return http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname === '/rest/v1/mondo_projects') {
      const total = rows.length;
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Content-Range': total > 0 ? `0-${total - 1}/${total}` : '*/0'
      });
      return res.end(JSON.stringify(rows));
    }
    res.writeHead(404);
    return res.end();
  });
}

function makeRes() {
  const headers = {};
  const state = { statusCode: 200, body: undefined, ended: false, headers };
  return {
    state,
    setHeader(k, v) { headers[String(k).toLowerCase()] = v; },
    getHeader(k) { return headers[String(k).toLowerCase()]; },
    status(c) { state.statusCode = c; return this; },
    json(p) { state.body = p; state.ended = true; return this; },
    send(p) { state.body = p; state.ended = true; return this; },
    end() { state.ended = true; return this; }
  };
}

function extractTagContent(html, regex) {
  const m = html.match(regex);
  return m ? m[1] : null;
}

const FIXTURE_PROJECTS = [
  {
    id: 'p-cat',
    slug: 'cat-battle',
    title: 'Cat Battles',
    category: 'Thumbnails',
    image: '/assets/cat-battle.webp',
    imageSmall: '/assets/cat-battle-small.webp',
    imageWidth: 1600,
    imageHeight: 900,
    imageSmallWidth: 800,
    video: '',
    description: 'Big personalities, one decisive moment. A playful arena concept.',
    objective: '',
    hook: '',
    role: '',
    published: true,
    featured: true,
    concept: false,
    order: 0
  },
  {
    id: 'p-escaped',
    slug: 'escape-check',
    title: 'Hero "Quest" & <Trials> \'26',
    category: 'Thumbnails',
    image: '/media/127c3f17-9dd9-4de2-9b82-aa3cff812f80.webp',
    imageWidth: 1600,
    imageHeight: 900,
    video: '',
    description: 'Testing <script>alert(1)</script> & "quotes" in \'metadata\'.',
    objective: '',
    hook: '',
    role: '',
    published: true,
    featured: false,
    concept: false,
    order: 1
  },
  {
    id: 'p-draft',
    slug: 'secret-draft',
    title: 'Confidential Unreleased Game',
    category: 'Thumbnails',
    image: '/assets/cosmic-egg.webp',
    imageWidth: 1600,
    imageHeight: 900,
    video: '',
    description: 'Private draft description that must never leak.',
    objective: '',
    hook: '',
    role: '',
    published: false,
    featured: false,
    concept: false,
    order: 2
  }
];

describe('MAINTENANCE-03 — Pure SEO helpers, URL normalization, and escaping', () => {
  it('normalizes canonical URLs exclusively onto https://www.mondo-studio.org without tracking params or fragments', () => {
    assert.equal(buildCanonicalUrl('/'), 'https://www.mondo-studio.org/');
    assert.equal(buildCanonicalUrl('/work/'), 'https://www.mondo-studio.org/work');
    assert.equal(buildCanonicalUrl('/work?utm_source=x#top'), 'https://www.mondo-studio.org/work');
    assert.equal(buildCanonicalUrl('/privacy/'), 'https://www.mondo-studio.org/privacy');
    assert.equal(buildCanonicalUrl('/work/cat-battle/?ref=abc#hero'), 'https://www.mondo-studio.org/work/cat-battle');
  });

  it('validates project slugs strictly and rejects reserved template filenames and traversal', () => {
    assert.equal(isValidProjectSlug('cat-battle'), true);
    assert.equal(isValidProjectSlug('a1-b2'), true);
    assert.equal(isValidProjectSlug('project'), false);
    assert.equal(isValidProjectSlug('index'), false);
    assert.equal(isValidProjectSlug('Cat-Battle'), false);
    assert.equal(isValidProjectSlug('../secret'), false);
    assert.equal(isValidProjectSlug('cat_battle'), false);
    assert.equal(isValidProjectSlug('cat.html'), false);
    assert.equal(isValidProjectSlug(''), false);
    assert.equal(isValidProjectSlug('a'.repeat(101)), false);
  });

  it('resolves OG image URLs to absolute HTTPS and falls back safely on invalid/relative/http schemes', () => {
    assert.deepEqual(resolveAbsoluteOgImageUrl('/assets/cat-battle.webp'), {
      url: 'https://www.mondo-studio.org/assets/cat-battle.webp',
      isCustomProjectImage: true
    });
    assert.deepEqual(resolveAbsoluteOgImageUrl('/media/127c3f17-9dd9-4de2-9b82-aa3cff812f80.webp'), {
      url: 'https://www.mondo-studio.org/media/127c3f17-9dd9-4de2-9b82-aa3cff812f80.webp',
      isCustomProjectImage: true
    });
    assert.deepEqual(resolveAbsoluteOgImageUrl('https://cdn.example.com/cover.webp'), {
      url: 'https://cdn.example.com/cover.webp',
      isCustomProjectImage: true
    });
    for (const bad of ['', 'http://insecure.example/a.png', 'javascript:alert(1)', 'data:image/png;base64,abc', '/assets/../secret.png']) {
      assert.deepEqual(resolveAbsoluteOgImageUrl(bad), {
        url: DEFAULT_OG_IMAGE_URL,
        isCustomProjectImage: false
      });
    }
  });

  it('escapes HTML and XML special characters safely and formats lastmod only when valid', () => {
    assert.equal(escapeHtml('<script>"a" & \'b\'</script>'), '&lt;script&gt;&quot;a&quot; &amp; &#39;b&#39;&lt;/script&gt;');
    assert.equal(escapeXml('<tag attr="1" alt=\'2\'>&ok\x00</tag>'), '&lt;tag attr=&quot;1&quot; alt=&apos;2&apos;&gt;&amp;ok&lt;/tag&gt;');
    assert.equal(formatLastMod('2026-12-20T02:42:51.846013+00:00'), '2026-12-20T02:42:51.846Z');
    assert.equal(formatLastMod('not-a-date'), null);
    assert.equal(formatLastMod(null), null);
    assert.equal(formatLastMod(''), null);

    const longDesc = 'word '.repeat(60).trim();
    const trimmed = normalizeMetaDescription(longDesc, 200);
    assert.ok(trimmed.length <= 200);
    assert.ok(trimmed.endsWith('\u2026'));
  });

  it('builds deduplicated UTF-8 XML sitemap excluding drafts, invalid slugs, and fabricated static lastmod', () => {
    const xml = buildSitemapXml([
      { slug: 'cat-battle', published: true, updatedAt: '2026-12-20T02:42:51.000Z' },
      { slug: 'cat-battle', published: true, updatedAt: '2026-12-21T00:00:00.000Z' },
      { slug: 'secret-draft', published: false, updatedAt: '2026-12-21T00:00:00.000Z' },
      { slug: 'project', published: true, updatedAt: '2026-12-21T00:00:00.000Z' },
      { slug: 'Bad Slug', published: true, updatedAt: '2026-12-21T00:00:00.000Z' },
      { slug: 'no-ts-project', published: true, updatedAt: null }
    ]);

    assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
    assert.equal((xml.match(/<loc>https:\/\/www\.mondo-studio\.org\/work\/cat-battle<\/loc>/g) || []).length, 1);
    assert.ok(xml.includes('<loc>https://www.mondo-studio.org/</loc>'));
    assert.equal(xml.includes('<loc>https://www.mondo-studio.org/work</loc>'), false);
    assert.equal(xml.includes('#work'), false);
    assert.ok(xml.includes('<loc>https://www.mondo-studio.org/privacy</loc>'));
    assert.ok(xml.includes('<lastmod>2026-12-20T02:42:51.000Z</lastmod>'));
    assert.ok(xml.includes('<loc>https://www.mondo-studio.org/work/no-ts-project</loc>'));
    assert.equal((xml.match(/<lastmod>/g) || []).length, 1, 'Only project with valid timestamp may emit <lastmod>');
    assert.equal(xml.includes('secret-draft'), false);
    assert.equal(xml.includes('/admin'), false);
    assert.equal(xml.includes('/api/'), false);
    assert.equal(xml.includes('/media/'), false);
    assert.equal(xml.includes('vercel.app'), false);
    assert.equal(xml.includes('/work/project'), false);
  });

  it('escapes untrusted project title and description in initial HTML head markup', () => {
    const markup = buildProjectHeadMarkup(FIXTURE_PROJECTS[1]);
    assert.equal(markup.includes('<script>alert(1)</script>'), false);
    assert.ok(markup.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert.ok(markup.includes('Hero &quot;Quest&quot; &amp; &lt;Trials&gt; &#39;26 — MONDO'));
    assert.ok(markup.includes('<link rel="canonical" href="https://www.mondo-studio.org/work/escape-check" />'));
    assert.ok(markup.includes('content="https://www.mondo-studio.org/media/127c3f17-9dd9-4de2-9b82-aa3cff812f80.webp"'));
  });
});

describe('MAINTENANCE-03 — Static public HTML metadata & Admin exclusion', () => {
  const staticPages = [
    { file: 'public/index.html', canonical: `${CANONICAL_ORIGIN}/` },
    { file: 'public/privacy/index.html', canonical: `${CANONICAL_ORIGIN}/privacy` }
  ];

  for (const page of staticPages) {
    it(`${page.file} is indexable with absolute canonical, OG, and Twitter/X metadata`, () => {
      const html = fs.readFileSync(path.join(ROOT_DIR, page.file), 'utf8');
      assert.doesNotMatch(html, /content=["'][^"']*noindex/i, `${page.file} must not ship noindex`);
      assert.match(html, /<meta\s+name="robots"\s+content="index, follow"\s*\/>/);
      assert.equal(
        (html.match(/rel="canonical"/gi) || []).length,
        1,
        `${page.file} must declare exactly one canonical link`
      );
      assert.equal(extractTagContent(html, /<link\s+rel="canonical"\s+href="([^"]+)"\s*\/>/), page.canonical);
      assert.equal(extractTagContent(html, /<meta\s+property="og:url"\s+content="([^"]+)"\s*\/>/), page.canonical);
      const ogImage = extractTagContent(html, /<meta\s+property="og:image"\s+content="([^"]+)"\s*\/>/);
      const twImage = extractTagContent(html, /<meta\s+name="twitter:image"\s+content="([^"]+)"\s*\/>/);
      assert.ok(ogImage && ogImage.startsWith(`${CANONICAL_ORIGIN}/`), `${page.file} og:image must be absolute HTTPS`);
      assert.ok(twImage && twImage.startsWith(`${CANONICAL_ORIGIN}/`), `${page.file} twitter:image must be absolute HTTPS`);
      assert.match(html, /<meta\s+property="og:title"\s+content="[^"]+"\s*\/>/);
      assert.match(html, /<meta\s+property="og:description"\s+content="[^"]+"\s*\/>/);
      assert.match(html, /<meta\s+name="twitter:card"\s+content="summary_large_image"\s*\/>/);
    });
  }

  it('public/admin/index.html keeps noindex, nofollow and public/work/project.html has no static noindex', () => {
    const adminHtml = fs.readFileSync(path.join(PUBLIC_DIR, 'admin', 'index.html'), 'utf8');
    assert.match(adminHtml, /<meta\s+name="robots"\s+content="noindex, nofollow"\s*\/>/);
    assert.doesNotMatch(adminHtml, /rel="canonical"/i);

    const projectTemplate = fs.readFileSync(path.join(PUBLIC_DIR, 'work', 'project.html'), 'utf8');
    assert.doesNotMatch(projectTemplate, /content=["'][^"']*noindex/i);
    assert.ok(projectTemplate.includes('<!-- MONDO_SEO_START -->'));
    assert.ok(projectTemplate.includes('<!-- MONDO_SEO_END -->'));
  });
});

describe('MAINTENANCE-03 — Express runtime SEO endpoints, 404/503 semantics, headers & SW isolation', () => {
  it('serves /robots.txt, /sitemap.xml, dynamic /work/:slug metadata, 404 drafts/missing, 503 DB failure, and Admin/template X-Robots-Tag', async () => {
    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const base = `http://127.0.0.1:${server.address().port}`;
    const rows = FIXTURE_PROJECTS.map((p, i) => ({
      id: p.id,
      slug: p.slug,
      data: JSON.stringify(p),
      updated_at: `2026-12-2${i}T12:00:00.000Z`
    }));
    const mockDb = createFixtureServer(rows);
    await new Promise((resolve) => mockDb.listen(0, '127.0.0.1', resolve));

    try {
      // 1. robots.txt (200 text/plain, allows /api/v1/load incl. query variants and noindex docs, blocks private/mutation APIs)
      const robotsRes = await fetch(`${base}/robots.txt`);
      assert.equal(robotsRes.status, 200);
      assert.match(robotsRes.headers.get('content-type') || '', /^text\/plain/i);
      const robotsText = await robotsRes.text();
      assert.doesNotMatch(robotsText, /<!doctype html/i);
      assert.match(robotsText, /User-agent:\s*\*/);
      assert.match(robotsText, /Allow:\s*\//);
      assert.match(robotsText, /Allow:\s*\/api\/v1\/load\$/);
      assert.match(robotsText, /Allow:\s*\/api\/v1\/load\?/);
      assert.match(robotsText, /Disallow:\s*\/api\//);
      assert.equal(/^Disallow:\s*\/admin/m.test(robotsText), false, 'Admin must stay crawlable so Googlebot can read noindex');
      assert.equal(/^Disallow:\s*\/work\/project/m.test(robotsText), false, 'Template must stay crawlable so Googlebot can read X-Robots-Tag: noindex');
      assert.match(robotsText, /Sitemap:\s*https:\/\/www\.mondo-studio\.org\/sitemap\.xml/);

      // /api/v1/load carries X-Robots-Tag: noindex without altering contract or Cache-Control
      process.env.SUPABASE_URL = `http://127.0.0.1:${mockDb.address().port}`;
      process.env.SUPABASE_SERVICE_ROLE_KEY = 'synthetic-seo-test-key-0123456789';
      _resetSupabaseClientForTesting();
      const loadOk = await fetch(`${base}/api/v1/load`);
      assert.equal(loadOk.headers.get('x-robots-tag'), 'noindex');
      assert.equal(loadOk.headers.get('cache-control'), 'public, s-maxage=60, stale-while-revalidate=300');
      const load405 = await fetch(`${base}/api/v1/load`, { method: 'POST' });
      assert.equal(load405.status, 405);
      assert.equal(load405.headers.get('x-robots-tag'), 'noindex');

      // 2. DB unconfigured: sitemap.xml and /work/:slug MUST return 503 (never false 404 or empty authoritative sitemap)
      process.env.SUPABASE_URL = '';
      process.env.SUPABASE_SERVICE_ROLE_KEY = '';
      _resetSupabaseClientForTesting();
      const load503 = await fetch(`${base}/api/v1/load`);
      assert.equal(load503.status, 503);
      assert.equal(load503.headers.get('x-robots-tag'), 'noindex');

      const unconfSitemap = await fetch(`${base}/sitemap.xml`);
      assert.equal(unconfSitemap.status, 503);
      assert.equal(unconfSitemap.headers.get('cache-control'), 'no-store');
      assert.equal(unconfSitemap.headers.get('retry-after'), '60');
      assert.doesNotMatch(await unconfSitemap.text(), /<urlset/i);

      const unconfProj = await fetch(`${base}/work/cat-battle`);
      assert.equal(unconfProj.status, 503);
      assert.equal(unconfProj.headers.get('cache-control'), 'no-store');
      assert.equal(unconfProj.headers.get('retry-after'), '60');
      assert.equal(unconfProj.headers.get('x-robots-tag'), 'noindex, nofollow');
      const unconfProjHtml = await unconfProj.text();
      assert.doesNotMatch(unconfProjHtml, /rel="canonical"/i);
      assert.match(unconfProjHtml, /id="project-main"/);

      // 3. Configured DB: dynamic sitemap.xml reflects published projects only
      process.env.SUPABASE_URL = `http://127.0.0.1:${mockDb.address().port}`;
      process.env.SUPABASE_SERVICE_ROLE_KEY = 'synthetic-seo-test-key-0123456789';
      _resetSupabaseClientForTesting();

      const smRes = await fetch(`${base}/sitemap.xml`);
      assert.equal(smRes.status, 200);
      assert.match(smRes.headers.get('content-type') || '', /^application\/xml/i);
      assert.equal(smRes.headers.get('cache-control'), 'public, s-maxage=60, stale-while-revalidate=300');
      const smXml = await smRes.text();
      assert.ok(smXml.includes('<loc>https://www.mondo-studio.org/</loc>'));
      assert.equal(smXml.includes('<loc>https://www.mondo-studio.org/work</loc>'), false);
      assert.equal(smXml.includes('#work'), false);
      assert.ok(smXml.includes('<loc>https://www.mondo-studio.org/privacy</loc>'));
      assert.ok(smXml.includes('<loc>https://www.mondo-studio.org/work/cat-battle</loc>'));
      assert.ok(smXml.includes('<loc>https://www.mondo-studio.org/work/escape-check</loc>'));
      assert.ok(smXml.includes('<lastmod>2026-12-20T12:00:00.000Z</lastmod>'));
      assert.equal(smXml.includes('secret-draft'), false);

      // Reflects dynamic unpublish immediately when rows change
      rows[0].data = JSON.stringify({ ...FIXTURE_PROJECTS[0], published: false });
      const smAfterUnpub = await fetch(`${base}/sitemap.xml`);
      assert.equal((await smAfterUnpub.text()).includes('cat-battle'), false);
      rows[0].data = JSON.stringify(FIXTURE_PROJECTS[0]);

      // 4. Published project delivers unique metadata in initial HTML (no JS execution)
      const catRes = await fetch(`${base}/work/cat-battle?utm_source=social&foo=1`);
      assert.equal(catRes.status, 200);
      assert.match(catRes.headers.get('content-type') || '', /^text\/html/i);
      assert.equal(catRes.headers.get('cache-control'), 'public, max-age=0, s-maxage=60, stale-while-revalidate=300');
      assert.equal(catRes.headers.get('x-robots-tag'), null);
      assert.equal(catRes.headers.get('content-security-policy'), ENFORCED_CSP);
      const catHtml = await catRes.text();
      assert.match(catHtml, /<title>Cat Battles — MONDO<\/title>/);
      assert.match(catHtml, /<meta name="robots" content="index, follow" \/>/);
      assert.equal(extractTagContent(catHtml, /<link rel="canonical" href="([^"]+)" \/>/), 'https://www.mondo-studio.org/work/cat-battle');
      assert.equal(extractTagContent(catHtml, /<meta property="og:url" content="([^"]+)" \/>/), 'https://www.mondo-studio.org/work/cat-battle');
      assert.equal(extractTagContent(catHtml, /<meta property="og:image" content="([^"]+)" \/>/), 'https://www.mondo-studio.org/assets/cat-battle.webp');
      assert.equal(extractTagContent(catHtml, /<meta name="twitter:image" content="([^"]+)" \/>/), 'https://www.mondo-studio.org/assets/cat-battle.webp');
      assert.equal(catHtml.includes('utm_source'), false);

      // 5. Unpublished draft and missing slug return identical 404 without leaking draft metadata
      const draftRes = await fetch(`${base}/work/secret-draft`);
      const missRes = await fetch(`${base}/work/does-not-exist`);
      assert.equal(draftRes.status, 404);
      assert.equal(missRes.status, 404);
      assert.equal(draftRes.headers.get('x-robots-tag'), 'noindex, nofollow');
      assert.equal(missRes.headers.get('x-robots-tag'), 'noindex, nofollow');
      assert.equal(draftRes.headers.get('cache-control'), 'no-store');
      assert.equal(missRes.headers.get('cache-control'), 'no-store');
      const draftHtml = await draftRes.text();
      const missHtml = await missRes.text();
      assert.equal(draftHtml, missHtml, 'Unpublished and missing slugs must return identical 404 bodies');
      assert.equal(draftHtml.includes('Confidential Unreleased Game'), false);
      assert.equal(draftHtml.includes('Private draft description'), false);
      assert.doesNotMatch(draftHtml, /rel="canonical"/i);

      // 6. Admin and internal /work/project template carry X-Robots-Tag: noindex, nofollow
      for (const excluded of ['/admin', '/admin/', '/work/project', '/work/project.html']) {
        const res = await fetch(`${base}${excluded}`);
        assert.equal(res.status, 200, `${excluded} expected 200`);
        assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow', `${excluded} must send X-Robots-Tag: noindex, nofollow`);
      }

      // 7. HEAD & 405 enforcement
      const headSm = await fetch(`${base}/sitemap.xml`, { method: 'HEAD' });
      assert.equal(headSm.status, 200);
      assert.equal(await headSm.text(), '');
      const postSm = await fetch(`${base}/sitemap.xml`, { method: 'POST' });
      assert.equal(postSm.status, 405);
      assert.equal(postSm.headers.get('allow'), 'GET, HEAD');

      const postProj = await fetch(`${base}/work/cat-battle`, { method: 'POST' });
      assert.equal(postProj.status, 405);
      assert.equal(postProj.headers.get('allow'), 'GET, HEAD');

      // 8. Invalid slug returns 404 with no DB leakage
      const badSlugRes = await fetch(`${base}/work/BAD_SLUG`);
      assert.equal(badSlugRes.status, 404);
      assert.equal(badSlugRes.headers.get('x-robots-tag'), 'noindex, nofollow');
    } finally {
      await new Promise((resolve) => server.close(resolve));
      await new Promise((resolve) => mockDb.close(resolve));
    }
  });

  it('fails closed with 503 on partial catalogs for both sitemap and missing slug lookup', async () => {
    const partialLoader = async () => ({
      projects: [{ ...FIXTURE_PROJECTS[0], updatedAt: '2026-12-20T00:00:00.000Z' }],
      status: 'partial',
      invalidCount: 1
    });

    const smRes = makeRes();
    await handleSitemapRequest({ method: 'GET' }, smRes, { loadPublishedProjects: partialLoader });
    assert.equal(smRes.state.statusCode, 503);
    assert.equal(smRes.state.headers['cache-control'], 'no-store');
    assert.equal(smRes.state.headers['retry-after'], '60');

    const missRes = makeRes();
    await handleProjectDocumentRequest({ method: 'GET' }, missRes, 'maybe-corrupt-row', { loadPublishedProjects: partialLoader });
    assert.equal(missRes.state.statusCode, 503);
    assert.equal(missRes.state.headers['cache-control'], 'no-store');
    assert.equal(missRes.state.headers['x-robots-tag'], 'noindex, nofollow');

    const hitRes = makeRes();
    await handleProjectDocumentRequest({ method: 'GET' }, hitRes, 'cat-battle', { loadPublishedProjects: partialLoader });
    assert.equal(hitRes.state.statusCode, 200);
    assert.equal(hitRes.state.headers['cache-control'], 'no-store');

    // Direct /api/seo without valid route returns 404 noindex
    const unknownRoute = makeRes();
    await seoHandler({ method: 'GET', url: '/api/seo', query: {} }, unknownRoute);
    assert.equal(unknownRoute.state.statusCode, 404);
    assert.equal(unknownRoute.state.headers['x-robots-tag'], 'noindex, nofollow');

    // Array / duplicate internal query parameter injection fails closed with 404
    const arrSlug = makeRes();
    await seoHandler(
      { method: 'GET', url: '/api/seo?__seo_route=project&__seo_slug=cat-battle&__seo_slug=evil', query: { __seo_route: 'project', __seo_slug: ['cat-battle', 'evil'] } },
      arrSlug
    );
    assert.equal(arrSlug.state.statusCode, 404);
    assert.equal(arrSlug.state.headers['x-robots-tag'], 'noindex, nofollow');
  });

  it('evaluates robots.txt longest-match rules (RFC 9309) for rendering, noindex discovery, and private API exclusion', () => {
    const raw = fs.readFileSync(path.join(PUBLIC_DIR, 'robots.txt'), 'utf8');
    const rules = [];
    for (const line of raw.split(/\r?\n/)) {
      const m = /^(Allow|Disallow):\s*(.+)$/i.exec(line.trim());
      if (m) rules.push({ allow: m[1].toLowerCase() === 'allow', pattern: m[2].trim() });
    }
    const isAllowed = (target) => {
      let best = null;
      for (const r of rules) {
        const anchored = r.pattern.endsWith('$');
        const body = anchored ? r.pattern.slice(0, -1) : r.pattern;
        const matched = anchored ? target === body : target.startsWith(body);
        if (!matched) continue;
        if (!best || r.pattern.length > best.pattern.length || (r.pattern.length === best.pattern.length && r.allow)) {
          best = r;
        }
      }
      return best ? best.allow : true;
    };

    for (const allowed of [
      '/', '/work', '/work/cat-battle', '/privacy',
      '/admin', '/admin/', '/work/project', '/work/project.html',
      '/media/127c3f17-9dd9-4de2-9b82-aa3cff812f80.webp',
      '/_vercel/insights/script.js',
      '/api/v1/load', '/api/v1/load?v=1', '/api/v1/load?foo=bar&baz=2'
    ]) {
      assert.equal(isAllowed(allowed), true, `Expected robots.txt to ALLOW ${allowed}`);
    }

    for (const blocked of [
      '/api/', '/api/seo', '/api/v1/load-extra', '/api/v1/loading',
      '/api/v1/session', '/api/v1/login', '/api/v1/logout',
      '/api/v1/save', '/api/v1/delete', '/api/v1/upload',
      '/api/v1/upload-url', '/api/v1/upload-confirm', '/api/v1/events'
    ]) {
      assert.equal(isAllowed(blocked), false, `Expected robots.txt to DISALLOW ${blocked}`);
    }
  });

  it('prevents rewrite query parameter override, enforces upstream timeout 503, guarantees 1 DB query per request, and avoids cross-project cache leakage', async () => {
    // 1. Dispatch immunity checks
    assert.deepEqual(resolveSeoDispatch({ url: '/sitemap.xml?route=project&slug=cat-battle&__seo_route=project&__seo_slug=cat-battle', query: {} }), { kind: 'sitemap' });
    assert.deepEqual(resolveSeoDispatch({ url: '/work/cat-battle?route=sitemap&slug=escape-check&__seo_route=sitemap&__seo_slug=escape-check', query: {} }), { kind: 'project', slug: 'cat-battle' });
    assert.deepEqual(resolveSeoDispatch({ url: '/api/seo?__seo_route=sitemap&route=project&slug=cat-battle', query: { __seo_route: 'sitemap', route: 'project', slug: 'cat-battle' } }), { kind: 'sitemap' });
    assert.deepEqual(resolveSeoDispatch({ url: '/api/seo?__seo_route=project&__seo_slug=cat-battle&route=sitemap&slug=escape-check', query: { __seo_route: 'project', __seo_slug: 'cat-battle', route: 'sitemap', slug: 'escape-check' } }), { kind: 'project', slug: 'cat-battle' });
    assert.deepEqual(resolveSeoDispatch({ url: '/api/seo?__seo_route=sitemap&__seo_slug=cat-battle', query: { __seo_route: 'sitemap', __seo_slug: 'cat-battle' } }), { kind: 'invalid' });
    assert.deepEqual(resolveSeoDispatch({ url: '/api/seo?__seo_route=project&__seo_route=sitemap&__seo_slug=cat-battle', query: { __seo_route: ['project', 'sitemap'], __seo_slug: 'cat-battle' } }), { kind: 'invalid' });
    assert.deepEqual(resolveSeoDispatch({ url: '/api/seo?__seo_route=project&__seo_slug=cat-battle&__seo_slug=escape-check', query: { __seo_route: 'project', __seo_slug: ['cat-battle', 'escape-check'] } }), { kind: 'invalid' });

    // 2. Upstream timeout returns clean 503 with Retry-After: 60 and noindex
    assert.equal(SEO_READ_TIMEOUT_MS, 5000);
    const hangingLoader = () => new Promise(() => {});
    const smTimeoutRes = makeRes();
    await handleSitemapRequest({ method: 'GET' }, smTimeoutRes, { loadPublishedProjects: hangingLoader, timeoutMs: 25 });
    assert.equal(smTimeoutRes.state.statusCode, 503);
    assert.equal(smTimeoutRes.state.headers['cache-control'], 'no-store');
    assert.equal(smTimeoutRes.state.headers['retry-after'], '60');

    const projTimeoutRes = makeRes();
    await handleProjectDocumentRequest({ method: 'GET' }, projTimeoutRes, 'cat-battle', { loadPublishedProjects: hangingLoader, timeoutMs: 25 });
    assert.equal(projTimeoutRes.state.statusCode, 503);
    assert.equal(projTimeoutRes.state.headers['cache-control'], 'no-store');
    assert.equal(projTimeoutRes.state.headers['retry-after'], '60');
    assert.equal(projTimeoutRes.state.headers['x-robots-tag'], 'noindex, nofollow');

    // 3. Single DB query per uncached project request + cold/warm timing + zero cross-project leakage
    let dbQueries = 0;
    const rows = FIXTURE_PROJECTS.map((p, i) => ({
      id: p.id,
      slug: p.slug,
      data: JSON.stringify(p),
      updated_at: `2026-12-2${i}T12:00:00.000Z`
    }));
    const mockDb = createFixtureServer(rows);
    mockDb.on('request', (req) => {
      if (req.url && req.url.startsWith('/rest/v1/mondo_projects')) dbQueries++;
    });
    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    await new Promise((resolve) => mockDb.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    process.env.SUPABASE_URL = `http://127.0.0.1:${mockDb.address().port}`;
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'synthetic-seo-perf-key-0123456789';
    _resetSupabaseClientForTesting();

    try {
      const t0 = performance.now();
      const coldRes = await fetch(`${base}/work/cat-battle`);
      const coldMs = performance.now() - t0;
      assert.equal(coldRes.status, 200);
      assert.equal(dbQueries, 1, 'Expected exactly 1 DB query per uncached project request');
      const coldHtml = await coldRes.text();
      assert.match(coldHtml, /<title>Cat Battles — MONDO<\/title>/);

      dbQueries = 0;
      const t1 = performance.now();
      const [rA, rB, rMiss] = await Promise.all([
        fetch(`${base}/work/cat-battle`),
        fetch(`${base}/work/escape-check`),
        fetch(`${base}/work/does-not-exist`)
      ]);
      const warmBatchMs = performance.now() - t1;
      assert.equal(dbQueries, 3, 'Expected exactly 1 DB query per concurrent uncached project request');
      assert.equal(rA.status, 200);
      assert.equal(rB.status, 200);
      assert.equal(rMiss.status, 404);
      const [hA, hB, hMiss] = await Promise.all([rA.text(), rB.text(), rMiss.text()]);
      assert.equal(extractTagContent(hA, /<link rel="canonical" href="([^"]+)" \/>/), 'https://www.mondo-studio.org/work/cat-battle');
      assert.equal(extractTagContent(hB, /<link rel="canonical" href="([^"]+)" \/>/), 'https://www.mondo-studio.org/work/escape-check');
      assert.equal(hA.includes('escape-check'), false);
      assert.equal(hB.includes('cat-battle'), false);
      assert.doesNotMatch(hMiss, /rel="canonical"/i);
      assert.ok(Number.isFinite(coldMs) && Number.isFinite(warmBatchMs));
      console.log(`SEO_LOCAL_LOOPBACK_TIMING coldMs=${coldMs.toFixed(2)} concurrentBatch3Ms=${warmBatchMs.toFixed(2)}`);
    } finally {
      await new Promise((resolve) => server.close(resolve));
      await new Promise((resolve) => mockDb.close(resolve));
    }
  });

  it('keeps SEO endpoints outside Service Worker allowlist and vercel.json free of broad catch-all rewrites', () => {
    const sw = fs.readFileSync(path.join(PUBLIC_DIR, 'sw.js'), 'utf8');
    assert.equal(sw.includes('/robots.txt'), false);
    assert.equal(sw.includes('/sitemap.xml'), false);
    assert.match(sw, /req\.mode === 'navigate'/);

    const vc = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'vercel.json'), 'utf8'));
    assert.equal(vc.rewrites.some((r) => r.source === '/(.*)' || r.source === '/:path*'), false);
    assert.ok(vc.rewrites.some((r) => r.source === '/sitemap.xml' && r.destination === '/api/seo?__seo_route=sitemap'));
    assert.ok(vc.rewrites.some((r) => r.source === '/work/:slug' && r.destination === '/api/seo?__seo_route=project&__seo_slug=:slug'));
    assert.equal(vc.functions?.['api/seo.js']?.includeFiles, 'public/work/project.html');

    for (const src of ['/work/project', '/work/project.html', '/admin', '/admin/(.*)']) {
      const hdrs = vc.headers.find((h) => h.source === src)?.headers || [];
      assert.ok(
        hdrs.some((h) => h.key === 'X-Robots-Tag' && h.value === 'noindex, nofollow'),
        `vercel.json must apply X-Robots-Tag: noindex, nofollow to ${src}`
      );
    }
    const robotsHdrs = vc.headers.find((h) => h.source === '/robots.txt')?.headers || [];
    assert.ok(robotsHdrs.some((h) => h.key === 'Content-Type' && /^text\/plain/i.test(h.value)));
  });
});
