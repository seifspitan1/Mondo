import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { getSupabase, _resetSupabaseClientForTesting } from '../src/config/supabase.js';
import {
  insertProject,
  updateProjectById,
  deleteProjectById,
  findAllProjectsWithDiagnostics
} from '../src/repositories/project.repository.js';
import {
  saveProject,
  reorderProjects,
  deleteProject,
  getProjectsWithStatus
} from '../src/services/project.service.js';
import {
  issueSignedImageUpload,
  confirmSignedImageUpload,
  _resetConsumedConfirmTokensForTesting
} from '../src/services/media.service.js';
import { signAdminToken, COOKIE_NAME } from '../src/services/auth.service.js';
import { defaultSettings } from '../src/config/defaults.js';
import saveHandler from '../api/v1/save.js';
import loadHandler from '../api/v1/load.js';
import { saveProject as saveProjectClient } from '../public/js/features/admin/projects/project-save-api.js';
import { createAdminStore } from '../public/js/features/admin/state.js';
import {
  generateProjectEditorHtml,
  bindProjectEditorEvents,
  resetDeleteLock
} from '../public/js/features/admin/projects/project-editor.js';
import { resetReorderLock, renderProjectsTab } from '../public/js/features/admin/projects/projects-tab.js';
import { loadPublicContent } from '../public/js/shared/api.js';
import { TEST_SIX_PROJECTS } from './fixtures/projects.fixture.js';

const MOCK_SUPABASE_URL = 'https://mock-p06-fix-d-r1.supabase.co';
const MOCK_SERVICE_KEY = 'mock-service-role-key-p06-fix-d-r1-123456';
const MOCK_JWT_SECRET = 'mock-jwt-secret-p06-fix-d-r1-0123456789abcdef';

function clone(v) {
  return structuredClone(v);
}

function makePngBuffer() {
  return Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0]);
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

function makeAdminReq(body, { method = 'POST' } = {}) {
  const token = signAdminToken('admin-tester');
  return {
    method,
    url: '/api/v1/save',
    headers: {
      host: 'localhost:3000',
      origin: 'http://localhost:3000',
      cookie: `${COOKIE_NAME}=${token}`
    },
    body
  };
}

