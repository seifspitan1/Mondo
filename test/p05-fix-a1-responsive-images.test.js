import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  INPUT_MAX_BYTES,
  MAX_DECODED_PIXELS,
  MAX_AXIS,
  PRIMARY_WIDTH,
  SECONDARY_WIDTH,
  WEBP_QUALITY,
  inspectImageHeader,
  validateImageDimensions,
  computeTargetDimensions,
  optimizeProjectImage
} from '../public/js/features/admin/projects/image-optimizer.js';
import {
  uploadProjectMedia,
  abortActiveUpload,
  formatUploadProgressCopy,
  getVerifiedImageToken,
  getVerifiedImageTokens,
  clearVerifiedImageToken,
  _clearPendingImageUploadSessionsForTesting
} from '../public/js/features/admin/projects/project-upload.js';
import {
  generateProjectEditorHtml,
  bindProjectEditorEvents
} from '../public/js/features/admin/projects/project-editor.js';
import { hasUnsavedProjectChanges } from '../public/js/features/admin/ui/dialogs.js';
import { createAdminStore } from '../public/js/features/admin/state.js';
import {
  renderProjectCard,
  buildProjectImageAttrs,
  DYNAMIC_CARD_SIZES,
  DYNAMIC_DETAIL_SIZES
} from '../public/js/features/work/card.js';
import {
  areProjectsEquivalent,
  areRelatedProjectsEquivalent
} from '../public/js/features/project/project-page.js';
import { projectSchema } from '../src/schemas/project.schema.js';
import { saveProject, parseMediaVerificationTokens } from '../src/services/project.service.js';
import {
  issueSignedImageUpload,
  confirmSignedImageUpload,
  _resetConsumedConfirmTokensForTesting
} from '../src/services/media.service.js';
import { findAllProjects } from '../src/repositories/project.repository.js';
import { _resetSupabaseClientForTesting, getSupabase } from '../src/config/supabase.js';
import { TEST_PROJECTS as defaultProjects } from './fixtures/projects.fixture.js';
import saveHandler from '../api/v1/save.js';
import { signAdminToken, COOKIE_NAME } from '../src/services/auth.service.js';

const MOCK_SUPABASE_URL = 'https://mockprojref.supabase.co';
const MOCK_SERVICE_KEY = 'mock-service-role-secret-p05-fix-a1-12345';
const MOCK_JWT_SECRET = 'mock-jwt-secret-p05-fix-a1-9876543210';

const KEY_1 = '11111111-1111-4111-8111-111111111111.webp';
const KEY_2 = '22222222-2222-4222-8222-222222222222.webp';
const KEY_3 = '33333333-3333-4333-8333-333333333333.webp';
const URL_1 = `/media/${KEY_1}`;
const URL_2 = `/media/${KEY_2}`;
const URL_3 = `/media/${KEY_3}`;

const WEBP_SIG = new Uint8Array([82, 73, 70, 70, 0x24, 0, 0, 0, 87, 69, 66, 80, 86, 80, 56, 32]);

