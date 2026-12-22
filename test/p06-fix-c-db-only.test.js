import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { defaultSettings } from '../src/config/defaults.js';
import * as serverDefaults from '../src/config/defaults.js';
import * as libDefaults from '../lib/defaults.js';
import * as clientDefaults from '../public/js/shared/defaults.js';
import { getSupabase, _resetSupabaseClientForTesting } from '../src/config/supabase.js';
import {
  getProjects,
  getProjectsWithStatus,
  getAdminProjects,
  saveProject,
  reorderProjects
} from '../src/services/project.service.js';
import { getSettings, saveSettings } from '../src/services/settings.service.js';
import loadHandler from '../api/v1/load.js';
import { loadPublicContent } from '../public/js/shared/api.js';
import * as cardMod from '../public/js/features/work/card.js';
import {
  CATALOG_STATES,
  renderWorkEmptyState,
  renderFilteredProjectsGrid
} from '../public/js/features/work/filter.js';
import { mountHome, unmountHome } from '../public/js/features/home/home-page.js';
import { mountWork, unmountWork } from '../public/js/features/work/work-page.js';
import { mountProject, unmountProject, renderProject } from '../public/js/features/project/project-page.js';
import { TEST_PROJECTS, TEST_SIX_PROJECTS, makeProjectRow } from './fixtures/projects.fixture.js';

const MOCK_URL = 'https://mock-p06-fix-c.supabase.co';
const MOCK_KEY = 'mock-service-role-key-p06-fix-c';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function withEnv(vars, fn) {
  const saved = {};
  for (const [k, v] of Object.entries(vars)) {
    saved[k] = Object.prototype.hasOwnProperty.call(process.env, k) ? process.env[k] : undefined;
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  _resetSupabaseClientForTesting();
  return Promise.resolve()
    .then(() => fn())
    .finally(() => {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      _resetSupabaseClientForTesting();
    });
}

function withMockSupabase(onFrom, fn) {
  return withEnv({ SUPABASE_URL: MOCK_URL, SUPABASE_SERVICE_ROLE_KEY: MOCK_KEY }, () => {
    const client = getSupabase();
    client.from = (table) => onFrom(table);
    return fn(client);
  });
}

function makeMockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: undefined,
    setHeader(k, v) {
      this.headers[String(k).toLowerCase()] = v;
    },
    status(c) {
      this.statusCode = c;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    }
  };
}

function makeClassList(initial = []) {
  const set = new Set(initial);
  return {
    add: (...names) => names.forEach((n) => set.add(n)),
    remove: (...names) => names.forEach((n) => set.delete(n)),
    contains: (name) => set.has(name),
    toggle: (name, force) => {
      const next = force === undefined ? !set.has(name) : Boolean(force);
      if (next) set.add(name);
      else set.delete(name);
      return next;
    }
  };
}

function makeBtn({ filter = 'All', active = false } = {}) {
  const listeners = new Map();
  const attrs = new Map([
    ['data-filter', filter],
    ['aria-pressed', active ? 'true' : 'false']
  ]);
  const btn = {
    dataset: {},
    classList: makeClassList(active ? ['active'] : []),
    parentNode: { dummy: true },
    addEventListener(t, fn) {
      if (!listeners.has(t)) listeners.set(t, []);
      listeners.get(t).push(fn);
    },
    click() {
      for (const fn of listeners.get('click') || []) {
        fn({ preventDefault() {}, stopPropagation() {} });
      }
    },
    getAttribute: (n) => (attrs.has(n) ? attrs.get(n) : null),
    setAttribute: (n, v) => attrs.set(n, String(v)),
    removeAttribute: (n) => attrs.delete(n),
    cloneNode() {
      return makeBtn({ filter, active: btn.classList.contains('active') });
    },
    replaceWith() {}
  };
  return btn;
}

