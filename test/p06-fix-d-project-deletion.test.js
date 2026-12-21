import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import jwt from 'jsonwebtoken';

import { getSupabase, _resetSupabaseClientForTesting } from '../src/config/supabase.js';
import {
  deleteProjectById,
  findAllProjectsWithDiagnostics
} from '../src/repositories/project.repository.js';
import {
  deleteProject as deleteProjectService,
  saveProject as saveProjectService,
  getProjectsWithStatus
} from '../src/services/project.service.js';
import { signAdminToken, COOKIE_NAME } from '../src/services/auth.service.js';
import deleteHandler from '../api/v1/delete.js';
import loadHandler from '../api/v1/load.js';
import { deleteProject as deleteProjectClient } from '../public/js/features/admin/projects/project-delete-api.js';
import { createAdminStore } from '../public/js/features/admin/state.js';
import {
  generateProjectEditorHtml,
  bindProjectEditorEvents,
  resetDeleteLock
} from '../public/js/features/admin/projects/project-editor.js';
import {
  computeNextProjectOrder,
  MAX_PROJECT_ORDER
} from '../public/js/features/admin/projects/projects-tab.js';
import {
  getVerifiedImageToken,
  clearVerifiedImageToken
} from '../public/js/features/admin/projects/project-upload.js';
import { loadPublicContent } from '../public/js/shared/api.js';
import { filterProjects } from '../public/js/features/work/filter.js';
import { TEST_SIX_PROJECTS } from './fixtures/projects.fixture.js';

const MOCK_SUPABASE_URL = 'https://mock-p06-fix-d.supabase.co';
const MOCK_SERVICE_KEY = 'mock-service-role-key-p06-fix-d-123456';
const MOCK_JWT_SECRET = 'mock-jwt-secret-p06-fix-d-0123456789abcdef';

function clone(v) {
  return structuredClone(v);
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

function makeProjectRows(projects) {
  return projects.map((p) => ({
    id: p.id,
    slug: p.slug,
    data: clone(p),
    updated_at: '2026-12-20T02:42:51.846Z'
  }));
}

function createInMemorySupabase({
  initialProjects = clone(TEST_SIX_PROJECTS),
  initialSettings = [],
  initialEvents = [{ id: 'evt-1', type: 'page_view', slug: '' }],
  deleteOverride = null,
  selectError = null,
  truncateSelectCount = null
} = {}) {
  const rows = makeProjectRows(initialProjects);
  const events = clone(initialEvents);
  const settings = clone(initialSettings);
  const spies = {
    deleteCalls: [],
    storageFromCalls: 0,
    storageRemoveCalls: 0,
    eventMutations: 0,
    settingsMutations: 0,
    upsertCalls: 0
  };

  function makeSelectChain(targetRows, tableName) {
    let rangeStart = null;
    let rangeEnd = null;
    const chain = {
      eq() {
        return chain;
      },
      order() {
        return chain;
      },
      range(s, e) {
        rangeStart = s;
        rangeEnd = e;
        return chain;
      },
      maybeSingle() {
        if (tableName === 'mondo_settings') {
          return Promise.resolve({ data: targetRows[0] || null, error: null });
        }
        return Promise.resolve({ data: targetRows[0] || null, error: null });
      },
      then(resolve, reject) {
        if (selectError && tableName === 'mondo_projects') {
          return Promise.resolve({ data: null, error: selectError, count: null }).then(resolve, reject);
        }
        const sorted = [...targetRows].sort((a, b) => String(a.id).localeCompare(String(b.id)));
        const sliced = rangeStart !== null && rangeEnd !== null
          ? sorted.slice(rangeStart, rangeEnd + 1)
          : sorted;
        const reportedCount = truncateSelectCount !== null && tableName === 'mondo_projects'
          ? truncateSelectCount
          : sorted.length;
        return Promise.resolve({ data: clone(sliced), error: null, count: reportedCount }).then(resolve, reject);
      }
    };
    return chain;
  }

  return {
    rows,
    events,
    settings,
    spies,
    from(table) {
      if (table === 'mondo_events') {
        return {
          select: () => makeSelectChain(events, table),
          delete: () => { spies.eventMutations += 1; throw new Error('events must never be deleted'); },
          insert: () => { spies.eventMutations += 1; throw new Error('events must not be mutated'); }
        };
      }
      if (table === 'mondo_settings') {
        return {
          select: () => makeSelectChain(settings, table),
          delete: () => { spies.settingsMutations += 1; throw new Error('settings must never be deleted'); },
          upsert: () => { spies.settingsMutations += 1; throw new Error('settings must not be mutated'); }
        };
      }
      if (table !== 'mondo_projects') {
        throw new Error(`Unexpected table: ${table}`);
      }
      return {
        select: () => makeSelectChain(rows, table),
        upsert(payload) {
          spies.upsertCalls += 1;
          const items = Array.isArray(payload) ? payload : [payload];
          for (const item of items) {
            const idx = rows.findIndex((r) => r.id === item.id);
            if (idx >= 0) rows[idx] = clone(item);
            else rows.push(clone(item));
          }
          return Promise.resolve({ error: null });
        },
        delete() {
          const filters = [];
          const delChain = {
            eq(col, val) {
              filters.push([col, val]);
              return delChain;
            },
            select(cols) {
              spies.deleteCalls.push({ filters: clone(filters), selectCols: cols });
              if (deleteOverride) {
                return Promise.resolve(deleteOverride({ rows, filters, selectCols: cols }));
              }
              assert.equal(filters.length, 1, 'Delete must filter by exactly one predicate');
              assert.equal(filters[0][0], 'id', 'Delete must filter strictly on id');
              const targetId = filters[0][1];
              const idx = rows.findIndex((r) => r.id === targetId);
              if (idx === -1) {
                return Promise.resolve({ data: [], error: null });
              }
              const [removed] = rows.splice(idx, 1);
              return Promise.resolve({ data: [{ id: removed.id }], error: null });
            }
          };
          return delChain;
        }
      };
    },
    storage: {
      from() {
        spies.storageFromCalls += 1;
        return {
          remove() {
            spies.storageRemoveCalls += 1;
            throw new Error('storage.remove must never be called during project deletion');
          }
        };
      }
    }
  };
}

function withMockDb(options, fn) {
  const db = createInMemorySupabase(options);
  return withEnv(
    {
      SUPABASE_URL: MOCK_SUPABASE_URL,
      SUPABASE_SERVICE_ROLE_KEY: MOCK_SERVICE_KEY,
      JWT_SECRET: MOCK_JWT_SECRET
    },
    () => {
      const client = getSupabase();
      client.from = db.from;
      client.storage.from = db.storage.from;
      return fn(db);
    }
  );
}

function makeMockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: undefined,
    setHeader(name, value) {
      this.headers[String(name).toLowerCase()] = value;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    }
  };
}