function makePngBytes(w, h, { animated = false } = {}) {
  const chunks = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    // IHDR chunk: len=13, type='IHDR', data=13 bytes, crc=4 bytes
    new Uint8Array([
      0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52,
      (w >>> 24) & 0xff, (w >>> 16) & 0xff, (w >>> 8) & 0xff, w & 0xff,
      (h >>> 24) & 0xff, (h >>> 16) & 0xff, (h >>> 8) & 0xff, h & 0xff,
      8, 6, 0, 0, 0,
      0, 0, 0, 0
    ])
  ];
  if (animated) {
    chunks.push(new Uint8Array([0, 0, 0, 8, 0x61, 0x63, 0x54, 0x4c, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0]));
  }
  const total = chunks.reduce((s, c) => s + c.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

function makeWebpVp8xBytes(w, h, { animated = false, animChunk = false } = {}) {
  const size = animChunk ? 46 : 30;
  const out = new Uint8Array(size);
  const setStr = (o, s) => { for (let i = 0; i < s.length; i++) out[o + i] = s.charCodeAt(i); };
  setStr(0, 'RIFF');
  const riffSize = size - 8;
  out[4] = riffSize & 0xff; out[5] = (riffSize >> 8) & 0xff;
  setStr(8, 'WEBP');
  setStr(12, 'VP8X');
  out[16] = 10;
  out[20] = animated ? 0x02 : 0x00;
  const wm = w - 1;
  const hm = h - 1;
  out[24] = wm & 0xff; out[25] = (wm >> 8) & 0xff; out[26] = (wm >> 16) & 0xff;
  out[27] = hm & 0xff; out[28] = (hm >> 8) & 0xff; out[29] = (hm >> 16) & 0xff;
  if (animChunk) {
    setStr(30, 'ANIM');
    out[34] = 6;
  }
  return out;
}

function makeJpegBytes(w, h, { orientation = 1, littleEndian = true } = {}) {
  const parts = [new Uint8Array([0xff, 0xd8])];
  if (orientation !== 1) {
    const tiff = new Uint8Array(26);
    if (littleEndian) {
      tiff[0] = 0x49; tiff[1] = 0x49; // II
      tiff[2] = 42; tiff[3] = 0;
      tiff[4] = 8; // IFD0 offset
      tiff[8] = 1; // 1 entry
      tiff[10] = 0x12; tiff[11] = 0x01; // Orientation
      tiff[12] = 3; // SHORT
      tiff[14] = 1; // count
      tiff[18] = orientation;
    } else {
      tiff[0] = 0x4d; tiff[1] = 0x4d; // MM
      tiff[2] = 0; tiff[3] = 42;
      tiff[7] = 8;
      tiff[9] = 1;
      tiff[10] = 0x01; tiff[11] = 0x12;
      tiff[13] = 3;
      tiff[17] = 1;
      tiff[19] = orientation;
    }
    const segLen = 2 + 6 + tiff.length;
    const app1 = new Uint8Array(2 + segLen);
    app1[0] = 0xff; app1[1] = 0xe1;
    app1[2] = (segLen >> 8) & 0xff; app1[3] = segLen & 0xff;
    app1.set([0x45, 0x78, 0x69, 0x66, 0, 0], 4);
    app1.set(tiff, 10);
    parts.push(app1);
  }
  const sof0 = new Uint8Array([
    0xff, 0xc0, 0x00, 0x11, 8,
    (h >> 8) & 0xff, h & 0xff,
    (w >> 8) & 0xff, w & 0xff,
    3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0
  ]);
  parts.push(sof0, new Uint8Array([0xff, 0xda, 0x00, 0x02, 0xff, 0xd9]));
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
}

function makeFakeCanvasFactory({ outMime = 'image/webp', sizeForWidth } = {}) {
  const created = [];
  const factory = (w, h) => {
    const c = {
      width: w,
      height: h,
      initialW: w,
      initialH: h,
      getContext() {
        return {
          imageSmoothingEnabled: false,
          imageSmoothingQuality: 'low',
          clearRect() {},
          drawImage() {}
        };
      },
      toBlob(cb) {
        if (outMime === null) { cb(null); return; }
        const len = sizeForWidth ? sizeForWidth(w, h) : Math.max(100, Math.round(w * h * 0.05));
        cb(new Blob([new Uint8Array(len)], { type: outMime }));
      }
    };
    created.push(c);
    return c;
  };
  return { factory, created };
}

function withMockEnv(fn) {
  const prevUrl = process.env.SUPABASE_URL;
  const prevKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const prevJwt = process.env.JWT_SECRET;
  process.env.SUPABASE_URL = MOCK_SUPABASE_URL;
  process.env.SUPABASE_SERVICE_ROLE_KEY = MOCK_SERVICE_KEY;
  process.env.JWT_SECRET = MOCK_JWT_SECRET;
  _resetSupabaseClientForTesting();
  _resetConsumedConfirmTokensForTesting();

  return Promise.resolve()
    .then(fn)
    .finally(() => {
      if (prevUrl === undefined) delete process.env.SUPABASE_URL; else process.env.SUPABASE_URL = prevUrl;
      if (prevKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = prevKey;
      if (prevJwt === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = prevJwt;
      _resetSupabaseClientForTesting();
      _resetConsumedConfirmTokensForTesting();
      clearVerifiedImageToken();
      _clearPendingImageUploadSessionsForTesting();
    });
}

function createMockStorage({ infoResponse, removeTracker } = {}) {
  return {
    storage: {
      from(bucket) {
        return {
          async createSignedUploadUrl(path) {
            return { data: { signedUrl: `${MOCK_SUPABASE_URL}/${path}`, path, token: 'tok' }, error: null };
          },
          async info(path) {
            return typeof infoResponse === 'function' ? infoResponse(bucket, path) : { data: { size: 4096, contentType: 'image/webp' }, error: null };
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

function createRangeFetch(bytes) {
  return async () => ({
    status: 206,
    headers: { get: () => `bytes 0-${bytes.length - 1}/${bytes.length}` },
    async arrayBuffer() { return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength); }
  });
}

async function issueVerifiedToken(mimeType = 'image/webp', sizeBytes = 4096, adminSub = 'admin') {
  const storage = createMockStorage({ infoResponse: () => ({ data: { size: sizeBytes, contentType: mimeType }, error: null }) });
  const auth = await issueSignedImageUpload({ mimeType, sizeBytes }, { adminSub, supabaseClient: storage });
  const conf = await confirmSignedImageUpload(
    { key: auth.key, confirmToken: auth.confirmToken },
    { adminSub, supabaseClient: storage, fetchFn: createRangeFetch(WEBP_SIG), findAllProjectsFn: async () => new Map() }
  );
  return conf;
}

function createNode() {
  const listeners = new Map();
  const node = {
    _queryMap: new Map(),
    addEventListener(e, fn) { if (!listeners.has(e)) listeners.set(e, []); listeners.get(e).push(fn); },
    async trigger(e, ev = { preventDefault() {} }) { for (const fn of (listeners.get(e) || [])) await fn(ev); },
    querySelector(sel) { return node._queryMap.get(sel) || null; },
    setAttribute() {}, getAttribute() { return null; }, removeAttribute() {}, focus() {}
  };
  return node;
}

test('P05-FIX-A1 optimizer: centralized constants match approved owner specification', () => {
  assert.equal(INPUT_MAX_BYTES, 12 * 1024 * 1024);
  assert.equal(MAX_DECODED_PIXELS, 36_000_000);
  assert.equal(MAX_AXIS, 8192);
  assert.equal(PRIMARY_WIDTH, 1600);
  assert.equal(SECONDARY_WIDTH, 800);
  assert.equal(WEBP_QUALITY, 0.84);
});

test('P05-FIX-A1 optimizer: header preflight validates JPEG/PNG/WebP, rejects animated/oversized/corrupt/unsupported', () => {
  assert.equal(inspectImageHeader(makePngBytes(1600, 900)).width, 1600);
  assert.equal(inspectImageHeader(makeWebpVp8xBytes(2000, 1000)).height, 1000);
  assert.equal(inspectImageHeader(makeJpegBytes(1200, 800, { orientation: 6, littleEndian: true })).orientedWidth, 800);
  assert.equal(inspectImageHeader(makeJpegBytes(1200, 800, { orientation: 6, littleEndian: false })).orientedWidth, 800);

  assert.throws(() => inspectImageHeader(makePngBytes(1600, 900, { animated: true })), /Animated PNG/);
  assert.throws(() => inspectImageHeader(makeWebpVp8xBytes(1600, 900, { animated: true })), /Animated WebP/);
  assert.throws(() => inspectImageHeader(makeWebpVp8xBytes(1600, 900, { animChunk: true })), /Animated WebP/);
  assert.throws(() => inspectImageHeader(makePngBytes(8193, 100)), /8192 px/);
  assert.throws(() => inspectImageHeader(makePngBytes(7000, 6000)), /36 MP/);
  assert.throws(() => inspectImageHeader(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0, 0, 0])), /Unsupported/);
  assert.throws(() => inspectImageHeader(new Uint8Array([1, 2, 3])), /Invalid/);
  assert.throws(() => validateImageDimensions(0, 100), /dimensions/);
});

test('P05-FIX-A1 optimizer: target dimensions enforce exact edges and never upscale', () => {
  assert.deepEqual(computeTargetDimensions(640, 360, 1600), { width: 640, height: 360, resized: false });
  assert.deepEqual(computeTargetDimensions(800, 450, 1600), { width: 800, height: 450, resized: false });
  assert.deepEqual(computeTargetDimensions(801, 450, 1600), { width: 801, height: 450, resized: false });
  assert.deepEqual(computeTargetDimensions(801, 450, 800), { width: 800, height: 449, resized: true });
  assert.deepEqual(computeTargetDimensions(1200, 1800, 1600), { width: 1200, height: 1800, resized: false });
  assert.deepEqual(computeTargetDimensions(1200, 1800, 800), { width: 800, height: 1200, resized: true });
  assert.deepEqual(computeTargetDimensions(1600, 900, 1600), { width: 1600, height: 900, resized: false });
  assert.deepEqual(computeTargetDimensions(2400, 1600, 1600), { width: 1600, height: 1067, resized: true });
  assert.deepEqual(computeTargetDimensions(2400, 1600, 800), { width: 800, height: 533, resized: true });
});

test('P05-FIX-A1 optimizer: derivative counts, orientation, resource cleanup, preflight abort, encoder failure, and WebP reuse', async () => {
  // 1. Pre-decode rejection prevents allocating bitmap for >8192px image
  let decodeCalled = false;
  const bigHeaderBlob = new File([makePngBytes(9000, 1000)], 'huge.png', { type: 'image/png' });
  await assert.rejects(
    () => optimizeProjectImage(bigHeaderBlob, { createImageBitmapFn: async () => { decodeCalled = true; } }),
    /8192 px/
  );
  assert.equal(decodeCalled, false, 'Oversized header must reject before decoding');

  // 2. Empty and 12 MiB + 1 rejected; exact 12 MiB header path accepted
  await assert.rejects(() => optimizeProjectImage(new File([], 'empty.png', { type: 'image/png' })), /empty/i);
  const overMax = { size: INPUT_MAX_BYTES + 1, type: 'image/png', slice: () => new Blob([]) };
  await assert.rejects(() => optimizeProjectImage(overMax), /12 MB/);

  const exactMax = new Blob([makePngBytes(640, 360), new Uint8Array(INPUT_MAX_BYTES - makePngBytes(640, 360).length)], { type: 'image/png' });
  assert.equal(exactMax.size, INPUT_MAX_BYTES);
  let closedExact = false;
  const exactRes = await optimizeProjectImage(exactMax, {
    createImageBitmapFn: async () => ({ width: 640, height: 360, close() { closedExact = true; } }),
    createCanvasFn: makeFakeCanvasFactory().factory
  });
  assert.equal(closedExact, true);
  assert.equal(exactRes.secondary, null);
  assert.equal(exactRes.primary.width, 640);

  // 3. <=800w (800 exact) -> 1 derivative only; 801w -> 2 derivatives; canvas zeroed & bitmap closed
  for (const [w, h, expectSecondary, expSecW, expSecH] of [
    [640, 360, false, 0, 0],
    [800, 450, false, 0, 0],
    [801, 450, true, 800, 449],
    [1200, 1800, true, 800, 1200],
    [2400, 1600, true, 800, 533]
  ]) {
    let closed = false;
    const { factory, created } = makeFakeCanvasFactory();
    const out = await optimizeProjectImage(new File([makePngBytes(w, h)], 'x.png', { type: 'image/png' }), {
      createImageBitmapFn: async () => ({ width: w, height: h, close() { closed = true; } }),
      createCanvasFn: factory
    });
    assert.equal(closed, true);
    for (const c of created) {
      assert.equal(c.width, 0, 'Canvas width must be released');
      assert.equal(c.height, 0, 'Canvas height must be released');
    }
    assert.equal(Boolean(out.secondary), expectSecondary);
    if (expectSecondary) {
      assert.equal(out.secondary.width, expSecW);
      assert.equal(out.secondary.height, expSecH);
    }
    assert.equal(out.primary.mimeType, 'image/webp');
  }

  // 4. WebP encoder fallback (image/png or null) rejected explicitly
  const sample = new File([makePngBytes(1600, 900)], 'a.png', { type: 'image/png' });
  await assert.rejects(
    () => optimizeProjectImage(sample, {
      createImageBitmapFn: async () => ({ width: 1600, height: 900, close() {} }),
      createCanvasFn: makeFakeCanvasFactory({ outMime: 'image/png' }).factory
    }),
    /WebP/
  );
  await assert.rejects(
    () => optimizeProjectImage(sample, {
      createImageBitmapFn: async () => ({ width: 1600, height: 900, close() {} }),
      createCanvasFn: makeFakeCanvasFactory({ outMime: null }).factory
    }),
    /WebP/
  );

  // 5. Safe reuse of already-optimized upright WebP when re-encoding inflates size
  const smallWebp = new File([makeWebpVp8xBytes(1600, 900)], 'opt.webp', { type: 'image/webp' });
  const reused = await optimizeProjectImage(smallWebp, {
    createImageBitmapFn: async () => ({ width: 1600, height: 900, close() {} }),
    createCanvasFn: makeFakeCanvasFactory({ sizeForWidth: (w) => (w === 1600 ? 50000 : 1000) }).factory
  });
  assert.equal(reused.primary.reusedOriginal, true);
  assert.equal(reused.primary.sizeBytes, smallWebp.size);
  assert.equal(reused.secondary.reusedOriginal, false);

  // 6. Fallback to <img> decode when createImageBitmap is unavailable
  const fallbackRes = await optimizeProjectImage(sample, {
    createImageBitmapFn: null,
    decodeWithImageElementFn: async () => ({ source: {}, width: 1600, height: 900, release() {} }),
    createCanvasFn: makeFakeCanvasFactory().factory
  });
  assert.equal(fallbackRes.primary.width, 1600);

  // 7. Abort during decode releases bitmap
  const ac = new AbortController();
  let abortClosed = false;
  await assert.rejects(
    () => optimizeProjectImage(sample, {
      signal: ac.signal,
      createImageBitmapFn: async () => {
        ac.abort();
        return { width: 1600, height: 900, close() { abortClosed = true; } };
      },
      createCanvasFn: makeFakeCanvasFactory().factory
    }),
    (err) => err.name === 'AbortError'
  );
  assert.equal(abortClosed, true);
});

test('P05-FIX-A1 schema & token map: invariants and strict security validation', () => {
  const { imageSmall: _s, imageWidth: _w, imageHeight: _h, imageSmallWidth: _sw, ...base } = defaultProjects[0];
  assert.equal(projectSchema.safeParse(base).success, true, 'Legacy record stays valid');
  assert.equal(projectSchema.safeParse({ ...base, image: URL_1, imageSmall: '', imageWidth: 640, imageHeight: 360 }).success, true);
  assert.equal(projectSchema.safeParse({ ...base, image: URL_1, imageSmall: URL_2, imageWidth: 1600, imageHeight: 900, imageSmallWidth: 800 }).success, true);

  // Invalid invariants
  assert.equal(projectSchema.safeParse({ ...base, image: URL_1, imageSmall: URL_2 }).success, false);
  assert.equal(projectSchema.safeParse({ ...base, image: URL_1, imageWidth: 1600 }).success, false);
  assert.equal(projectSchema.safeParse({ ...base, image: URL_1, imageWidth: 1600, imageHeight: 900, imageSmallWidth: 800 }).success, false);
  assert.equal(projectSchema.safeParse({ ...base, image: URL_1, imageSmall: URL_2, imageWidth: 700, imageHeight: 400, imageSmallWidth: 800 }).success, false);
  assert.equal(projectSchema.safeParse({ ...base, image: URL_1, imageSmall: URL_1, imageWidth: 800, imageHeight: 450, imageSmallWidth: 800 }).success, false);
  assert.equal(projectSchema.safeParse({ ...base, image: URL_1, imageSmall: 'javascript:alert(1)', imageWidth: 1600, imageHeight: 900, imageSmallWidth: 800 }).success, false);

  // Token map strict checks
  assert.equal(parseMediaVerificationTokens(undefined).size, 0);
  assert.equal(parseMediaVerificationTokens({ [URL_1]: 'tok1', [URL_2]: 'tok2' }).size, 2);
  assert.throws(() => parseMediaVerificationTokens([]), (e) => e.status === 400);
  assert.throws(() => parseMediaVerificationTokens(null), (e) => e.status === 400);
  assert.throws(() => parseMediaVerificationTokens('str'), (e) => e.status === 400);
  assert.throws(() => parseMediaVerificationTokens(JSON.parse('{"__proto__":"x"}')), (e) => e.status === 400);
  assert.throws(() => parseMediaVerificationTokens({ constructor: 'x' }), (e) => e.status === 400);
  assert.throws(() => parseMediaVerificationTokens({ prototype: 'x' }), (e) => e.status === 400);
  assert.throws(() => parseMediaVerificationTokens({ [`/media/${KEY_1.toUpperCase()}`]: 'tok' }), (e) => e.status === 400);
  assert.throws(() => parseMediaVerificationTokens({ '/media/11111111-1111-4111-8111-111111111111.mp4': 'tok' }), (e) => e.status === 400);
  assert.throws(() => parseMediaVerificationTokens({ [URL_1]: ' padded ' }), (e) => e.status === 400);
  assert.throws(() => parseMediaVerificationTokens({ [URL_1]: 'x'.repeat(2049) }), (e) => e.status === 400);
  assert.throws(() => parseMediaVerificationTokens({
    [URL_1]: 'a', [URL_2]: 'b', [URL_3]: 'c',
    '/media/44444444-4444-4444-8444-444444444444.webp': 'd',
    '/media/55555555-5555-4555-8555-555555555555.webp': 'e'
  }), (e) => e.status === 400);
});

test('P05-FIX-A1 saveProject + repository + handler: multi-object verification, video reuse blocked, tokens never persisted', async () => {
  await withMockEnv(async () => {
    const primaryConf = await issueVerifiedToken();
    const secondaryConf = await issueVerifiedToken();
    const thirdConf = await issueVerifiedToken();
    const savedRows = [];
    const existingRows = [
      {
        id: 'vid-proj',
        data: { ...defaultProjects[0], id: 'vid-proj', slug: 'vid-proj', video: URL_3 }
      },
      {
        id: 'existing-pair',
        data: {
          ...defaultProjects[0],
          id: 'existing-pair',
          slug: 'existing-pair',
          image: '/assets/rainbow-orchard.webp',
          imageSmall: URL_3,
          imageWidth: 1600,
          imageHeight: 900,
          imageSmallWidth: 800
        }
      }
    ];
    const client = getSupabase();
    client.from = () => ({
      select: async () => ({ data: existingRows, error: null }),
      insert: (row) => ({ select: async () => { savedRows.push(row); return { data: [{ id: row.id, slug: row.slug }], error: null }; } })
    });

    const newProj = {
      ...defaultProjects[0],
      id: 'new-resp',
      slug: 'new-resp',
      image: primaryConf.url,
      imageSmall: secondaryConf.url,
      imageWidth: 1600,
      imageHeight: 900,
      imageSmallWidth: 800
    };

    // Missing secondary verification fails closed
    await assert.rejects(
      () => saveProject(newProj, { mode: 'create', mediaVerificationTokens: { [primaryConf.url]: primaryConf.verificationToken }, adminSub: 'admin' }),
      (e) => e.status === 400
    );
    // Swapped token (wrong object key) fails closed
    await assert.rejects(
      () => saveProject(newProj, {
        mode: 'create',
        mediaVerificationTokens: {
          [primaryConf.url]: secondaryConf.verificationToken,
          [secondaryConf.url]: primaryConf.verificationToken
        },
        adminSub: 'admin'
      }),
      (e) => e.status === 400
    );
    // Video reference alone MUST NOT authorize image reuse
    existingRows.splice(1, 1);
    await assert.rejects(
      () => saveProject({ ...newProj, image: URL_3, imageSmall: '', imageSmallWidth: undefined }, { mode: 'create', adminSub: 'admin' }),
      (e) => e.status === 400
    );
    // Restore existing imageSmall reference -> reuse succeeds
    existingRows.push({
      id: 'existing-pair',
      data: { ...defaultProjects[0], id: 'existing-pair', slug: 'existing-pair', image: '/assets/rainbow-orchard.webp', imageSmall: thirdConf.url, imageWidth: 1600, imageHeight: 900, imageSmallWidth: 800 }
    });
    const reuseRes = await saveProject({ ...newProj, image: thirdConf.url, imageSmall: '', imageSmallWidth: undefined }, { mode: 'create', adminSub: 'admin' });
    assert.equal(reuseRes.ok, true);

    // Valid two-object save via /api/v1/save handler preserves responsive fields & strips tokens
    const token = signAdminToken('admin');
    let statusCode = 200;
    let bodyOut = null;
    await saveHandler(
      {
        method: 'POST',
        headers: { host: 'localhost:3000', origin: 'http://localhost:3000', cookie: `${COOKIE_NAME}=${token}` },
        body: {
          type: 'project',
          mode: 'create',
          data: newProj,
          mediaVerificationTokens: {
            [primaryConf.url]: primaryConf.verificationToken,
            [secondaryConf.url]: secondaryConf.verificationToken
          }
        }
      },
      {
        setHeader() {},
        status(c) { statusCode = c; return this; },
        json(d) { bodyOut = d; return this; }
      }
    );
    assert.equal(statusCode, 200);
    assert.equal(bodyOut.project.imageSmall, secondaryConf.url);
    assert.equal(bodyOut.project.mediaVerificationTokens, undefined);
    const stored = savedRows[savedRows.length - 1].data;
    assert.equal(stored.imageWidth, 1600);
    assert.equal(stored.imageSmallWidth, 800);
    assert.equal(stored.mediaVerificationTokens, undefined);

    // Repository read preserves responsive fields
    existingRows.push({ id: 'new-resp', data: stored });
    const loaded = await findAllProjects();
    assert.equal(loaded.get('new-resp').imageSmall, secondaryConf.url);
    assert.equal(loaded.get('new-resp').imageSmallWidth, 800);
  });
});

test('P05-FIX-A1 cleanup: safeDeleteUnreferencedObject protects referenced imageSmall, image, video, and DB errors', async () => {
  await withMockEnv(async () => {
    for (const refField of ['image', 'imageSmall', 'video']) {
      const removeTracker = [];
      const storage = createMockStorage({
        removeTracker,
        infoResponse: () => ({ data: { size: 9999, contentType: 'image/webp' }, error: null })
      });
      const auth = await issueSignedImageUpload({ mimeType: 'image/webp', sizeBytes: 4096 }, { supabaseClient: storage });
      await assert.rejects(
        () => confirmSignedImageUpload(
          { key: auth.key, confirmToken: auth.confirmToken },
          {
            supabaseClient: storage,
            fetchFn: createRangeFetch(WEBP_SIG),
            findAllProjectsFn: async () => new Map([['p1', { image: '/assets/a.webp', imageSmall: '', video: '', [refField]: `/media/${auth.key}` }]])
          }
        ),
        (e) => e.code === 'SIZE_MISMATCH'
      );
      assert.equal(removeTracker.length, 0, `Must protect referenced ${refField}`);
    }
  });
});

test('P05-FIX-A1 atomic admin upload: partial failure preserves old cover, retry skips primary, stale replacement rejected', async () => {
  await withMockEnv(async () => {
    const orig = { ...defaultProjects[0], image: '/assets/rainbow-orchard.webp', imageSmall: '' };
    const store = createAdminStore({ projects: [orig], editor: { ...orig } });

    const phases = [];
    const sub = store.subscribe((st) => {
      if (st.uploadProgress?.phase && phases[phases.length - 1] !== st.uploadProgress.phase) {
        phases.push(st.uploadProgress.phase);
      }
    });

    assert.equal(formatUploadProgressCopy('image', { phase: 'optimizing', measurable: false }).label, 'Optimizing image…');
    assert.equal(formatUploadProgressCopy('image', { phase: 'optimizing', measurable: true, percent: 42 }).showPct, false);

    const fileA = new File([makePngBytes(1600, 900)], 'a.png', { type: 'image/png', lastModified: 10 });
    let authCalls = 0;
    let confirmCalls = 0;
    const keys = [KEY_1, KEY_2];
    const mockOpt = async () => ({
      primary: { role: 'primary', blob: new Blob([new Uint8Array(200)], { type: 'image/webp' }), mimeType: 'image/webp', sizeBytes: 200, width: 1600, height: 900 },
      secondary: { role: 'secondary', blob: new Blob([new Uint8Array(100)], { type: 'image/webp' }), mimeType: 'image/webp', sizeBytes: 100, width: 800, height: 450 }
    });

    // Attempt 1: primary confirms, secondary fails -> editor stays untouched!
    await uploadProjectMedia(fileA, 'image', store, () => {}, {
      optimizeImage: mockOpt,
      requestImageUploadUrl: async () => {
        const key = keys[authCalls++];
        return { key, bucket: 'mondo-media', token: 't', resumableEndpoint: 'https://x', confirmToken: `c-${authCalls}`, expiresIn: 1800 };
      },
      uploadImageDirect: async (_b, auth, { onProgress }) => {
        if (auth.key === KEY_2) {
          throw new Error('Network interruption on secondary.');
        }
        onProgress({ measurable: true, loaded: 200, total: 200, percent: 100 });
      },
      confirmImageUpload: async ({ key }) => {
        confirmCalls++;
        return { ok: true, url: `/media/${key}`, key, verificationToken: `v-${key}` };
      }
    });
    assert.equal(store.getState().editor.image, orig.image, 'Half-pair must not overwrite editor');
    assert.equal(store.getState().editor.imageSmall, '');
    assert.equal(confirmCalls, 1);

    // Attempt 2: retry same file -> skips primary upload/confirm, finishes secondary, updates atomically!
    await uploadProjectMedia(fileA, 'image', store, () => {}, {
      optimizeImage: async () => { throw new Error('Should reuse cached derivative pair'); },
      requestImageUploadUrl: async () => { throw new Error('Should reuse pending secondary session'); },
      uploadImageDirect: async (_b, auth, { resumePrevious, onProgress }) => {
        assert.equal(auth.key, KEY_2);
        assert.equal(resumePrevious, true);
        onProgress({ measurable: true, loaded: 100, total: 100, percent: 100 });
      },
      confirmImageUpload: async ({ key }) => {
        confirmCalls++;
        return { ok: true, url: `/media/${key}`, key, verificationToken: `v-${key}` };
      }
    });
    sub();
    assert.equal(confirmCalls, 2);
    assert.equal(store.getState().editor.image, URL_1);
    assert.equal(store.getState().editor.imageSmall, URL_2);
    assert.equal(store.getState().editor.imageWidth, 1600);
    assert.equal(store.getState().editor.imageSmallWidth, 800);
    assert.equal(phases.includes('optimizing'), true);
    assert.equal(phases.includes('complete'), true);
    assert.equal(hasUnsavedProjectChanges(store.getState()), true);
    assert.deepEqual(getVerifiedImageTokens([URL_1, URL_2]), { [URL_1]: `v-${KEY_1}`, [URL_2]: `v-${KEY_2}` });

    // Save forwards both tokens and strips stale fields when imageSmall cleared
    let savedArgs = null;
    const dom = createNode();
    const form = createNode();
    dom._queryMap.set('#project-form', form);
    bindProjectEditorEvents(dom, store, () => {}, {
      saveProject: async (payload, opts) => { savedArgs = { payload, opts }; return { project: { ...payload } }; }
    });
    await form.trigger('submit');
    assert.deepEqual(savedArgs.opts.mediaVerificationTokens, { [URL_1]: `v-${KEY_1}`, [URL_2]: `v-${KEY_2}` });
    assert.equal(getVerifiedImageToken(URL_1), '');
    assert.equal(getVerifiedImageToken(URL_2), '');

    // Replacement during in-flight upload rejects stale completion
    store.setEditor({ ...orig });
    let resolveSlow;
    const slowP = uploadProjectMedia(
      new File([makePngBytes(1600, 900)], 'slow.png', { type: 'image/png', lastModified: 20 }),
      'image',
      store,
      () => {},
      {
        optimizeImage: () => new Promise((res) => { resolveSlow = res; })
      }
    );
    const fastP = uploadProjectMedia(
      new File([makePngBytes(640, 360)], 'fast.png', { type: 'image/png', lastModified: 30 }),
      'image',
      store,
      () => {},
      {
        replaceActiveUpload: true,
        optimizeImage: async () => ({
          primary: { role: 'primary', blob: new Blob([new Uint8Array(80)], { type: 'image/webp' }), mimeType: 'image/webp', sizeBytes: 80, width: 640, height: 360 },
          secondary: null
        }),
        requestImageUploadUrl: async () => ({ key: KEY_3, bucket: 'mondo-media', token: 't', resumableEndpoint: 'https://x', confirmToken: 'c', expiresIn: 1800 }),
        uploadImageDirect: async () => ({ key: KEY_3 }),
        confirmImageUpload: async () => ({ ok: true, url: URL_3, key: KEY_3, verificationToken: 'v3' })
      }
    );
    resolveSlow({
      primary: { role: 'primary', blob: new Blob([new Uint8Array(100)], { type: 'image/webp' }), mimeType: 'image/webp', sizeBytes: 100, width: 1600, height: 900 },
      secondary: null
    });
    await Promise.all([slowP, fastP]);
    assert.equal(store.getState().editor.image, URL_3, 'Stale slow upload must not overwrite replacement');
    assert.equal(store.getState().editor.imageSmall, '');
    assert.equal(store.getState().editor.imageWidth, 640);
    abortActiveUpload();
  });
});

test('P05-FIX-A1 responsive rendering & equivalence checks preserve legacy and emit exact dynamic attrs', () => {
  const dyn = {
    id: 'dyn1', slug: 'dyn-one', title: 'Dynamic', category: 'Thumbnails',
    image: URL_1, imageSmall: URL_2, imageWidth: 1600, imageHeight: 900, imageSmallWidth: 800, description: 'Test project desc.'
  };
  const cardAttrs = buildProjectImageAttrs(dyn, { context: 'card' });
  assert.equal(cardAttrs.srcset, `${URL_2} 800w, ${URL_1} 1600w`);
  assert.equal(cardAttrs.sizes, DYNAMIC_CARD_SIZES);
  const detAttrs = buildProjectImageAttrs(dyn, { context: 'detail' });
  assert.equal(detAttrs.sizes, DYNAMIC_DETAIL_SIZES);

  const cardHtml = renderProjectCard(dyn, 0);
  assert.match(cardHtml, new RegExp(`srcset="${URL_2} 800w, ${URL_1} 1600w"`));
  assert.ok(cardHtml.indexOf('srcset=') < cardHtml.indexOf('src="/media/'));

  // Legacy single URL never gets speculative srcset
  const legacy = { ...dyn, imageSmall: '', imageWidth: undefined, imageHeight: undefined, imageSmallWidth: undefined };
  assert.equal(buildProjectImageAttrs(legacy, { context: 'card' }).srcset, '');
  assert.equal(buildProjectImageAttrs(legacy, { context: 'detail' }).srcset, '');

  // Equivalence checks detect derivative metadata updates
  assert.equal(areProjectsEquivalent(dyn, { ...dyn, imageSmall: URL_3 }), false);
  assert.equal(areProjectsEquivalent(dyn, { ...dyn, imageWidth: 1200 }), false);
  assert.equal(areRelatedProjectsEquivalent([dyn], [{ ...dyn, imageSmall: URL_3 }], 'other'), false);
  assert.equal(areProjectsEquivalent(dyn, { ...dyn }), true);

  // Migrated project artwork pair uses unified metadata-driven responsive path (P06-FIX-C)
  const localCard = buildProjectImageAttrs(defaultProjects[0], { context: 'card' });
  assert.equal(localCard.isDynamicResponsive, true);
  assert.match(localCard.srcset, /-small\.webp 800w/);
  assert.equal(localCard.width, 1600);
  assert.equal(localCard.height, 900);
});
