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

  it('builds UTF-8 XML sitemap containing solely / and /privacy (retired /work and /work/:slug excluded)', () => {
    const xml = buildSitemapXml([
      { slug: 'cat-battle', published: true, updatedAt: '2026-12-20T02:42:51.000Z' },
      { slug: 'secret-draft', published: false, updatedAt: '2026-12-21T00:00:00.000Z' },
      { slug: 'no-ts-project', published: true, updatedAt: null }
    ]);

    assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
    assert.equal((xml.match(/<loc>/g) || []).length, 2);
    assert.ok(xml.includes('<loc>https://www.mondo-studio.org/</loc>'));
    assert.ok(xml.includes('<loc>https://www.mondo-studio.org/privacy</loc>'));
    assert.equal(xml.includes('<loc>https://www.mondo-studio.org/work</loc>'), false);
    assert.equal(xml.includes('/work/'), false);
    assert.equal(xml.includes('#work'), false);
    assert.equal(xml.includes('<lastmod>'), false);
    assert.equal(xml.includes('secret-draft'), false);
    assert.equal(xml.includes('/admin'), false);
    assert.equal(xml.includes('/api/'), false);
    assert.equal(xml.includes('/media/'), false);
    assert.equal(xml.includes('vercel.app'), false);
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

  it('public/admin/index.html keeps noindex, nofollow and retired public/work/project.html is removed', () => {
    const adminHtml = fs.readFileSync(path.join(PUBLIC_DIR, 'admin', 'index.html'), 'utf8');
    assert.match(adminHtml, /<meta\s+name="robots"\s+content="noindex, nofollow"\s*\/>/);
    assert.doesNotMatch(adminHtml, /rel="canonical"/i);
    assert.equal(fs.existsSync(path.join(PUBLIC_DIR, 'work', 'project.html')), false);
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

      // 2. DB unconfigured: /work/:slug MUST return 503 (never false 404); /sitemap.xml serves static active pages only
      process.env.SUPABASE_URL = '';
      process.env.SUPABASE_SERVICE_ROLE_KEY = '';
      _resetSupabaseClientForTesting();
      const load503 = await fetch(`${base}/api/v1/load`);
      assert.equal(load503.status, 503);
      assert.equal(load503.headers.get('x-robots-tag'), 'noindex');

      const unconfSitemap = await fetch(`${base}/sitemap.xml`);
      assert.equal(unconfSitemap.status, 200);
      assert.match(unconfSitemap.headers.get('content-type') || '', /^application\/xml/i);
      const unconfSmXml = await unconfSitemap.text();
      assert.equal((unconfSmXml.match(/<loc>/g) || []).length, 2);
      assert.ok(unconfSmXml.includes('<loc>https://www.mondo-studio.org/</loc>'));
      assert.ok(unconfSmXml.includes('<loc>https://www.mondo-studio.org/privacy</loc>'));

      const unconfProj = await fetch(`${base}/work/cat-battle`, { redirect: 'manual' });
      assert.equal(unconfProj.status, 503);
      assert.equal(unconfProj.headers.get('cache-control'), 'no-store');
      assert.equal(unconfProj.headers.get('retry-after'), '60');
      assert.equal(unconfProj.headers.get('x-robots-tag'), 'noindex, nofollow');

      // 3. Configured DB: dynamic sitemap.xml strictly lists / and /privacy only (retired projects excluded)
      process.env.SUPABASE_URL = `http://127.0.0.1:${mockDb.address().port}`;
      process.env.SUPABASE_SERVICE_ROLE_KEY = 'synthetic-seo-test-key-0123456789';
      _resetSupabaseClientForTesting();

      const smRes = await fetch(`${base}/sitemap.xml`);
      assert.equal(smRes.status, 200);
      assert.match(smRes.headers.get('content-type') || '', /^application\/xml/i);
      assert.equal(smRes.headers.get('cache-control'), 'public, s-maxage=60, stale-while-revalidate=300');
      const smXml = await smRes.text();
      assert.equal((smXml.match(/<loc>/g) || []).length, 2);
      assert.ok(smXml.includes('<loc>https://www.mondo-studio.org/</loc>'));
      assert.ok(smXml.includes('<loc>https://www.mondo-studio.org/privacy</loc>'));
      assert.equal(smXml.includes('/work'), false);
      assert.equal(smXml.includes('#work'), false);
      assert.equal(smXml.includes('cat-battle'), false);
      assert.equal(smXml.includes('secret-draft'), false);

      // 4. Published project URL permanently redirects to /#work (preserving query params)
      const catRes = await fetch(`${base}/work/cat-battle?utm_source=social&foo=1`, { redirect: 'manual' });
      assert.equal(catRes.status, 301);
      assert.equal(catRes.headers.get('location'), '/?utm_source=social&foo=1#work');
      assert.equal(catRes.headers.get('cache-control'), 'public, max-age=0, s-maxage=60, stale-while-revalidate=300');
      assert.equal(catRes.headers.get('content-security-policy'), ENFORCED_CSP);

      // Unpublishing dynamically switches /work/cat-battle from 301 to genuine 404
      rows[0].data = JSON.stringify({ ...FIXTURE_PROJECTS[0], published: false });
      const catAfterUnpub = await fetch(`${base}/work/cat-battle`, { redirect: 'manual' });
      assert.equal(catAfterUnpub.status, 404);
      rows[0].data = JSON.stringify(FIXTURE_PROJECTS[0]);

      // 5. Unpublished draft and missing slug return identical 404 without leaking draft metadata
      const draftRes = await fetch(`${base}/work/secret-draft`, { redirect: 'manual' });
      const missRes = await fetch(`${base}/work/does-not-exist`, { redirect: 'manual' });
      assert.equal(draftRes.status, 404);
      assert.equal(missRes.status, 404);
      assert.equal(draftRes.headers.get('x-robots-tag'), 'noindex, nofollow');
      assert.equal(missRes.headers.get('x-robots-tag'), 'noindex, nofollow');
      assert.equal(draftRes.headers.get('cache-control'), 'no-store');
      assert.equal(missRes.headers.get('cache-control'), 'no-store');
      const draftBody = await draftRes.text();
      const missBody = await missRes.text();
      assert.equal(draftBody, missBody, 'Unpublished and missing slugs must return identical 404 bodies');
      assert.equal(draftBody.includes('Confidential Unreleased Game'), false);
      assert.equal(draftBody.includes('Private draft description'), false);

      // 6. Admin returns 200 noindex; retired /work/project template paths return 404 noindex
      for (const excluded of ['/admin', '/admin/']) {
        const res = await fetch(`${base}${excluded}`);
        assert.equal(res.status, 200, `${excluded} expected 200`);
        assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow', `${excluded} must send X-Robots-Tag: noindex, nofollow`);
      }
      for (const retiredTpl of ['/work/project', '/work/project.html']) {
        const res = await fetch(`${base}${retiredTpl}`, { redirect: 'manual' });
        assert.equal(res.status, 404, `${retiredTpl} expected 404 after removal`);
        assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow', `${retiredTpl} must send X-Robots-Tag: noindex, nofollow`);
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

  it('fails closed with 503 on partial catalogs for missing legacy slugs and serves static sitemap cleanly', async () => {
    const partialLoader = async () => ({
      projects: [{ ...FIXTURE_PROJECTS[0], updatedAt: '2026-12-20T00:00:00.000Z' }],
      status: 'partial',
      invalidCount: 1
    });

    const smRes = makeRes();
    await handleSitemapRequest({ method: 'GET' }, smRes);
    assert.equal(smRes.state.statusCode, 200);
    assert.ok(String(smRes.state.body).includes('<loc>https://www.mondo-studio.org/</loc>'));
    assert.ok(String(smRes.state.body).includes('<loc>https://www.mondo-studio.org/privacy</loc>'));
    assert.equal(String(smRes.state.body).includes('/work'), false);

    const missRes = makeRes();
    await handleProjectDocumentRequest({ method: 'GET' }, missRes, 'maybe-corrupt-row', { loadPublishedProjects: partialLoader });
    assert.equal(missRes.state.statusCode, 503);
    assert.equal(missRes.state.headers['cache-control'], 'no-store');
    assert.equal(missRes.state.headers['x-robots-tag'], 'noindex, nofollow');

    const hitRes = makeRes();
    await handleProjectDocumentRequest({ method: 'GET', url: '/work/cat-battle' }, hitRes, 'cat-battle', { loadPublishedProjects: partialLoader });
    assert.equal(hitRes.state.statusCode, 301);
    assert.equal(hitRes.state.headers['location'], '/#work');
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

    // 2. Upstream timeout returns clean 503 with Retry-After: 60 and noindex for legacy project lookup
    assert.equal(SEO_READ_TIMEOUT_MS, 5000);
    const hangingLoader = () => new Promise(() => {});
    const projTimeoutRes = makeRes();
    await handleProjectDocumentRequest({ method: 'GET' }, projTimeoutRes, 'cat-battle', { loadPublishedProjects: hangingLoader, timeoutMs: 25 });
    assert.equal(projTimeoutRes.state.statusCode, 503);
    assert.equal(projTimeoutRes.state.headers['cache-control'], 'no-store');
    assert.equal(projTimeoutRes.state.headers['retry-after'], '60');
    assert.equal(projTimeoutRes.state.headers['x-robots-tag'], 'noindex, nofollow');

    // 3. Single DB query per uncached legacy project lookup + correct 301 / 404 separation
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
      const coldRes = await fetch(`${base}/work/cat-battle`, { redirect: 'manual' });
      assert.equal(coldRes.status, 301);
      assert.equal(coldRes.headers.get('location'), '/#work');
      assert.equal(dbQueries, 1, 'Expected exactly 1 DB query per uncached project lookup');

      dbQueries = 0;
      const [rA, rB, rMiss] = await Promise.all([
        fetch(`${base}/work/cat-battle`, { redirect: 'manual' }),
        fetch(`${base}/work/escape-check?ref=x`, { redirect: 'manual' }),
        fetch(`${base}/work/does-not-exist`, { redirect: 'manual' })
      ]);
      assert.equal(dbQueries, 3, 'Expected exactly 1 DB query per concurrent uncached project lookup');
      assert.equal(rA.status, 301);
      assert.equal(rA.headers.get('location'), '/#work');
      assert.equal(rB.status, 301);
      assert.equal(rB.headers.get('location'), '/?ref=x#work');
      assert.equal(rMiss.status, 404);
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
    assert.equal(vc.functions?.['api/seo.js']?.includeFiles, undefined, 'Removed project.html must no longer be bundled into api/seo.js');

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