function makeEl(id = '', initialClass = '') {
  const attrs = new Map();
  const listeners = new Map();
  const el = {
    id,
    innerHTML: '',
    hidden: false,
    dataset: {},
    style: {
      setProperty(k, v) { this[k] = v; },
      removeProperty(k) { delete this[k]; }
    },
    classList: makeClassList(initialClass ? initialClass.split(/\s+/).filter(Boolean) : []),
    getAttribute: (n) => (attrs.has(n) ? attrs.get(n) : null),
    setAttribute: (n, v) => attrs.set(n, String(v)),
    removeAttribute: (n) => attrs.delete(n),
    addEventListener(t, fn) {
      if (!listeners.has(t)) listeners.set(t, []);
      listeners.get(t).push(fn);
    },
    removeEventListener(t, fn) {
      const arr = listeners.get(t);
      if (!arr) return;
      listeners.set(t, arr.filter((x) => x !== fn));
    },
    click() {
      for (const fn of listeners.get('click') || []) fn({ preventDefault() {}, stopPropagation() {} });
    },
    querySelector(sel) {
      if (sel === '.work-retry-btn') return el._retryBtn || null;
      if (sel === '#project-retry-btn') return el._retryBtn || null;
      return null;
    },
    querySelectorAll: () => [],
    focus() {},
    contains: () => false
  };
  return el;
}

function makeGrid(id) {
  const el = makeEl(id);
  const origRetry = makeEl('retry');
  el._retryBtn = origRetry;
  return el;
}

function makeWorkHarness(filters = ['All', 'Thumbnails', 'Trailers']) {
  const grid = makeGrid('work-grid');
  const buttons = filters.map((f, i) => makeBtn({ filter: f, active: i === 0 }));
  const footer = makeEl('footer');
  const root = {
    body: { dataset: {} },
    getElementById: (id) => (id === 'work-grid' ? grid : null),
    querySelector: (sel) => {
      if (sel === '#work-grid') return grid;
      if (sel === '.footer-social-links') return footer;
      return null;
    },
    querySelectorAll: (sel) => (sel === '.filter-list button' ? buttons : [])
  };
  return { root, grid, buttons, footer };
}

function makeHomeHarness(filters = ['All', 'Thumbnails', 'Trailers']) {
  const grid = makeGrid('selected-work-grid');
  const buttons = filters.map((f, i) => makeBtn({ filter: f, active: i === 0 }));
  const packagesGrid = makeEl('packages-grid');
  const packagesStage = makeEl('packages-stage');
  const faqList = makeEl('faq-list');
  const cta = makeEl('contact-mondo');
  const footer = makeEl('footer');
  const root = {
    body: { dataset: {} },
    documentElement: { classList: makeClassList() },
    getElementById: (id) => {
      if (id === 'selected-work-grid') return grid;
      if (id === 'packages-grid') return packagesGrid;
      if (id === 'packages-stage') return packagesStage;
      if (id === 'contact-mondo') return cta;
      return null;
    },
    querySelector: (sel) => {
      if (sel === '#selected-work-grid') return grid;
      if (sel === '#packages-grid') return packagesGrid;
      if (sel === '#packages-stage') return packagesStage;
      if (sel === '.faq-list') return faqList;
      if (sel === '#contact-mondo') return cta;
      if (sel === '.footer-social-links') return footer;
      return null;
    },
    querySelectorAll: (sel) => {
      if (sel === '.selected-work .filter-list button') return buttons;
      return [];
    }
  };
  return { root, grid, buttons, packagesGrid, faqList, cta, footer };
}

function makeProjectHarness({ withHeroImg = false } = {}) {
  const main = makeEl('project-main');
  const errorHost = makeEl('project-error-host');
  const intro = makeEl('project-intro-wrap');
  const media = makeEl('project-media');
  const story = makeEl('project-story');
  const explore = makeEl('explore-grid');
  const footer = makeEl('footer');
  let mockVideo = null;
  let mockImg = null;
  if (withHeroImg) {
    mockImg = {
      tagName: 'IMG',
      complete: true,
      naturalWidth: 1600,
      naturalHeight: 900,
      style: {},
      classList: makeClassList(),
      decode: async () => {},
      getAttribute: () => '',
      setAttribute() {},
      addEventListener() {},
      removeEventListener() {}
    };
  }
  const byId = {
    'project-main': main,
    'project-error-host': errorHost,
    'project-intro-wrap': intro,
    'project-media': media,
    'project-story': story,
    'explore-grid': explore
  };
  const root = {
    body: { dataset: {} },
    documentElement: { classList: makeClassList() },
    getElementById: (id) => byId[id] || null,
    querySelector: (sel) => {
      if (sel === '.footer-social-links') return footer;
      if (sel === '#project-media img') return media.innerHTML.includes('<img') ? mockImg : null;
      if (sel === '#project-media video') return mockVideo;
      if (sel.startsWith('#')) return byId[sel.slice(1)] || null;
      return null;
    },
    querySelectorAll: () => [],
    _setVideo(v) { mockVideo = v; },
    _setImg(i) { mockImg = i; }
  };
  return { root, main, errorHost, intro, media, story, explore, footer };
}

