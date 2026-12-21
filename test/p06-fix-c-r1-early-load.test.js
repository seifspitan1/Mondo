import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

import { loadPublicContent } from '../public/js/shared/api.js';
import {
  DYNAMIC_CARD_SIZES,
  DYNAMIC_DETAIL_SIZES,
  renderProjectCard
} from '../public/js/features/work/card.js';
import { renderFilteredProjectsGrid, HOME_WORK_GRID_ID } from '../public/js/features/work/filter.js';
import { TEST_PROJECTS, TEST_SIX_PROJECTS } from './fixtures/projects.fixture.js';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeResponse({ ok = true, status = 200, body = {} } = {}) {
  const raw = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    ok,
    status,
    clone() {
      return makeResponse({ ok, status, body: raw });
    },
    async text() {
      return raw;
    },
    async json() {
      return JSON.parse(raw);
    }
  };
}

function extractEarlyBootstrap(htmlPath) {
  const html = fs.readFileSync(path.join(process.cwd(), htmlPath), 'utf8');
  const m = html.match(/<script>([\s\S]*?__MONDO_EARLY_LOAD__[\s\S]*?)<\/script>/);
  return m ? m[1] : null;
}

async function runBootstrap({ script, pathname = '/work', search = '', response = null, shouldReject = false }) {
  const appended = [];
  let fetchCalls = 0;
  let lastFetchOpts = null;
  const win = {
    location: { pathname, search }
  };
  const doc = {
    head: {
      appendChild(el) {
        appended.push(el);
      }
    },
    createElement(tag) {
      const attrs = {};
      return {
        tagName: tag.toUpperCase(),
        rel: '',
        as: '',
        href: '',
        _attrs: attrs,
        setAttribute(k, v) { attrs[k] = String(v); },
        getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; }
      };
    }
  };
  const context = vm.createContext({
    window: win,
    document: doc,
    URL,
    URLSearchParams,
    Promise,
    fetch: (url, opts) => {
      fetchCalls += 1;
      lastFetchOpts = { url, opts };
      if (shouldReject) return Promise.reject(new Error('network fail'));
      return Promise.resolve(response);
    }
  });
  vm.runInContext(script, context);
  await new Promise((r) => setTimeout(r, 25));
  return { win, appended, fetchCalls, lastFetchOpts };
}

