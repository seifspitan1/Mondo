import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Readable } from 'node:stream';
import { getSupabase, _resetSupabaseClientForTesting, STORAGE_BUCKET } from '../src/config/supabase.js';
import { isSafeMediaUrl, mediaUrl } from '../src/schemas/common.js';
import {
  findAllProjects,
  findAllProjectsWithDiagnostics,
  PROJECT_SCAN_PAGE_SIZE
} from '../src/repositories/project.repository.js';
import {
  IMAGE_CACHE_CONTROL_SECONDS,
  classifyStorageReference,
  safeDeleteUnreferencedObject,
  issueSignedImageUpload,
  confirmSignedImageUpload,
  handleFileUpload,
  _resetConsumedConfirmTokensForTesting
} from '../src/services/media.service.js';
import { saveProject } from '../src/services/project.service.js';
import mediaHandler, {
  MEDIA_REDIRECT_CACHE_CONTROL,
  MEDIA_ERROR_CACHE_CONTROL
} from '../api/v1/media.js';
import { isSafePreviewImageUrl } from '../public/js/features/admin/projects/project-editor.js';
import { buildProjectImageAttrs } from '../public/js/features/work/card.js';
import { isSafeTrailerVideoUrl, HOVER_INTENT_DELAY_MS } from '../public/js/features/work/trailer-preview.js';

const MOCK_ORIGIN = 'https://mock-p06-fix-b.supabase.co';
const MOCK_SERVICE_KEY = 'mock-service-role-key-p06-fix-b-123456';
const MOCK_JWT_SECRET = 'mock-jwt-secret-p06-fix-b-0123456789abcdef';
const TARGET_UUID_KEY = '12345678-1234-4234-8234-123456789abc.png';
const TARGET_VIDEO_KEY = '87654321-4321-4321-8321-cba987654321.mp4';
const OTHER_UUID_KEY = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.webp';
const LEGACY_CASE_KEY = 'HeroBanner.PNG';
const PUBLIC_PREFIX = `${MOCK_ORIGIN}/storage/v1/object/public/${STORAGE_BUCKET}`;

function makeValidProject(overrides = {}) {
  return {
    id: 'proj-ref-test',
    slug: 'proj-ref-test',
    title: 'Reference Guard Project',
    category: 'Thumbnails',
    image: '/assets/rainbow-orchard.webp',
    imageSmall: '',
    video: '',
    description: 'Isolated synthetic project record for DB-010 testing.',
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

function makePngBuffer(extraBytes = 0) {
  const base = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52
  ]);
  return extraBytes > 0 ? Buffer.concat([base, Buffer.alloc(extraBytes, 0x01)]) : base;
}

function makeMp4Buffer() {
  return Buffer.from([
    0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70,
    0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00
  ]);
}