function silenceWarns(fn) {
  const orig = console.warn;
  console.warn = () => {};
  return Promise.resolve().then(fn).finally(() => { console.warn = orig; });
}

function makeQueryMock(rows, { error = null, count = undefined } = {}) {
  return (table) => {
    if (table === 'mondo_settings') {
      return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) };
    }
    return {
      select: async () => ({ data: rows, error, count: count === undefined ? rows?.length : count })
    };
  };
}

describe('P06-FIX-C isolation guard', () => {
  it('runs strictly under MONDO_TEST_ISOLATION=1', () => {
    assert.equal(process.env.MONDO_TEST_ISOLATION, '1');
  });
});

describe('DBONLY-01..14, 22..27: Server, API, partial catalogs, settings & strict Admin', () => {
  it('DBONLY-01, 19: complete six-row catalog preserves exact order and featured flags', async () => {
    const rows = TEST_SIX_PROJECTS.map((p) => makeProjectRow(p)).reverse();
    await withMockSupabase(makeQueryMock(rows), async () => {
      const res = makeMockRes();
      await loadHandler({ method: 'GET' }, res);
      assert.equal(res.statusCode, 200);
      assert.equal(res.headers['cache-control'], 'public, s-maxage=60, stale-while-revalidate=300');
      assert.equal(res.body.ok, true);
      assert.equal(res.body.projectsStatus, undefined);
      assert.deepEqual(res.body.projects.map((p) => p.slug), [
        'rainbow-orchard',
        'cat-battle',
        'cosmic-egg',
        'dragon-escape',
        'legendary-orchard',
        'testtest'
      ]);
      assert.equal(res.body.projects.filter((p) => p.featured).length, 3);
    });
  });

  it('DBONLY-02, 26: authoritative empty database returns 200 [] with public cache header', async () => {
    await withMockSupabase(makeQueryMock([]), async () => {
      const res = makeMockRes();
      await loadHandler({ method: 'GET' }, res);
      assert.equal(res.statusCode, 200);
      assert.equal(res.headers['cache-control'], 'public, s-maxage=60, stale-while-revalidate=300');
      assert.deepEqual(res.body.projects, []);
      assert.equal(res.body.ok, true);
    });
  });

  it('DBONLY-03: complete catalog with zero published rows returns 200 []', async () => {
    const drafts = [makeProjectRow({ ...TEST_PROJECTS[0], published: false })];
    await withMockSupabase(makeQueryMock(drafts), async () => {
      const res = makeMockRes();
      await loadHandler({ method: 'GET' }, res);
      assert.equal(res.statusCode, 200);
      assert.deepEqual(res.body.projects, []);
      assert.equal(res.headers['cache-control'], 'public, s-maxage=60, stale-while-revalidate=300');
    });
  });

  it('DBONLY-04, 25, 46: unconfigured Supabase returns 503 no-store while defaultSettings remain usable', async () => {
    await withEnv({ SUPABASE_URL: undefined, SUPABASE_SERVICE_ROLE_KEY: undefined }, async () => {
      await silenceWarns(async () => {
        const res = makeMockRes();
        await loadHandler({ method: 'GET' }, res);
        assert.equal(res.statusCode, 503);
        assert.equal(res.headers['cache-control'], 'no-store');
        assert.deepEqual(res.body, {
          ok: false,
          code: 'PROJECTS_UNAVAILABLE',
          error: 'Portfolio projects are temporarily unavailable.'
        });
        const settings = await getSettings();
        assert.deepEqual(settings, defaultSettings);
      });
    });
  });

  it('DBONLY-05: repository read failure returns 503 no-store', async () => {
    const origErr = console.error;
    console.error = () => {};
    try {
      await withMockSupabase(makeQueryMock(null, { error: { message: 'boom', code: '08006' } }), async () => {
        await silenceWarns(async () => {
          const res = makeMockRes();
          await loadHandler({ method: 'GET' }, res);
          assert.equal(res.statusCode, 503);
          assert.equal(res.headers['cache-control'], 'no-store');
          assert.equal(res.body.code, 'PROJECTS_UNAVAILABLE');
        });
      });
    } finally {
      console.error = origErr;
    }
  });

  it('DBONLY-06, 14: incomplete pagination returns 503 publicly and fails strict Admin with INCOMPLETE_SCAN', async () => {
    await withMockSupabase(makeQueryMock([makeProjectRow(TEST_PROJECTS[0])], { count: 5 }), async () => {
      await silenceWarns(async () => {
        const res = makeMockRes();
        await loadHandler({ method: 'GET' }, res);
        assert.equal(res.statusCode, 503);
        assert.equal(res.headers['cache-control'], 'no-store');
        await assert.rejects(() => getAdminProjects(), (err) => err.code === 'INCOMPLETE_SCAN');
      });
    });
  });

  it('DBONLY-07, 09, 10, 13, 27: malformed JSON / identity mismatch keeps valid siblings as partial no-store and fails strict Admin', async () => {
    const rows = [
      { id: 'bad-json-secret', slug: 'bad-json', data: '{broken' },
      { id: 'row-id', slug: 'mismatch', data: { ...TEST_PROJECTS[1], id: 'other-id', slug: 'mismatch' } },
      { id: TEST_PROJECTS[0].id, slug: 'wrong-slug', data: TEST_PROJECTS[0] },
      makeProjectRow(TEST_PROJECTS[2])
    ];
    await withMockSupabase(makeQueryMock(rows), async () => {
      await silenceWarns(async () => {
        const statusRes = await getProjectsWithStatus(false);
        assert.equal(statusRes.status, 'partial');
        assert.equal(statusRes.invalidCount, 3);
        assert.deepEqual(statusRes.projects.map((p) => p.slug), ['cosmic-egg']);

        const res = makeMockRes();
        await loadHandler({ method: 'GET' }, res);
        assert.equal(res.statusCode, 200);
        assert.equal(res.headers['cache-control'], 'no-store');
        assert.equal(res.body.projectsStatus, 'partial');
        assert.equal(res.body.invalidRecords, undefined);
        assert.equal(JSON.stringify(res.body).includes('bad-json-secret'), false);

        await assert.rejects(
          () => getAdminProjects(),
          (err) => err.status === 500 && err.code === 'INVALID_PROJECT_RECORD'
        );
      });
    });
  });

  it('DBONLY-08: all records invalid returns 503 no-store (never 200 [])', async () => {
    await withMockSupabase(makeQueryMock([{ id: 'bad', slug: 'bad', data: '{oops' }]), async () => {
      await silenceWarns(async () => {
        const res = makeMockRes();
        await loadHandler({ method: 'GET' }, res);
        assert.equal(res.statusCode, 503);
        assert.equal(res.headers['cache-control'], 'no-store');
        assert.equal(res.body.code, 'PROJECTS_UNAVAILABLE');
      });
    });
  });

  it('DBONLY-22, 23, 24: settings absent uses defaults, invalid public falls back, invalid overwrite blocked', async () => {
    let writes = 0;
    await withMockSupabase((table) => {
      if (table === 'mondo_projects') {
        return { select: async () => ({ data: [makeProjectRow(TEST_PROJECTS[0])], error: null }) };
      }
      return {
        select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { data: { broken: true } }, error: null }) }) }),
        upsert: async () => { writes += 1; return { error: null }; }
      };
    }, async () => {
      await silenceWarns(async () => {
        const res = makeMockRes();
        await loadHandler({ method: 'GET' }, res);
        assert.equal(res.statusCode, 200);
        assert.deepEqual(res.body.settings, defaultSettings);
        assert.equal(res.body.projects.length, 1);

        await assert.rejects(
          () => saveSettings(defaultSettings),
          (err) => err.status === 500 && err.code === 'INVALID_SETTINGS_RECORD'
        );
        assert.equal(writes, 0);
      });
    });
  });
});