describe('P06-FIX-C-R1 early load bootstrap & single-request reuse', () => {
  let prevWindow;
  let prevFetch;

  beforeEach(() => {
    prevWindow = globalThis.window;
    prevFetch = globalThis.fetch;
    globalThis.window = {};
  });

  afterEach(() => {
    globalThis.window = prevWindow;
    globalThis.fetch = prevFetch;
  });

  it('reuses a pending early request once with zero duplicate fetch calls', async () => {
    const gate = deferred();
    let fetchCalls = 0;
    globalThis.fetch = () => {
      fetchCalls += 1;
      return gate.promise;
    };
    globalThis.window.__MONDO_EARLY_LOAD__ = { url: '/api/v1/load', promise: gate.promise };

    const p1 = loadPublicContent();
    const p2 = loadPublicContent();
    assert.equal(globalThis.window.__MONDO_EARLY_LOAD__, undefined);
    gate.resolve(makeResponse({ body: { ok: true, projects: [TEST_PROJECTS[0]] } }));
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(fetchCalls, 0, 'Both concurrent callers must reuse the early promise');
    assert.equal(r1.projects.length, 1);
    assert.equal(r2.projects.length, 1);
  });

  it('reuses an already-resolved early request once, and next fresh call hits network', async () => {
    let fetchCalls = 0;
    globalThis.fetch = async () => {
      fetchCalls += 1;
      return makeResponse({ body: { ok: true, projects: [TEST_PROJECTS[1]] } });
    };
    globalThis.window.__MONDO_EARLY_LOAD__ = {
      url: '/api/v1/load',
      promise: Promise.resolve(makeResponse({ body: { ok: true, projects: [TEST_PROJECTS[0]] } }))
    };

    const first = await loadPublicContent();
    assert.equal(first.projects[0].slug, 'rainbow-orchard');
    assert.equal(fetchCalls, 0);

    const second = await loadPublicContent({ fresh: true });
    assert.equal(second.projects[0].slug, 'cat-battle');
    assert.equal(fetchCalls, 1);
  });

  it('handles a rejected early request without poisoning Retry or leaking stale promise', async () => {
    let fetchCalls = 0;
    globalThis.fetch = async () => {
      fetchCalls += 1;
      return makeResponse({ body: { ok: true, projects: [TEST_PROJECTS[0]] } });
    };
    const rejected = Promise.reject(new TypeError('early offline'));
    rejected.catch(() => {});
    globalThis.window.__MONDO_EARLY_LOAD__ = { url: '/api/v1/load', promise: rejected };

    await assert.rejects(() => loadPublicContent(), (err) => err.isNetworkError === true && err.status === 0);
    assert.equal(globalThis.window.__MONDO_EARLY_LOAD__, undefined);

    // Retry recovers cleanly
    const recovered = await loadPublicContent({ fresh: true });
    assert.equal(fetchCalls, 1);
    assert.equal(recovered.projects.length, 1);
  });

  it('ignores mismatched early URL and clears it on fresh:true', async () => {
    let fetchCalls = 0;
    globalThis.fetch = async () => {
      fetchCalls += 1;
      return makeResponse({ body: { ok: true, projects: [] } });
    };
    globalThis.window.__MONDO_EARLY_LOAD__ = {
      url: '/api/v1/other',
      promise: Promise.resolve(makeResponse({ body: { ok: true, projects: [TEST_PROJECTS[0]] } }))
    };
    const res1 = await loadPublicContent();
    assert.equal(fetchCalls, 1);
    assert.deepEqual(res1.projects, []);

    globalThis.window.__MONDO_EARLY_LOAD__ = {
      url: '/api/v1/load',
      promise: Promise.resolve(makeResponse({ body: { ok: true, projects: [TEST_PROJECTS[0]] } }))
    };
    const res2 = await loadPublicContent({ fresh: true });
    assert.equal(fetchCalls, 2);
    assert.equal(globalThis.window.__MONDO_EARLY_LOAD__, undefined);
    assert.deepEqual(res2.projects, []);
  });

  it('work/index.html & work/project.html contain safe bootstrap scripts; index.html & admin/index.html do not', async () => {
    const workScript = extractEarlyBootstrap('public/work/index.html');
    const projScript = extractEarlyBootstrap('public/work/project.html');
    assert.ok(workScript, 'work/index.html must include early bootstrap');
    assert.ok(projScript, 'work/project.html must include early bootstrap');
    assert.equal(extractEarlyBootstrap('public/index.html'), null, 'Home hero must stay uncontended');
    assert.equal(extractEarlyBootstrap('public/admin/index.html'), null, 'Admin must not load public catalog');

    // No hardcoded project titles/slugs/URLs inside inline bootstrap scripts
    for (const src of [workScript, projScript]) {
      assert.doesNotMatch(src, /rainbow-orchard|cat-battle|cosmic-egg|dragon-escape|legendary-orchard|Rainbow Orchard/i);
    }

    // Work bootstrap preloads ONLY first published project with exact DYNAMIC_CARD_SIZES
    const wOk = await runBootstrap({
      script: workScript,
      pathname: '/work',
      response: makeResponse({ body: { ok: true, projects: TEST_SIX_PROJECTS } })
    });
    assert.equal(wOk.fetchCalls, 1);
    assert.equal(wOk.lastFetchOpts.url, '/api/v1/load');
    assert.equal(wOk.lastFetchOpts.opts.priority, 'high');
    assert.equal(wOk.appended.length, 1);
    assert.equal(wOk.appended[0].getAttribute('imagesizes'), DYNAMIC_CARD_SIZES);
    assert.equal(wOk.appended[0].getAttribute('imagesrcset'), '/assets/rainbow-orchard-small.webp 800w, /assets/rainbow-orchard.webp 1600w');
    assert.equal(wOk.appended[0].getAttribute('fetchpriority'), 'high');

    // Partial, 503, rejected, and unsafe/query URLs produce ZERO image preloads on /work and /work/:slug
    const unsafeResponses = [
      makeResponse({ body: { ok: true, projectsStatus: 'partial', projects: [TEST_PROJECTS[0]] } }),
      makeResponse({ ok: false, status: 503, body: { ok: false, code: 'PROJECTS_UNAVAILABLE' } }),
      makeResponse({ body: '{broken-json' }),
      makeResponse({ body: { ok: true, projects: [{ ...TEST_PROJECTS[0], image: '/assets/../secret.webp' }] } }),
      makeResponse({ body: { ok: true, projects: [{ ...TEST_PROJECTS[0], image: '/assets/%2e%2e/secret.webp' }] } }),
      makeResponse({ body: { ok: true, projects: [{ ...TEST_PROJECTS[0], image: '/media/nested/file.webp' }] } }),
      makeResponse({ body: { ok: true, projects: [{ ...TEST_PROJECTS[0], image: 'https://user:pass@cdn.example.com/a.webp' }] } }),
      makeResponse({ body: { ok: true, projects: [{ ...TEST_PROJECTS[0], image: 'https://cdn.example.com/a.webp?token=secret' }] } }),
      makeResponse({ body: { ok: true, projects: [{ ...TEST_PROJECTS[0], image: 'javascript:alert(1)' }] } }),
      makeResponse({ body: { ok: true, projects: [{ ...TEST_PROJECTS[0], image: 'http://insecure.example.com/a.webp' }] } })
    ];
    for (const badRes of unsafeResponses) {
      const rWork = await runBootstrap({ script: workScript, pathname: '/work', response: badRes.clone() });
      assert.equal(rWork.appended.length, 0, 'Unsafe or non-complete /work response must not preload');
      const rDetail = await runBootstrap({ script: projScript, pathname: '/work/rainbow-orchard', response: badRes.clone() });
      assert.equal(rDetail.appended.length, 0, 'Unsafe or non-complete detail response must not preload');
    }

    // Comma in HTTPS primary URL (valid per src/schemas/common.js) must NEVER emit imagesrcset
    const rCommaWork = await runBootstrap({
      script: workScript,
      pathname: '/work',
      response: makeResponse({ body: { ok: true, projects: [{ ...TEST_PROJECTS[0], image: 'https://cdn.example.com/a.webp,bad' }] } })
    });
    assert.equal(rCommaWork.appended.length, 1);
    assert.equal(rCommaWork.appended[0].getAttribute('imagesrcset'), null);
    assert.equal(rCommaWork.appended[0].href, 'https://cdn.example.com/a.webp,bad');

    const rCommaDetail = await runBootstrap({
      script: projScript,
      pathname: '/work/rainbow-orchard',
      response: makeResponse({ body: { ok: true, projects: [{ ...TEST_PROJECTS[0], image: 'https://cdn.example.com/a.webp,bad' }] } })
    });
    assert.equal(rCommaDetail.appended.length, 1);
    assert.equal(rCommaDetail.appended[0].getAttribute('imagesrcset'), null);
    assert.equal(rCommaDetail.appended[0].href, 'https://cdn.example.com/a.webp,bad');

    const rRej = await runBootstrap({ script: workScript, pathname: '/work', shouldReject: true });
    assert.equal(rRej.appended.length, 0);
    assert.ok(rRej.win.__MONDO_EARLY_LOAD__);

    // Detail bootstrap preloads matching non-video slug with DYNAMIC_DETAIL_SIZES; skips video & missing slug
    const dOk = await runBootstrap({
      script: projScript,
      pathname: '/work/dragon-escape',
      response: makeResponse({ body: { ok: true, projects: TEST_SIX_PROJECTS } })
    });
    assert.equal(dOk.appended.length, 1);
    assert.equal(dOk.appended[0].getAttribute('imagesizes'), DYNAMIC_DETAIL_SIZES);
    assert.equal(dOk.appended[0].getAttribute('imagesrcset'), '/assets/dragon-escape-small.webp 800w, /assets/dragon-escape.webp 1600w');

    const dVid = await runBootstrap({
      script: projScript,
      pathname: '/work/testtest',
      response: makeResponse({ body: { ok: true, projects: TEST_SIX_PROJECTS } })
    });
    assert.equal(dVid.appended.length, 0, 'Video hero must not preload image');

    const dMiss = await runBootstrap({
      script: projScript,
      pathname: '/work/missing-slug',
      response: makeResponse({ body: { ok: true, projects: TEST_SIX_PROJECTS } })
    });
    assert.equal(dMiss.appended.length, 0);
  });

  it('sets fetchpriority="high" strictly on the first eager /work card and never on Home or cards 2+', () => {
    const firstHtml = renderProjectCard(TEST_PROJECTS[0], 0, { eager: true, fetchPriority: 'high' });
    const secondHtml = renderProjectCard(TEST_PROJECTS[1], 1, { eager: true });
    assert.match(firstHtml, /fetchpriority="high"/);
    assert.doesNotMatch(secondHtml, /fetchpriority=/);

    const workGrid = { id: 'work-grid', dataset: {}, innerHTML: '', removeAttribute() {}, querySelector: () => null };
    renderFilteredProjectsGrid(workGrid, TEST_PROJECTS, 'All', null);
    assert.equal((workGrid.innerHTML.match(/fetchpriority="high"/g) || []).length, 1);

    const homeGrid = { id: HOME_WORK_GRID_ID, dataset: {}, innerHTML: '', removeAttribute() {}, querySelector: () => null };
    renderFilteredProjectsGrid(homeGrid, TEST_PROJECTS, 'All', null);
    assert.equal((homeGrid.innerHTML.match(/fetchpriority="high"/g) || []).length, 0);
    assert.equal((homeGrid.innerHTML.match(/loading="eager"/g) || []).length, 0);
  });
});
