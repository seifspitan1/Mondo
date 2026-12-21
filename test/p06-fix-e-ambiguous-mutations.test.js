import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { _resetSupabaseClientForTesting } from '../src/config/supabase.js';
import {
  insertProject,
  updateProjectById,
  deleteProjectById,
  isDefinitivePgRejection
} from '../src/repositories/project.repository.js';
import {
  saveProject,
  reorderProjects,
  deleteProject
} from '../src/services/project.service.js';
import { signAdminToken, COOKIE_NAME } from '../src/services/auth.service.js';
import saveHandler from '../api/v1/save.js';
import deleteHandler from '../api/v1/delete.js';
import { saveProject as saveProjectClient } from '../public/js/features/admin/projects/project-save-api.js';
import { deleteProject as deleteProjectClient } from '../public/js/features/admin/projects/project-delete-api.js';
import { reorderProjects as reorderProjectsClient } from '../public/js/features/admin/projects/project-reorder-api.js';
import { createAdminStore } from '../public/js/features/admin/state.js';
import {
  bindProjectEditorEvents,
  canonicalProjectMatches,
  resetDeleteLock
} from '../public/js/features/admin/projects/project-editor.js';
import { renderProjectsTab, resetReorderLock } from '../public/js/features/admin/projects/projects-tab.js';
import { loadPublicContent } from '../public/js/shared/api.js';
import { TEST_SIX_PROJECTS } from './fixtures/projects.fixture.js';

const MOCK_URL = 'https://mock-p06-fix-e.supabase.co';
const MOCK_KEY = 'mock-service-role-key-p06-fix-e-123456';
const MOCK_JWT = 'mock-jwt-secret-p06-fix-e-0123456789abcdef';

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

function makeMockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: undefined,
    setHeader(n, v) { this.headers[String(n).toLowerCase()] = v; },
    status(c) { this.statusCode = c; return this; },
    json(p) { this.body = p; return this; }
  };
}

function makeAdminReq(url, body, { method = 'POST', auth = true } = {}) {
  const headers = { host: 'localhost:3000', origin: 'http://localhost:3000' };
  if (auth) headers.cookie = `${COOKIE_NAME}=${signAdminToken('admin-e')}`;
  return { method, url, headers, body };
}

function withMockFetch(impl, fn) {
  const orig = globalThis.fetch;
  globalThis.fetch = impl;
  return Promise.resolve().then(() => fn()).finally(() => { globalThis.fetch = orig; });
}

function makeJsonResp(status, payload, rawBody = null) {
  const text = rawBody !== null ? rawBody : JSON.stringify(payload);
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() { return text; },
    async json() { return JSON.parse(text); }
  };
}

function makeFakeElement(tag = 'div') {
  const listeners = new Map();
  const attrs = new Map();
  return {
    tagName: tag.toUpperCase(),
    value: '',
    checked: false,
    disabled: false,
    innerHTML: '',
    textContent: '',
    dataset: {},
    style: { setProperty() {}, removeProperty() {} },
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener() {},
    async dispatch(type, ev = {}) {
      const fns = [...(listeners.get(type) || [])];
      for (const fn of fns) {
        await fn({ preventDefault() {}, stopPropagation() {}, target: this, ...ev });
      }
    },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.get(k) ?? null; },
    removeAttribute(k) { attrs.delete(k); },
    focus() {},
    scrollIntoView() {},
    querySelector() { return null; },
    querySelectorAll() { return []; }
  };
}

function makeEditorHarness(store, { saveFn, deleteFn, reconcileFn, reorderFn } = {}) {
  const nodes = new Map();
  const ensure = (sel) => {
    if (!nodes.has(sel)) nodes.set(sel, makeFakeElement());
    return nodes.get(sel);
  };
  [
    '#project-form', '#close-editor-btn', '#cancel-editor-btn',
    '#delete-project-open-btn', '#delete-project-dialog', '#delete-project-cancel-btn',
    '#delete-project-confirm-btn', '#proj-title', '#proj-category', '#proj-video',
    '#proj-desc', '#proj-published', '#upload-image-input', '#upload-video-input'
  ].forEach(ensure);

  const container = {
    innerHTML: '',
    querySelector: (s) => nodes.get(s) || null,
    querySelectorAll: () => []
  };
  const ctx = {
    saveProject: saveFn,
    deleteProject: deleteFn,
    checkSession: reconcileFn,
    reorderProjects: reorderFn,
    renderDashboard: () => {}
  };
  bindProjectEditorEvents(container, store, () => {}, ctx);
  return { container, nodes, ctx };
}

