import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { defaultSettings } from '../src/config/defaults.js';
import { getSupabase, _resetSupabaseClientForTesting } from '../src/config/supabase.js';
import { isSafeMediaUrl, mediaUrl } from '../src/schemas/common.js';
import { projectSchema } from '../src/schemas/project.schema.js';
import {
  findAllProjects,
  findAllProjectsWithDiagnostics,
  insertProject,
  updateProjectById
} from '../src/repositories/project.repository.js';
import {
  findStudioSettings,
  normalizeLegacyStudioLinksForRead,
  upsertStudioSettings
} from '../src/repositories/settings.repository.js';
import {
  getProjects,
  getAdminProjects,
  saveProject,
  reorderProjects
} from '../src/services/project.service.js';
import {
  getSettings,
  getAdminSettings,
  saveSettings
} from '../src/services/settings.service.js';
import {
  issueSignedImageUpload,
  confirmSignedImageUpload,
  _resetConsumedConfirmTokensForTesting
} from '../src/services/media.service.js';
import { signAdminToken, COOKIE_NAME } from '../src/services/auth.service.js';
import loadHandler from '../api/v1/load.js';
import saveHandler from '../api/v1/save.js';
import { buildProjectImageAttrs } from '../public/js/features/work/card.js';
import { isSafePreviewImageUrl } from '../public/js/features/admin/projects/project-editor.js';
import {
  isSafeTrailerVideoUrl,
  HOVER_INTENT_DELAY_MS
} from '../public/js/features/work/trailer-preview.js';

const MOCK_SUPABASE_URL = 'https://mock-p06-fix-a.supabase.co';
const MOCK_SERVICE_KEY = 'mock-service-role-key-p06-fix-a-123456';
const MOCK_JWT_SECRET = 'mock-jwt-secret-p06-fix-a-0123456789abcdef';

function makeValidProject(overrides = {}) {
  return {
    id: 'proj-alpha',
    slug: 'proj-alpha',
    title: 'Project Alpha',
    category: 'Thumbnails',
    image: '/assets/rainbow-orchard.webp',
    imageSmall: '',
    video: '',
    description: 'Valid test project description for isolated testing.',
    objective: '',
    hook: '',
    role: '',
    published: true,
    featured: false,
    concept: false,
    order: 0,
    ...overrides
  };
}

function makeProjectRow(project, overrides = {}) {
  return {
    id: project.id,
    slug: project.slug,
    data: project,
    updated_at: '2026-12-20T00:00:00.000Z',
    ...overrides
  };
}