describe('DBONLY-15..18, 41..43: No default resurrection and Admin DB-only workflows', () => {
  it('DBONLY-15, 16, 17, 18: unpublished, deleted, edited former default, and arbitrary new slug reflect DB only', async () => {
    const edited = { ...TEST_PROJECTS[1], title: 'Edited Cat Battles' };
    const brandNew = {
      ...TEST_PROJECTS[0],
      id: 'new-arbitrary-1',
      slug: 'brand-new-universe',
      title: 'Brand New Universe',
      order: 10
    };
    const rows = [
      makeProjectRow({ ...TEST_PROJECTS[0], published: false }), // unpublished former default
      // concept-cosmic / concept-dragon / concept-growth absent (deleted)
      makeProjectRow(edited),
      makeProjectRow(brandNew)
    ];
    await withMockSupabase(makeQueryMock(rows), async () => {
      const pub = await getProjects(false);
      assert.deepEqual(pub.map((p) => p.slug), ['cat-battle', 'brand-new-universe']);
      assert.equal(pub[0].title, 'Edited Cat Battles');
    });
  });

  it('DBONLY-41, 42, 43: Admin empty DB, saveProject, and reorder never inject defaults', async () => {
    const db = new Map();
    await withMockSupabase(() => ({
      select: async () => ({ data: [...db.values()].map((p) => makeProjectRow(p)), error: null }),
      insert: (row) => ({
        select: async () => {
          db.set(row.id, row.data);
          return { data: [{ id: row.id, slug: row.slug }], error: null };
        }
      }),
      update: (patch) => ({
        eq: (col, val) => ({
          select: async () => {
            if (!db.has(val)) return { data: [], error: null };
            db.set(val, patch.data);
            return { data: [{ id: val, slug: patch.slug }], error: null };
          }
        })
      })
    }), async () => {
      assert.deepEqual(await getAdminProjects(), []);
      const p1 = { ...TEST_PROJECTS[0], id: 'only-one', slug: 'only-one', order: 0 };
      const saved = await saveProject(p1, { mode: 'create' });
      assert.equal(saved.ok, true);
      assert.equal(db.size, 1);

      // Reorder attempting to include former default ID fails closed with 400
      await assert.rejects(
        () => reorderProjects(['only-one', 'concept-cat']),
        (err) => err.status === 400
      );
      assert.equal(db.size, 1);

      const reordered = await reorderProjects(['only-one']);
      assert.equal(reordered.ok, true);
      assert.equal(reordered.projects.length, 1);
    });
  });
});