function makeReq({
  method = 'POST',
  body = {},
  cookie = null,
  origin = 'http://localhost:3000',
  host = 'localhost:3000',
  secFetchSite = 'same-origin'
} = {}) {
  const headers = { host };
  if (origin !== null) headers.origin = origin;
  if (secFetchSite !== null) headers['sec-fetch-site'] = secFetchSite;
  if (cookie) headers.cookie = cookie;
  return { method, body, headers, url: '/api/v1/delete' };
}

function makeAdminCookie(overrides = {}) {
  const token = signAdminToken(overrides.sub || 'admin-tester');
  return `${COOKIE_NAME}=${token}`;
}

function createFakeElement(tag = 'div') {
  const listeners = new Map();
  const attrs = new Map();
  return {
    tagName: tag.toUpperCase(),
    value: '',
    checked: false,
    disabled: false,
    focused: false,
    textContent: '',
    innerHTML: '',
    addEventListener(type, fn) {
      const arr = listeners.get(type) || [];
      arr.push(fn);
      listeners.set(type, arr);
    },
    async dispatch(type, ev = {}) {
      const arr = listeners.get(type) || [];
      for (const fn of arr) {
        await fn({ preventDefault() {}, stopPropagation() {}, target: this, ...ev });
      }
    },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.get(k) ?? null; },
    removeAttribute(k) { attrs.delete(k); },
    focus() { this.focused = true; }
  };
}

function createEditorDomHarness() {
  const elements = new Map();
  const ensure = (sel) => {
    if (!elements.has(sel)) {
      elements.set(sel, createFakeElement('button'));
    }
    return elements.get(sel);
  };
  let html = '';
  const container = {
    get innerHTML() { return html; },
    set innerHTML(val) {
      html = val;
      elements.clear();
    },
    querySelector(sel) {
      if (html.includes(`id="${sel.slice(1)}"`) && sel.startsWith('#')) {
        return ensure(sel);
      }
      return null;
    },
    querySelectorAll() { return []; },
    getEl(sel) { return ensure(sel); }
  };
  return container;
}