function makeValidSettings(overrides = {}) {
  return {
    ...defaultSettings,
    packages: defaultSettings.packages.map((p) => ({ ...p, features: [...p.features] })),
    services: defaultSettings.services.map((s) => ({ ...s })),
    faqs: defaultSettings.faqs.map((f) => ({ ...f })),
    ...overrides
  };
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

function withMockSupabase({ onFrom, onStorageFrom }, fn) {
  return withEnv(
    {
      SUPABASE_URL: MOCK_SUPABASE_URL,
      SUPABASE_SERVICE_ROLE_KEY: MOCK_SERVICE_KEY,
      JWT_SECRET: MOCK_JWT_SECRET
    },
    () => {
      const client = getSupabase();
      client.from = (table) => onFrom(table);
      if (onStorageFrom) {
        client.storage.from = (bucket) => onStorageFrom(bucket);
      }
      return fn(client);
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

function makeAdminSaveReq(body, { method = 'POST' } = {}) {
  const token = signAdminToken('admin-tester');
  return {
    method,
    url: 'http://localhost:3000/api/v1/save',
    headers: {
      host: 'localhost:3000',
      origin: 'http://localhost:3000',
      cookie: `${COOKIE_NAME}=${token}`
    },
    body
  };
}

function captureWarns(fn) {
  const original = console.warn;
  const calls = [];
  console.warn = (...args) => calls.push(args);
  return Promise.resolve()
    .then(() => fn(calls))
    .finally(() => {
      console.warn = original;
    });
}

function makePngBuffer() {
  return Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]);
}

describe('P06-FIX-A isolation guard', () => {
  it('runs strictly under the isolated test runner', () => {
    assert.equal(process.env.MONDO_TEST_ISOLATION, '1');
  });
});

describe('DB-004 project repository & strict admin integrity', () => {
  it('skips malformed JSONB rows, logs sanitized warning, preserves valid siblings, and fails closed in strict mode', async () => {
    const validSibling = makeValidProject({
      id: 'proj-good',
      slug: 'proj-good',
      title: 'Valid Sibling',
      order: 10
    });
    const secretSentinel = 'SECRET_PAYLOAD_SHOULD_NOT_APPEAR_IN_LOGS';
    const rows = [
      { id: 'proj-bad-json', slug: 'proj-bad-json', data: `{broken:${secretSentinel}` },
      makeProjectRow(validSibling)
    ];

    await withMockSupabase(
      {
        onFrom: (table) => {
          assert.equal(table, 'mondo_projects');
          return {
            select: async () => ({ data: rows, error: null })
          };
        }
      },
      async () => {
        await captureWarns(async (warns) => {
          const diag = await findAllProjectsWithDiagnostics();
          assert.equal(diag.projects.size, 1);
          assert.equal(diag.projects.get('proj-good')?.title, 'Valid Sibling');
          assert.equal(diag.invalidRecords.length, 1);
          assert.equal(diag.invalidRecords[0].reason, 'INVALID_JSON');
          assert.equal(diag.invalidRecords[0].id, 'proj-bad-json');
          const serializedWarns = JSON.stringify(warns);
          assert.equal(serializedWarns.includes(secretSentinel), false);

          // Public read preserves valid sibling alongside existing compatibility defaults.
          const publicProjects = await getProjects(false);
          assert.ok(publicProjects.some((p) => p.id === 'proj-good' && p.title === 'Valid Sibling'));

          // Strict admin read fails closed.
          await assert.rejects(
            () => getAdminProjects(),
            (err) => err.status === 500 && err.code === 'INVALID_PROJECT_RECORD' && err.invalidCount === 1
          );
        });
      }
    );
  });

  it('validates row type, data type, schema, id mismatch, slug mismatch, duplicate id, and preserves rawMediaRefs', async () => {
    const good = makeValidProject({
      id: 'concept-orchard',
      slug: 'rainbow-orchard',
      title: 'Concept Orchard',
      image: '/media/e47a7a2c-136c-4237-bb4c-afcd01a117dc.png',
      imageSmall: '',
      imageWidth: 1600,
      imageHeight: 900
    });
    const invalidSchemaWithMedia = {
      id: 'bad-schema',
      slug: 'bad-schema',
      title: 'x',
      category: 'InvalidCat',
      image: ' /media/11111111-1111-1111-1111-111111111111.webp ',
      imageSmall: '/media/22222222-2222-2222-2222-222222222222.webp',
      video: '/media/33333333-3333-3333-3333-333333333333.mp4',
      description: 'short'
    };
    const idMismatch = makeValidProject({ id: 'json-id', slug: 'id-mismatch' });
    const slugMismatch = makeValidProject({ id: 'slug-mismatch', slug: 'json-slug' });
    const nullSlug = makeValidProject({ id: 'null-slug', slug: 'valid-json-slug' });
    const dupRow = makeValidProject({ id: 'concept-orchard', slug: 'rainbow-orchard', title: 'Dup Copy' });

    const rows = [
      null,
      [],
      'not-an-object',
      { id: 'null-data', slug: 'null-data', data: null },
      { id: 'array-data', slug: 'array-data', data: [] },
      { id: 'bad-schema', slug: 'bad-schema', data: invalidSchemaWithMedia },
      { id: 'row-id', slug: 'id-mismatch', data: idMismatch },
      { id: 'slug-mismatch', slug: 'row-slug', data: slugMismatch },
      { id: 'null-slug', slug: null, data: nullSlug },
      { id: 'undef-slug', slug: undefined, data: makeValidProject({ id: 'undef-slug', slug: 'undef-slug' }) },
      makeProjectRow(good),
      makeProjectRow(dupRow)
    ];

    await withMockSupabase(
      {
        onFrom: () => ({ select: async () => ({ data: rows, error: null }) })
      },
      async () => {
        await captureWarns(async () => {
          const diag = await findAllProjectsWithDiagnostics();
          assert.equal(diag.projects.size, 1);
          const stored = diag.projects.get('concept-orchard');
          assert.equal(stored.image, '/media/e47a7a2c-136c-4237-bb4c-afcd01a117dc.png');
          assert.equal(stored.imageSmall, '');
          assert.equal(stored.imageWidth, 1600);
          assert.equal(stored.imageHeight, 900);

          // Raw media refs from invalid schema row are preserved for storage safety guards.
          assert.ok(diag.rawMediaRefs.has('/media/11111111-1111-1111-1111-111111111111.webp'));
          assert.ok(diag.rawMediaRefs.has('/media/22222222-2222-2222-2222-222222222222.webp'));
          assert.ok(diag.rawMediaRefs.has('/media/33333333-3333-3333-3333-333333333333.mp4'));

          const reasons = diag.invalidRecords.map((r) => r.reason);
          assert.ok(reasons.includes('INVALID_ROW_OBJECT'));
          assert.ok(reasons.includes('INVALID_SCHEMA'));
          assert.ok(reasons.includes('ID_MISMATCH'));
          assert.ok(reasons.includes('SLUG_MISMATCH'));
          assert.ok(reasons.includes('DUPLICATE_ID'));
          assert.equal(diag.invalidRecords.filter((r) => r.reason === 'SLUG_MISMATCH').length, 3);
        });
      }
    );
  });

  it('tolerates omitted slug property on legacy mock rows while enforcing own-property slug mismatches', async () => {
    const p = makeValidProject({ id: 'legacy-mock', slug: 'legacy-mock' });
    await withMockSupabase(
      {
        onFrom: () => ({ select: async () => ({ data: [{ id: p.id, data: p }], error: null }) })
      },
      async () => {
        const diag = await findAllProjectsWithDiagnostics();
        assert.equal(diag.projects.size, 1);
        assert.equal(diag.invalidRecords.length, 0);
      }
    );
  });

  it('fails closed on saveProject and reorderProjects with zero writes when invalid project rows exist', async () => {
    let writes = 0;
    const valid = makeValidProject({ id: 'proj-save-test', slug: 'proj-save-test' });
    await withMockSupabase(
      {
        onFrom: () => ({
          select: async () => ({
            data: [{ id: 'bad-row', slug: 'bad-row', data: '{not-json' }, makeProjectRow(valid)],
            error: null
          }),
          insert: () => ({ select: async () => { writes += 1; return { data: [{ id: valid.id, slug: valid.slug }], error: null }; } }),
          update: () => ({ eq: () => ({ select: async () => { writes += 1; return { data: [{ id: valid.id, slug: valid.slug }], error: null }; } }) })
        })
      },
      async () => {
        await captureWarns(async () => {
          await assert.rejects(
            () => saveProject(valid, { mode: 'update' }),
            (err) => err.status === 500 && err.code === 'INVALID_PROJECT_RECORD'
          );
          await assert.rejects(
            () => reorderProjects([valid.id]),
            (err) => err.status === 500 && err.code === 'INVALID_PROJECT_RECORD'
          );
          assert.equal(writes, 0);
        });
      }
    );
  });

  it('safeDeleteUnreferencedObject via default findAllProjects fails closed on invalid records and deletes only when clean & unreferenced', async () => {
    _resetConsumedConfirmTokensForTesting();
    let removeCalls = [];
    let currentRows = [
      { id: 'broken-row', slug: 'broken-row', data: '{invalid' }
    ];
    const pngBuf = makePngBuffer();

    await withMockSupabase(
      {
        onFrom: () => ({
          select: async () => ({ data: currentRows, error: null })
        }),
        onStorageFrom: () => ({
          createSignedUploadUrl: async () => ({ data: { token: 'signed-tok-123' }, error: null }),
          info: async () => ({
            data: { size: pngBuf.length + 100, contentType: 'image/png' }, // forces SIZE_MISMATCH cleanup
            error: null
          }),
          remove: async (keys) => {
            removeCalls.push(...keys);
            return { error: null };
          }
        })
      },
      async () => {
        await captureWarns(async () => {
          const issued1 = await issueSignedImageUpload({
            mimeType: 'image/png',
            sizeBytes: pngBuf.length
          });
          await assert.rejects(
            () => confirmSignedImageUpload({ confirmToken: issued1.confirmToken, key: issued1.key }),
            (err) => err.status === 400 && err.code === 'SIZE_MISMATCH'
          );
          assert.equal(removeCalls.length, 0, 'Must NOT delete when invalid project rows exist');

          // Clean DB with imageSmall reference protects object from removal.
          const issued2 = await issueSignedImageUpload({
            mimeType: 'image/png',
            sizeBytes: pngBuf.length
          });
          currentRows = [
            makeProjectRow(
              makeValidProject({
                id: 'protects-small',
                slug: 'protects-small',
                image: '/media/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.png',
                imageSmall: `/media/${issued2.key}`,
                imageWidth: 1600,
                imageHeight: 900,
                imageSmallWidth: 800
              })
            )
          ];
          await assert.rejects(
            () => confirmSignedImageUpload({ confirmToken: issued2.confirmToken, key: issued2.key }),
            (err) => err.status === 400 && err.code === 'SIZE_MISMATCH'
          );
          assert.equal(removeCalls.length, 0, 'Must NOT delete object referenced in imageSmall');

          // Clean DB with no reference deletes the rejected object.
          const issued3 = await issueSignedImageUpload({
            mimeType: 'image/png',
            sizeBytes: pngBuf.length
          });
          currentRows = [];
          await assert.rejects(
            () => confirmSignedImageUpload({ confirmToken: issued3.confirmToken, key: issued3.key }),
            (err) => err.status === 400 && err.code === 'SIZE_MISMATCH'
          );
          assert.deepEqual(removeCalls, [issued3.key]);
        });
      }
    );
  });
});

describe('DB-004 settings integrity & overwrite prevention', () => {
  it('allows defaultSettings when mondo_settings row is absent (0 rows) and permits saveSettings', async () => {
    let writes = 0;
    await withMockSupabase(
      {
        onFrom: (table) => {
          assert.equal(table, 'mondo_settings');
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: null, error: null })
              })
            }),
            upsert: async () => {
              writes += 1;
              return { error: null };
            }
          };
        }
      },
      async () => {
        assert.equal(await findStudioSettings({ strict: false }), null);
        assert.equal(await findStudioSettings({ strict: true }), null);
        const adminSettings = await getAdminSettings();
        assert.deepEqual(adminSettings, defaultSettings);
        const saved = await saveSettings(makeValidSettings());
        assert.equal(saved.ok, true);
        assert.equal(writes, 1);
      }
    );
  });

  for (const [label, row] of [
    ['malformed JSON string', { data: '{bad-json' }],
    ['null data column', { data: null }],
    ['array data column', { data: [] }],
    ['unrelated schema error', { data: { ...makeValidSettings(), packages: 'not-an-array' } }]
  ]) {
    it(`rejects invalid existing settings (${label}) in strict mode and blocks overwrite`, async () => {
      let writes = 0;
      await withMockSupabase(
        {
          onFrom: () => ({
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: row, error: null })
              })
            }),
            upsert: async () => {
              writes += 1;
              return { error: null };
            }
          })
        },
        async () => {
          await captureWarns(async () => {
            assert.equal(await findStudioSettings({ strict: false }), null);
            const pub = await getSettings({ strict: false });
            assert.deepEqual(pub, defaultSettings);
            await assert.rejects(
              () => findStudioSettings({ strict: true }),
              (err) => err.status === 500 && err.code === 'INVALID_SETTINGS_RECORD'
            );
            await assert.rejects(
              () => getAdminSettings(),
              (err) => err.status === 500 && err.code === 'INVALID_SETTINGS_RECORD'
            );
            await assert.rejects(
              () => saveSettings(makeValidSettings()),
              (err) => err.status === 500 && err.code === 'INVALID_SETTINGS_RECORD'
            );
            assert.equal(writes, 0);
          });
        }
      );
    });
  }

  it('preserves P03-FIX-B legacy xUrl/discordUrl read normalization without mutating input', async () => {
    const raw = {
      ...makeValidSettings(),
      xUrl: 'https://evil.example.com/fake-x',
      discordUrl: 'https://evil.example.com/fake-discord'
    };
    const snapshot = structuredClone(raw);
    const normalized = normalizeLegacyStudioLinksForRead(raw);
    assert.deepEqual(raw, snapshot);
    assert.equal(normalized.xUrl, '');
    assert.equal(normalized.discordUrl, '');

    await withMockSupabase(
      {
        onFrom: () => ({
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: { data: raw }, error: null })
            })
          })
        })
      },
      async () => {
        const strictSettings = await getAdminSettings();
        assert.equal(strictSettings.xUrl, '');
        assert.equal(strictSettings.discordUrl, '');
        assert.deepEqual(raw, snapshot);
      }
    );
  });
});