function makeMockStorage(removeImpl) {
  const removeCalls = [];
  const client = {
    storage: {
      from: (bucket) => ({
        remove: async (keys) => {
          removeCalls.push({ bucket, keys: [...keys] });
          return removeImpl ? removeImpl(keys, bucket) : { error: null };
        }
      })
    }
  };
  return { client, removeCalls };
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

function withMockSupabase({ onFrom, supabaseUrl = MOCK_ORIGIN }, fn) {
  return withEnv(
    {
      SUPABASE_URL: supabaseUrl,
      SUPABASE_SERVICE_ROLE_KEY: MOCK_SERVICE_KEY,
      JWT_SECRET: MOCK_JWT_SECRET
    },
    () => {
      const client = getSupabase();
      if (onFrom) {
        client.from = (table) => onFrom(table);
      }
      return fn(client);
    }
  );
}

function captureWarns(fn) {
  const orig = console.warn;
  const calls = [];
  console.warn = (...args) => calls.push(args);
  return Promise.resolve()
    .then(() => fn(calls))
    .finally(() => {
      console.warn = orig;
    });
}

function makeMultipartRequest(boundary, fieldName, filename, mimeType, fileBuffer) {
  const head = Buffer.from(
    `--${boundary}\r\n` +
    `Content-Disposition: form-data; name="${fieldName}"; filename="${filename}"\r\n` +
    `Content-Type: ${mimeType}\r\n\r\n`,
    'utf8'
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
  const body = Buffer.concat([head, fileBuffer, tail]);
  const stream = Readable.from([body]);
  stream.headers = {
    'content-type': `multipart/form-data; boundary=${boundary}`,
    'content-length': String(body.length)
  };
  return stream;
}

describe('P06-FIX-B isolation guard', () => {
  it('runs strictly under MONDO_TEST_ISOLATION=1', () => {
    assert.equal(process.env.MONDO_TEST_ISOLATION, '1');
    assert.equal(IMAGE_CACHE_CONTROL_SECONDS, '31536000');
    assert.equal(PROJECT_SCAN_PAGE_SIZE, 500);
  });
});

describe('DB-010 reference-protection matrix (REF-01 .. REF-22)', () => {
  it('REF-01: protects primary image referenced via /media/<key>', async () => {
    const { client, removeCalls } = makeMockStorage();
    const projects = new Map([['p1', makeValidProject({ id: 'p1', image: `/media/${TARGET_UUID_KEY}` })]]);
    const res = await safeDeleteUnreferencedObject(client, TARGET_UUID_KEY, async () => projects, { supabaseUrl: MOCK_ORIGIN });
    assert.deepEqual(res, { deleted: false, reason: 'referenced' });
    assert.equal(removeCalls.length, 0);
  });

  it('REF-02: protects secondary imageSmall referenced via /media/<key>', async () => {
    const { client, removeCalls } = makeMockStorage();
    const projects = new Map([[
      'p1',
      makeValidProject({
        id: 'p1',
        image: `/media/${OTHER_UUID_KEY}`,
        imageSmall: `/media/${TARGET_UUID_KEY}`,
        imageWidth: 1600,
        imageHeight: 900,
        imageSmallWidth: 800
      })
    ]]);
    const res = await safeDeleteUnreferencedObject(client, TARGET_UUID_KEY, async () => projects, { supabaseUrl: MOCK_ORIGIN });
    assert.deepEqual(res, { deleted: false, reason: 'referenced' });
    assert.equal(removeCalls.length, 0);
  });

  it('REF-03: protects legacy video referenced via /media/<key>', async () => {
    const { client, removeCalls } = makeMockStorage();
    const projects = new Map([[
      'p1',
      makeValidProject({ id: 'p1', category: 'Trailers', video: `/media/${TARGET_VIDEO_KEY}` })
    ]]);
    const res = await safeDeleteUnreferencedObject(client, TARGET_VIDEO_KEY, async () => projects, { supabaseUrl: MOCK_ORIGIN });
    assert.deepEqual(res, { deleted: false, reason: 'referenced' });
    assert.equal(removeCalls.length, 0);
  });

  it('REF-04: protects target referenced only by unpublished/draft project', async () => {
    const { client, removeCalls } = makeMockStorage();
    const draft = makeValidProject({
      id: 'draft-1',
      slug: 'draft-1',
      published: false,
      image: `/media/${TARGET_UUID_KEY}`
    });
    await withMockSupabase(
      { onFrom: () => ({ select: async () => ({ data: [makeProjectRow(draft)], error: null }) }) },
      async () => {
        const res = await safeDeleteUnreferencedObject(client, TARGET_UUID_KEY, findAllProjects, { supabaseUrl: MOCK_ORIGIN });
        assert.deepEqual(res, { deleted: false, reason: 'referenced' });
        assert.equal(removeCalls.length, 0);
      }
    );
  });

  it('REF-05: protects target shared across multiple projects', async () => {
    const { client, removeCalls } = makeMockStorage();
    const projects = new Map([
      ['p1', makeValidProject({ id: 'p1', image: `/media/${TARGET_UUID_KEY}` })],
      ['p2', makeValidProject({ id: 'p2', slug: 'p2', published: false, image: `${PUBLIC_PREFIX}/${TARGET_UUID_KEY}` })]
    ]);
    const res = await safeDeleteUnreferencedObject(client, TARGET_UUID_KEY, async () => projects, { supabaseUrl: MOCK_ORIGIN });
    assert.deepEqual(res, { deleted: false, reason: 'referenced' });
    assert.equal(removeCalls.length, 0);
  });

  it('REF-06: protects target referenced via full public Supabase URL (configured origin & bucket)', async () => {
    const { client, removeCalls } = makeMockStorage();
    const projects = new Map([
      ['p1', makeValidProject({ id: 'p1', image: `${PUBLIC_PREFIX}/${TARGET_UUID_KEY}` })]
    ]);
    const res = await safeDeleteUnreferencedObject(client, TARGET_UUID_KEY, async () => projects, { supabaseUrl: MOCK_ORIGIN });
    assert.deepEqual(res, { deleted: false, reason: 'referenced' });
    assert.equal(removeCalls.length, 0);

    // Default port :443 resolves to exact same configured HTTPS origin.
    assert.equal(
      classifyStorageReference(`${MOCK_ORIGIN}:443/storage/v1/object/public/${STORAGE_BUCKET}/${TARGET_UUID_KEY}`, TARGET_UUID_KEY, {
        supabaseUrl: MOCK_ORIGIN,
        bucket: STORAGE_BUCKET
      }),
      'match'
    );
  });

  it('REF-07: protects full public URL in imageSmall and video fields', async () => {
    const { client, removeCalls } = makeMockStorage();
    const pSmall = new Map([[
      'p1',
      makeValidProject({
        id: 'p1',
        image: `/media/${OTHER_UUID_KEY}`,
        imageSmall: `${PUBLIC_PREFIX}/${TARGET_UUID_KEY}`,
        imageWidth: 1600,
        imageHeight: 900,
        imageSmallWidth: 800
      })
    ]]);
    const rSmall = await safeDeleteUnreferencedObject(client, TARGET_UUID_KEY, async () => pSmall, { supabaseUrl: MOCK_ORIGIN });
    assert.deepEqual(rSmall, { deleted: false, reason: 'referenced' });

    const pVideo = new Map([[
      'p2',
      makeValidProject({ id: 'p2', category: 'Trailers', video: `${PUBLIC_PREFIX}/${TARGET_VIDEO_KEY}` })
    ]]);
    const rVideo = await safeDeleteUnreferencedObject(client, TARGET_VIDEO_KEY, async () => pVideo, { supabaseUrl: MOCK_ORIGIN });
    assert.deepEqual(rVideo, { deleted: false, reason: 'referenced' });
    assert.equal(removeCalls.length, 0);
  });

  it('REF-08: protects equivalent configured-storage references with query string or fragment', async () => {
    const { client, removeCalls } = makeMockStorage();
    for (const ref of [
      `${PUBLIC_PREFIX}/${TARGET_UUID_KEY}?width=800&quality=80`,
      `${PUBLIC_PREFIX}/${TARGET_UUID_KEY}#hero-cover`,
      `${PUBLIC_PREFIX}/${TARGET_UUID_KEY}?download=1#top`,
      `/media/${TARGET_UUID_KEY}?v=2`,
      `/media/${TARGET_UUID_KEY}#t=5`
    ]) {
      const projects = new Map([['p1', makeValidProject({ id: 'p1', image: ref })]]);
      const res = await safeDeleteUnreferencedObject(client, TARGET_UUID_KEY, async () => projects, { supabaseUrl: MOCK_ORIGIN });
      assert.deepEqual(res, { deleted: false, reason: 'referenced' }, `Expected protected for ${ref}`);
    }
    assert.equal(removeCalls.length, 0);
  });

  it('REF-09: conservatively protects managed UUID case-variant reference without altering removal key', async () => {
    const upperRef = `/media/${TARGET_UUID_KEY.toUpperCase()}`;
    const upperPublic = `${PUBLIC_PREFIX}/${TARGET_UUID_KEY.toUpperCase()}`;
    const { client, removeCalls } = makeMockStorage();

    for (const ref of [upperRef, upperPublic]) {
      const projects = new Map([['p1', makeValidProject({ id: 'p1', image: ref })]]);
      const res = await safeDeleteUnreferencedObject(client, TARGET_UUID_KEY, async () => projects, { supabaseUrl: MOCK_ORIGIN });
      assert.deepEqual(res, { deleted: false, reason: 'referenced' });
    }
    assert.equal(removeCalls.length, 0);
  });

  it('REF-10: preserves case-sensitive legacy keys without destructive normalization', async () => {
    // Exact case reference protects HeroBanner.PNG.
    const protectedMock = makeMockStorage();
    const resExact = await safeDeleteUnreferencedObject(
      protectedMock.client,
      LEGACY_CASE_KEY,
      async () => new Map([['p1', makeValidProject({ id: 'p1', image: `${PUBLIC_PREFIX}/${LEGACY_CASE_KEY}` })]]),
      { supabaseUrl: MOCK_ORIGIN }
    );
    assert.deepEqual(resExact, { deleted: false, reason: 'referenced' });
    assert.equal(protectedMock.removeCalls.length, 0);

    // Differently cased non-UUID legacy key is NOT treated as identical physical object,
    // and remove() passes the exact unmodified target key.
    const differentCaseMock = makeMockStorage();
    const resDifferent = await safeDeleteUnreferencedObject(
      differentCaseMock.client,
      LEGACY_CASE_KEY,
      async () => new Map([['p1', makeValidProject({ id: 'p1', image: `/media/${LEGACY_CASE_KEY.toLowerCase()}` })]]),
      { supabaseUrl: MOCK_ORIGIN }
    );
    assert.deepEqual(resDifferent, { deleted: true });
    assert.deepEqual(differentCaseMock.removeCalls, [{ bucket: STORAGE_BUCKET, keys: [LEGACY_CASE_KEY] }]);

    // Single-encoded space on legacy filename matches exact case after one decode.
    assert.equal(
      classifyStorageReference(`${PUBLIC_PREFIX}/Hero%20Banner.PNG`, 'Hero Banner.PNG', {
        supabaseUrl: MOCK_ORIGIN,
        bucket: STORAGE_BUCKET
      }),
      'match'
    );
  });

  it('REF-11: does not falsely match foreign hostnames or different buckets', async () => {
    const nonMatches = [
      `https://other-project.supabase.co/storage/v1/object/public/${STORAGE_BUCKET}/${TARGET_UUID_KEY}`,
      `${MOCK_ORIGIN}/storage/v1/object/public/other-bucket/${TARGET_UUID_KEY}`,
      `${MOCK_ORIGIN}/storage/v1/object/public/${STORAGE_BUCKET.toUpperCase()}/${TARGET_UUID_KEY}`,
      `${MOCK_ORIGIN}:8443/storage/v1/object/public/${STORAGE_BUCKET}/${TARGET_UUID_KEY}`,
      `https://cdn.example.com/assets/${TARGET_UUID_KEY}`
    ];
    for (const ref of nonMatches) {
      assert.equal(
        classifyStorageReference(ref, TARGET_UUID_KEY, { supabaseUrl: MOCK_ORIGIN, bucket: STORAGE_BUCKET }),
        'none',
        `Expected none for ${ref}`
      );
    }
    const { client, removeCalls } = makeMockStorage();
    const projects = new Map(nonMatches.map((ref, idx) => [`p${idx}`, makeValidProject({ id: `p${idx}`, slug: `p${idx}`, image: ref })]));
    const res = await safeDeleteUnreferencedObject(client, TARGET_UUID_KEY, async () => projects, { supabaseUrl: MOCK_ORIGIN });
    assert.deepEqual(res, { deleted: true });
    assert.deepEqual(removeCalls, [{ bucket: STORAGE_BUCKET, keys: [TARGET_UUID_KEY] }]);
  });

  it('REF-12: rejects lookalike hostnames, userinfo tricks, and misleading path prefixes', async () => {
    const nonMatches = [
      `${MOCK_ORIGIN}.evil.com/storage/v1/object/public/${STORAGE_BUCKET}/${TARGET_UUID_KEY}`,
      `https://evil-mock-p06-fix-b.supabase.co/storage/v1/object/public/${STORAGE_BUCKET}/${TARGET_UUID_KEY}`,
      `https://mock-p06-fix-b.supabase.co@evil.com/storage/v1/object/public/${STORAGE_BUCKET}/${TARGET_UUID_KEY}`,
      `${MOCK_ORIGIN}/prefix/storage/v1/object/public/${STORAGE_BUCKET}/${TARGET_UUID_KEY}`,
      `${MOCK_ORIGIN}/storage/v1/object/public/${STORAGE_BUCKET}-backup/${TARGET_UUID_KEY}`,
      `${MOCK_ORIGIN}/storage/v1/object/public/${STORAGE_BUCKET}/nested/${TARGET_UUID_KEY}`,
      `${MOCK_ORIGIN}/storage/v1/object/public/${STORAGE_BUCKET}/${TARGET_UUID_KEY}.bak`
    ];
    for (const ref of nonMatches) {
      assert.equal(
        classifyStorageReference(ref, TARGET_UUID_KEY, { supabaseUrl: MOCK_ORIGIN, bucket: STORAGE_BUCKET }),
        'none',
        `Expected none for lookalike/misleading ${ref}`
      );
    }
  });

  it('REF-13: fails closed on encoded separators, double encoding, traversal, backslashes, credentials, and ambiguous same-storage refs', async () => {
    const tokenSentinel = 'SUPER_SECRET_SIGNED_TOKEN_XYZ';
    const ambiguousRefs = [
      `/media/sub%2f${TARGET_UUID_KEY}`,
      `/media/%2e%2e/${TARGET_UUID_KEY}`,
      `/media/${TARGET_UUID_KEY}%252f`,
      `/media/foo\\${TARGET_UUID_KEY}`,
      `${PUBLIC_PREFIX}/sub%2f${TARGET_UUID_KEY}`,
      `${PUBLIC_PREFIX}/sub%5c${TARGET_UUID_KEY}`,
      `${PUBLIC_PREFIX}/${TARGET_UUID_KEY}%252f`,
      `${PUBLIC_PREFIX}/%2e%2e/${STORAGE_BUCKET}/${TARGET_UUID_KEY}`,
      `${MOCK_ORIGIN}/storage/v1/object/public/other/../${STORAGE_BUCKET}/${TARGET_UUID_KEY}`,
      `${PUBLIC_PREFIX}/foo\\${TARGET_UUID_KEY}`,
      `${PUBLIC_PREFIX}/%ZZ-malformed`,
      `https://user:pass@mock-p06-fix-b.supabase.co/storage/v1/object/public/${STORAGE_BUCKET}/${TARGET_UUID_KEY}`,
      `http://mock-p06-fix-b.supabase.co/storage/v1/object/public/${STORAGE_BUCKET}/${TARGET_UUID_KEY}`,
      `//mock-p06-fix-b.supabase.co/storage/v1/object/public/${STORAGE_BUCKET}/${TARGET_UUID_KEY}`,
      `not a url /storage/v1/object/public/${STORAGE_BUCKET}/${TARGET_UUID_KEY}`,
      `${MOCK_ORIGIN}/storage/v1/object/sign/${STORAGE_BUCKET}/${TARGET_UUID_KEY}?token=${tokenSentinel}`,
      `${MOCK_ORIGIN}/storage/v1/object/authenticated/${STORAGE_BUCKET}/${TARGET_UUID_KEY}`
    ];

    await captureWarns(async (warns) => {
      for (const ref of ambiguousRefs) {
        assert.equal(
          classifyStorageReference(ref, TARGET_UUID_KEY, { supabaseUrl: MOCK_ORIGIN, bucket: STORAGE_BUCKET }),
          'ambiguous',
          `Expected ambiguous for ${ref}`
        );
        const { client, removeCalls } = makeMockStorage();
        const res = await safeDeleteUnreferencedObject(
          client,
          TARGET_UUID_KEY,
          async () => new Map([['p1', makeValidProject({ id: 'p1', image: ref })]]),
          { supabaseUrl: MOCK_ORIGIN }
        );
        assert.deepEqual(res, { deleted: false, reason: 'ambiguous_reference' });
        assert.equal(removeCalls.length, 0);
      }
      assert.equal(JSON.stringify(warns).includes(tokenSentinel), false, 'Never leak signed tokens in logs');

      // Missing configured HTTPS origin also fails closed on storage-route URLs.
      assert.equal(
        classifyStorageReference(`${PUBLIC_PREFIX}/${TARGET_UUID_KEY}`, TARGET_UUID_KEY, { supabaseUrl: '', bucket: STORAGE_BUCKET }),
        'ambiguous'
      );
    });
  });

  it('REF-14: fails closed on invalid project JSONB containing raw media references', async () => {
    const { client, removeCalls } = makeMockStorage();
    const invalidRow = {
      id: 'bad-schema-row',
      slug: 'bad-schema-row',
      data: {
        id: 'bad-schema-row',
        slug: 'bad-schema-row',
        title: 'x',
        category: 'InvalidCat',
        image: `${PUBLIC_PREFIX}/${TARGET_UUID_KEY}`,
        description: 'bad'
      }
    };
    await withMockSupabase(
      { onFrom: () => ({ select: async () => ({ data: [invalidRow], error: null }) }) },
      async () => {
        await captureWarns(async () => {
          const diag = await findAllProjectsWithDiagnostics();
          assert.equal(diag.invalidRecords.length, 1);
          assert.ok(diag.rawMediaRefs.has(`${PUBLIC_PREFIX}/${TARGET_UUID_KEY}`));
          const res = await safeDeleteUnreferencedObject(client, TARGET_UUID_KEY, findAllProjects, { supabaseUrl: MOCK_ORIGIN });
          assert.deepEqual(res, { deleted: false, reason: 'invalid_records' });
          assert.equal(removeCalls.length, 0);
        });
      }
    );
  });

  it('REF-15: fails closed on invalid project row with unparseable/unavailable raw references', async () => {
    const { client, removeCalls } = makeMockStorage();
    await withMockSupabase(
      {
        onFrom: () => ({
          select: async () => ({
            data: [{ id: 'corrupt-json', slug: 'corrupt-json', data: '{unparseable' }],
            error: null
          })
        })
      },
      async () => {
        await captureWarns(async () => {
          const res = await safeDeleteUnreferencedObject(client, TARGET_UUID_KEY, findAllProjects, { supabaseUrl: MOCK_ORIGIN });
          assert.deepEqual(res, { deleted: false, reason: 'invalid_records' });
          assert.equal(removeCalls.length, 0);
        });
      }
    );
  });

  it('REF-16: fails closed on database lookup failure', async () => {
    const { client, removeCalls } = makeMockStorage();
    const origError = console.error;
    console.error = () => {};
    try {
      await withMockSupabase(
        { onFrom: () => ({ select: async () => ({ data: null, error: { message: 'DB down', code: '57P01' } }) }) },
        async () => {
          await captureWarns(async () => {
            const res = await safeDeleteUnreferencedObject(client, TARGET_UUID_KEY, findAllProjects, { supabaseUrl: MOCK_ORIGIN });
            assert.deepEqual(res, { deleted: false, reason: 'lookup_failed' });
            assert.equal(removeCalls.length, 0);
          });
        }
      );
    } finally {
      console.error = origError;
    }
  });

  it('REF-17: fails closed on partial reference scan, count truncation, and later-page failure', async () => {
    const { client, removeCalls } = makeMockStorage();
    const origError = console.error;
    console.error = () => {};
    try {
      // Case A: Non-paginated response reporting count > data.length.
      await withMockSupabase(
        {
          onFrom: () => ({
            select: async () => ({
              data: [makeProjectRow(makeValidProject({ id: 'p-only', slug: 'p-only' }))],
              count: 5,
              error: null
            })
          })
        },
        async () => {
          await captureWarns(async () => {
            const res = await safeDeleteUnreferencedObject(client, TARGET_UUID_KEY, findAllProjects, { supabaseUrl: MOCK_ORIGIN });
            assert.deepEqual(res, { deleted: false, reason: 'incomplete_scan' });
            assert.equal(removeCalls.length, 0);
          });
        }
      );

      // Case B: Paginated scan where page 2 returns a DB error.
      const totalRows = PROJECT_SCAN_PAGE_SIZE + 2;
      let pageCalls = 0;
      await withMockSupabase(
        {
          onFrom: () => ({
            select: () => ({
              order: () => ({
                range: async (from, to) => {
                  pageCalls += 1;
                  if (from === 0) {
                    const page = Array.from({ length: Math.min(PROJECT_SCAN_PAGE_SIZE, to - from + 1) }, (_, i) =>
                      makeProjectRow(makeValidProject({ id: `p-${String(i).padStart(4, '0')}`, slug: `p-${i}` }))
                    );
                    return { data: page, count: totalRows, error: null };
                  }
                  return { data: null, count: totalRows, error: { message: 'timeout on page 2', code: '57014' } };
                }
              })
            })
          })
        },
        async () => {
          await captureWarns(async () => {
            const res = await safeDeleteUnreferencedObject(client, TARGET_UUID_KEY, findAllProjects, { supabaseUrl: MOCK_ORIGIN });
            assert.equal(pageCalls, 2);
            assert.deepEqual(res, { deleted: false, reason: 'lookup_failed' });
            assert.equal(removeCalls.length, 0);
          });
        }
      );

      // Case C: Paginated scan where page 2 unexpectedly returns empty while count > collected.
      await withMockSupabase(
        {
          onFrom: () => ({
            select: () => ({
              order: () => ({
                range: async (from) => {
                  if (from === 0) {
                    return {
                      data: [makeProjectRow(makeValidProject({ id: 'p-0', slug: 'p-0' }))],
                      count: 3,
                      error: null
                    };
                  }
                  return { data: [], count: 3, error: null };
                }
              })
            })
          })
        },
        async () => {
          await captureWarns(async () => {
            const res = await safeDeleteUnreferencedObject(client, TARGET_UUID_KEY, findAllProjects, { supabaseUrl: MOCK_ORIGIN });
            assert.deepEqual(res, { deleted: false, reason: 'incomplete_scan' });
            assert.equal(removeCalls.length, 0);
          });
        }
      );
    } finally {
      console.error = origError;
    }
  });

  it('REF-18: paginates deterministically and protects target referenced beyond first page', async () => {
    const { client, removeCalls } = makeMockStorage();
    const totalRows = PROJECT_SCAN_PAGE_SIZE + 3;
    const allRows = Array.from({ length: totalRows }, (_, i) => {
      const id = `proj-${String(i).padStart(4, '0')}`;
      return makeProjectRow(
        makeValidProject({
          id,
          slug: id,
          image: i === totalRows - 1 ? `${PUBLIC_PREFIX}/${TARGET_UUID_KEY}` : '/assets/rainbow-orchard.webp'
        })
      );
    });
    const ranges = [];

    await withMockSupabase(
      {
        onFrom: () => ({
          select: () => ({
            order: (col, opts) => {
              assert.equal(col, 'id');
              assert.equal(opts.ascending, true);
              return {
                range: async (from, to) => {
                  ranges.push([from, to]);
                  return { data: allRows.slice(from, to + 1), count: totalRows, error: null };
                }
              };
            }
          })
        })
      },
      async () => {
        const diag = await findAllProjectsWithDiagnostics();
        assert.equal(diag.complete, true);
        assert.equal(diag.projects.size, totalRows);
        assert.deepEqual(ranges, [
          [0, PROJECT_SCAN_PAGE_SIZE - 1],
          [PROJECT_SCAN_PAGE_SIZE, PROJECT_SCAN_PAGE_SIZE * 2 - 1]
        ]);
        const res = await safeDeleteUnreferencedObject(client, TARGET_UUID_KEY, findAllProjects, { supabaseUrl: MOCK_ORIGIN });
        assert.deepEqual(res, { deleted: false, reason: 'referenced' });
        assert.equal(removeCalls.length, 0);
      }
    );
  });

  it('REF-19: deletes exactly once with unmodified original key after clean complete scan', async () => {
    const { client, removeCalls } = makeMockStorage();
    const other = makeValidProject({ id: 'p-other', slug: 'p-other', image: `/media/${OTHER_UUID_KEY}` });
    await withMockSupabase(
      { onFrom: () => ({ select: async () => ({ data: [makeProjectRow(other)], count: 1, error: null }) }) },
      async () => {
        const res = await safeDeleteUnreferencedObject(client, TARGET_UUID_KEY, findAllProjects, { supabaseUrl: MOCK_ORIGIN });
        assert.deepEqual(res, { deleted: true });
        assert.deepEqual(removeCalls, [{ bucket: STORAGE_BUCKET, keys: [TARGET_UUID_KEY] }]);
      }
    );
  });

  it('REF-20: reports truthful failure when storage.remove() errors or throws', async () => {
    await captureWarns(async () => {
      const errMock = makeMockStorage(async () => ({ error: new Error('storage boom') }));
      const r1 = await safeDeleteUnreferencedObject(errMock.client, TARGET_UUID_KEY, async () => new Map(), { supabaseUrl: MOCK_ORIGIN });
      assert.deepEqual(r1, { deleted: false, reason: 'remove_error' });

      const throwMock = makeMockStorage(async () => { throw new Error('network down'); });
      const r2 = await safeDeleteUnreferencedObject(throwMock.client, TARGET_UUID_KEY, async () => new Map(), { supabaseUrl: MOCK_ORIGIN });
      assert.deepEqual(r2, { deleted: false, reason: 'remove_exception' });
    });
  });

  it('REF-21: SIZE_MISMATCH confirmation rejection protects full-public-URL referenced object and deletes unreferenced object', async () => {
    _resetConsumedConfirmTokensForTesting();
    const pngBuf = makePngBuffer();

    await withEnv(
      {
        SUPABASE_URL: MOCK_ORIGIN,
        SUPABASE_SERVICE_ROLE_KEY: MOCK_SERVICE_KEY,
        JWT_SECRET: MOCK_JWT_SECRET
      },
      async () => {
        const issuedProtected = await issueSignedImageUpload({
          mimeType: 'image/png',
          sizeBytes: pngBuf.length
        }, {
          supabaseClient: {
            storage: { from: () => ({ createSignedUploadUrl: async () => ({ data: { token: 't1' }, error: null }) }) }
          },
          supabaseUrl: MOCK_ORIGIN
        });

        const protStorage = makeMockStorage();
        protStorage.client.storage.from = (bucket) => ({
          info: async () => ({ data: { size: pngBuf.length + 50, contentType: 'image/png' }, error: null }),
          remove: async (keys) => {
            protStorage.removeCalls.push({ bucket, keys: [...keys] });
            return { error: null };
          }
        });

        await assert.rejects(
          () => confirmSignedImageUpload(
            { confirmToken: issuedProtected.confirmToken, key: issuedProtected.key },
            {
              supabaseClient: protStorage.client,
              supabaseUrl: MOCK_ORIGIN,
              serviceRoleKey: MOCK_SERVICE_KEY,
              findAllProjectsFn: async () => new Map([
                ['p-pub-ref', makeValidProject({ id: 'p-pub-ref', image: `${PUBLIC_PREFIX}/${issuedProtected.key}` })]
              ])
            }
          ),
          (err) => err.status === 400 && err.code === 'SIZE_MISMATCH'
        );
        assert.equal(protStorage.removeCalls.length, 0);

        const issuedUnref = await issueSignedImageUpload({
          mimeType: 'image/png',
          sizeBytes: pngBuf.length
        }, {
          supabaseClient: {
            storage: { from: () => ({ createSignedUploadUrl: async () => ({ data: { token: 't2' }, error: null }) }) }
          },
          supabaseUrl: MOCK_ORIGIN
        });

        const unrefStorage = makeMockStorage();
        unrefStorage.client.storage.from = (bucket) => ({
          info: async () => ({ data: { size: pngBuf.length + 50, contentType: 'image/png' }, error: null }),
          remove: async (keys) => {
            unrefStorage.removeCalls.push({ bucket, keys: [...keys] });
            return { error: null };
          }
        });

        await assert.rejects(
          () => confirmSignedImageUpload(
            { confirmToken: issuedUnref.confirmToken, key: issuedUnref.key },
            {
              supabaseClient: unrefStorage.client,
              supabaseUrl: MOCK_ORIGIN,
              serviceRoleKey: MOCK_SERVICE_KEY,
              findAllProjectsFn: async () => new Map()
            }
          ),
          (err) => err.status === 400 && err.code === 'SIZE_MISMATCH'
        );
        assert.deepEqual(unrefStorage.removeCalls, [{ bucket: STORAGE_BUCKET, keys: [issuedUnref.key] }]);
      }
    );
  });

  it('REF-22: preserves signed TUS confirm flow and multi-object save verification', async () => {
    _resetConsumedConfirmTokensForTesting();
    const pngBuf = makePngBuffer();

    await withMockSupabase(
      {
        onFrom: () => ({
          select: async () => ({ data: [], count: 0, error: null }),
          insert: (row) => ({ select: async () => ({ data: [{ id: row.id, slug: row.slug }], error: null }) })
        })
      },
      async () => {
        const issued1 = await issueSignedImageUpload({ mimeType: 'image/png', sizeBytes: pngBuf.length }, {
          supabaseClient: {
            storage: { from: () => ({ createSignedUploadUrl: async () => ({ data: { token: 'sig1' }, error: null }) }) }
          },
          supabaseUrl: MOCK_ORIGIN
        });
        const issued2 = await issueSignedImageUpload({ mimeType: 'image/png', sizeBytes: pngBuf.length }, {
          supabaseClient: {
            storage: { from: () => ({ createSignedUploadUrl: async () => ({ data: { token: 'sig2' }, error: null }) }) }
          },
          supabaseUrl: MOCK_ORIGIN
        });
        const storageMock = {
          storage: {
            from: () => ({
              info: async () => ({ data: { size: pngBuf.length, contentType: 'image/png' }, error: null }),
              remove: async () => { throw new Error('Must not remove valid objects'); }
            })
          }
        };
        const fetchFn = async () => ({
          status: 206,
          headers: { get: (h) => (String(h).toLowerCase() === 'content-range' ? `bytes 0-15/${pngBuf.length}` : null) },
          arrayBuffer: async () => pngBuf
        });
        const c1 = await confirmSignedImageUpload(
          { confirmToken: issued1.confirmToken, key: issued1.key },
          { supabaseClient: storageMock, supabaseUrl: MOCK_ORIGIN, serviceRoleKey: MOCK_SERVICE_KEY, fetchFn, findAllProjectsFn: async () => new Map() }
        );
        const c2 = await confirmSignedImageUpload(
          { confirmToken: issued2.confirmToken, key: issued2.key },
          { supabaseClient: storageMock, supabaseUrl: MOCK_ORIGIN, serviceRoleKey: MOCK_SERVICE_KEY, fetchFn, findAllProjectsFn: async () => new Map() }
        );
        const saved = await saveProject(
          makeValidProject({
            id: 'multi-obj-save',
            slug: 'multi-obj-save',
            image: c1.url,
            imageSmall: c2.url,
            imageWidth: 1600,
            imageHeight: 900,
            imageSmallWidth: 800
          }),
          {
            mode: 'create',
            mediaVerificationTokens: {
              [c1.url]: c1.verificationToken,
              [c2.url]: c2.verificationToken
            },
            adminSub: 'admin'
          }
        );
        assert.equal(saved.ok, true);
        assert.equal(saved.project.image, c1.url);
        assert.equal(saved.project.imageSmall, c2.url);
      }
    );
  });
});

describe('DB-007 legacy cache metadata & SDK wire verification (CACHE-01 .. CACHE-07)', () => {
  it('CACHE-01, CACHE-02, CACHE-03, CACHE-06: real installed @supabase/storage-js emits max-age=31536000 for legacy image & video uploads with unique UUID keys', async () => {
    const captured = [];
    const server = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        captured.push({
          method: req.method,
          url: req.url,
          cacheControl: req.headers['cache-control'],
          contentType: req.headers['content-type'],
          upsert: req.headers['x-upsert'],
          bodyLength: Buffer.concat(chunks).length
        });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ Id: 'mock-id', Key: `${STORAGE_BUCKET}/mock.bin` }));
      });
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const loopbackOrigin = `http://127.0.0.1:${port}`;

    try {
      await withEnv(
        {
          SUPABASE_URL: loopbackOrigin,
          SUPABASE_SERVICE_ROLE_KEY: MOCK_SERVICE_KEY,
          JWT_SECRET: MOCK_JWT_SECRET
        },
        async () => {
          const imgRes = await handleFileUpload(
            makeMultipartRequest('----mondo-img', 'file', 'cover.png', 'image/png', makePngBuffer()),
            { adminSub: 'admin' }
          );
          assert.equal(imgRes.ok, true);
          assert.match(imgRes.key, /^[a-f0-9-]{36}\.png$/);
          assert.equal(imgRes.url, `/media/${imgRes.key}`);
          assert.ok(typeof imgRes.verificationToken === 'string' && imgRes.verificationToken.includes('.'));

          const vidRes = await handleFileUpload(
            makeMultipartRequest('----mondo-vid', 'file', 'clip.mp4', 'video/mp4', makeMp4Buffer()),
            { adminSub: 'admin' }
          );
          assert.equal(vidRes.ok, true);
          assert.match(vidRes.key, /^[a-f0-9-]{36}\.mp4$/);
          assert.equal(vidRes.url, `/media/${vidRes.key}`);
          assert.equal(vidRes.verificationToken, undefined);

          assert.notEqual(imgRes.key, vidRes.key);
          assert.equal(captured.length, 2);
          for (const reqInfo of captured) {
            assert.equal(reqInfo.method, 'POST');
            assert.equal(reqInfo.cacheControl, 'max-age=31536000');
            assert.equal(reqInfo.cacheControl.includes('public,'), false);
            assert.equal(reqInfo.cacheControl.includes('immutable'), false);
            // Updated per P07-FIX-B §13: legacy upload enforces upsert: false (no overwrite).
            assert.equal(reqInfo.upsert, 'false');
          }
          assert.equal(captured[0].contentType, 'image/png');
          assert.equal(captured[1].contentType, 'video/mp4');
        }
      );
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('CACHE-04: signed TUS upload authorization continues emitting cacheControl=31536000', async () => {
    await withEnv(
      {
        SUPABASE_URL: MOCK_ORIGIN,
        SUPABASE_SERVICE_ROLE_KEY: MOCK_SERVICE_KEY,
        JWT_SECRET: MOCK_JWT_SECRET
      },
      async () => {
        const res = await issueSignedImageUpload(
          { mimeType: 'image/webp', sizeBytes: 4096 },
          {
            supabaseClient: {
              storage: { from: () => ({ createSignedUploadUrl: async () => ({ data: { token: 'tus-tok' }, error: null }) }) }
            },
            supabaseUrl: MOCK_ORIGIN
          }
        );
        assert.equal(res.cacheControl, '31536000');
        assert.equal(res.chunkSize, 6 * 1024 * 1024);
      }
    );
  });

  it('CACHE-05: legacy upload MIME and magic-byte validation remain intact', async () => {
    await assert.rejects(
      () => handleFileUpload(makeMultipartRequest('----b1', 'file', 'bad.txt', 'text/plain', Buffer.from('hello'))),
      (err) => err.status === 400
    );
    await assert.rejects(
      () => handleFileUpload(makeMultipartRequest('----b2', 'file', 'fake.png', 'image/png', Buffer.from('not-a-real-png-1234'))),
      (err) => err.status === 400
    );
  });

  it('CACHE-07: api/v1/media.js redirect policy remains public, max-age=60, s-maxage=300 and no-store on errors', async () => {
    const makeRes = () => ({
      statusCode: 200,
      headers: {},
      body: undefined,
      setHeader(k, v) { this.headers[String(k).toLowerCase()] = v; },
      status(c) { this.statusCode = c; return this; },
      json(p) { this.body = p; return this; },
      send(p) { this.body = p; return this; },
      end() { return this; }
    });

    await withEnv(
      { SUPABASE_URL: MOCK_ORIGIN, SUPABASE_SERVICE_ROLE_KEY: MOCK_SERVICE_KEY },
      async () => {
        const okRes = makeRes();
        await mediaHandler({ method: 'GET', query: { key: TARGET_UUID_KEY } }, okRes);
        assert.equal(okRes.statusCode, 302);
        assert.equal(okRes.headers['cache-control'], MEDIA_REDIRECT_CACHE_CONTROL);
        assert.equal(okRes.headers['cache-control'], 'public, max-age=60, s-maxage=300');
        assert.equal(okRes.headers.location, `${PUBLIC_PREFIX}/${TARGET_UUID_KEY}`);

        const badRes = makeRes();
        await mediaHandler({ method: 'GET', query: { key: '../evil.png' } }, badRes);
        assert.equal(badRes.statusCode, 404);
        assert.equal(badRes.headers['cache-control'], MEDIA_ERROR_CACHE_CONTROL);
        assert.equal(badRes.headers['cache-control'], 'no-store');
      }
    );
  });
});