describe('DBONLY-28..36, 11, 12, 20, 21: Client API, UI states, retries & late reconciliation', () => {
  let prevDocument;
  beforeEach(() => {
    prevDocument = globalThis.document;
    globalThis.document = {
      title: '',
      body: { dataset: {} },
      documentElement: { classList: makeClassList() },
      activeElement: null
    };
  });
  afterEach(() => {
    globalThis.document = prevDocument;
  });

  it('DBONLY-28: loadPublicContent validates payload shapes, preserves partial, and does not poison Retry', async () => {
    const origFetch = globalThis.fetch;
    try {
      globalThis.fetch = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ ok: true, settings: defaultSettings }) });
      await assert.rejects(() => loadPublicContent({ fresh: true }), (err) => err.code === 'INVALID_PAYLOAD');

      globalThis.fetch = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ ok: true, projects: [], projectsStatus: 'bogus' }) });
      await assert.rejects(() => loadPublicContent({ fresh: true }), (err) => err.code === 'INVALID_PAYLOAD');

      globalThis.fetch = async () => ({ ok: true, status: 200, text: async () => '{bad' });
      await assert.rejects(() => loadPublicContent({ fresh: true }), (err) => err.code === 'INVALID_PAYLOAD');

      // Recovery after failure succeeds (rejected promise never cached)
      globalThis.fetch = async () => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ ok: true, projects: [TEST_PROJECTS[0]], projectsStatus: 'partial', settings: defaultSettings })
      });
      const ok = await loadPublicContent();
      assert.equal(ok.projectsStatus, 'partial');
      assert.equal(ok.projects.length, 1);

      // In-flight deduplication shares one request
      const gate = deferred();
      let calls = 0;
      globalThis.fetch = () => {
        calls += 1;
        return gate.promise;
      };
      const a = loadPublicContent();
      const b = loadPublicContent();
      gate.resolve({ ok: true, status: 200, text: async () => JSON.stringify({ ok: true, projects: [] }) });
      const [ra, rb] = await Promise.all([a, b]);
      assert.equal(calls, 1);
      assert.deepEqual(ra.projects, []);
      assert.deepEqual(rb.projects, []);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('DBONLY-29, 30, 31: Work & Home handle filter during loading, failed retry, recovery retry, and partial UI', async () => {
    const work = makeWorkHarness();
    let attempt = 0;
    const pending1 = deferred();
    const m = mountWork({
      root: work.root,
      fetchContent: () => {
        attempt += 1;
        if (attempt === 1) return pending1.promise;
        if (attempt === 2) return Promise.reject(new Error('still down'));
        return Promise.resolve({ ok: true, projects: TEST_SIX_PROJECTS, projectsStatus: 'partial', settings: defaultSettings });
      }
    });

    // Click Trailers during loading: stays loading, zero false empty state
    work.buttons[2].click();
    assert.equal(work.grid.dataset.catalogState, CATALOG_STATES.LOADING);
    assert.match(work.grid.innerHTML, /work-skeleton/);
    assert.doesNotMatch(work.grid.innerHTML, /empty-state/);

    // Attempt 1 fails -> unavailable + retry
    await silenceWarns(async () => {
      pending1.reject(new Error('down'));
      await m;
    });
    assert.equal(work.grid.dataset.catalogState, CATALOG_STATES.UNAVAILABLE);
    assert.match(work.grid.innerHTML, /Try again/);

    // Attempt 2 fails -> stays recoverable
    await silenceWarns(async () => {
      work.grid._retryBtn.click();
      await new Promise((r) => setTimeout(r, 10));
    });
    assert.equal(work.grid.dataset.catalogState, CATALOG_STATES.UNAVAILABLE);

    // Attempt 3 recovers with partial catalog and remembers Trailers filter -> shows testtest + notice
    work.grid._retryBtn.click();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(work.grid.dataset.catalogState, CATALOG_STATES.PARTIAL);
    assert.match(work.grid.innerHTML, /work-partial-notice/);
    assert.match(work.grid.innerHTML, /testtest/);
    assert.doesNotMatch(work.grid.innerHTML, /Rainbow Orchard/);
    unmountWork({ root: work.root });

    // Empty state copy for non-Trailers category does NOT say trailer
    const allEmpty = renderWorkEmptyState('All', { hasProjects: false });
    assert.doesNotMatch(allEmpty, /trailer/i);
    const thumbEmpty = renderWorkEmptyState('Thumbnails', { hasProjects: true });
    assert.doesNotMatch(thumbEmpty, /trailer/i);

    // Home preserves non-project sections during outage and recovers on retry
    const home = makeHomeHarness();
    let hCall = 0;
    await silenceWarns(async () => {
      await mountHome({
        root: home.root,
        fetchContent: async () => {
          hCall += 1;
          if (hCall === 1) throw new Error('offline');
          return { ok: true, projects: [TEST_PROJECTS[0]], settings: defaultSettings };
        }
      });
    });
    assert.equal(home.grid.dataset.catalogState, CATALOG_STATES.UNAVAILABLE);
    home.grid._retryBtn.click();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(home.grid.dataset.catalogState, CATALOG_STATES.LOADED);
    assert.match(home.grid.innerHTML, /Rainbow Orchard/);
    unmountHome({ root: home.root });
  });

  it('DBONLY-11, 12, 20, 21: detail partial catalog + related projects strictly from DB', async () => {
    // DBONLY-11: valid sibling in partial catalog renders
    const h1 = makeProjectHarness();
    await mountProject({
      root: h1.root,
      slug: 'rainbow-orchard',
      fetchContent: async () => ({
        ok: true,
        projects: [TEST_PROJECTS[0], { ...TEST_PROJECTS[1], published: false }],
        projectsStatus: 'partial'
      }),
      trackEvent: () => {}
    });
    assert.match(h1.intro.innerHTML, /Rainbow Orchard/);
    assert.equal(h1.explore.innerHTML, ''); // DBONLY-20/21: unpublished excluded -> 0 related
    unmountProject({ root: h1.root });

    // DBONLY-12: missing slug in partial catalog MUST stay recoverable error (never not-found)
    const h2 = makeProjectHarness();
    await mountProject({
      root: h2.root,
      slug: 'cat-battle',
      fetchContent: async () => ({
        ok: true,
        projects: [TEST_PROJECTS[0]],
        projectsStatus: 'partial'
      }),
      trackEvent: () => {}
    });
    assert.equal(h2.main.classList.contains('has-project-not-found'), false);
    assert.equal(h2.main.classList.contains('has-project-error'), true);
    unmountProject({ root: h2.root });
  });

  it('DBONLY-32, 33, 34, 35, 36: late detail reconciliation, unmount guard & overlapping retry ownership', async () => {
    const origSetTimeout = globalThis.setTimeout;
    const origClearTimeout = globalThis.clearTimeout;
    let fakeTimerCb = null;
    globalThis.setTimeout = (fn, ms) => {
      if (ms === 3000) {
        fakeTimerCb = fn;
        return 999999;
      }
      return origSetTimeout(fn, ms);
    };
    globalThis.clearTimeout = (id) => {
      if (id === 999999) {
        fakeTimerCb = null;
        return;
      }
      origClearTimeout(id);
    };

    try {
      // DBONLY-32: timeout -> late matching project recovers, tracks once, attaches hero_media
      const h32 = makeProjectHarness({ withHeroImg: true });
      const tracked = [];
      const d32 = deferred();
      const m32 = mountProject({
        root: h32.root,
        slug: 'rainbow-orchard',
        fetchContent: () => d32.promise,
        trackEvent: (t, s) => tracked.push([t, s])
      });
      fakeTimerCb();
      await m32;
      assert.equal(h32.main.classList.contains('has-project-error'), true);
      d32.resolve({ ok: true, projects: TEST_SIX_PROJECTS, settings: defaultSettings });
      await new Promise((r) => origSetTimeout(r, 15));
      assert.equal(h32.main.classList.contains('has-project-error'), false);
      assert.match(h32.intro.innerHTML, /Rainbow Orchard/);
      assert.deepEqual(tracked, [['project_open', 'rainbow-orchard']]);
      unmountProject({ root: h32.root });

      // DBONLY-33: timeout -> late complete response WITHOUT slug transitions to not-found
      const h33 = makeProjectHarness();
      const d33 = deferred();
      const m33 = mountProject({
        root: h33.root,
        slug: 'missing-slug',
        fetchContent: () => d33.promise,
        trackEvent: () => {}
      });
      fakeTimerCb();
      await m33;
      assert.equal(h33.main.classList.contains('has-project-error'), true);
      d33.resolve({ ok: true, projects: [TEST_PROJECTS[0]] });
      await new Promise((r) => origSetTimeout(r, 15));
      assert.equal(h33.main.classList.contains('has-project-error'), false);
      assert.equal(h33.main.classList.contains('has-project-not-found'), true);
      unmountProject({ root: h33.root });

      // DBONLY-34: timeout -> late partial missing stays recoverable error
      const h34 = makeProjectHarness();
      const d34 = deferred();
      const m34 = mountProject({
        root: h34.root,
        slug: 'missing-slug',
        fetchContent: () => d34.promise,
        trackEvent: () => {}
      });
      fakeTimerCb();
      await m34;
      d34.resolve({ ok: true, projects: [TEST_PROJECTS[0]], projectsStatus: 'partial' });
      await new Promise((r) => origSetTimeout(r, 15));
      assert.equal(h34.main.classList.contains('has-project-error'), true);
      assert.equal(h34.main.classList.contains('has-project-not-found'), false);
      unmountProject({ root: h34.root });

      // DBONLY-35: unmount before late response ignores result & fires zero analytics
      const h35 = makeProjectHarness();
      const tracked35 = [];
      const d35 = deferred();
      const m35 = mountProject({
        root: h35.root,
        slug: 'rainbow-orchard',
        fetchContent: () => d35.promise,
        trackEvent: (t, s) => tracked35.push([t, s])
      });
      unmountProject({ root: h35.root });
      d35.resolve({ ok: true, projects: TEST_SIX_PROJECTS });
      await m35;
      assert.equal(h35.intro.innerHTML, '');
      assert.deepEqual(tracked35, []);

      // DBONLY-36: overlapping retry owns final state; stale slow request cannot overwrite
      const h36 = makeProjectHarness();
      const dOld = deferred();
      const dNew = deferred();
      let req = 0;
      const fetcher = () => {
        req += 1;
        return req === 1 ? dOld.promise : dNew.promise;
      };
      const mOld = mountProject({ root: h36.root, slug: 'rainbow-orchard', fetchContent: fetcher, trackEvent: () => {} });
      const mNew = mountProject({ root: h36.root, slug: 'rainbow-orchard', fetchContent: fetcher, forceRetry: true, trackEvent: () => {} });
      dNew.resolve({ ok: true, projects: [{ ...TEST_PROJECTS[0], title: 'Fresh Retry Title' }] });
      await mNew;
      dOld.resolve({ ok: true, projects: [{ ...TEST_PROJECTS[0], title: 'Stale Old Title' }] });
      await mOld;
      assert.match(h36.intro.innerHTML, /Fresh Retry Title/);
      assert.doesNotMatch(h36.intro.innerHTML, /Stale Old Title/);
      unmountProject({ root: h36.root });
    } finally {
      globalThis.setTimeout = origSetTimeout;
      globalThis.clearTimeout = origClearTimeout;
    }
  });
});

