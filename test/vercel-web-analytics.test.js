import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  VERCEL_ANALYTICS_SCRIPT_PATH,
  VERCEL_ANALYTICS_COLLECTION_ENDPOINT,
  isExcludedAnalyticsPath,
  isLocalAnalyticsHost,
  normalizePageKey,
  createAnalyticsBeforeSend,
  initVercelAnalytics,
  resetVercelAnalyticsState
} from '../public/js/shared/vercel-analytics.js';
import { ENFORCED_CSP } from '../src/utils/security-headers.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

function createMockDoc({ existingScript = null } = {}) {
  const appended = [];
  const doc = {
    head: {
      appendChild(node) {
        appended.push(node);
        return node;
      }
    },
    documentElement: null,
    appended,
    querySelector(sel) {
      if (existingScript && sel.includes(VERCEL_ANALYTICS_SCRIPT_PATH)) return existingScript;
      if (existingScript && sel.includes('data-mondo-vercel-analytics')) return existingScript;
      return appended.find((n) => {
        if (sel.includes(VERCEL_ANALYTICS_SCRIPT_PATH)) return n.src === VERCEL_ANALYTICS_SCRIPT_PATH;
        if (sel.includes('data-mondo-vercel-analytics')) return n.attributes?.['data-mondo-vercel-analytics'] === 'true';
        return false;
      }) || null;
    },
    createElement(tag) {
      const node = {
        tagName: tag.toUpperCase(),
        src: '',
        defer: false,
        async: false,
        attributes: {},
        listeners: {},
        setAttribute(k, v) { this.attributes[k] = String(v); },
        addEventListener(type, fn) {
          this.listeners[type] = this.listeners[type] || [];
          this.listeners[type].push(fn);
        }
      };
      return node;
    }
  };
  doc.documentElement = doc.head;
  return doc;
}

function makeLocation(href) {
  const u = new URL(href);
  return { protocol: u.protocol, hostname: u.hostname, origin: u.origin, pathname: u.pathname, search: u.search, hash: u.hash };
}

function makeOkJsResponse() {
  return {
    ok: true,
    status: 200,
    headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? 'application/javascript; charset=utf-8' : null) },
    text: async () => '/* mock vercel insights */'
  };
}

