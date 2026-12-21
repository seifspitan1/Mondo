import { test } from 'node:test';
import assert from 'node:assert/strict';

import uploadUrlHandler from '../api/v1/upload-url.js';
import uploadConfirmHandler from '../api/v1/upload-confirm.js';
import { signAdminToken, COOKIE_NAME } from '../src/services/auth.service.js';
import { _resetSupabaseClientForTesting, getSupabase } from '../src/config/supabase.js';
import {
  issueSignedImageUpload,
  confirmSignedImageUpload,
  deriveResumableEndpoint,
  verifyMediaVerificationToken,
  _resetConsumedConfirmTokensForTesting,
  CONFIRM_TOKEN_TTL_SECONDS
} from '../src/services/media.service.js';
import { saveProject } from '../src/services/project.service.js';
import { TEST_PROJECTS as defaultProjects } from './fixtures/projects.fixture.js';
import { MAX_IMAGE_UPLOAD_BYTES, IMAGE_OBJECT_KEY_REGEX } from '../src/schemas/media.schema.js';
import { uploadImageViaTus, createTusError } from '../public/js/features/admin/projects/image-tus-upload.js';
import {
  validateSelectedMediaFile,
  uploadProjectMedia,
  abortActiveUpload,
  getVerifiedImageToken,
  clearVerifiedImageToken,
  _clearPendingImageUploadSessionsForTesting
} from '../public/js/features/admin/projects/project-upload.js';
import {
  generateProjectEditorHtml,
  bindProjectEditorEvents
} from '../public/js/features/admin/projects/project-editor.js';
import { createAdminStore } from '../public/js/features/admin/state.js';
import { requestImageUploadUrl, confirmImageUpload } from '../public/js/shared/api.js';

const MOCK_SUPABASE_URL = 'https://mockprojref.supabase.co';
const MOCK_SERVICE_KEY = 'mock-service-role-secret-key-do-not-leak-12345';
const MOCK_JWT_SECRET = 'mock-jwt-secret-key-for-p04-fix-a1-tests-98765';

const SIGNATURES = {
  'image/jpeg': new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0, 0, 0, 0]),
  'image/png': new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]),
  'image/webp': new Uint8Array([82, 73, 70, 70, 0x24, 0, 0, 0, 87, 69, 66, 80, 86, 80, 56, 32])
};