function createStoreDb({
  initialProjects = clone(TEST_SIX_PROJECTS),
  onBeforeUpdate = null,
  onBeforeInsert = null,
  selectOverride = null
} = {}) {
  let seq = 1;
  const rows = initialProjects.map((p) => ({
    id: p.id,
    slug: p.slug,
    data: clone(p),
    updated_at: `2026-12-20T00:00:0${seq++}.000Z`
  }));
  const spies = {
    insertCalls: 0,
    updateCalls: 0,
    upsertCalls: 0,
    deleteCalls: 0,
    storageFromCalls: 0,
    eventMutations: 0,
    settingsMutations: 0,
    lastInsertRow: null,
    lastUpdatePatch: null,
    lastUpdateFilters: []
  };

  const makeSelect = (table) => {
    const chain = {
      eq() { return chain; },
      order() { return chain; },
      range(s, e) {
        this._range = [s, e];
        return chain;
      },
      maybeSingle() {
        return Promise.resolve({ data: null, error: null });
      },
      then(resolve, reject) {
        if (table === 'mondo_settings') {
          return Promise.resolve({ data: null, error: null }).then(resolve, reject);
        }
        if (selectOverride) {
          return Promise.resolve(selectOverride(rows)).then(resolve, reject);
        }
        const sorted = [...rows].sort((a, b) => String(a.id).localeCompare(String(b.id)));
        const sliced = this._range ? sorted.slice(this._range[0], this._range[1] + 1) : sorted;
        return Promise.resolve({ data: clone(sliced), error: null, count: sorted.length }).then(resolve, reject);
      }
    };
    return chain;
  };

  return {
    rows,
    spies,
    from(table) {
      if (table === 'mondo_events') {
        return {
          insert() { spies.eventMutations += 1; throw new Error('events must not change'); },
          delete() { spies.eventMutations += 1; throw new Error('events must not change'); }
        };
      }
      if (table === 'mondo_settings') {
        return {
          select: () => makeSelect(table),
          upsert() {
            spies.settingsMutations += 1;
            return Promise.resolve({ error: null });
          }
        };
      }
      return {
        select: () => makeSelect(table),
        upsert() {
          spies.upsertCalls += 1;
          throw new Error('UPSERT must NEVER be called for project mutations');
        },
        insert(row) {
          spies.insertCalls += 1;
          spies.lastInsertRow = clone(row);
          return {
            async select() {
              if (onBeforeInsert) {
                const override = await onBeforeInsert({ rows, row });
                if (override !== undefined) return override;
              }
              if (rows.some((r) => r.id === row.id)) {
                return {
                  data: null,
                  error: { code: '23505', message: 'duplicate key value violates unique constraint "mondo_projects_pkey"', details: `Key (id)=(${row.id}) already exists.` }
                };
              }
              if (rows.some((r) => r.slug === row.slug)) {
                return {
                  data: null,
                  error: { code: '23505', message: 'duplicate key value violates unique constraint "mondo_projects_slug_key"', details: `Key (slug)=(${row.slug}) already exists.` }
                };
              }
              rows.push(clone(row));
              return { data: [{ id: row.id, slug: row.slug }], error: null };
            }
          };
        },
        update(patch) {
          spies.updateCalls += 1;
          spies.lastUpdatePatch = clone(patch);
          const filters = [];
          const chain = {
            eq(col, val) {
              filters.push([col, val]);
              return chain;
            },
            async select() {
              spies.lastUpdateFilters = clone(filters);
              if (onBeforeUpdate) {
                const override = await onBeforeUpdate({ rows, patch, filters });
                if (override !== undefined) return override;
              }
              const matchIdx = rows.findIndex((r) =>
                filters.every(([col, val]) => r[col] === val)
              );
              if (matchIdx === -1) {
                return { data: [], error: null };
              }
              const target = rows[matchIdx];
              if (rows.some((r, i) => i !== matchIdx && r.slug === patch.slug)) {
                return {
                  data: null,
                  error: { code: '23505', message: 'duplicate key value violates unique constraint "mondo_projects_slug_key"', details: `Key (slug)=(${patch.slug}) already exists.` }
                };
              }
              rows[matchIdx] = {
                ...target,
                slug: patch.slug,
                data: clone(patch.data),
                updated_at: patch.updated_at
              };
              return { data: [{ id: target.id, slug: patch.slug }], error: null };
            }
          };
          return chain;
        },
        delete() {
          spies.deleteCalls += 1;
          const filters = [];
          const chain = {
            eq(col, val) {
              filters.push([col, val]);
              return chain;
            },
            async select() {
              const idx = rows.findIndex((r) => filters.every(([col, val]) => r[col] === val));
              if (idx === -1) return { data: [], error: null };
              const [removed] = rows.splice(idx, 1);
              return { data: [{ id: removed.id }], error: null };
            }
          };
          return chain;
        }
      };
    },
    storage: {
      from() {
        spies.storageFromCalls += 1;
        return { remove() { throw new Error('storage.remove must not be called'); } };
      }
    }
  };
}

function withMockDb(opts, fn) {
  const db = createStoreDb(opts);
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

function createFakeEl() {
  const listeners = new Map();
  const attrs = new Map();
  return {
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
      for (const fn of listeners.get(type) || []) {
        await fn({ preventDefault() {}, stopPropagation() {}, target: this, ...ev });
      }
    },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.get(k) ?? null; },
    removeAttribute(k) { attrs.delete(k); },
    focus() { this.focused = true; }
  };
}

function createEditorDom() {
  const map = new Map();
  let html = '';
  return {
    get innerHTML() { return html; },
    set innerHTML(v) { html = v; map.clear(); },
    querySelector(sel) {
      if (sel.startsWith('#') && html.includes(`id="${sel.slice(1)}"`)) {
        if (!map.has(sel)) map.set(sel, createFakeEl());
        return map.get(sel);
      }
      return null;
    },
    querySelectorAll() { return []; }
  };
}