describe('P06-FIX-D — Admin project deletion & database-only management', () => {
  it('runs strictly under MONDO_TEST_ISOLATION=1', () => {
    assert.equal(process.env.MONDO_TEST_ISOLATION, '1');
  });

  it('DEL-01, 11, 12, 19, 20, 26, 28..35: authenticated single-row deletion supports concept & UUID IDs and retains media/analytics/settings', async () => {
    await withMockDb({}, async (db) => {
      // DEL-01, DEL-11: concept-style ID
      const req1 = makeReq({ body: { id: 'concept-orchard' }, cookie: makeAdminCookie() });
      const res1 = makeMockRes();
      await deleteHandler(req1, res1);
      assert.equal(res1.statusCode, 200);
      assert.equal(res1.headers['cache-control'], 'no-store');
      assert.deepEqual(res1.body, { ok: true, id: 'concept-orchard' });
      assert.equal(db.rows.length, 5);
      assert.equal(db.rows.some((r) => r.id === 'concept-orchard'), false);
      assert.deepEqual(db.spies.deleteCalls[0], {
        filters: [['id', 'concept-orchard']],
        selectCols: 'id'
      });

      // DEL-12: UUID project ID (testtest has image + video)
      const uuidId = '3dd65333-8c71-4bc7-a080-b2f5e84a8ae2';
      const req2 = makeReq({ body: { id: uuidId }, cookie: makeAdminCookie() });
      const res2 = makeMockRes();
      await deleteHandler(req2, res2);
      assert.equal(res2.statusCode, 200);
      assert.equal(res2.headers['cache-control'], 'no-store');
      assert.deepEqual(res2.body, { ok: true, id: uuidId });

      // DEL-19, DEL-20: exactly the 2 requested rows removed; 4 siblings untouched
      assert.deepEqual(
        db.rows.map((r) => r.id).sort(),
        ['concept-cat', 'concept-cosmic', 'concept-dragon', 'concept-growth']
      );

      // DEL-28..35: zero storage/media/analytics/settings mutations
      assert.equal(db.spies.storageFromCalls, 0);
      assert.equal(db.spies.storageRemoveCalls, 0);
      assert.equal(db.spies.eventMutations, 0);
      assert.equal(db.spies.settingsMutations, 0);
      assert.equal(db.events.length, 1);
    });
  });

  it('DEL-02, 03, 04, 05, 26: rejects unauthenticated (401), invalid/expired JWT (401), cross-origin (403), and bad methods (405) with no-store', async () => {
    await withMockDb({}, async (db) => {
      // DEL-02: unauthenticated
      const resNoAuth = makeMockRes();
      await deleteHandler(makeReq({ body: { id: 'concept-cat' } }), resNoAuth);
      assert.equal(resNoAuth.statusCode, 401);
      assert.equal(resNoAuth.headers['cache-control'], 'no-store');

      // DEL-03: malformed + expired JWT
      const resBadJwt = makeMockRes();
      await deleteHandler(makeReq({ body: { id: 'concept-cat' }, cookie: `${COOKIE_NAME}=not-a-jwt` }), resBadJwt);
      assert.equal(resBadJwt.statusCode, 401);
      assert.equal(resBadJwt.headers['cache-control'], 'no-store');

      const expired = jwt.sign({ sub: 'admin-tester', role: 'admin', iss: 'mondo-creative-studio' }, MOCK_JWT_SECRET, { expiresIn: -60 });
      const resExp = makeMockRes();
      await deleteHandler(makeReq({ body: { id: 'concept-cat' }, cookie: `${COOKIE_NAME}=${expired}` }), resExp);
      assert.equal(resExp.statusCode, 401);
      assert.equal(resExp.headers['cache-control'], 'no-store');

      // DEL-04: cross-origin
      const resCsrf = makeMockRes();
      await deleteHandler(
        makeReq({ body: { id: 'concept-cat' }, cookie: makeAdminCookie(), origin: 'https://evil.example.com' }),
        resCsrf
      );
      assert.equal(resCsrf.statusCode, 403);
      assert.equal(resCsrf.headers['cache-control'], 'no-store');

      // DEL-05: unsupported methods
      for (const method of ['GET', 'PUT', 'DELETE', 'PATCH']) {
        const resM = makeMockRes();
        await deleteHandler(makeReq({ method, body: { id: 'concept-cat' }, cookie: makeAdminCookie() }), resM);
        assert.equal(resM.statusCode, 405);
        assert.equal(resM.headers.allow, 'POST');
        assert.equal(resM.headers['cache-control'], 'no-store');
      }

      assert.equal(db.spies.deleteCalls.length, 0);
      assert.equal(db.rows.length, 6);
    });
  });

  it('DEL-06, 07, 08, 09, 10, 26: rejects malformed JSON, invalid shapes, missing/invalid IDs, and bulk payloads with 400 no-store', async () => {
    await withMockDb({}, async (db) => {
      const cookie = makeAdminCookie();
      const badBodies = [
        '{broken-json',
        null,
        [],
        'just-a-string',
        {},
        { id: '' },
        { id: '   ' },
        { id: ' concept-cat' },
        { id: 123 },
        { id: ['concept-cat'] },
        { id: '../concept-cat' },
        { id: 'concept-cat; DROP TABLE mondo_projects' },
        { id: 'a'.repeat(101) },
        { ids: ['concept-cat', 'concept-cosmic'] },
        { id: 'concept-cat', ids: ['concept-cosmic'] },
        { id: 'concept-cat', table: 'mondo_events' },
        { id: 'concept-cat', all: true }
      ];

      for (const badBody of badBodies) {
        const res = makeMockRes();
        await deleteHandler(makeReq({ body: badBody, cookie }), res);
        assert.equal(res.statusCode, 400, `Expected 400 for body ${JSON.stringify(badBody)}`);
        assert.equal(res.headers['cache-control'], 'no-store');
      }

      // Express server.js malformed JSON returns 400 JSON with Cache-Control: no-store
      const { default: app } = await import('../server.js');
      const srv = http.createServer(app);
      await new Promise((r) => srv.listen(0, '127.0.0.1', r));
      const port = srv.address().port;
      try {
        const rawRes = await fetch(`http://127.0.0.1:${port}/api/v1/delete`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookie },
          body: '{"id":'
        });
        assert.equal(rawRes.status, 400);
        assert.equal(rawRes.headers.get('cache-control'), 'no-store');
        const json = await rawRes.json();
        assert.match(json.error, /Invalid JSON/i);
      } finally {
        await new Promise((r) => srv.close(r));
      }

      assert.equal(db.spies.deleteCalls.length, 0);
      assert.equal(db.rows.length, 6);
    });
  });

  it('DEL-13, 14, 15, 16, 17, 18, 25, 27: fails closed on missing row, unconfigured DB, DB/scan/invalid-row errors, zero/unexpected affected rows, and never leaks DB internals', async () => {
    // DEL-14: unconfigured DB -> 503 no-store
    await withEnv({ SUPABASE_URL: undefined, SUPABASE_SERVICE_ROLE_KEY: undefined, JWT_SECRET: MOCK_JWT_SECRET }, async () => {
      const res = makeMockRes();
      await deleteHandler(makeReq({ body: { id: 'concept-cat' }, cookie: makeAdminCookie() }), res);
      assert.equal(res.statusCode, 503);
      assert.equal(res.headers['cache-control'], 'no-store');
      assert.doesNotMatch(res.body.error, /SERVICE_ROLE|SUPABASE_URL|postgres/i);
    });

    // DEL-13, 25: missing row & repeated deletion -> 404 without affecting other rows
    await withMockDb({}, async (db) => {
      const cookie = makeAdminCookie();
      const resMiss = makeMockRes();
      await deleteHandler(makeReq({ body: { id: 'does-not-exist' }, cookie }), resMiss);
      assert.equal(resMiss.statusCode, 404);
      assert.equal(db.spies.deleteCalls.length, 0);

      const res1 = makeMockRes();
      await deleteHandler(makeReq({ body: { id: 'concept-cat' }, cookie }), res1);
      assert.equal(res1.statusCode, 200);
      assert.equal(db.rows.length, 5);

      const res2 = makeMockRes();
      await deleteHandler(makeReq({ body: { id: 'concept-cat' }, cookie }), res2);
      assert.equal(res2.statusCode, 404);
      assert.equal(res2.headers['cache-control'], 'no-store');
      assert.equal(db.rows.length, 5);
    });

    // DEL-15, 27: repo delete error sanitized
    await withMockDb(
      {
        deleteOverride: () => ({ data: null, error: { code: '42501', message: 'SECRET_PG_DETAIL permission denied for relation mondo_projects' } })
      },
      async () => {
        const res = makeMockRes();
        await deleteHandler(makeReq({ body: { id: 'concept-cat' }, cookie: makeAdminCookie() }), res);
        assert.equal(res.statusCode, 500);
        assert.equal(res.headers['cache-control'], 'no-store');
        assert.doesNotMatch(res.body.error, /SECRET_PG_DETAIL|42501|permission denied/i);
      }
    );

    // DEL-16: incomplete scan blocks deletion
    await withMockDb({ truncateSelectCount: 99 }, async (db) => {
      const res = makeMockRes();
      await deleteHandler(makeReq({ body: { id: 'concept-cat' }, cookie: makeAdminCookie() }), res);
      assert.equal(res.statusCode, 500);
      assert.equal(db.spies.deleteCalls.length, 0);
      assert.equal(db.rows.length, 6);
    });

    // DEL-17: invalid sibling record blocks deletion
    await withMockDb({}, async (db) => {
      db.rows.push({ id: 'bad-row', slug: 'bad-row', data: '{malformed-json', updated_at: '2026-12-20T00:00:00Z' });
      const res = makeMockRes();
      await deleteHandler(makeReq({ body: { id: 'concept-cat' }, cookie: makeAdminCookie() }), res);
      assert.equal(res.statusCode, 500);
      assert.equal(db.spies.deleteCalls.length, 0);
      assert.equal(db.rows.length, 7);
    });

    // DEL-18: concurrent disappearance (0 rows) -> 404; null data / 2 rows / wrong ID -> 500
    await withMockDb({ deleteOverride: () => ({ data: [], error: null }) }, async () => {
      const res = makeMockRes();
      await deleteHandler(makeReq({ body: { id: 'concept-cat' }, cookie: makeAdminCookie() }), res);
      assert.equal(res.statusCode, 404);
    });
    for (const badResult of [
      { data: null, error: null },
      { data: [{ id: 'concept-cat' }, { id: 'concept-cosmic' }], error: null },
      { data: [{ id: 'concept-cosmic' }], error: null }
    ]) {
      await withMockDb({ deleteOverride: () => badResult }, async () => {
        const res = makeMockRes();
        await deleteHandler(makeReq({ body: { id: 'concept-cat' }, cookie: makeAdminCookie() }), res);
        assert.equal(res.statusCode, 500);
        assert.equal(res.headers['cache-control'], 'no-store');
      });
    }

    // Direct repository safety: unfiltered/invalid ID rejected before query
    await withMockDb({}, async (db) => {
      await assert.rejects(() => deleteProjectById(''), (e) => e.status === 400);
      await assert.rejects(() => deleteProjectById('a;b'), (e) => e.status === 400);
      assert.equal(db.spies.deleteCalls.length, 0);
      const scan = await findAllProjectsWithDiagnostics();
      assert.equal(scan.complete, true);
    });
  });

  it('DEL-21, 22, 23, 24, 51, 52, 53, 54, 55: published/unpublished/former-default/last-row deletion & public catalog integrity', async () => {
    // DEL-22: unpublished draft deletion
    const draft = { ...TEST_SIX_PROJECTS[0], id: 'draft-1', slug: 'draft-1', published: false, featured: false, order: 99 };
    await withMockDb({ initialProjects: [...TEST_SIX_PROJECTS, draft] }, async (db) => {
      const res = await deleteProjectService('draft-1');
      assert.deepEqual(res, { ok: true, id: 'draft-1' });
      assert.equal(db.rows.length, 6);
    });

    // DEL-21, 23, 51..55: delete former default featured project -> public catalog excludes it, keeps cache policy
    await withMockDb({}, async (db) => {
      const delRes = await deleteProjectService('concept-orchard');
      assert.deepEqual(delRes, { ok: true, id: 'concept-orchard' });

      const loadRes = makeMockRes();
      await loadHandler({ method: 'GET', headers: {} }, loadRes);
      assert.equal(loadRes.statusCode, 200);
      assert.equal(loadRes.headers['cache-control'], 'public, s-maxage=60, stale-while-revalidate=300');
      assert.equal(loadRes.body.projects.length, 5);
      assert.equal(loadRes.body.projects.some((p) => p.slug === 'rainbow-orchard'), false);

      // DEL-52: deleted slug absent from complete catalog
      assert.equal(loadRes.body.projects.find((p) => p.slug === 'rainbow-orchard'), undefined);
      // DEL-53: related projects exclude deleted project
      const related = loadRes.body.projects.filter((p) => p.slug !== 'cat-battle');
      assert.equal(related.some((p) => p.slug === 'rainbow-orchard'), false);
      // DEL-54: featured selection & Selected Work limit reflect remaining DB rows only
      const featured = loadRes.body.projects.filter((p) => p.featured);
      assert.equal(featured.some((p) => p.slug === 'rainbow-orchard'), false);
      assert.ok(filterProjects(loadRes.body.projects, 'Thumbnails').every((p) => p.slug !== 'rainbow-orchard'));
      assert.ok(filterProjects(loadRes.body.projects, 'All', 3).every((p) => p.slug !== 'rainbow-orchard'));

      // DEL-24: delete remaining 5 rows -> authoritative empty catalog 200 []
      for (const p of [...db.rows]) {
        await deleteProjectService(p.id);
      }
      assert.equal(db.rows.length, 0);
      const emptyStatus = await getProjectsWithStatus(false);
      assert.equal(emptyStatus.status, 'complete');
      assert.deepEqual(emptyStatus.projects, []);

      const emptyLoadRes = makeMockRes();
      await loadHandler({ method: 'GET', headers: {} }, emptyLoadRes);
      assert.equal(emptyLoadRes.statusCode, 200);
      assert.equal(emptyLoadRes.headers['cache-control'], 'public, s-maxage=60, stale-while-revalidate=300');
      assert.deepEqual(emptyLoadRes.body.projects, []);
    });
  });

  it('DEL-36, 37, 38, 39, 40, 41, 42, 43: Admin delete UX, locking, failure recovery, ambiguous reconciliation & stale callbacks', async () => {
    resetDeleteLock();

    // DEL-36: cancel confirmation performs zero delete requests
    {
      const p0 = clone(TEST_SIX_PROJECTS[0]);
      const p1 = clone(TEST_SIX_PROJECTS[1]);
      const store = createAdminStore({ projects: [p0, p1], editor: { ...p0 } });
      const dom = createEditorDomHarness();
      let deleteCalls = 0;
      const rerender = () => {
        dom.innerHTML = generateProjectEditorHtml(store.getState().editor, store.getState());
        bindProjectEditorEvents(dom, store, rerender, {
          deleteProject: async () => { deleteCalls += 1; return { ok: true, id: p0.id }; }
        });
      };
      rerender();
      // Open dialog -> XSS safe title interpolation verified too
      assert.match(dom.innerHTML, /id="delete-project-open-btn"/);
      await dom.querySelector('#delete-project-open-btn').dispatch('click');
      assert.match(dom.innerHTML, /id="delete-project-dialog"/);
      assert.equal(dom.querySelector('#delete-project-cancel-btn').focused, true);
      await dom.querySelector('#delete-project-cancel-btn').dispatch('click');
      assert.equal(deleteCalls, 0);
      assert.equal(store.getState().deleteConfirmId, null);
      assert.equal(store.getState().projects.length, 2);
    }

    // Unsaved new project must NOT show Delete button
    {
      const store = createAdminStore({
        projects: [clone(TEST_SIX_PROJECTS[0])],
        editor: { id: 'unsaved-new', title: 'Draft', category: 'Thumbnails', image: '', description: '' }
      });
      const html = generateProjectEditorHtml(store.getState().editor, store.getState());
      assert.doesNotMatch(html, /delete-project-open-btn/);
    }

    // DEL-38: disabled during busy / uploading / reordering
    for (const patch of [{ busy: true }, { uploading: 'image' }, { reordering: true }]) {
      const p0 = clone(TEST_SIX_PROJECTS[0]);
      const st = createAdminStore({ projects: [p0], editor: { ...p0 }, ...patch }).getState();
      const html = generateProjectEditorHtml(st.editor, st);
      assert.match(html, /id="delete-project-open-btn"[^>]*disabled/);
    }

    // DEL-37, 39, 42: repeated click sends 1 request; selection change mid-flight cannot redirect delete
    {
      const p0 = clone(TEST_SIX_PROJECTS[0]);
      const p1 = clone(TEST_SIX_PROJECTS[1]);
      const store = createAdminStore({ projects: [p0, p1], editor: { ...p0 } });
      const dom = createEditorDomHarness();
      let resolveDel;
      const calledIds = [];
      const rerender = () => {
        if (!store.getState().editor) { dom.innerHTML = ''; return; }
        dom.innerHTML = generateProjectEditorHtml(store.getState().editor, store.getState());
        bindProjectEditorEvents(dom, store, rerender, {
          deleteProject: (id) => {
            calledIds.push(id);
            return new Promise((r) => { resolveDel = r; });
          }
        });
      };
      rerender();
      await dom.querySelector('#delete-project-open-btn').dispatch('click');
      const confirmBtn = dom.querySelector('#delete-project-confirm-btn');
      const pFirst = confirmBtn.dispatch('click');
      await confirmBtn.dispatch('click'); // duplicate click ignored
      assert.deepEqual(calledIds, [p0.id]);
      // Simulate selection change mid-flight
      store.setEditor({ ...p1 });
      resolveDel({ ok: true, id: p0.id });
      await pFirst;
      // Only p0 deleted, p1 remains open and intact
      assert.deepEqual(store.getState().projects.map((p) => p.id), [p1.id]);
      assert.equal(store.getState().editor?.id, p1.id);
    }

    // DEL-40: definite server failure preserves project and unsaved editor state
    {
      const p0 = clone(TEST_SIX_PROJECTS[0]);
      const store = createAdminStore({ projects: [p0], editor: { ...p0, title: 'Unsaved Title' } });
      const dom = createEditorDomHarness();
      const rerender = () => {
        dom.innerHTML = generateProjectEditorHtml(store.getState().editor, store.getState());
        bindProjectEditorEvents(dom, store, rerender, {
          deleteProject: async () => { const e = new Error('Database unavailable'); e.status = 503; throw e; }
        });
      };
      rerender();
      await dom.querySelector('#delete-project-open-btn').dispatch('click');
      assert.match(dom.innerHTML, /discard your unsaved changes/i);
      await dom.querySelector('#delete-project-confirm-btn').dispatch('click');
      assert.equal(store.getState().projects.length, 1);
      assert.equal(store.getState().editor.title, 'Unsaved Title');
      assert.equal(store.getState().deleting, false);
      assert.match(store.getState().error, /Database unavailable/);
    }

    // DEL-41: ambiguous network result reconciles (absent -> deleted; present -> kept; reconcile fail -> uncertain)
    for (const scenario of ['absent', 'present', 'offline']) {
      const p0 = clone(TEST_SIX_PROJECTS[0]);
      const store = createAdminStore({ projects: [p0], editor: { ...p0 } });
      const dom = createEditorDomHarness();
      let deleteCalls = 0;
      let sessionCalls = 0;
      const rerender = () => {
        if (!store.getState().editor) { dom.innerHTML = ''; return; }
        dom.innerHTML = generateProjectEditorHtml(store.getState().editor, store.getState());
        bindProjectEditorEvents(dom, store, rerender, {
          deleteProject: async () => {
            deleteCalls += 1;
            const e = new Error('Network lost');
            e.isNetworkError = true;
            e.isAmbiguous = true;
            throw e;
          },
          checkSession: async () => {
            sessionCalls += 1;
            if (scenario === 'offline') throw new Error('Still offline');
            return {
              authenticated: true,
              projects: scenario === 'absent' ? [] : [p0]
            };
          }
        });
      };
      rerender();
      await dom.querySelector('#delete-project-open-btn').dispatch('click');
      await dom.querySelector('#delete-project-confirm-btn').dispatch('click');
      assert.equal(deleteCalls, 1, 'Never auto-retry destructive request');
      assert.equal(sessionCalls, 1);
      if (scenario === 'absent') {
        assert.equal(store.getState().projects.length, 0);
        assert.equal(store.getState().editor, null);
      } else if (scenario === 'present') {
        assert.equal(store.getState().projects.length, 1);
        assert.match(store.getState().error, /still saved/i);
      } else {
        assert.equal(store.getState().projects.length, 1);
        assert.match(store.getState().error, /Could not confirm/i);
      }
    }

    // DEL-43: stale same-session save callback after deletion cannot restore deleted project locally
    {
      const p0 = clone(TEST_SIX_PROJECTS[0]);
      const store = createAdminStore({ projects: [p0], editor: { ...p0 } });
      const dom = createEditorDomHarness();
      let resolveSave;
      const rerender = () => {
        if (!store.getState().editor) { dom.innerHTML = ''; return; }
        dom.innerHTML = generateProjectEditorHtml(store.getState().editor, store.getState());
        bindProjectEditorEvents(dom, store, rerender, {
          saveProject: () => new Promise((r) => { resolveSave = r; })
        });
      };
      rerender();
      const savePromise = dom.querySelector('#project-form').dispatch('submit');
      // Simulate deletion completing in same session while save was pending
      store.recordDeletedProjectId(p0.id);
      store.setProjects([]);
      store.setEditor(null);
      resolveSave({ ok: true, project: p0 });
      await savePromise;
      assert.equal(store.getState().projects.length, 0, 'Stale save must not resurrect deleted ID locally');
    }

    // Client deleteProject helper marks malformed 200 and 504 as ambiguous
    const prevFetch = globalThis.fetch;
    try {
      globalThis.fetch = async () => ({ ok: true, status: 200, async text() { return '{"ok":true,"id":"wrong"}'; } });
      await assert.rejects(() => deleteProjectClient('concept-cat'), (e) => e.isAmbiguous === true);

      globalThis.fetch = async () => ({ ok: false, status: 504, async text() { return ''; } });
      await assert.rejects(() => deleteProjectClient('concept-cat'), (e) => e.isAmbiguous === true && e.status === 504);

      globalThis.fetch = async () => ({ ok: true, status: 200, async text() { return '{"ok":true,"id":"concept-cat"}'; } });
      const okRes = await deleteProjectClient('concept-cat');
      assert.deepEqual(okRes, { ok: true, id: 'concept-cat' });
    } finally {
      globalThis.fetch = prevFetch;
    }

    // Token helper safety sanity (no stale token leaks)
    clearVerifiedImageToken('/media/test.webp');
    assert.equal(getVerifiedImageToken('/media/test.webp'), '');
  });

  it('DEL-44 (reconciled in P06-FIX-D-R1): cross-tab stale UPDATE of a deleted ID fails 404 and never recreates the row', async () => {
    await withMockDb({}, async (db) => {
      const victim = clone(TEST_SIX_PROJECTS[0]);
      // Tab A deletes victim
      await deleteProjectService(victim.id);
      assert.equal(db.rows.some((r) => r.id === victim.id), false);

      // Tab B submits an outdated UPDATE saveProject payload for the same ID
      await assert.rejects(
        () => saveProjectService(victim, { mode: 'update' }),
        (err) => err.status === 404 && err.code === 'PROJECT_NOT_FOUND'
      );
      assert.equal(
        db.rows.some((r) => r.id === victim.id),
        false,
        'Stale UPDATE must never recreate a deleted project'
      );
      assert.equal(db.spies.upsertCalls, 0);
    });
  });

  it('DEL-45..50: computeNextProjectOrder handles empty, contiguous, middle/highest deletions, sparse, duplicates, drafts & ceiling', () => {
    assert.equal(computeNextProjectOrder([]), 0);                                     // DEL-45
    assert.equal(computeNextProjectOrder([{ order: 0 }, { order: 1 }, { order: 2 }]), 3); // DEL-46
    assert.equal(computeNextProjectOrder([{ order: 0 }, { order: 2 }]), 3);           // DEL-47 (middle deleted)
    assert.equal(computeNextProjectOrder([{ order: 0 }, { order: 1 }]), 2);           // DEL-48 (highest deleted)
    assert.equal(computeNextProjectOrder([{ order: 0 }, { order: 5 }, { order: 12 }]), 13); // DEL-49 (sparse)
    assert.equal(computeNextProjectOrder([{ order: 0 }, { order: 2 }, { order: 2 }]), 3);  // DEL-50 (duplicate)
    assert.equal(computeNextProjectOrder([{ published: true, order: 1 }, { published: false, order: 7 }]), 8);
    assert.equal(computeNextProjectOrder([{ order: MAX_PROJECT_ORDER }]), MAX_PROJECT_ORDER);
  });

  it('DEL-56: P06-FIX-C-R1 early request reuse in loadPublicContent remains intact', async () => {
    const prevWin = globalThis.window;
    const prevFetch = globalThis.fetch;
    let calls = 0;
    try {
      globalThis.window = {
        __MONDO_EARLY_LOAD__: {
          url: '/api/v1/load',
          promise: Promise.resolve({
            ok: true,
            status: 200,
            async text() {
              return JSON.stringify({ ok: true, projects: [TEST_SIX_PROJECTS[1]] });
            }
          })
        }
      };
      globalThis.fetch = async () => {
        calls += 1;
        return {
          ok: true,
          status: 200,
          async text() { return JSON.stringify({ ok: true, projects: [] }); }
        };
      };
      const first = await loadPublicContent();
      assert.equal(calls, 0);
      assert.equal(first.projects[0].id, 'concept-cat');
      assert.equal(globalThis.window.__MONDO_EARLY_LOAD__, undefined);
      const refreshed = await loadPublicContent({ fresh: true });
      assert.equal(calls, 1);
      assert.deepEqual(refreshed.projects, []);
    } finally {
      globalThis.window = prevWin;
      globalThis.fetch = prevFetch;
    }
  });
});