describe('DB-004 consistent 503 UNCONFIGURED errors', () => {
  it('returns status 503 and code UNCONFIGURED across repository and service functions', async () => {
    await withEnv(
      { SUPABASE_URL: undefined, SUPABASE_SERVICE_ROLE_KEY: undefined },
      async () => {
        const sample = makeValidProject();
        const checks = [
          () => findAllProjects(),
          () => insertProject(sample),
          () => updateProjectById(sample),
          () => findStudioSettings(),
          () => upsertStudioSettings(makeValidSettings()),
          () => saveProject(sample, { mode: 'create' }),
          () => saveProject(sample, { mode: 'update' }),
          () => reorderProjects([sample.id]),
          () => saveSettings(makeValidSettings())
        ];
        for (const fn of checks) {
          await assert.rejects(
            fn,
            (err) => err.status === 503 && err.code === 'UNCONFIGURED'
          );
        }
      }
    );
  });
});

describe('DB-005 save contract, slug conflicts, and tie-break ordering', () => {
  it('maps pre-check and PG 23505 slug conflicts to 409, distinguishes ID 23505 conflict, and allows own-slug edit', async () => {
    const existingA = makeValidProject({ id: 'proj-a', slug: 'slug-a', title: 'Alpha', order: 0 });
    const existingB = makeValidProject({ id: 'proj-b', slug: 'slug-b', title: 'Beta', order: 1 });
    let writeError = null;

    await withMockSupabase(
      {
        onFrom: () => ({
          select: async () => ({ data: [makeProjectRow(existingA), makeProjectRow(existingB)], error: null }),
          update: (patch) => ({
            eq: () => ({
              select: async () => (writeError
                ? { data: null, error: writeError }
                : { data: [{ id: patch.data.id, slug: patch.slug }], error: null })
            })
          }),
          insert: (row) => ({
            select: async () => (writeError
              ? { data: null, error: writeError }
              : { data: [{ id: row.id, slug: row.slug }], error: null })
          })
        })
      },
      async () => {
        // Own-slug edit succeeds via explicit UPDATE.
        const ownEdit = await saveProject({ ...existingA, title: 'Alpha Updated' }, { mode: 'update' });
        assert.equal(ownEdit.ok, true);
        assert.equal(ownEdit.mode, 'update');

        // App-level duplicate slug pre-check returns 409.
        await assert.rejects(
          () => saveProject({ ...existingB, slug: 'slug-a' }, { mode: 'update' }),
          (err) => err.status === 409
        );

        // Concurrent DB 23505 on slug constraint maps to 409 SLUG_CONFLICT.
        writeError = {
          code: '23505',
          message: 'duplicate key value violates unique constraint "mondo_projects_slug_key"',
          details: 'Key (slug)=(slug-race) already exists.'
        };
        await assert.rejects(
          () => saveProject({ ...existingB, slug: 'slug-race' }, { mode: 'update' }),
          (err) => err.status === 409 && err.code === 'SLUG_CONFLICT'
        );

        // Reorder 23505 slug conflict maps to 409 SLUG_CONFLICT.
        await assert.rejects(
          () => reorderProjects([existingB.id, existingA.id], {
            isConfigured: () => true,
            loadProjectsWithDiagnostics: async () => ({
              projects: new Map([[existingA.id, existingA], [existingB.id, existingB]]),
              rowTimestamps: new Map(),
              invalidRecords: [],
              rawMediaRefs: new Set(),
              complete: true
            }),
            updateOrderRow: async () => ({ updated: false, count: 0, id: null, slug: null, error: writeError })
          }),
          (err) => err.status === 409 && err.code === 'SLUG_CONFLICT'
        );

        // Non-slug 23505 (primary key) maps to 409 PROJECT_ID_CONFLICT on CREATE.
        writeError = {
          code: '23505',
          message: 'duplicate key value violates unique constraint "mondo_projects_pkey"',
          details: 'Key (id)=(proj-new) already exists.'
        };
        await assert.rejects(
          () => saveProject({ ...existingB, id: 'proj-new', slug: 'slug-unique' }, { mode: 'create' }),
          (err) => err.status === 409 && err.code === 'PROJECT_ID_CONFLICT'
        );
      }
    );
  });

  it('api/v1/save.js rejects unsupported save types, missing mode, and non-object bodies with 400 while preserving valid callers', async () => {
    const existing = makeValidProject({ id: 'proj-save-ok', slug: 'proj-save-ok', title: 'Save OK' });
    await withMockSupabase(
      {
        onFrom: (table) => {
          if (table === 'mondo_projects') {
            return {
              select: async () => ({ data: [makeProjectRow(existing)], error: null }),
              update: (patch) => ({
                eq: () => ({
                  select: async () => ({ data: [{ id: patch.data.id, slug: patch.slug }], error: null })
                })
              })
            };
          }
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: null, error: null })
              })
            }),
            upsert: async () => ({ error: null })
          };
        }
      },
      async () => {
        for (const badBody of [
          null,
          [],
          'text',
          { type: 'unknown', data: {} },
          { type: 'delete', id: existing.id },
          { type: null, data: existing },
          { type: '', data: existing },
          { type: 123, data: existing },
          { foo: 'bar' }
        ]) {
          const res = makeMockRes();
          await saveHandler(makeAdminSaveReq(badBody), res);
          assert.equal(res.statusCode, 400, `Expected 400 for body ${JSON.stringify(badBody)}`);
          assert.equal(res.body.error, 'Unsupported save type.');
          assert.equal(res.headers['cache-control'], 'no-store');
        }

        // Missing mode on project saves is rejected with 400 INVALID_MUTATION_MODE.
        for (const modelessBody of [{ type: 'project', data: existing }, existing]) {
          const res = makeMockRes();
          await saveHandler(makeAdminSaveReq(modelessBody), res);
          assert.equal(res.statusCode, 400);
          assert.equal(res.body.code, 'INVALID_MUTATION_MODE');
          assert.equal(res.headers['cache-control'], 'no-store');
        }

        // Explicit mode:'update' project / settings / reorder and untyped settings succeed.
        for (const goodBody of [
          { type: 'project', mode: 'update', data: existing },
          { mode: 'update', ...existing },
          { type: 'settings', data: makeValidSettings() },
          makeValidSettings(),
          { type: 'reorder', data: { orderedIds: [existing.id] } }
        ]) {
          const res = makeMockRes();
          await saveHandler(makeAdminSaveReq(goodBody), res);
          assert.equal(res.statusCode, 200, `Expected 200 for body type=${goodBody.type ?? 'legacy'}`);
          assert.equal(res.body.ok, true);
          assert.equal(res.headers['cache-control'], 'no-store');
        }
      }
    );
  });

  it('uses consistent order + title.localeCompare tie-break on server and post-save admin sort', () => {
    const editorSrc = fs.readFileSync(
      path.join(process.cwd(), 'public/js/features/admin/projects/project-editor.js'),
      'utf8'
    );
    assert.match(
      editorSrc,
      /Number\(a\.order \?\? 0\) - Number\(b\.order \?\? 0\) \|\| String\(a\.title \|\| ''\)\.localeCompare\(String\(b\.title \|\| ''\)\)/
    );
    const serviceSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/services/project.service.js'),
      'utf8'
    );
    assert.match(serviceSrc, /a\.order - b\.order \|\| a\.title\.localeCompare\(b\.title\)/);
  });
});