describe('DBONLY-37..40, 44, 45: Responsive metadata, zero fallbacks & clean HTML', () => {
  it('DBONLY-37..40: five migrated pairs, managed /media pair, legacy single image, nested /assets & HTTPS', () => {
    for (const p of TEST_PROJECTS) {
      const attrs = cardMod.buildProjectImageAttrs(p, { context: 'card' });
      assert.equal(attrs.isDynamicResponsive, true);
      assert.ok(attrs.srcset.includes(`${p.imageSmall} 800w, ${p.image} 1600w`));
      assert.equal(attrs.height, p.slug === 'dragon-escape' ? 965 : 900);
    }

    const mediaPair = cardMod.buildProjectImageAttrs({
      image: '/media/11111111-1111-4111-8111-111111111111.webp',
      imageSmall: '/media/22222222-2222-4222-8222-222222222222.webp',
      imageWidth: 1600,
      imageHeight: 900,
      imageSmallWidth: 800
    });
    assert.equal(mediaPair.isDynamicResponsive, true);

    const legacy = cardMod.buildProjectImageAttrs(TEST_SIX_PROJECTS[5]);
    assert.equal(legacy.isDynamicResponsive, false);
    assert.equal(legacy.srcset, '');

    const nestedHttps = cardMod.buildProjectImageAttrs({
      image: '/assets/nested/sub/hero-1600.webp',
      imageSmall: 'https://cdn.example.com/hero-800.webp',
      imageWidth: 1600,
      imageHeight: 900,
      imageSmallWidth: 800
    });
    assert.equal(nestedHttps.isDynamicResponsive, true);
  });

  it('DBONLY-44, 45: zero fallback exports, zero static cards in HTML, neutral og:image & intact non-project sections', () => {
    assert.equal(serverDefaults.defaultProjects, undefined);
    assert.equal(libDefaults.defaultProjects, undefined);
    assert.equal(clientDefaults.defaultProjects, undefined);
    assert.equal(cardMod.LOCAL_PROJECTS, undefined);

    const homeHtml = fs.readFileSync(path.join(process.cwd(), 'public/index.html'), 'utf8');
    const workHtml = fs.readFileSync(path.join(process.cwd(), 'public/work/index.html'), 'utf8');
    const projHtml = fs.readFileSync(path.join(process.cwd(), 'public/work/project.html'), 'utf8');

    for (const html of [homeHtml, workHtml]) {
      assert.equal(html.includes('class="project-card"'), false);
      assert.equal(html.includes('Rainbow Orchard'), false);
      assert.equal(html.includes('content="https://www.mondo-studio.org/assets/film/poster-brand-mark.webp"'), true);
      assert.equal(html.includes('data-catalog-state="loading"'), true);
    }
    assert.equal(homeHtml.includes('id="mondo-film-video"'), true);
    assert.equal(homeHtml.includes('id="packages-grid"'), true);
    assert.equal(homeHtml.includes('class="faq-list"'), true);
    assert.equal(projHtml.includes('pre-rendered portfolio collection'), false);

    // Partial empty-filter notice stays recoverable
    const g = makeGrid('work-grid');
    renderFilteredProjectsGrid(g, [TEST_PROJECTS[0]], 'Trailers', null, {
      catalogState: CATALOG_STATES.PARTIAL,
      onRetry: () => {}
    });
    assert.match(g.innerHTML, /work-unavailable-state/);
  });
});