describe('P06-FIX-A URL compatibility follow-up (external HTTPS vs local paths)', () => {
  it('preserves query parameters, fragments, and legitimate encoded path chars on external HTTPS URLs while keeping local restrictions', () => {
    const externalLegit = [
      'https://pub-1234567890abcdef.r2.dev/trailers/launch%20cut%20(final).mp4',
      'https://cdn.example.com/media/poster.webp?v=2&width=1600',
      'https://cdn.example.com/media/trailer.mp4?token=abc123#t=5',
      'https://cdn.example.com/media/clip%20v1.webm?sig=a%2Bb#preview'
    ];
    for (const url of externalLegit) {
      assert.equal(isSafeMediaUrl(url), true, `isSafeMediaUrl should allow ${url}`);
      assert.equal(mediaUrl.safeParse(url).success, true, `mediaUrl should allow ${url}`);
      assert.equal(isSafePreviewImageUrl(url), true, `isSafePreviewImageUrl should allow ${url}`);
      assert.equal(isSafeTrailerVideoUrl(url), true, `isSafeTrailerVideoUrl should allow ${url}`);
      const attrs = buildProjectImageAttrs({
        image: url,
        imageSmall: 'https://cdn.example.com/media/poster-800.webp?v=2',
        imageWidth: 1600,
        imageHeight: 900,
        imageSmallWidth: 800
      });
      assert.equal(attrs.isDynamicResponsive, true, `buildProjectImageAttrs should allow ${url}`);
    }

    // Confirmed behavioral nuance vs pre-P06-FIX-A HEAD:
    // HEAD allowed backslashes anywhere in HTTPS URLs; P06-FIX-A intentionally rejects backslashes.
    assert.equal(isSafeMediaUrl('https://cdn.example.com/a\\b.webp'), false);
    assert.equal(isSafeTrailerVideoUrl('https://cdn.example.com/a\\b.mp4'), false);
    // Local paths keep query/fragment/encoded restrictions.
    assert.equal(isSafeMediaUrl('/assets/a.webp?v=1'), false);
    assert.equal(isSafeMediaUrl('/assets/a.webp#x'), false);
    // Hover-intent timing remains strictly 200 ms.
    assert.equal(HOVER_INTENT_DELAY_MS, 200);
  });
});