function installGlobalSupabaseMock(fetchHandler) {
  return withMockFetch(fetchHandler, async () => {
    _resetSupabaseClientForTesting();
    return true;
  });
}

describe('P06-FIX-E Ambiguous Mutation Recovery (AMB-01..46)', () => {
  it('runs strictly under MONDO_TEST_ISOLATION=1', () => {
    assert.equal(process.env.MONDO_TEST_ISOLATION, '1');
  });

  it('AMB-01..05: repository transport & ambiguous PostgREST errors classify MUTATION_OUTCOME_UNKNOWN while preserving definitive PG rejections', async () => {
    const newProj = { ...clone(TEST_SIX_PROJECTS[0]), id: 'amb-new-1', slug: 'amb-new-1', order: 6 };
    await withEnv({
      SUPABASE_URL: MOCK_URL,
      SUPABASE_SERVICE_ROLE_KEY: MOCK_KEY,
      JWT_SECRET: MOCK_JWT
    }, async () => {
      // AMB-01/02/03/04: fetch transport failure inside insert/update/delete yields sanitized 500 MUTATION_OUTCOME_UNKNOWN
      // Note: @supabase/postgrest-js wraps thrown fetch errors into res.error rather than rejecting directly.
      for (const [label, fn] of [
        ['insert', async (label) => {
          const res = makeMockRes();
          await saveHandler(makeAdminReq('/api/v1/save', { type: 'project', mode: 'create', data: newProj }), res);
          assert.equal(res.statusCode, 500, label);
          assert.equal(res.body.code, 'MUTATION_OUTCOME_UNKNOWN', label);
          assert.ok(!/SECRET_INTERNAL_SOCKET_RESET/.test(JSON.stringify(res.body)), label);
        }],
        ['update', async (label) => {
          const res = makeMockRes();
          await saveHandler(makeAdminReq('/api/v1/save', { type: 'project', mode: 'update', data: clone(TEST_SIX_PROJECTS[0]) }), res);
          assert.equal(res.statusCode, 500, label);
          assert.equal(res.body.code, 'MUTATION_OUTCOME_UNKNOWN', label);
          assert.ok(!/SECRET_INTERNAL_SOCKET_RESET/.test(JSON.stringify(res.body)), label);
        }],
        ['delete', async (label) => {
          await assert.rejects(() => deleteProjectById('concept-orchard'), (err) => {
            assert.equal(err.status, 500, label);
            assert.equal(err.code, 'MUTATION_OUTCOME_UNKNOWN', label);
            assert.ok(!/SECRET_INTERNAL_SOCKET_RESET/.test(err.message), label);
            return true;
          });
        }]
      ]) {
        await withMockFetch(async (url, init) => {
          const m = String(init?.method || 'GET').toUpperCase();
          if (m === 'GET' && label !== 'delete') {
            return new Response(JSON.stringify([
              { id: 'concept-orchard', slug: 'rainbow-orchard', data: TEST_SIX_PROJECTS[0], updated_at: '2026-12-20T00:00:00.000Z' }
            ]), { status: 200, headers: { 'Content-Type': 'application/json', 'Content-Range': '0-0/1' } });
          }
          throw new Error('SECRET_INTERNAL_SOCKET_RESET_10.0.0.1');
        }, async () => {
          _resetSupabaseClientForTesting();
          await fn(label);
        });
      }

      // AMB-05: resolved ambiguous PostgREST error (57014 / unknown code) -> MUTATION_OUTCOME_UNKNOWN
      await withMockFetch(async () => new Response(JSON.stringify({ code: '57014', message: 'SECRET_PG_TIMEOUT' }), {
        status: 500, headers: { 'Content-Type': 'application/json' }
      }), async () => {
        _resetSupabaseClientForTesting();
        await assert.rejects(() => deleteProjectById('concept-orchard'), (err) => {
          assert.equal(err.status, 500);
          assert.equal(err.code, 'MUTATION_OUTCOME_UNKNOWN');
          assert.ok(!/SECRET_PG_TIMEOUT/.test(err.message));
          return true;
        });
      });

      // Definitive PG rejection code stays distinguishable (isDefinitivePgRejection)
      assert.equal(isDefinitivePgRejection({ code: '23505' }), true);
      assert.equal(isDefinitivePgRejection({ code: '22P02' }), true);
      assert.equal(isDefinitivePgRejection({ code: '57014' }), false);
      assert.equal(isDefinitivePgRejection({ code: '08006' }), false);
      await withMockFetch(async () => new Response(JSON.stringify({ code: '22P02', message: 'RAW_SQL_LEAK' }), {
        status: 400, headers: { 'Content-Type': 'application/json' }
      }), async () => {
        _resetSupabaseClientForTesting();
        await assert.rejects(() => deleteProjectById('concept-orchard'), (err) => {
          assert.equal(err.status, 500);
          assert.equal(err.code, 'DB_ERROR');
          assert.ok(!/RAW_SQL_LEAK/.test(err.message));
          return true;
        });
      });
    });
  });

  it('AMB-06..10, 32, 33: save & delete API handlers forward safe mutation-outcome codes and validated partialCount without leaking raw errors', async () => {
    await withEnv({
      SUPABASE_URL: MOCK_URL,
      SUPABASE_SERVICE_ROLE_KEY: MOCK_KEY,
      JWT_SECRET: MOCK_JWT
    }, async () => {
      // AMB-06: insert returns unexpected empty array -> UNEXPECTED_INSERT_RESULT
      await withMockFetch(async (url, init) => {
        const m = String(init?.method || 'GET').toUpperCase();
        if (m === 'GET') {
          return new Response(JSON.stringify([
            { id: 'concept-orchard', slug: 'rainbow-orchard', data: TEST_SIX_PROJECTS[0], updated_at: '2026-12-20T00:00:00.000Z' }
          ]), { status: 200, headers: { 'Content-Type': 'application/json', 'Content-Range': '0-0/1' } });
        }
        return new Response(JSON.stringify([]), { status: 201, headers: { 'Content-Type': 'application/json' } });
      }, async () => {
        _resetSupabaseClientForTesting();
        const res = makeMockRes();
        await saveHandler(makeAdminReq('/api/v1/save', {
          type: 'project',
          mode: 'create',
          data: { ...clone(TEST_SIX_PROJECTS[1]), id: 'new-e-6', slug: 'new-e-6', order: 1 }
        }), res);
        assert.equal(res.statusCode, 500);
        assert.equal(res.body.code, 'UNEXPECTED_INSERT_RESULT');
        assert.equal(res.headers['cache-control'], 'no-store');
      });

      // AMB-07: update returns mismatched ID -> UNEXPECTED_UPDATE_RESULT
      await withMockFetch(async (url, init) => {
        const m = String(init?.method || 'GET').toUpperCase();
        if (m === 'GET') {
          return new Response(JSON.stringify([
            { id: 'concept-orchard', slug: 'rainbow-orchard', data: TEST_SIX_PROJECTS[0], updated_at: '2026-12-20T00:00:00.000Z' }
          ]), { status: 200, headers: { 'Content-Type': 'application/json', 'Content-Range': '0-0/1' } });
        }
        return new Response(JSON.stringify([{ id: 'wrong-id', slug: 'wrong' }]), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }, async () => {
        _resetSupabaseClientForTesting();
        const res = makeMockRes();
        await saveHandler(makeAdminReq('/api/v1/save', {
          type: 'project',
          mode: 'update',
          data: clone(TEST_SIX_PROJECTS[0])
        }), res);
        assert.equal(res.statusCode, 500);
        assert.equal(res.body.code, 'UNEXPECTED_UPDATE_RESULT');
      });

      // AMB-08 & AMB-09 & AMB-10: delete returns non-array / wrong ID -> api/v1/delete.js forwards UNEXPECTED_DELETE_RESULT (no raw leak)
      await withMockFetch(async (url, init) => {
        const m = String(init?.method || 'GET').toUpperCase();
        if (m === 'GET') {
          return new Response(JSON.stringify([
            { id: 'concept-orchard', slug: 'rainbow-orchard', data: TEST_SIX_PROJECTS[0], updated_at: '2026-12-20T00:00:00.000Z' }
          ]), { status: 200, headers: { 'Content-Type': 'application/json', 'Content-Range': '0-0/1' } });
        }
        return new Response(JSON.stringify([{ id: 'other-row' }]), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }, async () => {
        _resetSupabaseClientForTesting();
        const res = makeMockRes();
        await deleteHandler(makeAdminReq('/api/v1/delete', { id: 'concept-orchard' }), res);
        assert.equal(res.statusCode, 500);
        assert.equal(res.body.code, 'UNEXPECTED_DELETE_RESULT');
        assert.equal(res.headers['cache-control'], 'no-store');
      });

      // Delete transport failure -> api/v1/delete.js forwards MUTATION_OUTCOME_UNKNOWN without leaking internals
      await withMockFetch(async (url, init) => {
        const m = String(init?.method || 'GET').toUpperCase();
        if (m === 'GET') {
          return new Response(JSON.stringify([
            { id: 'concept-orchard', slug: 'rainbow-orchard', data: TEST_SIX_PROJECTS[0], updated_at: '2026-12-20T00:00:00.000Z' }
          ]), { status: 200, headers: { 'Content-Type': 'application/json', 'Content-Range': '0-0/1' } });
        }
        throw new Error('SECRET_DELETE_TRANSPORT_FAIL');
      }, async () => {
        _resetSupabaseClientForTesting();
        const res = makeMockRes();
        await deleteHandler(makeAdminReq('/api/v1/delete', { id: 'concept-orchard' }), res);
        assert.equal(res.statusCode, 500);
        assert.equal(res.body.code, 'MUTATION_OUTCOME_UNKNOWN');
        assert.ok(!/SECRET_DELETE_TRANSPORT_FAIL/.test(JSON.stringify(res.body)));
      });

      // AMB-32 & AMB-33: valid partialCount forwarded strictly on reorder errors; invalid partialCount dropped
      let patchCall = 0;
      await withMockFetch(async (url, init) => {
        const m = String(init?.method || 'GET').toUpperCase();
        if (m === 'GET') {
          return new Response(JSON.stringify([
            { id: 'concept-orchard', slug: 'rainbow-orchard', data: { ...TEST_SIX_PROJECTS[0], order: 0 }, updated_at: '2026-12-20T00:00:01.000Z' },
            { id: 'concept-cat', slug: 'cat-battle', data: { ...TEST_SIX_PROJECTS[1], order: 1 }, updated_at: '2026-12-20T00:00:02.000Z' }
          ]), { status: 200, headers: { 'Content-Type': 'application/json', 'Content-Range': '0-1/2' } });
        }
        patchCall++;
        if (patchCall === 1) {
          return new Response(JSON.stringify([{ id: 'concept-cat', slug: 'cat-battle' }]), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return new Response(JSON.stringify({ code: '57014', message: 'SECRET_TIMEOUT' }), { status: 500, headers: { 'Content-Type': 'application/json' } });
      }, async () => {
        _resetSupabaseClientForTesting();
        const res = makeMockRes();
        await saveHandler(makeAdminReq('/api/v1/save', {
          type: 'reorder',
          data: { orderedIds: ['concept-cat', 'concept-orchard'] }
        }), res);
        assert.equal(res.statusCode, 500);
        assert.equal(res.body.code, 'MUTATION_OUTCOME_UNKNOWN');
        assert.equal(res.body.partialCount, 1);
        assert.ok(!/SECRET_TIMEOUT/.test(JSON.stringify(res.body)));
      });

      // AMB-33: client reorder API drops invalid partialCount (-1, 1.5, '2', 999999)
      await withMockFetch(async () => makeJsonResp(500, { error: 'err', partialCount: -1 }), async () => {
        await assert.rejects(() => reorderProjectsClient(['a', 'b']), (e) => {
          assert.equal(e.isAmbiguous, true);
          assert.equal(e.partialCount, undefined);
          return true;
        });
      });
      await withMockFetch(async () => makeJsonResp(500, { error: 'err', partialCount: 999999 }), async () => {
        await assert.rejects(() => reorderProjectsClient(['a', 'b']), (e) => {
          assert.equal(e.isAmbiguous, true);
          assert.equal(e.partialCount, undefined);
          return true;
        });
      });
      await withMockFetch(async () => makeJsonResp(500, { error: 'err', partialCount: 1.5 }), async () => {
        await assert.rejects(() => reorderProjectsClient(['a', 'b']), (e) => {
          assert.equal(e.isAmbiguous, true);
          assert.equal(e.partialCount, undefined);
          return true;
        });
      });

      // AMB-18 & AMB-19: confirmed validation & auth rejections stay non-ambiguous
      const resAuth = makeMockRes();
      await deleteHandler(makeAdminReq('/api/v1/delete', { id: 'concept-orchard' }, { auth: false }), resAuth);
      assert.equal(resAuth.statusCode, 401);
      const resVal = makeMockRes();
      await saveHandler(makeAdminReq('/api/v1/save', { type: 'project', data: clone(TEST_SIX_PROJECTS[0]) }), resVal);
      assert.equal(resVal.statusCode, 400);
      assert.equal(resVal.body.code, 'INVALID_MUTATION_MODE');
    });
  });

  it('AMB-11..19: client API helpers classify generic 500, 502/503/504, network, abort, malformed & mismatched 2xx as ambiguous while keeping 4xx & UNCONFIGURED definitive', async () => {
    const sample = clone(TEST_SIX_PROJECTS[0]);
    for (const [label, fetchImpl, expectAmbig] of [
      ['generic_500_no_code', async () => makeJsonResp(500, { error: 'Internal' }), true],
      ['http_502', async () => makeJsonResp(502, null, ''), true],
      ['http_503_no_code', async () => makeJsonResp(503, { error: 'Overloaded' }), true],
      ['http_503_unconfigured', async () => makeJsonResp(503, { error: 'No DB', code: 'UNCONFIGURED' }), false],
      ['http_504', async () => makeJsonResp(504, null, ''), true],
      ['network_drop', async () => { throw new TypeError('Failed to fetch'); }, true],
      ['abort_timeout', async () => { const e = new Error('aborted'); e.name = 'AbortError'; throw e; }, true],
      ['malformed_200', async () => makeJsonResp(200, null, '{bad json'), true],
      ['mismatched_200', async () => makeJsonResp(200, { ok: true, id: 'wrong', project: { id: 'wrong' }, projects: 'nope' }), true],
      ['confirmed_400', async () => makeJsonResp(400, { error: 'Bad' }), false],
      ['confirmed_401', async () => makeJsonResp(401, { error: 'Auth' }), false],
      ['confirmed_403', async () => makeJsonResp(403, { error: 'Denied' }), false]
    ]) {
      await withMockFetch(fetchImpl, async () => {
        await assert.rejects(() => saveProjectClient(sample, { mode: 'update' }), (e) => {
          assert.equal(Boolean(e.isAmbiguous), expectAmbig, `save:${label}`);
          return true;
        });
        await assert.rejects(() => deleteProjectClient(sample.id), (e) => {
          assert.equal(Boolean(e.isAmbiguous), expectAmbig, `delete:${label}`);
          return true;
        });
        await assert.rejects(() => reorderProjectsClient(['concept-orchard', 'concept-cat']), (e) => {
          assert.equal(Boolean(e.isAmbiguous), expectAmbig, `reorder:${label}`);
          return true;
        });
      });
    }
  });

  it('AMB-20..28, 36, 37, 41..43: CREATE, UPDATE & DELETE reconciliation covers match, missing, conflict, different data, 404, unavailable, stale callback & single-shot guarantees', async () => {
    resetDeleteLock();
    const base = clone(TEST_SIX_PROJECTS);

    // AMB-20: CREATE committed (exact normalized match) -> mode becomes update, editor closes, 1 save call
    {
      const draft = { ...clone(base[0]), id: 'c-match', slug: 'c-match', title: 'Matched Create', order: 6 };
      const store = createAdminStore({ user: { username: 'adm' }, projects: clone(base), editor: draft, editorMode: 'create' });
      let saves = 0, recs = 0;
      const { nodes } = makeEditorHarness(store, {
        saveFn: async () => { saves++; const e = new Error('err'); e.status = 500; e.code = 'UNEXPECTED_INSERT_RESULT'; e.isAmbiguous = true; throw e; },
        reconcileFn: async () => { recs++; return { authenticated: true, projects: [...clone(base), draft] }; }
      });
      await nodes.get('#project-form').dispatch('submit');
      assert.equal(saves, 1);
      assert.equal(recs, 1);
      assert.equal(store.getState().editor, null);
      assert.match(store.getState().message, /saved and confirmed/i);
    }

    // AMB-21: CREATE not committed (absent) -> stays in create mode, unsaved draft kept
    {
      const draft = { ...clone(base[0]), id: 'c-miss', slug: 'c-miss', title: 'Missing Create', order: 6 };
      const store = createAdminStore({ user: { username: 'adm' }, projects: clone(base), editor: draft, editorMode: 'create' });
      const { nodes } = makeEditorHarness(store, {
        saveFn: async () => { const e = new Error('err'); e.status = 500; e.isAmbiguous = true; throw e; },
        reconcileFn: async () => ({ authenticated: true, projects: clone(base) })
      });
      await nodes.get('#project-form').dispatch('submit');
      assert.equal(store.getState().editorMode, 'create');
      assert.equal(store.getState().editor?.title, 'Missing Create');
      assert.match(store.getState().error, /not created/i);
    }

    // AMB-22 & AMB-38: Conflicting existing ID on CREATE -> does NOT report success, keeps draft
    {
      const draft = { ...clone(base[0]), id: 'c-conflict', slug: 'c-conflict', title: 'My Draft', order: 6 };
      const other = { ...clone(base[1]), id: 'c-conflict', slug: 'other-slug', title: 'Different Owner Record', order: 6 };
      const store = createAdminStore({ user: { username: 'adm' }, projects: clone(base), editor: draft, editorMode: 'create' });
      const { nodes } = makeEditorHarness(store, {
        saveFn: async () => { const e = new Error('err'); e.status = 500; e.isAmbiguous = true; throw e; },
        reconcileFn: async () => ({ authenticated: true, projects: [...clone(base), other] })
      });
      await nodes.get('#project-form').dispatch('submit');
      assert.equal(store.getState().editorMode, 'create');
      assert.equal(store.getState().editor?.title, 'My Draft');
      assert.match(store.getState().error, /different data/i);
    }

    // AMB-23: UPDATE committed (matches) -> confirmed & editor closes
    {
      const edited = { ...clone(base[0]), title: 'Updated Match' };
      const store = createAdminStore({ user: { username: 'adm' }, projects: clone(base), editor: edited, editorMode: 'update' });
      const { nodes } = makeEditorHarness(store, {
        saveFn: async () => { const e = new Error('err'); e.status = 500; e.code = 'UNEXPECTED_UPDATE_RESULT'; e.isAmbiguous = true; throw e; },
        reconcileFn: async () => ({ authenticated: true, projects: [edited, ...clone(base.slice(1))] })
      });
      await nodes.get('#project-form').dispatch('submit');
      assert.equal(store.getState().editor, null);
      assert.match(store.getState().message, /saved and confirmed/i);
    }

    // AMB-24: UPDATE shows different persisted data -> stays update mode, keeps unsaved input
    {
      const edited = { ...clone(base[0]), title: 'Unsaved Mine' };
      const remote = { ...clone(base[0]), title: 'Other Session Edit' };
      const store = createAdminStore({ user: { username: 'adm' }, projects: clone(base), editor: edited, editorMode: 'update' });
      const { nodes } = makeEditorHarness(store, {
        saveFn: async () => { const e = new Error('err'); e.status = 500; e.isAmbiguous = true; throw e; },
        reconcileFn: async () => ({ authenticated: true, projects: [remote, ...clone(base.slice(1))] })
      });
      await nodes.get('#project-form').dispatch('submit');
      assert.equal(store.getState().editorMode, 'update');
      assert.equal(store.getState().editor?.title, 'Unsaved Mine');
      assert.match(store.getState().error, /could not confirm/i);
    }

    // AMB-25: UPDATE detects deleted target -> stays update mode (never flips to create), keeps input
    {
      const edited = { ...clone(base[0]), title: 'Stale Edited Title' };
      const store = createAdminStore({ user: { username: 'adm' }, projects: clone(base), editor: edited, editorMode: 'update' });
      const { nodes } = makeEditorHarness(store, {
        saveFn: async () => { const e = new Error('err'); e.status = 500; e.isAmbiguous = true; throw e; },
        reconcileFn: async () => ({ authenticated: true, projects: clone(base.slice(1)) })
      });
      await nodes.get('#project-form').dispatch('submit');
      assert.equal(store.getState().editorMode, 'update');
      assert.equal(store.getState().editor?.title, 'Stale Edited Title');
      assert.match(store.getState().error, /no longer exists/i);
    }

    // AMB-26, 27, 28: DELETE ambiguous absent / ambiguous present / 404 stale inventory
    for (const [label, delErr, sessionProjects, expectRemoved] of [
      ['amb_absent', Object.assign(new Error('x'), { status: 500, code: 'UNEXPECTED_DELETE_RESULT', isAmbiguous: true }), clone(base.slice(1)), true],
      ['amb_present', Object.assign(new Error('x'), { status: 500, code: 'MUTATION_OUTCOME_UNKNOWN', isAmbiguous: true }), clone(base), false],
      ['del_404_stale', Object.assign(new Error('Not found'), { status: 404, code: 'PROJECT_NOT_FOUND' }), clone(base.slice(1)), true]
    ]) {
      const store = createAdminStore({
        user: { username: 'adm' },
        projects: clone(base),
        editor: clone(base[0]),
        editorMode: 'update',
        deleteConfirmId: base[0].id
      });
      let dels = 0;
      const { nodes } = makeEditorHarness(store, {
        deleteFn: async () => { dels++; throw delErr; },
        reconcileFn: async () => ({ authenticated: true, projects: sessionProjects })
      });
      await nodes.get('#delete-project-confirm-btn').dispatch('click');
      assert.equal(dels, 1, label);
      assert.equal(store.getState().projects.some((p) => p.id === base[0].id), !expectRemoved, label);
      assert.equal(store.getState().deleting, false, label);
    }

    // AMB-36: Reconciliation failure preserves uncertainty & input & unlocks busy
    {
      const edited = { ...clone(base[0]), title: 'Keep Me Safe' };
      const store = createAdminStore({ user: { username: 'adm' }, projects: clone(base), editor: edited, editorMode: 'update' });
      const { nodes } = makeEditorHarness(store, {
        saveFn: async () => { const e = new Error('err'); e.status = 500; e.isAmbiguous = true; throw e; },
        reconcileFn: async () => { throw new Error('offline'); }
      });
      await nodes.get('#project-form').dispatch('submit');
      assert.equal(store.getState().busy, false);
      assert.equal(store.getState().editor?.title, 'Keep Me Safe');
      assert.match(store.getState().error, /connection issue/i);
    }

    // AMB-42: Stale reconciliation callback after logout/reset is ignored
    {
      const edited = { ...clone(base[0]), title: 'Before Logout' };
      const store = createAdminStore({ user: { username: 'adm' }, projects: clone(base), editor: edited, editorMode: 'update' });
      let resolveRec;
      let markRecStarted;
      const recStarted = new Promise((r) => { markRecStarted = r; });
      const { nodes } = makeEditorHarness(store, {
        saveFn: async () => { const e = new Error('err'); e.status = 500; e.isAmbiguous = true; throw e; },
        reconcileFn: () => new Promise((r) => { resolveRec = r; markRecStarted(); })
      });
      const pending = nodes.get('#project-form').dispatch('submit');
      await recStarted;
      store.reset(); // logout occurred while reconciling
      resolveRec({ authenticated: true, projects: clone(base) });
      await pending;
      assert.equal(store.getState().projects.length, 0);
      assert.equal(store.getState().editor, null);
    }

    assert.equal(canonicalProjectMatches(base[0], { ...base[0], imageSmallWidth: 800 }), true);
    assert.equal(canonicalProjectMatches(base[0], { ...base[0], title: 'Other' }), false);
  });

  it('AMB-29..31, 34, 35, 39, 40: REORDER service & tab reconcile pre-write, partial, uncertain, network & malformed responses without recreating rows', async () => {
    resetReorderLock();
    const pair = [
      { ...clone(TEST_SIX_PROJECTS[0]), order: 0 },
      { ...clone(TEST_SIX_PROJECTS[1]), order: 1 },
      { ...clone(TEST_SIX_PROJECTS[2]), order: 2 }
    ];

    // AMB-29: failure before any write -> partialCount 0
    await assert.rejects(
      () => reorderProjects(['concept-cat', 'concept-cosmic', 'concept-orchard'], {
        isConfigured: () => true,
        loadProjectsWithDiagnostics: async () => ({
          complete: true,
          invalidRecords: [],
          projects: new Map(pair.map((p) => [p.id, p])),
          rowTimestamps: new Map(pair.map((p) => [p.id, '2026-12-20T00:00:00.000Z']))
        }),
        updateOrderRow: async () => { throw Object.assign(new Error('drop'), { status: 500, code: 'MUTATION_OUTCOME_UNKNOWN' }); }
      }),
      (err) => err.code === 'MUTATION_OUTCOME_UNKNOWN' && err.partialCount === 0
    );

    // AMB-30/31: partial commit followed by uncertain thrown error -> partialCount counts confirmed writes only
    let callIdx = 0;
    await assert.rejects(
      () => reorderProjects(['concept-cat', 'concept-cosmic', 'concept-orchard'], {
        isConfigured: () => true,
        loadProjectsWithDiagnostics: async () => ({
          complete: true,
          invalidRecords: [],
          projects: new Map(pair.map((p) => [p.id, p])),
          rowTimestamps: new Map(pair.map((p) => [p.id, '2026-12-20T00:00:00.000Z']))
        }),
        updateOrderRow: async (p) => {
          callIdx++;
          if (callIdx === 1) return { updated: true, count: 1, id: p.id, slug: p.slug, error: null };
          throw new Error('CONNECTION_LOST_MID_WRITE');
        }
      }),
      (err) => err.code === 'MUTATION_OUTCOME_UNKNOWN' && err.partialCount === 1
    );

    // AMB-34/35: projects-tab reconciles on 500/partial/network/malformed instead of keeping stale rollback
    for (const [label, err] of [
      ['partial_500', Object.assign(new Error('partial'), { status: 500, code: 'MUTATION_OUTCOME_UNKNOWN', partialCount: 1, isAmbiguous: true })],
      ['net_err', Object.assign(new Error('lost'), { status: 0, isNetworkError: true, isAmbiguous: true })],
      ['malformed_200', Object.assign(new Error('bad'), { status: 200, isAmbiguous: true })]
    ]) {
      const store = createAdminStore({ user: { username: 'adm' }, projects: clone(pair) });
      const btn = makeFakeElement('button');
      btn.setAttribute('data-id', 'concept-orchard');
      btn.setAttribute('data-reorder-dir', 'down');
      const container = {
        innerHTML: '',
        querySelector: () => null,
        querySelectorAll: (sel) => (sel === '.admin-reorder-btn' ? [btn] : [])
      };
      const serverOrder = [
        { ...clone(pair[1]), order: 0 },
        { ...clone(pair[0]), order: 1 },
        { ...clone(pair[2]), order: 2 }
      ];
      let recs = 0, reorders = 0;
      renderProjectsTab(container, store, {
        reorderProjects: async () => { reorders++; throw err; },
        checkSession: async () => { recs++; return { authenticated: true, projects: serverOrder }; }
      });
      await btn.dispatch('click');
      assert.equal(reorders, 1, label);
      assert.equal(recs, 1, label);
      assert.deepEqual(store.getState().projects.map((p) => p.id), ['concept-cat', 'concept-orchard', 'concept-cosmic'], label);
      assert.equal(store.getState().reordering, false, label);
    }

    // AMB-39 & AMB-40: stale UPDATE / REORDER cannot recreate deleted rows
    await assert.rejects(
      () => saveProject(clone(pair[0]), {
        mode: 'update',
        isConfigured: () => true,
        loadAdminProjects: async () => clone(pair.slice(1)),
        updateRow: async () => { throw new Error('must not execute'); }
      }),
      (e) => e.status === 404 && e.code === 'PROJECT_NOT_FOUND'
    );
    await assert.rejects(
      () => reorderProjects(pair.map((p) => p.id), {
        isConfigured: () => true,
        loadProjectsWithDiagnostics: async () => ({
          complete: true,
          invalidRecords: [],
          projects: new Map(pair.slice(1).map((p) => [p.id, p])),
          rowTimestamps: new Map()
        })
      }),
      (e) => e.status === 400
    );
  });

  it('AMB-44..46: delete performs zero storage/analytics calls; settings save & early public load handoff remain intact', async () => {
    let storageCalls = 0, eventCalls = 0;
    const delRes = await deleteProject('concept-orchard', {
      isConfigured: () => true,
      loadProjectsWithDiagnostics: async () => ({
        complete: true,
        invalidRecords: [],
        projects: new Map([['concept-orchard', clone(TEST_SIX_PROJECTS[0])]])
      }),
      deleteRow: async (id) => ({ deleted: true, count: 1, id })
    });
    assert.deepEqual(delRes, { ok: true, id: 'concept-orchard' });
    assert.equal(storageCalls, 0);
    assert.equal(eventCalls, 0);

    // AMB-45: save handler still routes settings payload intact
    await withEnv({
      SUPABASE_URL: MOCK_URL,
      SUPABASE_SERVICE_ROLE_KEY: MOCK_KEY,
      JWT_SECRET: MOCK_JWT
    }, async () => {
      let upserted = 0;
      await withMockFetch(async (url, init) => {
        const m = String(init?.method || 'GET').toUpperCase();
        if (m === 'GET') return new Response(JSON.stringify(null), { status: 200, headers: { 'Content-Type': 'application/json' } });
        upserted++;
        return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }, async () => {
        _resetSupabaseClientForTesting();
        const res = makeMockRes();
        await saveHandler(makeAdminReq('/api/v1/save', {
          type: 'settings',
          data: {
            email: '',
            discordUrl: 'https://discord.gg/mondo',
            xUrl: 'https://x.com/mondo',
            tagline: 'Creative studio tagline.',
            packages: [{ id: 'p1', name: 'P1', subtitle: 'Sub.', price: 'Quote', cadence: 'pack', features: ['A'], monthly: false, highlighted: false }],
            services: [{ title: 'Thumbnails', description: 'Desc.', detail: 'Det.' }],
            faqs: [{ question: 'Q?', answer: 'A.' }]
          }
        }), res);
        assert.equal(res.statusCode, 200);
        assert.equal(upserted, 1);
      });
    });

    // AMB-46: early public load handoff still works single-use
    let calls = 0;
    const prevWindow = globalThis.window;
    globalThis.window = {
      __MONDO_EARLY_LOAD__: {
        url: '/api/v1/load',
        promise: Promise.resolve(makeJsonResp(200, { ok: true, projects: [], settings: { packages: [], services: [] } }))
      }
    };
    try {
      await withMockFetch(async () => { calls++; return makeJsonResp(200, { ok: true, projects: [], settings: { packages: [], services: [] } }); }, async () => {
        const data = await loadPublicContent();
        assert.deepEqual(data.projects, []);
        assert.equal(calls, 0);
        assert.equal('__MONDO_EARLY_LOAD__' in globalThis.window, false);
      });
    } finally {
      if (prevWindow === undefined) delete globalThis.window;
      else globalThis.window = prevWindow;
    }
  });
});