function withMockEnv(fn) {
  const prevUrl = process.env.SUPABASE_URL;
  const prevKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const prevJwt = process.env.JWT_SECRET;
  const prevBucket = process.env.SUPABASE_STORAGE_BUCKET;

  process.env.SUPABASE_URL = MOCK_SUPABASE_URL;
  process.env.SUPABASE_SERVICE_ROLE_KEY = MOCK_SERVICE_KEY;
  process.env.JWT_SECRET = MOCK_JWT_SECRET;
  delete process.env.SUPABASE_STORAGE_BUCKET;
  _resetSupabaseClientForTesting();
  _resetConsumedConfirmTokensForTesting();

  return Promise.resolve()
    .then(fn)
    .finally(() => {
      if (prevUrl === undefined) delete process.env.SUPABASE_URL;
      else process.env.SUPABASE_URL = prevUrl;
      if (prevKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
      else process.env.SUPABASE_SERVICE_ROLE_KEY = prevKey;
      if (prevJwt === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = prevJwt;
      if (prevBucket === undefined) delete process.env.SUPABASE_STORAGE_BUCKET;
      else process.env.SUPABASE_STORAGE_BUCKET = prevBucket;
      _resetSupabaseClientForTesting();
      _resetConsumedConfirmTokensForTesting();
      clearVerifiedImageToken();
      _clearPendingImageUploadSessionsForTesting();
    });
}

function createMockSupabaseStorage({ infoResponse, removeTracker, signedUrlTracker } = {}) {
  return {
    storage: {
      from(bucket) {
        return {
          async createSignedUploadUrl(path, options) {
            if (signedUrlTracker) signedUrlTracker.push({ bucket, path, options });
            return {
              data: {
                signedUrl: `${MOCK_SUPABASE_URL}/storage/v1/object/upload/sign/${bucket}/${path}?token=mock-supa-tok`,
                path,
                token: 'mock-supabase-signed-upload-token'
              },
              error: null
            };
          },
          async info(path) {
            if (typeof infoResponse === 'function') return infoResponse(bucket, path);
            return infoResponse || { data: null, error: { statusCode: '404', message: 'Object not found' } };
          },
          async remove(paths) {
            if (removeTracker) removeTracker.push({ bucket, paths });
            return { data: paths, error: null };
          }
        };
      }
    }
  };
}

function createRangeFetch(bytes, { status = 206, contentRange } = {}) {
  return async (url, init) => {
    assert.equal(init.headers.Range, 'bytes=0-31');
    assert.equal(init.headers.Authorization, `Bearer ${MOCK_SERVICE_KEY}`);
    const bodyBytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    return {
      status,
      headers: {
        get(name) {
          if (name.toLowerCase() === 'content-range') {
            return contentRange ?? (status === 206 ? `bytes 0-${Math.min(31, bodyBytes.length - 1)}/${bodyBytes.length}` : null);
          }
          return null;
        }
      },
      async arrayBuffer() {
        return bodyBytes.buffer.slice(bodyBytes.byteOffset, bodyBytes.byteOffset + bodyBytes.byteLength);
      }
    };
  };
}

function createMockReqRes({ method = 'POST', headers = {}, body, token } = {}) {
  const h = { host: 'localhost:3000', origin: 'http://localhost:3000', ...headers };
  if (token) h.cookie = `${COOKIE_NAME}=${token}`;
  const req = { method, headers: h, body, url: '/api/v1/test' };
  const resHeaders = {};
  let statusCode = 200;
  let jsonBody = null;
  const res = {
    setHeader(name, val) {
      resHeaders[name.toLowerCase()] = val;
    },
    getHeader(name) {
      return resHeaders[name.toLowerCase()];
    },
    status(code) {
      statusCode = code;
      return this;
    },
    json(data) {
      jsonBody = data;
      return this;
    },
    getStatusCode: () => statusCode,
    getData: () => jsonBody,
    getHeaders: () => resHeaders
  };
  return { req, res };
}

function createNode(tag = 'div') {
  const listeners = new Map();
  const attrs = new Map();
  const node = {
    tagName: tag.toUpperCase(),
    _queryMap: new Map(),
    addEventListener(evt, fn) {
      if (!listeners.has(evt)) listeners.set(evt, []);
      listeners.get(evt).push(fn);
    },
    async trigger(evt, eventObj = { preventDefault() {} }) {
      const fns = listeners.get(evt) || [];
      for (const fn of fns) {
        await fn(eventObj);
      }
    },
    querySelector(sel) {
      return node._queryMap.get(sel) || null;
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
    },
    getAttribute(k) {
      return attrs.get(k) ?? null;
    },
    removeAttribute(k) {
      attrs.delete(k);
    },
    focus() {}
  };
  return node;
}

test('P04-FIX-A1: deriveResumableEndpoint targets dedicated Supabase signed resumable endpoint without duplicate slashes', () => {
  const std = deriveResumableEndpoint('https://abcdef12345.supabase.co');
  assert.equal(std, 'https://abcdef12345.storage.supabase.co/storage/v1/upload/resumable/sign');
  assert.notEqual(std, 'https://abcdef12345.storage.supabase.co/storage/v1/upload/resumable');

  const trailingSlash = deriveResumableEndpoint('https://abcdef12345.supabase.co///');
  assert.equal(trailingSlash, 'https://abcdef12345.storage.supabase.co/storage/v1/upload/resumable/sign');
  assert.doesNotMatch(trailingSlash, /\/sign\/sign|(?<!:)\/\//);

  const proxy = deriveResumableEndpoint('https://storage-proxy.example.com/sub/');
  assert.equal(proxy, 'https://storage-proxy.example.com/storage/v1/upload/resumable/sign');
});

test('P04-FIX-A1: JPEG, PNG, WebP authorize with upsert:false, UUID key, and confirm with verificationToken', async () => {
  await withMockEnv(async () => {
    const cases = [
      { mimeType: 'image/jpeg', ext: 'jpg', sizeBytes: 120 * 1024 },
      { mimeType: 'image/png', ext: 'png', sizeBytes: 6 * 1024 * 1024 },
      { mimeType: 'image/webp', ext: 'webp', sizeBytes: 7 * 1024 * 1024 },
      { mimeType: 'image/webp', ext: 'webp', sizeBytes: MAX_IMAGE_UPLOAD_BYTES }
    ];

    for (const c of cases) {
      const signedUrlTracker = [];
      const removeTracker = [];
      const mockClient = createMockSupabaseStorage({
        signedUrlTracker,
        removeTracker,
        infoResponse: () => ({
          data: { size: c.sizeBytes, contentType: c.mimeType },
          error: null
        })
      });

      const auth = await issueSignedImageUpload(
        { kind: 'image', mimeType: c.mimeType, sizeBytes: c.sizeBytes },
        { adminSub: 'admin', supabaseClient: mockClient, nowSec: 1700000000 }
      );

      assert.equal(auth.ok, true);
      assert.match(auth.key, IMAGE_OBJECT_KEY_REGEX);
      assert.ok(auth.key.endsWith(`.${c.ext}`));
      assert.equal(auth.bucket, 'mondo-media');
      assert.equal(auth.chunkSize, 6 * 1024 * 1024);
      assert.equal(auth.resumableEndpoint, 'https://mockprojref.storage.supabase.co/storage/v1/upload/resumable/sign');
      assert.deepEqual(signedUrlTracker[0].options, { upsert: false });

      // Ensure no secrets leak
      const serialized = JSON.stringify(auth);
      assert.equal(serialized.includes(MOCK_SERVICE_KEY), false);
      assert.equal(serialized.includes(MOCK_JWT_SECRET), false);

      const confirmed = await confirmSignedImageUpload(
        { key: auth.key, confirmToken: auth.confirmToken },
        {
          adminSub: 'admin',
          supabaseClient: mockClient,
          fetchFn: createRangeFetch(SIGNATURES[c.mimeType]),
          findAllProjectsFn: async () => new Map(),
          nowMs: 1700000010 * 1000
        }
      );

      assert.equal(confirmed.ok, true);
      assert.equal(confirmed.url, `/media/${auth.key}`);
      assert.equal(confirmed.key, auth.key);
      assert.equal(confirmed.sizeBytes, c.sizeBytes);
      assert.equal(confirmed.mimeType, c.mimeType);
      assert.ok(verifyMediaVerificationToken(confirmed.verificationToken, { key: auth.key, adminSub: 'admin', nowSec: 1700000020 }));
      assert.equal(removeTracker.length, 0);
    }
  });
});

test('P04-FIX-A1: rejects >12 MiB, empty size, invalid MIME, video MIME, and client-supplied key on upload-url', async () => {
  await withMockEnv(async () => {
    const mockClient = createMockSupabaseStorage();
    const invalidInputs = [
      { kind: 'image', mimeType: 'image/webp', sizeBytes: MAX_IMAGE_UPLOAD_BYTES + 1 },
      { kind: 'image', mimeType: 'image/png', sizeBytes: 0 },
      { kind: 'image', mimeType: 'image/jpeg', sizeBytes: -50 },
      { kind: 'image', mimeType: 'image/png', sizeBytes: 1024.5 },
      { kind: 'image', mimeType: 'image/gif', sizeBytes: 1024 },
      { kind: 'image', mimeType: 'image/svg+xml', sizeBytes: 1024 },
      { kind: 'image', mimeType: 'video/mp4', sizeBytes: 1024 },
      { kind: 'video', mimeType: 'video/mp4', sizeBytes: 1024 },
      { kind: 'image', mimeType: 'image/webp', sizeBytes: 1024, key: 'custom-client-key.webp' }
    ];

    for (const input of invalidInputs) {
      await assert.rejects(
        () => issueSignedImageUpload(input, { supabaseClient: mockClient }),
        (err) => err.status === 400
      );
    }
  });
});

test('P04-FIX-A1: confirmation rejects spoofed MIME, size mismatch, invalid signature, and safely skips deleting referenced objects', async () => {
  await withMockEnv(async () => {
    const nowSec = 1700000000;

    // 1. Spoofed MIME -> deleted because unreferenced
    {
      const removeTracker = [];
      const mockClient = createMockSupabaseStorage({
        removeTracker,
        infoResponse: () => ({ data: { size: 4096, contentType: 'text/html' }, error: null })
      });
      const auth = await issueSignedImageUpload({ mimeType: 'image/png', sizeBytes: 4096 }, { supabaseClient: mockClient, nowSec });
      await assert.rejects(
        () => confirmSignedImageUpload(
          { key: auth.key, confirmToken: auth.confirmToken },
          { supabaseClient: mockClient, fetchFn: createRangeFetch(SIGNATURES['image/png']), findAllProjectsFn: async () => new Map(), nowMs: (nowSec + 5) * 1000 }
        ),
        (err) => err.status === 400 && err.code === 'MIME_MISMATCH'
      );
      assert.equal(removeTracker.length, 1);
      assert.deepEqual(removeTracker[0].paths, [auth.key]);
    }

    // 2. Size mismatch -> deleted because unreferenced
    {
      const removeTracker = [];
      const mockClient = createMockSupabaseStorage({
        removeTracker,
        infoResponse: () => ({ data: { size: 9999, contentType: 'image/png' }, error: null })
      });
      const auth = await issueSignedImageUpload({ mimeType: 'image/png', sizeBytes: 4096 }, { supabaseClient: mockClient, nowSec });
      await assert.rejects(
        () => confirmSignedImageUpload(
          { key: auth.key, confirmToken: auth.confirmToken },
          { supabaseClient: mockClient, fetchFn: createRangeFetch(SIGNATURES['image/png']), findAllProjectsFn: async () => new Map(), nowMs: (nowSec + 5) * 1000 }
        ),
        (err) => err.status === 400 && err.code === 'SIZE_MISMATCH'
      );
      assert.equal(removeTracker.length, 1);
    }

    // 3. Invalid magic-byte signature -> deleted because unreferenced
    {
      const removeTracker = [];
      const mockClient = createMockSupabaseStorage({
        removeTracker,
        infoResponse: () => ({ data: { size: 4096, contentType: 'image/png' }, error: null })
      });
      const auth = await issueSignedImageUpload({ mimeType: 'image/png', sizeBytes: 4096 }, { supabaseClient: mockClient, nowSec });
      const htmlBytes = new TextEncoder().encode('<html><script>alert(1)</script></html>');
      await assert.rejects(
        () => confirmSignedImageUpload(
          { key: auth.key, confirmToken: auth.confirmToken },
          { supabaseClient: mockClient, fetchFn: createRangeFetch(htmlBytes), findAllProjectsFn: async () => new Map(), nowMs: (nowSec + 5) * 1000 }
        ),
        (err) => err.status === 400 && err.code === 'SIGNATURE_MISMATCH'
      );
      assert.equal(removeTracker.length, 1);
    }

    // 4. Existing/referenced object -> MUST NEVER be deleted on failed confirmation
    {
      const removeTracker = [];
      const mockClient = createMockSupabaseStorage({
        removeTracker,
        infoResponse: () => ({ data: { size: 9999, contentType: 'image/png' }, error: null })
      });
      const auth = await issueSignedImageUpload({ mimeType: 'image/png', sizeBytes: 4096 }, { supabaseClient: mockClient, nowSec });
      await assert.rejects(
        () => confirmSignedImageUpload(
          { key: auth.key, confirmToken: auth.confirmToken },
          {
            supabaseClient: mockClient,
            fetchFn: createRangeFetch(SIGNATURES['image/png']),
            findAllProjectsFn: async () => new Map([['p1', { image: `/media/${auth.key}`, video: '' }]]),
            nowMs: (nowSec + 5) * 1000
          }
        ),
        (err) => err.status === 400 && err.code === 'SIZE_MISMATCH'
      );
      assert.equal(removeTracker.length, 0, 'Referenced object must never be deleted');
    }

    // 5. DB lookup failure -> MUST fail safe and NOT delete
    {
      const removeTracker = [];
      const mockClient = createMockSupabaseStorage({
        removeTracker,
        infoResponse: () => ({ data: { size: 9999, contentType: 'image/png' }, error: null })
      });
      const auth = await issueSignedImageUpload({ mimeType: 'image/png', sizeBytes: 4096 }, { supabaseClient: mockClient, nowSec });
      await assert.rejects(
        () => confirmSignedImageUpload(
          { key: auth.key, confirmToken: auth.confirmToken },
          {
            supabaseClient: mockClient,
            fetchFn: createRangeFetch(SIGNATURES['image/png']),
            findAllProjectsFn: async () => { throw new Error('DB unavailable'); },
            nowMs: (nowSec + 5) * 1000
          }
        ),
        (err) => err.status === 400 && err.code === 'SIZE_MISMATCH'
      );
      assert.equal(removeTracker.length, 0, 'Must not delete when project reference check fails');
    }
  });
});

test('P04-FIX-A1: confirmation rejects invalid, wrong-admin, expired, replayed tokens, and key manipulation', async () => {
  await withMockEnv(async () => {
    const nowSec = 1700000000;
    const mockClient = createMockSupabaseStorage({
      infoResponse: () => ({ data: { size: 2048, contentType: 'image/webp' }, error: null })
    });
    const auth = await issueSignedImageUpload(
      { mimeType: 'image/webp', sizeBytes: 2048 },
      { adminSub: 'admin-a', supabaseClient: mockClient, nowSec }
    );

    // Tampered token
    await assert.rejects(
      () => confirmSignedImageUpload(
        { confirmToken: `${auth.confirmToken}x` },
        { adminSub: 'admin-a', supabaseClient: mockClient, nowMs: (nowSec + 5) * 1000 }
      ),
      (err) => err.status === 403 && err.code === 'INVALID_CONFIRM_TOKEN'
    );

    // Wrong admin sub
    await assert.rejects(
      () => confirmSignedImageUpload(
        { confirmToken: auth.confirmToken },
        { adminSub: 'admin-b', supabaseClient: mockClient, nowMs: (nowSec + 5) * 1000 }
      ),
      (err) => err.status === 403 && err.code === 'INVALID_CONFIRM_TOKEN'
    );

    // Expired confirmation token
    await assert.rejects(
      () => confirmSignedImageUpload(
        { confirmToken: auth.confirmToken },
        { adminSub: 'admin-a', supabaseClient: mockClient, nowMs: (nowSec + CONFIRM_TOKEN_TTL_SECONDS + 10) * 1000 }
      ),
      (err) => err.status === 403 && err.code === 'INVALID_CONFIRM_TOKEN'
    );

    // Key manipulation & traversal
    await assert.rejects(
      () => confirmSignedImageUpload(
        { key: '11111111-1111-1111-1111-111111111111.webp', confirmToken: auth.confirmToken },
        { adminSub: 'admin-a', supabaseClient: mockClient, nowMs: (nowSec + 5) * 1000 }
      ),
      (err) => err.status === 400 && err.code === 'KEY_MISMATCH'
    );
    await assert.rejects(
      () => confirmSignedImageUpload(
        { key: '../../evil.webp', confirmToken: auth.confirmToken },
        { adminSub: 'admin-a', supabaseClient: mockClient, nowMs: (nowSec + 5) * 1000 }
      ),
      (err) => err.status === 400
    );

    // Valid confirmation succeeds once, then replay returns 409
    const first = await confirmSignedImageUpload(
      { key: auth.key, confirmToken: auth.confirmToken },
      { adminSub: 'admin-a', supabaseClient: mockClient, fetchFn: createRangeFetch(SIGNATURES['image/webp']), findAllProjectsFn: async () => new Map(), nowMs: (nowSec + 5) * 1000 }
    );
    assert.equal(first.ok, true);

    await assert.rejects(
      () => confirmSignedImageUpload(
        { key: auth.key, confirmToken: auth.confirmToken },
        { adminSub: 'admin-a', supabaseClient: mockClient, fetchFn: createRangeFetch(SIGNATURES['image/webp']), findAllProjectsFn: async () => new Map(), nowMs: (nowSec + 6) * 1000 }
      ),
      (err) => err.status === 409 && err.code === 'REPLAYED_CONFIRM_TOKEN'
    );

    // Passing media-verified token back into upload-confirm must fail
    await assert.rejects(
      () => confirmSignedImageUpload(
        { confirmToken: first.verificationToken },
        { adminSub: 'admin-a', supabaseClient: mockClient, nowMs: (nowSec + 7) * 1000 }
      ),
      (err) => err.status === 403 && err.code === 'INVALID_CONFIRM_TOKEN'
    );
  });
});

test('P04-FIX-A1: bounded Range reader stops at 32 bytes even if server ignores Range and returns 200 stream', async () => {
  await withMockEnv(async () => {
    let cancelled = false;
    let pullCount = 0;
    const mockClient = createMockSupabaseStorage({
      infoResponse: () => ({ data: { size: 1024 * 1024, contentType: 'image/webp' }, error: null })
    });
    const auth = await issueSignedImageUpload({ mimeType: 'image/webp', sizeBytes: 1024 * 1024 }, { supabaseClient: mockClient });

    const oversizedStreamFetch = async () => ({
      status: 200,
      headers: { get: () => null },
      body: {
        getReader() {
          return {
            async read() {
              pullCount++;
              if (pullCount === 1) {
                const big = new Uint8Array(1024);
                big.set(SIGNATURES['image/webp'], 0);
                return { done: false, value: big };
              }
              return { done: false, value: new Uint8Array(1024) };
            },
            async cancel() { cancelled = true; },
            releaseLock() {}
          };
        }
      }
    });

    const confirmed = await confirmSignedImageUpload(
      { key: auth.key, confirmToken: auth.confirmToken },
      { supabaseClient: mockClient, fetchFn: oversizedStreamFetch, findAllProjectsFn: async () => new Map() }
    );
    assert.equal(confirmed.ok, true);
    assert.equal(pullCount, 1);
    assert.equal(cancelled, true);
  });
});

test('P04-FIX-A1: upload-url and upload-confirm handlers enforce POST, CSRF, admin auth, and private no-store', async () => {
  await withMockEnv(async () => {
    const validToken = signAdminToken('admin');

    for (const handler of [uploadUrlHandler, uploadConfirmHandler]) {
      const getCall = createMockReqRes({ method: 'GET', token: validToken });
      await handler(getCall.req, getCall.res);
      assert.equal(getCall.res.getStatusCode(), 405);
      assert.equal(getCall.res.getHeader('allow'), 'POST');

      const noAuth = createMockReqRes({ method: 'POST', body: {} });
      await handler(noAuth.req, noAuth.res);
      assert.equal(noAuth.res.getStatusCode(), 403);
      assert.equal(noAuth.res.getHeader('cache-control'), 'private, no-store');

      const evilOrigin = createMockReqRes({
        method: 'POST',
        token: validToken,
        headers: { origin: 'https://evil.example' },
        body: {}
      });
      await handler(evilOrigin.req, evilOrigin.res);
      assert.equal(evilOrigin.res.getStatusCode(), 403);
    }
  });
});

test('P04-FIX-A1: saveProject blocks unverified new /media/* images, allows verified or existing /media/* images', async () => {
  await withMockEnv(async () => {
    const existingKey = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.webp';
    const newKey = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb.webp';
    const savedRows = [];

    const client = getSupabase();
    client.from = (table) => {
      assert.equal(table, 'mondo_projects');
      return {
        select: async () => ({
          data: [{ id: defaultProjects[0].id, data: { ...defaultProjects[0], image: `/media/${existingKey}` } }],
          error: null
        }),
        update: (patch) => ({
          eq: () => ({
            select: async () => {
              savedRows.push(patch);
              return { data: [{ id: patch.data.id, slug: patch.slug }], error: null };
            }
          })
        })
      };
    };

    // Existing referenced /media/* image saves cleanly without verification token
    const existingRes = await saveProject({ ...defaultProjects[0], image: `/media/${existingKey}`, title: 'Updated Existing' }, { mode: 'update' });
    assert.equal(existingRes.ok, true);
    assert.equal(savedRows.length, 1);

    // Unverified new /media/* image is rejected
    await assert.rejects(
      () => saveProject({ ...defaultProjects[0], image: `/media/${newKey}` }, { mode: 'update', adminSub: 'admin' }),
      (err) => err.status === 400 && /verified/i.test(err.message)
    );

    // Tampered token is rejected
    await assert.rejects(
      () => saveProject({ ...defaultProjects[0], image: `/media/${newKey}` }, { mode: 'update', mediaVerificationToken: 'bad.token', adminSub: 'admin' }),
      (err) => err.status === 400 && /invalid or expired/i.test(err.message)
    );

    // Valid token issued by confirmSignedImageUpload succeeds and is NOT persisted into DB row
    const mockStorage = createMockSupabaseStorage({
      infoResponse: () => ({ data: { size: 4096, contentType: 'image/webp' }, error: null })
    });
    const auth = await issueSignedImageUpload({ mimeType: 'image/webp', sizeBytes: 4096 }, { adminSub: 'admin', supabaseClient: mockStorage });
    const confirmed = await confirmSignedImageUpload(
      { key: auth.key, confirmToken: auth.confirmToken },
      { adminSub: 'admin', supabaseClient: mockStorage, fetchFn: createRangeFetch(SIGNATURES['image/webp']), findAllProjectsFn: async () => new Map() }
    );

    // Wrong key token must be rejected
    await assert.rejects(
      () => saveProject(
        { ...defaultProjects[0], image: `/media/${newKey}` },
        { mode: 'update', mediaVerificationToken: confirmed.verificationToken, adminSub: 'admin' }
      ),
      (err) => err.status === 400
    );

    // Matching key + adminSub succeeds cleanly
    const okRes = await saveProject(
      { ...defaultProjects[0], image: confirmed.url },
      { mode: 'update', mediaVerificationToken: confirmed.verificationToken, adminSub: 'admin' }
    );
    assert.equal(okRes.ok, true);
    assert.equal(savedRows[1].data.mediaVerificationToken, undefined);
    assert.equal(savedRows[1].data.image, confirmed.url);
  });
});

test('P04-FIX-A1: uploadImageViaTus configures x-signature, x-upsert:false, 6 MiB chunks, supports resume & cancel, and redacts tokens on error', async () => {
  const auth = {
    key: 'cccccccc-cccc-cccc-cccc-cccccccccccc.webp',
    bucket: 'mondo-media',
    mimeType: 'image/webp',
    chunkSize: 6 * 1024 * 1024,
    cacheControl: '31536000',
    token: 'eyJhbGciOiJIUzI1NiJ9.secretpayload.signature',
    resumableEndpoint: 'https://mockprojref.storage.supabase.co/storage/v1/upload/resumable/sign'
  };

  // 1. Happy path + resumePrevious
  let capturedOpts = null;
  let resumedFrom = null;
  const progressEvents = [];
  class FakeTusSuccess {
    constructor(file, opts) {
      capturedOpts = opts;
      this.url = `${opts.endpoint}/session-1`;
    }
    async findPreviousUploads() {
      return [{ uploadUrl: 'https://mockprojref.storage.supabase.co/storage/v1/upload/resumable/sign/prev' }];
    }
    resumeFromPreviousUpload(prev) {
      resumedFrom = prev;
    }
    start() {
      capturedOpts.onProgress(6 * 1024 * 1024, 7 * 1024 * 1024);
      capturedOpts.onProgress(7 * 1024 * 1024, 7 * 1024 * 1024);
      capturedOpts.onSuccess();
    }
    abort() {}
  }

  const out = await uploadImageViaTus(
    { name: 'cover.webp', size: 7 * 1024 * 1024, type: 'image/webp' },
    auth,
    {
      TusUpload: FakeTusSuccess,
      resumePrevious: true,
      onProgress: (p) => progressEvents.push(p)
    }
  );
  assert.equal(out.key, auth.key);
  assert.equal(capturedOpts.headers['x-signature'], auth.token);
  assert.equal(capturedOpts.headers['x-upsert'], 'false');
  assert.equal(capturedOpts.chunkSize, 6 * 1024 * 1024);
  assert.equal(capturedOpts.metadata.bucketName, 'mondo-media');
  assert.equal(capturedOpts.metadata.objectName, auth.key);
  assert.equal(capturedOpts.metadata.cacheControl, '31536000');
  assert.ok(resumedFrom, 'Expected resumeFromPreviousUpload to be invoked');
  assert.equal(progressEvents[0].percent, 86);
  assert.equal(progressEvents[1].percent, 100);

  // 2. Network interruption error redacts token
  class FakeTusError {
    constructor(_file, opts) { this.opts = opts; }
    start() {
      this.opts.onError(new Error(`Network error with header x-signature ${auth.token}`));
    }
    abort() {}
  }
  await assert.rejects(
    () => uploadImageViaTus({ name: 'cover.webp', size: 1024, type: 'image/webp' }, auth, { TusUpload: FakeTusError }),
    (err) => !err.message.includes(auth.token) && /retry|upload/i.test(err.message)
  );

  // 3. Cancellation invokes abort(true)
  let abortTerminateArg = null;
  class FakeTusHang {
    start() {}
    abort(shouldTerminate) { abortTerminateArg = shouldTerminate; }
  }
  const ac = new AbortController();
  const pendingPromise = uploadImageViaTus({ name: 'cover.webp', size: 1024, type: 'image/webp' }, auth, { TusUpload: FakeTusHang, signal: ac.signal });
  ac.abort();
  await assert.rejects(() => pendingPromise, /cancelled/i);
  assert.equal(abortTerminateArg, true);

  // 4. Wrapped HTTP 400 / JSON 403 does NOT retry and surfaces safe auth message
  assert.equal(
    capturedOpts.onShouldRetry({
      originalRequest: {},
      originalResponse: {
        getStatus: () => 400,
        getBody: () => JSON.stringify({ statusCode: '403', code: 'AccessDenied', error: 'Unauthorized', message: 'Invalid Compact JWS' })
      }
    }),
    false
  );
  // Network error (status 0 with originalRequest) still retries
  assert.equal(
    capturedOpts.onShouldRetry({ originalRequest: {}, originalResponse: { getStatus: () => 0, getBody: () => '' } }),
    true
  );
  // Standard 503 still retries
  assert.equal(
    capturedOpts.onShouldRetry({ originalRequest: {}, originalResponse: { getStatus: () => 503, getBody: () => '' } }),
    true
  );
});

test('P04-FIX-B-R1: createTusError maps wrapped JSON 400/403, standard 401/403, and sanitizes malformed/empty/HTML/token errors', () => {
  const makeRespErr = (status, body, msg = 'tus: unexpected response') => ({
    message: msg,
    originalResponse: { getStatus: () => status, getBody: () => body }
  });

  // Wrapped HTTP 400 with JSON statusCode 403 ("Invalid Compact JWS")
  const wrapped403 = createTusError(
    makeRespErr(400, '{"statusCode":"403","code":"AccessDenied","error":"Unauthorized","message":"Invalid Compact JWS"}')
  );
  assert.equal(wrapped403.status, 403);
  assert.equal(wrapped403.message, 'Upload permission expired or was denied. Please try uploading again.');
  assert.doesNotMatch(wrapped403.message, /JWS|AccessDenied|Unauthorized/i);

  // Standard 401 and 403
  assert.equal(createTusError(makeRespErr(401, '')).status, 401);
  assert.equal(createTusError(makeRespErr(403, '')).status, 403);

  // Malformed JSON body -> safe generic message
  const malformed = createTusError(makeRespErr(400, '{not valid json'));
  assert.equal(malformed.status, 400);
  assert.equal(malformed.message, 'Could not upload image to storage. Please retry.');

  // Empty body -> safe generic message
  const empty = createTusError(makeRespErr(400, ''));
  assert.equal(empty.status, 400);
  assert.equal(empty.message, 'Could not upload image to storage. Please retry.');

  // HTML gateway response -> never leaks markup
  const html = createTusError(makeRespErr(502, '<html><body>502 Bad Gateway</body></html>'));
  assert.equal(html.status, 502);
  assert.doesNotMatch(html.message, /<html|Bad Gateway/i);

  // Wrapped sensitive URL + token leakage blocked
  const tokenErr = createTusError(
    new Error('Failed at https://secret-ref.storage.supabase.co eyJhbGciOiJIUzI1NiJ9.abcdef123456.sig network error')
  );
  assert.doesNotMatch(tokenErr.message, /secret-ref|eyJ|https:/i);

  // Clean network failure message preserved
  const netErr = createTusError(new Error('Failed to fetch due to network interruption'));
  assert.match(netErr.message, /Network interruption/i);
});

test('P04-FIX-A1: project-upload 3-stage flow handles resume, failed confirm, cancel, preview, and saveProject token forwarding', async () => {
  await withMockEnv(async () => {
    const originalProject = { ...defaultProjects[0] };
    const store = createAdminStore({
      projects: [originalProject],
      editor: { ...originalProject }
    });

    // Empty MIME with unsupported extension rejected
    assert.match(validateSelectedMediaFile({ name: 'bad.bin', type: '', size: 100 }, 'image') || '', /Unsupported image format/);
    // Empty MIME with .png extension accepted by client resolver
    assert.equal(validateSelectedMediaFile({ name: 'ok.png', type: '', size: 100 }, 'image'), null);

    let authCalls = 0;
    let directCalls = 0;
    const resumeFlags = [];
    const file = { name: 'hero.webp', type: 'image/webp', size: 7 * 1024 * 1024, lastModified: 12345 };
    const issuedKey = 'dddddddd-dddd-dddd-dddd-dddddddddddd.webp';

    // Attempt 1: interrupted network keeps pending session for manual resume
    // Also includes uploadMedia hook (matching admin-app.js) to prove images never fall back to legacy proxy
    await uploadProjectMedia(file, 'image', store, () => {}, {
      uploadMedia: async () => {
        throw new Error('Legacy uploadMedia must NOT be called for direct admin image uploads');
      },
      requestImageUploadUrl: async () => {
        authCalls++;
        return {
          ok: true,
          key: issuedKey,
          bucket: 'mondo-media',
          mimeType: 'image/webp',
          token: 'tok-1',
          resumableEndpoint: 'https://mock.storage.supabase.co/storage/v1/upload/resumable/sign',
          chunkSize: 6 * 1024 * 1024,
          confirmToken: 'confirm-1',
          expiresIn: 1800
        };
      },
      uploadImageDirect: async (_f, _auth, { resumePrevious }) => {
        directCalls++;
        resumeFlags.push(resumePrevious);
        if (directCalls === 1) throw new Error('Network interruption while uploading image. Retry to resume.');
        return { key: issuedKey };
      },
      confirmImageUpload: async () => ({
        ok: true,
        url: `/media/${issuedKey}`,
        key: issuedKey,
        verificationToken: 'verify-tok-1'
      })
    });
    assert.equal(store.getState().editor.image, originalProject.image, 'Previous image preserved on network failure');
    assert.equal(authCalls, 1);

    // Attempt 2: resumes with same session and confirms
    await uploadProjectMedia(file, 'image', store, () => {}, {
      requestImageUploadUrl: async () => { authCalls++; throw new Error('Should reuse pending auth'); },
      uploadImageDirect: async (_f, _auth, { resumePrevious }) => {
        directCalls++;
        resumeFlags.push(resumePrevious);
        return { key: issuedKey };
      },
      confirmImageUpload: async () => ({
        ok: true,
        url: `/media/${issuedKey}`,
        key: issuedKey,
        verificationToken: 'verify-tok-1'
      })
    });
    assert.deepEqual(resumeFlags, [false, true]);
    assert.equal(authCalls, 1);
    assert.equal(store.getState().editor.image, `/media/${issuedKey}`);
    assert.equal(getVerifiedImageToken(`/media/${issuedKey}`), 'verify-tok-1');

    // Preview HTML renders uploaded URL
    const html = generateProjectEditorHtml(store.getState().editor, store.getState());
    assert.match(html, new RegExp(`/media/${issuedKey}`));

    // Save forwards mediaVerificationToken and clears it after success
    let savedArgs = null;
    const dom = createNode('div');
    const form = createNode('form');
    dom._queryMap.set('#project-form', form);
    bindProjectEditorEvents(dom, store, () => {}, {
      saveProject: async (payload, opts) => {
        savedArgs = { payload, opts };
        return { project: { ...payload } };
      }
    });
    await form.trigger('submit');
    assert.equal(savedArgs.payload.image, `/media/${issuedKey}`);
    assert.equal(savedArgs.opts.mediaVerificationToken, 'verify-tok-1');
    assert.equal(getVerifiedImageToken(`/media/${issuedKey}`), '');

    // Failed confirmation preserves previous image and clears pending session
    store.setEditor({ ...originalProject });
    const badFile = { name: 'spoof.png', type: 'image/png', size: 2048, lastModified: 99 };
    let badAuthCalls = 0;
    await uploadProjectMedia(badFile, 'image', store, () => {}, {
      requestImageUploadUrl: async () => {
        badAuthCalls++;
        return { key: 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee.png', bucket: 'mondo-media', token: 'tok', resumableEndpoint: 'https://x', confirmToken: 'c', expiresIn: 1800 };
      },
      uploadImageDirect: async () => ({ key: 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee.png' }),
      confirmImageUpload: async () => {
        const err = new Error('The file content does not match its type. Please export it again.');
        err.status = 400;
        throw err;
      }
    });
    assert.equal(store.getState().editor.image, originalProject.image);
    assert.match(store.getState().error, /does not match its type/i);
    assert.equal(badAuthCalls, 1);

    // Abort clears pending sessions safely
    abortActiveUpload();
  });
});

test('P04-FIX-A1: requestImageUploadUrl and confirmImageUpload handle non-JSON 502/413 safely', async () => {
  const prevFetch = global.fetch;
  try {
    global.fetch = async () => ({
      ok: false,
      status: 502,
      async text() { return '<html>Bad Gateway</html>'; }
    });
    await assert.rejects(
      () => requestImageUploadUrl({ mimeType: 'image/webp', sizeBytes: 100 }),
      (err) => err.status === 502 && !err.message.includes('<html') && !/SyntaxError/.test(err.message)
    );

    global.fetch = async () => ({
      ok: false,
      status: 413,
      async text() { return 'Payload Too Large'; }
    });
    await assert.rejects(
      () => confirmImageUpload({ key: '11111111-1111-1111-1111-111111111111.webp', confirmToken: 'tok' }),
      (err) => err.status === 413 && /too large/i.test(err.message)
    );
  } finally {
    global.fetch = prevFetch;
  }
});