describe('MAINTENANCE-01 — Vercel Web Analytics Integration', () => {
  beforeEach(() => {
    resetVercelAnalyticsState();
  });

  afterEach(() => {
    resetVercelAnalyticsState();
  });

  it('uses official Vercel Web Analytics script and collection endpoint paths without CSP changes', () => {
    assert.equal(VERCEL_ANALYTICS_SCRIPT_PATH, '/_vercel/insights/script.js');
    assert.equal(VERCEL_ANALYTICS_COLLECTION_ENDPOINT, '/_vercel/insights/view');
    assert.equal(ENFORCED_CSP.length, 433);
    assert.equal((ENFORCED_CSP.match(/'sha256-[A-Za-z0-9+/=]+'/g) || []).length, 2);
    assert.match(ENFORCED_CSP, /script-src 'self' /);
    assert.match(ENFORCED_CSP, /connect-src 'self' /);
    assert.equal(ENFORCED_CSP.includes('unsafe-inline'), true); // style-src only
    const scriptSrc = ENFORCED_CSP.split(';').map((p) => p.trim()).find((p) => p.startsWith('script-src '));
    assert.equal(scriptSrc.includes('unsafe-inline'), false);
    assert.equal(scriptSrc.includes('vercel-insights'), false);
  });

  it('excludes Admin routes, encoded Admin variants, and local development hosts', () => {
    for (const p of ['/admin', '/admin/', '/admin/index.html', '/ADMIN/', '/%61dmin', '/%61dmin/dashboard']) {
      assert.equal(isExcludedAnalyticsPath(p), true, `Expected excluded path: ${p}`);
    }
    for (const p of ['/', '/work', '/work/cat-battle', '/privacy', '/administrator']) {
      assert.equal(isExcludedAnalyticsPath(p), false, `Expected allowed public path: ${p}`);
    }

    for (const href of [
      'http://localhost:3000/',
      'http://sub.localhost:3000/work',
      'http://127.0.0.1:3000/',
      'http://127.0.0.2:8080/',
      'http://0.0.0.0:3000/',
      'http://[::1]:3000/',
      'https://mondo.local/',
      'file:///D:/site/index.html'
    ]) {
      assert.equal(isLocalAnalyticsHost(makeLocation(href)), true, `Expected excluded local host: ${href}`);
    }

    for (const href of [
      'https://mondo-studio.vercel.app/',
      'https://mondo-studio-preview.vercel.app/work/cat-battle',
      'https://127.example.com/'
    ]) {
      assert.equal(isLocalAnalyticsHost(makeLocation(href)), false, `Expected allowed host: ${href}`);
    }
  });

  it('skips initialization completely on local development and Admin routes', () => {
    const fetchCalls = [];
    const mockFetch = async (url) => { fetchCalls.push(url); return makeOkJsResponse(); };

    const localWin = { location: makeLocation('http://localhost:3000/work/cat-battle') };
    const localDoc = createMockDoc();
    const rLocal = initVercelAnalytics({ window: localWin, document: localDoc, fetch: mockFetch, schedule: (_, fn) => fn() });
    assert.equal(rLocal.active, false);
    assert.equal(rLocal.reason, 'local_host_excluded');
    assert.equal(localWin.va, undefined);
    assert.equal(fetchCalls.length, 0);
    assert.equal(localDoc.appended.length, 0);

    const adminWin = { location: makeLocation('https://mondo-studio.vercel.app/admin/') };
    const adminDoc = createMockDoc();
    const rAdmin = initVercelAnalytics({ window: adminWin, document: adminDoc, fetch: mockFetch, schedule: (_, fn) => fn() });
    assert.equal(rAdmin.active, false);
    assert.equal(rAdmin.reason, 'admin_path_excluded');
    assert.equal(adminWin.va, undefined);
    assert.equal(fetchCalls.length, 0);
    assert.equal(adminDoc.appended.length, 0);
  });

  it('schedules non-blocking injection once on public pages, queues beforeSend, and preserves actual project detail URLs', async () => {
    const scheduled = [];
    const fetchCalls = [];
    const win = { location: makeLocation('https://mondo-studio.vercel.app/work/cat-battle') };
    const doc = createMockDoc();

    const first = initVercelAnalytics({
      window: win,
      document: doc,
      fetch: async (url, opts) => {
        fetchCalls.push({ url, opts });
        return makeOkJsResponse();
      },
      schedule: (_, fn) => scheduled.push(fn)
    });
    assert.equal(first.active, true);
    assert.equal(scheduled.length, 1);
    assert.equal(fetchCalls.length, 0, 'Must not fetch synchronously during bootstrap');
    assert.equal(doc.appended.length, 0, 'Must not append script synchronously during bootstrap');

    // Second call must be ignored (no duplicate queue or script)
    const second = initVercelAnalytics({
      window: win,
      document: doc,
      fetch: async () => makeOkJsResponse(),
      schedule: (_, fn) => scheduled.push(fn)
    });
    assert.equal(second.active, false);
    assert.equal(second.reason, 'already_initialized');
    assert.equal(scheduled.length, 1);
    assert.equal(win.vaq.length, 1);
    assert.equal(win.vaq[0][0], 'beforeSend');

    // Run idle callback
    scheduled[0]();
    await new Promise((r) => setTimeout(r, 15));

    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0].url, '/_vercel/insights/script.js');
    assert.equal(fetchCalls[0].opts.mode, 'no-cors');
    assert.equal(fetchCalls[0].opts.credentials, 'same-origin');
    assert.equal(doc.appended.length, 1);
    assert.equal(doc.appended[0].src, '/_vercel/insights/script.js');
    assert.equal(doc.appended[0].defer, true);
    assert.equal(doc.appended[0].async, true);
    assert.equal(doc.appended[0].attributes['data-mondo-vercel-analytics'], 'true');

    // beforeSend preserves actual /work/cat-battle URL and blocks duplicate/hash-only/custom events
    const beforeSend = win.vaq[0][1];
    const evt1 = { type: 'pageview', url: 'https://mondo-studio.vercel.app/work/cat-battle' };
    assert.deepEqual(beforeSend(evt1), evt1);
    assert.equal(beforeSend({ type: 'pageview', url: 'https://mondo-studio.vercel.app/work/cat-battle#details' }), null);
    assert.equal(beforeSend({ type: 'pageview', url: 'https://mondo-studio.vercel.app/work/cat-battle' }), null);
    assert.equal(beforeSend({ type: 'event', name: 'custom', url: 'https://mondo-studio.vercel.app/work/cat-battle' }), null);
    assert.equal(beforeSend({ type: 'pageview', url: 'https://mondo-studio.vercel.app/admin' }), null);
    assert.equal(beforeSend({ type: 'pageview', url: 'http://localhost:3000/' }), null);

    const evt2 = { type: 'pageview', url: 'https://mondo-studio.vercel.app/work/project.html?slug=dragon-escape' };
    assert.deepEqual(beforeSend(evt2), evt2);
  });

  it('deduplicates hash-only pushState updates via normalizePageKey and respects pre-existing script tags', () => {
    const k1 = normalizePageKey('https://mondo-studio.vercel.app/#services', 'https://mondo-studio.vercel.app');
    const k2 = normalizePageKey('https://mondo-studio.vercel.app/', 'https://mondo-studio.vercel.app');
    assert.equal(k1, k2);

    const bs = createAnalyticsBeforeSend({ window: { location: makeLocation('https://mondo-studio.vercel.app/#services') } });
    assert.ok(bs({ type: 'pageview', url: 'https://mondo-studio.vercel.app/#services' }));
    assert.equal(bs({ type: 'pageview', url: 'https://mondo-studio.vercel.app/' }), null);

    const win = { location: makeLocation('https://mondo-studio.vercel.app/') };
    const doc = createMockDoc({ existingScript: { src: VERCEL_ANALYTICS_SCRIPT_PATH } });
    const res = initVercelAnalytics({ window: win, document: doc, fetch: async () => makeOkJsResponse() });
    assert.equal(res.active, false);
    assert.equal(res.reason, 'script_already_present');
  });

  it('fails silently when blocked, missing (404), non-JS MIME, or throwing without setting project script error flags', async () => {
    for (const scenario of [
      { name: 'blocked reject', fetch: async () => { throw new TypeError('Failed to fetch'); } },
      { name: 'sync throw', fetch: () => { throw new Error('blocked'); } },
      { name: 'http 404', fetch: async () => ({ ok: false, status: 404, headers: { get: () => 'text/plain' } }) },
      { name: 'html fallback', fetch: async () => ({ ok: true, status: 200, headers: { get: () => 'text/html' }, text: async () => '<html></html>' }) }
    ]) {
      resetVercelAnalyticsState();
      const win = {
        location: makeLocation('https://mondo-studio.vercel.app/work/cat-battle'),
        __MONDO_SCRIPT_ERROR__: false,
        __MONDO_BOOTSTRAP_STATE__: 'hydrating'
      };
      const doc = createMockDoc();
      const res = initVercelAnalytics({ window: win, document: doc, fetch: scenario.fetch, schedule: (_, fn) => fn() });
      assert.equal(res.active, true, scenario.name);
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(doc.appended.length, 0, `${scenario.name} must not append script`);
      assert.equal(win.__MONDO_SCRIPT_ERROR__, false, `${scenario.name} must not trip project script error flag`);
      assert.equal(win.__MONDO_BOOTSTRAP_STATE__, 'hydrating', `${scenario.name} must not alter bootstrap state`);
    }
  });

  it('preserves Admin HTML/bundle exclusion, SW non-interception, rewrite non-interception, and factual Privacy disclosure', () => {
    const adminHtml = fs.readFileSync(path.join(PUBLIC_DIR, 'admin/index.html'), 'utf8');
    assert.equal(adminHtml.includes('site.bundle.js'), false);
    assert.equal(adminHtml.includes('_vercel/insights'), false);

    const adminBundlePath = path.join(PUBLIC_DIR, 'dist/js/admin.bundle.js');
    if (fs.existsSync(adminBundlePath)) {
      const adminBundle = fs.readFileSync(adminBundlePath, 'utf8');
      assert.equal(adminBundle.includes('/_vercel/insights/script.js'), false);
    }

    const siteBundlePath = path.join(PUBLIC_DIR, 'dist/js/site.bundle.js');
    if (fs.existsSync(siteBundlePath)) {
      const siteBundle = fs.readFileSync(siteBundlePath, 'utf8');
      assert.equal(siteBundle.includes('/_vercel/insights/script.js'), true);
    }

    const swSrc = fs.readFileSync(path.join(PUBLIC_DIR, 'sw.js'), 'utf8');
    assert.equal(swSrc.includes('/_vercel/'), false);
    assert.equal(swSrc.includes('TRANSITION_ALLOWLIST.includes(url.pathname)'), true);

    const vc = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'vercel.json'), 'utf8'));
    for (const rule of vc.rewrites || []) {
      assert.equal(rule.source.includes('_vercel'), false);
      assert.equal(rule.source, rule.source === '/(.*)' ? '' : rule.source, 'vercel.json must not define catch-all rewrite');
    }

    const privacyHtml = fs.readFileSync(path.join(PUBLIC_DIR, 'privacy/index.html'), 'utf8');
    assert.match(privacyHtml, /Vercel Web Analytics/);
    assert.match(privacyHtml, /without cookies/i);
    assert.match(privacyHtml, /administration pages are excluded/i);
    assert.equal(/Speed Insights/i.test(privacyHtml), false);

    // Ensure no unnecessary npm dependencies were added
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
    assert.equal(pkg.dependencies['@vercel/analytics'], undefined);
    assert.equal(pkg.devDependencies['@vercel/analytics'], undefined);
    assert.equal(pkg.dependencies['@vercel/speed-insights'], undefined);
  });
});