describe('DB-011 limited load error cache policy', () => {
  it('sets Cache-Control: no-store on 405 and preserves 200 public cache headers', async () => {
    const res405 = makeMockRes();
    await loadHandler({ method: 'POST' }, res405);
    assert.equal(res405.statusCode, 405);
    assert.equal(res405.headers.allow, 'GET');
    assert.equal(res405.headers['cache-control'], 'no-store');

    await withEnv(
      { SUPABASE_URL: undefined, SUPABASE_SERVICE_ROLE_KEY: undefined },
      async () => {
        await captureWarns(async () => {
          const res503 = makeMockRes();
          await loadHandler({ method: 'GET' }, res503);
          assert.equal(res503.statusCode, 503);
          assert.equal(res503.headers['cache-control'], 'no-store');
          assert.equal(res503.body.ok, false);
          assert.equal(res503.body.code, 'PROJECTS_UNAVAILABLE');
        });
      }
    );

    // Confirm catch branch sets no-store on errors.
    const loadSrc = fs.readFileSync(path.join(process.cwd(), 'api/v1/load.js'), 'utf8');
    assert.match(loadSrc, /catch\s*\(err\)\s*\{[\s\S]*res\.setHeader\('Cache-Control', 'no-store'\);[\s\S]*res\.status\(503\)/);
  });
});

describe('DB-008 4-way media URL validation parity & compatibility boundary', () => {
  const validUrls = [
    '/assets/rainbow-orchard.webp',
    '/assets/film/a-r5/poster-frame0-1080p.v5.webp',
    '/assets/nested/dir/clip_01-final.mp4',
    '/media/thumb_01.webp',
    '/media/e47a7a2c-136c-4237-bb4c-afcd01a117dc.png',
    'https://cdn.example.com/v1/trailer.mp4',
    'https://pub-1234567890abcdef.r2.dev/clip.webm'
  ];

  const invalidUrls = [
    '',
    '/media/',
    '/assets/',
    '/media/sub/a.webp',
    '/assets/../x.webp',
    '/assets/./x.webp',
    '/assets/film/../../x.webp',
    '/assets/film/',
    '/assets//a.webp',
    '/media/..',
    '/media/.',
    '/assets/%2e%2e/secret.webp',
    '/assets/a%2fb.webp',
    '/assets/a\\b.webp',
    'https://example.com\\@evil.com/a.png',
    '//evil.com/x.mp4',
    'http://example.com/a.png',
    'https://user:pass@example.com/a.png',
    'javascript:alert(1)',
    'data:image/png;base64,AA==',
    'blob:https://example.com/123',
    '/assets/a.webp?x=1',
    '/assets/a.webp#hash'
  ];

  it('enforces identical allow/reject decisions across server, admin preview, card responsive, and trailer validators', () => {
    for (const url of validUrls) {
      assert.equal(isSafeMediaUrl(url), true, `isSafeMediaUrl should allow ${url}`);
      assert.equal(mediaUrl.safeParse(url).success, true, `mediaUrl schema should allow ${url}`);
      assert.equal(isSafePreviewImageUrl(url), true, `isSafePreviewImageUrl should allow ${url}`);
      assert.equal(isSafeTrailerVideoUrl(url), true, `isSafeTrailerVideoUrl should allow ${url}`);
      const attrs = buildProjectImageAttrs({
        image: url,
        imageSmall: '/assets/nested/small-800.webp',
        imageWidth: 1600,
        imageHeight: 900,
        imageSmallWidth: 800
      });
      assert.equal(attrs.isDynamicResponsive, true, `buildProjectImageAttrs should allow dynamic pair for ${url}`);
    }

    for (const url of invalidUrls) {
      assert.equal(isSafeMediaUrl(url), false, `isSafeMediaUrl should reject ${url}`);
      if (url === '') {
        assert.equal(mediaUrl.safeParse(url).success, true, 'empty string allowed on optional mediaUrl');
      } else {
        assert.equal(mediaUrl.safeParse(url).success, false, `mediaUrl schema should reject ${url}`);
      }
      assert.equal(isSafePreviewImageUrl(url), false, `isSafePreviewImageUrl should reject ${url}`);
      assert.equal(isSafeTrailerVideoUrl(url), false, `isSafeTrailerVideoUrl should reject ${url}`);
      const attrs = buildProjectImageAttrs({
        image: url,
        imageSmall: '/assets/nested/small-800.webp',
        imageWidth: 1600,
        imageHeight: 900,
        imageSmallWidth: 800
      });
      assert.equal(attrs.isDynamicResponsive, false, `buildProjectImageAttrs should reject dynamic pair for ${url}`);
    }
  });

  it('preserves Phase 05 responsive image fields and hover-intent constant under DB-only cutover', () => {
    const responsiveProject = makeValidProject({
      id: 'resp-nested',
      slug: 'resp-nested',
      image: '/assets/film/a-r5/poster-1600.webp',
      imageSmall: '/assets/film/a-r5/poster-800.webp',
      imageWidth: 1600,
      imageHeight: 900,
      imageSmallWidth: 800
    });
    const parsed = projectSchema.safeParse(responsiveProject);
    assert.equal(parsed.success, true);
    assert.equal(parsed.data.imageSmall, '/assets/film/a-r5/poster-800.webp');
    assert.equal(parsed.data.imageWidth, 1600);
    assert.equal(parsed.data.imageHeight, 900);
    assert.equal(parsed.data.imageSmallWidth, 800);

    // Phase 05 hover-intent timing untouched.
    assert.equal(HOVER_INTENT_DELAY_MS, 200);
  });
});