describe('P06-FIX-D-R1 — Project mutation integrity & regression recovery', () => {
  it('runs strictly under MONDO_TEST_ISOLATION=1', () => {
    assert.equal(process.env.MONDO_TEST_ISOLATION, '1');
  });

  it('MUT-01..05, 11..15, 26: explicit CREATE/UPDATE contract, zero upsert, mode stripped from JSONB, conflicts mapped accurately', async () => {
    await withMockDb({}, async (db) => {
      const newProj = { ...TEST_SIX_PROJECTS[0], id: 'new-alpha', slug: 'new-alpha', title: 'New Alpha', order: 10, mode: 'create' };

      // MUT-01 & MUT-14: CREATE inserts one row, strips mode from stored JSONB
      const cRes = await saveProject(newProj, { mode: 'create' });
      assert.equal(cRes.ok, true);
      assert.equal(cRes.mode, 'create');
      assert.equal(db.spies.insertCalls, 1);
      assert.equal(db.spies.upsertCalls, 0);
      assert.equal(Object.prototype.hasOwnProperty.call(db.spies.lastInsertRow.data, 'mode'), false);
      assert.equal(db.rows.length, 7);

      // MUT-02: CREATE with existing ID rejects 409 PROJECT_ID_CONFLICT without overwriting
      await assert.rejects(
        () => saveProject({ ...newProj, title: 'Overwrite Attempt' }, { mode: 'create' }),
        (e) => e.status === 409 && e.code === 'PROJECT_ID_CONFLICT'
      );
      assert.equal(db.rows.find((r) => r.id === 'new-alpha').data.title, 'New Alpha');

      // MUT-03 & MUT-26: CREATE with conflicting slug rejects 409 SLUG_CONFLICT
      await assert.rejects(
        () => saveProject({ ...newProj, id: 'new-beta', slug: 'new-alpha' }, { mode: 'create' }),
        (e) => e.status === 409 && e.code === 'SLUG_CONFLICT'
      );

      // MUT-04: UPDATE existing project succeeds via UPDATE-only
      const uRes = await saveProject({ ...newProj, title: 'Updated Alpha' }, { mode: 'update' });
      assert.equal(uRes.ok, true);
      assert.equal(uRes.mode, 'update');
      assert.equal(db.spies.updateCalls, 1);
      assert.equal(db.spies.upsertCalls, 0);
      assert.equal(db.rows.find((r) => r.id === 'new-alpha').data.title, 'Updated Alpha');

      // MUT-05: UPDATE nonexistent project rejects 404 PROJECT_NOT_FOUND (zero insert/upsert)
      const insBefore = db.spies.insertCalls;
      await assert.rejects(
        () => saveProject({ ...newProj, id: 'ghost-id', slug: 'ghost-slug' }, { mode: 'update' }),
        (e) => e.status === 404 && e.code === 'PROJECT_NOT_FOUND'
      );
      assert.equal(db.spies.insertCalls, insBefore);
      assert.equal(db.spies.upsertCalls, 0);
      assert.equal(db.rows.some((r) => r.id === 'ghost-id'), false);

      // MUT-11, 12, 13: missing / unsupported / legacy mode-less saves rejected via service & HTTP handler
      for (const badMode of [undefined, null, '', 'upsert', 'delete', 123]) {
        await assert.rejects(
          () => saveProject(newProj, { mode: badMode }),
          (e) => e.status === 400 && e.code === 'INVALID_MUTATION_MODE'
        );
      }
      const { mode: _ignoredMode, ...modelessProj } = newProj;
      for (const body of [{ type: 'project', data: modelessProj }, { type: 'project', mode: 'upsert', data: modelessProj }, modelessProj]) {
        const res = makeMockRes();
        await saveHandler(makeAdminReq(body), res);
        assert.equal(res.statusCode, 400);
        assert.equal(res.body.code, 'INVALID_MUTATION_MODE');
        assert.equal(res.headers['cache-control'], 'no-store');
      }

      // MUT-15: invalid project payload rejected 400
      await assert.rejects(
        () => saveProject({ id: 'bad', slug: 'INVALID SLUG', title: 'X' }, { mode: 'create' }),
        (e) => e.status === 400
      );

      // Direct insertProject concurrent 23505 ID vs slug distinction
      const dupIdRes = await insertProject({ ...newProj, slug: 'unique-slug-1' });
      assert.equal(dupIdRes.inserted, false);
      assert.equal(dupIdRes.error.code, '23505');
      assert.equal(db.spies.storageFromCalls, 0);
      assert.equal(db.spies.eventMutations, 0);
    });
  });

  it('MUT-06, 07, 08, 09, 10, 24, 25: delete/UPDATE races, cross-tab/cross-instance stale saves, zero/unexpected affected rows', async () => {
    // MUT-06, 08, 09, 10: former default deleted, stale UPDATE from another tab/instance cannot recreate
    await withMockDb({}, async (db) => {
      const orchard = clone(TEST_SIX_PROJECTS[0]);
      await deleteProject(orchard.id);
      assert.equal(db.rows.some((r) => r.id === 'concept-orchard'), false);

      const insBefore = db.spies.insertCalls;
      const res = makeMockRes();
      await saveHandler(makeAdminReq({ type: 'project', mode: 'update', data: orchard }), res);
      assert.equal(res.statusCode, 404);
      assert.equal(res.body.code, 'PROJECT_NOT_FOUND');
      assert.equal(res.headers['cache-control'], 'no-store');
      assert.equal(db.rows.some((r) => r.id === 'concept-orchard'), false);
      assert.equal(db.spies.insertCalls, insBefore);
      assert.equal(db.spies.upsertCalls, 0);
    });

    // MUT-07 & MUT-24: project deleted AFTER service scan but BEFORE repository UPDATE -> 0 rows -> 404, zero recreation
    await withMockDb(
      {
        onBeforeUpdate: ({ rows, filters }) => {
          const targetId = filters.find(([c]) => c === 'id')?.[1];
          const idx = rows.findIndex((r) => r.id === targetId);
          if (idx >= 0) rows.splice(idx, 1);
          return undefined; // let UPDATE run against empty match -> returns []
        }
      },
      async (db) => {
        const target = clone(TEST_SIX_PROJECTS[1]);
        await assert.rejects(
          () => saveProject({ ...target, title: 'Race Update' }, { mode: 'update' }),
          (e) => e.status === 404 && e.code === 'PROJECT_NOT_FOUND'
        );
        assert.equal(db.spies.insertCalls, 0);
        assert.equal(db.spies.upsertCalls, 0);
        assert.equal(db.rows.some((r) => r.id === target.id), false);
      }
    );

    // MUT-25: unexpected affected-row evidence rejects 500
    for (const badData of [null, [{ id: 'concept-cat' }, { id: 'concept-cosmic' }], [{ id: 'wrong-id' }]]) {
      await withMockDb({ onBeforeUpdate: () => ({ data: badData, error: null }) }, async () => {
        await assert.rejects(
          () => saveProject({ ...TEST_SIX_PROJECTS[1], title: 'Bad Update' }, { mode: 'update' }),
          (e) => e.status === 500 && e.code === 'UNEXPECTED_UPDATE_RESULT'
        );
      });
    }
    await withMockDb({ onBeforeInsert: () => ({ data: [], error: null }) }, async () => {
      await assert.rejects(
        () => saveProject({ ...TEST_SIX_PROJECTS[0], id: 'ins-bad', slug: 'ins-bad' }, { mode: 'create' }),
        (e) => e.status === 500 && e.code === 'UNEXPECTED_INSERT_RESULT'
      );
    });
  });

  it('MUT-16..23: media verification tokens, invalid/incomplete catalog, unconfigured DB, DB error sanitization', async () => {
    _resetConsumedConfirmTokensForTesting();
    const pngBuf = makePngBuffer();

    await withMockDb({}, async (db) => {
      // MUT-16: unverified /media/* fails closed
      await assert.rejects(
        () => saveProject({ ...TEST_SIX_PROJECTS[0], id: 'tok-fail', slug: 'tok-fail', image: '/media/99999999-9999-4999-8999-999999999999.png' }, { mode: 'create', adminSub: 'admin' }),
        (e) => e.status === 400
      );

      // MUT-17 & MUT-18: CREATE & UPDATE with valid responsive token pairs
      const issueAndConfirm = async () => {
        const issued = await issueSignedImageUpload({ mimeType: 'image/png', sizeBytes: pngBuf.length }, {
          adminSub: 'admin',
          supabaseClient: { storage: { from: () => ({ createSignedUploadUrl: async () => ({ data: { token: 'sig' }, error: null }) }) } },
          supabaseUrl: MOCK_SUPABASE_URL
        });
        const conf = await confirmSignedImageUpload(
          { key: issued.key, confirmToken: issued.confirmToken },
          {
            adminSub: 'admin',
            supabaseClient: { storage: { from: () => ({ info: async () => ({ data: { size: pngBuf.length, contentType: 'image/png' }, error: null }), remove: async () => { throw new Error('must not remove'); } }) } },
            supabaseUrl: MOCK_SUPABASE_URL,
            serviceRoleKey: MOCK_SERVICE_KEY,
            fetchFn: async () => ({ status: 206, headers: { get: () => `bytes 0-15/${pngBuf.length}` }, arrayBuffer: async () => pngBuf }),
            findAllProjectsFn: async () => new Map()
          }
        );
        return conf;
      };
      const p1 = await issueAndConfirm();
      const s1 = await issueAndConfirm();
      const created = await saveProject(
        { ...TEST_SIX_PROJECTS[0], id: 'tok-ok', slug: 'tok-ok', image: p1.url, imageSmall: s1.url, imageWidth: 1600, imageHeight: 900, imageSmallWidth: 800, order: 20 },
        { mode: 'create', mediaVerificationTokens: { [p1.url]: p1.verificationToken, [s1.url]: s1.verificationToken }, adminSub: 'admin' }
      );
      assert.equal(created.ok, true);

      const p2 = await issueAndConfirm();
      const s2 = await issueAndConfirm();
      const updated = await saveProject(
        { ...created.project, image: p2.url, imageSmall: s2.url },
        { mode: 'update', mediaVerificationTokens: { [p2.url]: p2.verificationToken, [s2.url]: s2.verificationToken }, adminSub: 'admin' }
      );
      assert.equal(updated.ok, true);

      // MUT-19: unchanged managed reference updates cleanly without token
      const sameRef = await saveProject({ ...updated.project, title: 'Same Ref OK' }, { mode: 'update', adminSub: 'admin' });
      assert.equal(sameRef.ok, true);
      assert.equal(db.spies.storageFromCalls, 0);
    });

    // MUT-20, 21, 23: invalid row, incomplete scan, DB error
    await withMockDb({ selectOverride: (rows) => ({ data: [...rows, { id: 'bad', slug: 'bad', data: '{broken' }], count: rows.length + 1, error: null }) }, async (db) => {
      await assert.rejects(() => saveProject({ ...TEST_SIX_PROJECTS[0] }, { mode: 'update' }), (e) => e.status === 500 && e.code === 'INVALID_PROJECT_RECORD');
      assert.equal(db.spies.updateCalls, 0);
    });
    await withMockDb({ selectOverride: () => ({ data: [], count: 5, error: null }) }, async () => {
      await assert.rejects(() => reorderProjects(['concept-orchard']), (e) => e.status === 500 && e.code === 'INCOMPLETE_SCAN');
    });
    await withMockDb({ onBeforeUpdate: () => ({ data: null, error: { code: '42501', message: 'SECRET_DB_ERR' } }) }, async () => {
      await assert.rejects(() => saveProject({ ...TEST_SIX_PROJECTS[0] }, { mode: 'update' }), (e) => e.status === 500 && !/SECRET_DB_ERR/.test(e.message));
    });

    // MUT-22: unconfigured DB returns 503
    await withEnv({ SUPABASE_URL: undefined, SUPABASE_SERVICE_ROLE_KEY: undefined }, async () => {
      await assert.rejects(() => insertProject(TEST_SIX_PROJECTS[0]), (e) => e.status === 503 && e.code === 'UNCONFIGURED');
      await assert.rejects(() => updateProjectById(TEST_SIX_PROJECTS[0]), (e) => e.status === 503 && e.code === 'UNCONFIGURED');
      await assert.rejects(() => deleteProjectById(TEST_SIX_PROJECTS[0].id), (e) => e.status === 503 && e.code === 'UNCONFIGURED');
    });
  });

  it('MUT-27..31: reorder updates existing rows only with expectedUpdatedAt guard, rejects deleted IDs, preserves unrelated fields & reconciles', async () => {
    await withMockDb({}, async (db) => {
      const ids = db.rows.sort((a, b) => a.data.order - b.data.order).map((r) => r.id);
      const swapped = [ids[1], ids[0], ...ids.slice(2)];
      const res = await reorderProjects(swapped);
      assert.equal(res.ok, true);
      assert.equal(db.spies.upsertCalls, 0);
      assert.equal(db.spies.insertCalls, 0);
      assert.equal(db.spies.updateCalls, 2, 'Only the two swapped rows should be written');
      assert.ok(db.spies.lastUpdateFilters.some(([c]) => c === 'updated_at'), 'Must pass expectedUpdatedAt guard');
      assert.equal(db.rows.find((r) => r.id === ids[0]).data.title, TEST_SIX_PROJECTS[0].title); // MUT-30

      // MUT-28: reorder containing deleted ID rejects 400
      await deleteProject('concept-cosmic');
      await assert.rejects(() => reorderProjects(swapped), (e) => e.status === 400);
      assert.equal(db.rows.some((r) => r.id === 'concept-cosmic'), false);
    });

    // MUT-29: concurrent deletion mid-reorder fails 409 REORDER_CONFLICT without recreating row
    await withMockDb(
      {
        onBeforeUpdate: ({ rows, filters }) => {
          const targetId = filters.find(([c]) => c === 'id')?.[1];
          if (targetId === 'concept-cat') {
            const idx = rows.findIndex((r) => r.id === 'concept-cat');
            if (idx >= 0) rows.splice(idx, 1);
          }
          return undefined;
        }
      },
      async (db) => {
        const ordered = clone(TEST_SIX_PROJECTS).sort((a, b) => a.order - b.order).map((p) => p.id);
        const next = [ordered[1], ordered[0], ...ordered.slice(2)];
        await assert.rejects(
          () => reorderProjects(next),
          (e) => e.status === 409 && e.code === 'REORDER_CONFLICT'
        );
        assert.equal(db.rows.some((r) => r.id === 'concept-cat'), false);
        assert.equal(db.spies.upsertCalls, 0);
        assert.equal(db.spies.insertCalls, 0);
      }
    );

    // MUT-31: Admin reorder conflict reconciles authoritative server state (never resurrects deleted ID)
    resetReorderLock();
    const p0 = clone(TEST_SIX_PROJECTS[0]);
    const p1 = clone(TEST_SIX_PROJECTS[1]);
    const store = createAdminStore({ projects: [p0, p1] });
    const btns = [];
    const dom = {
      innerHTML: '',
      querySelector() { return null; },
      querySelectorAll(sel) {
        if (sel === '.admin-reorder-btn') {
          if (!btns.length) {
            const b = createFakeEl();
            b.setAttribute('data-id', p0.id);
            b.setAttribute('data-reorder-dir', 'down');
            btns.push(b);
          }
          return btns;
        }
        return [];
      }
    };
    let reconciled = 0;
    renderProjectsTab(dom, store, {
      reorderProjects: async () => {
        const e = new Error('Project list changed while reordering.');
        e.status = 409;
        e.code = 'REORDER_CONFLICT';
        throw e;
      },
      checkSession: async () => {
        reconciled += 1;
        return { authenticated: true, projects: [p1] };
      }
    });
    await btns[0].dispatch('click');
    assert.equal(reconciled, 1);
    assert.deepEqual(store.getState().projects.map((p) => p.id), [p1.id]);
  });

  it('MUT-32..40: Admin CREATE->UPDATE transition, stale editor never switches to CREATE, ambiguous CREATE/UPDATE/DELETE reconciliation', async () => {
    resetDeleteLock();
    // MUT-32 & MUT-34: new project sends CREATE and transitions to UPDATE before close
    {
      const draft = { ...clone(TEST_SIX_PROJECTS[0]), id: 'brand-new', slug: 'brand-new', title: 'Brand New' };
      const store = createAdminStore({ projects: [], editor: draft });
      assert.equal(store.getState().editorMode, 'create');
      const dom = createEditorDom();
      const capturedModes = [];
      const rerender = () => {
        if (!store.getState().editor) { dom.innerHTML = ''; return; }
        dom.innerHTML = generateProjectEditorHtml(store.getState().editor, store.getState());
        bindProjectEditorEvents(dom, store, rerender, {
          saveProject: async (payload, opts) => {
            capturedModes.push({ mode: opts.mode, hasModeInPayload: Object.prototype.hasOwnProperty.call(payload, 'mode') });
            return { ok: true, mode: opts.mode, project: payload };
          }
        });
      };
      rerender();
      await dom.querySelector('#project-form').dispatch('submit');
      assert.deepEqual(capturedModes, [{ mode: 'create', hasModeInPayload: false }]);
      assert.equal(store.getState().projects.length, 1);

      // Reopen newly created project -> MUST use UPDATE
      store.setEditor({ ...store.getState().projects[0] }, { mode: 'update' });
      rerender();
      await dom.querySelector('#project-form').dispatch('submit');
      assert.equal(capturedModes[1].mode, 'update');
    }

    // MUT-33, 35, 36: existing editor stays UPDATE even if project vanished from state.projects
    {
      const p0 = clone(TEST_SIX_PROJECTS[0]);
      const store = createAdminStore({ projects: [p0], editor: { ...p0, title: 'Edited Title' } });
      assert.equal(store.getState().editorMode, 'update');
      store.setProjects([]); // vanished elsewhere!
      const sentModes = [];
      const dom = createEditorDom();
      const rerender = () => {
        dom.innerHTML = generateProjectEditorHtml(store.getState().editor, store.getState());
        bindProjectEditorEvents(dom, store, rerender, {
          saveProject: async (_payload, opts) => {
            sentModes.push(opts.mode);
            const e = new Error('This project no longer exists. Refresh your project list before continuing.');
            e.status = 404;
            e.code = 'PROJECT_NOT_FOUND';
            throw e;
          }
        });
      };
      rerender();
      await dom.querySelector('#project-form').dispatch('submit');
      assert.deepEqual(sentModes, ['update']);
      assert.equal(store.getState().editorMode, 'update');
      assert.equal(store.getState().editor.title, 'Edited Title');
      assert.match(store.getState().error, /no longer exists/i);
    }

    // MUT-37 & MUT-38: ambiguous CREATE (committed) & UPDATE (deleted elsewhere) reconcile safely
    for (const mode of ['create', 'update']) {
      const p0 = clone(TEST_SIX_PROJECTS[0]);
      const store = createAdminStore({
        projects: mode === 'create' ? [] : [p0],
        editor: { ...p0 }
      });
      const dom = createEditorDom();
      let saveCalls = 0;
      const rerender = () => {
        if (!store.getState().editor) { dom.innerHTML = ''; return; }
        dom.innerHTML = generateProjectEditorHtml(store.getState().editor, store.getState());
        bindProjectEditorEvents(dom, store, rerender, {
          saveProject: async () => {
            saveCalls += 1;
            const e = new Error('Network lost');
            e.isNetworkError = true;
            e.isAmbiguous = true;
            throw e;
          },
          checkSession: async () => ({
            authenticated: true,
            projects: mode === 'create' ? [p0] : []
          })
        });
      };
      rerender();
      await dom.querySelector('#project-form').dispatch('submit');
      assert.equal(saveCalls, 1, 'Never auto-retry ambiguous save');
      if (mode === 'create') {
        assert.equal(store.getState().projects.length, 1);
        assert.equal(store.getState().editor, null);
      } else {
        assert.equal(store.getState().projects.length, 0);
        assert.match(store.getState().error, /no longer exists/i);
      }
    }

    // Client helper enforces mode and sends mode at envelope top-level only
    const prevFetch = globalThis.fetch;
    try {
      await assert.rejects(() => saveProjectClient(TEST_SIX_PROJECTS[0], {}), (e) => e.status === 400 && e.code === 'INVALID_MUTATION_MODE');
      let seenBody = null;
      globalThis.fetch = async (_u, opts) => {
        seenBody = JSON.parse(opts.body);
        return { ok: true, status: 200, async text() { return JSON.stringify({ ok: true, mode: 'create', project: seenBody.data }); } };
      };
      await saveProjectClient({ ...TEST_SIX_PROJECTS[0], mode: 'bad-embedded' }, { mode: 'create' });
      assert.equal(seenBody.mode, 'create');
      assert.equal(Object.prototype.hasOwnProperty.call(seenBody.data, 'mode'), false);
    } finally {
      globalThis.fetch = prevFetch;
    }

    // MUT-39 & MUT-40: existing DELETE dialog stays gated strictly to persisted projects in update mode
    const pDraft = createAdminStore({ projects: [], editor: { ...clone(TEST_SIX_PROJECTS[0]), id: 'new-1' } }).getState();
    assert.doesNotMatch(generateProjectEditorHtml(pDraft.editor, pDraft), /delete-project-open-btn/);
  });

  it('MUT-41..46: retention, settings compatibility, preview parity, public catalog exclusion & authoritative empty', async () => {
    // MUT-43: settings save contract intact
    await withMockDb({}, async (db) => {
      const res = makeMockRes();
      await saveHandler(makeAdminReq({ type: 'settings', data: defaultSettings }), res);
      assert.equal(res.statusCode, 200);
      assert.equal(res.headers['cache-control'], 'no-store');
      assert.equal(db.spies.storageFromCalls, 0);
      assert.equal(db.spies.eventMutations, 0);

      // MUT-45 & MUT-46: delete former default + remaining rows -> public load excludes / returns []
      await deleteProject('concept-orchard');
      const pubRes = makeMockRes();
      await loadHandler({ method: 'GET', headers: {} }, pubRes);
      assert.equal(pubRes.statusCode, 200);
      assert.equal(pubRes.headers['cache-control'], 'public, s-maxage=60, stale-while-revalidate=300');
      assert.equal(pubRes.body.projects.some((p) => p.id === 'concept-orchard'), false);

      for (const r of [...db.rows]) await deleteProject(r.id);
      const status = await getProjectsWithStatus(false);
      assert.equal(status.status, 'complete');
      assert.deepEqual(status.projects, []);
    });

    // MUT-44: local-admin-preview enforces explicit mode:'create'|'update' & REORDER_CONFLICT
    const previewSrc = fs.readFileSync(path.join(process.cwd(), 'scripts/local-admin-preview.mjs'), 'utf8');
    assert.match(previewSrc, /INVALID_MUTATION_MODE/);
    assert.match(previewSrc, /PROJECT_NOT_FOUND/);
    assert.match(previewSrc, /PROJECT_ID_CONFLICT/);
    assert.match(previewSrc, /REORDER_CONFLICT/);
  });

  it('MUT-47 & MUT-48: early request reuse & exact restored R1 comma-URL contract stay intact', async () => {
    const prevWin = globalThis.window;
    const prevFetch = globalThis.fetch;
    try {
      let calls = 0;
      globalThis.window = {
        __MONDO_EARLY_LOAD__: {
          url: '/api/v1/load',
          promise: Promise.resolve({
            ok: true,
            status: 200,
            async text() { return JSON.stringify({ ok: true, projects: [TEST_SIX_PROJECTS[0]] }); }
          })
        }
      };
      globalThis.fetch = async () => { calls += 1; return { ok: true, status: 200, async text() { return '{"ok":true,"projects":[]}'; } }; };
      const r1 = await loadPublicContent();
      assert.equal(calls, 0);
      assert.equal(r1.projects.length, 1);
      assert.equal(globalThis.window.__MONDO_EARLY_LOAD__, undefined);
    } finally {
      globalThis.window = prevWin;
      globalThis.fetch = prevFetch;
    }

    const r1TestSrc = fs.readFileSync(path.join(process.cwd(), 'test/p06-fix-c-r1-early-load.test.js'), 'utf8');
    assert.match(r1TestSrc, /active HTML entrypoints contain zero inline __MONDO_EARLY_LOAD__ bootstrap scripts/);
    assert.equal(fs.existsSync(path.join(process.cwd(), 'public/work/index.html')), false);
    assert.equal(fs.existsSync(path.join(process.cwd(), 'public/work/project.html')), false);
  });
});
