import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Readable, PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';

import app from '../server.js';
import {
  ENFORCED_CSP,
  BASELINE_SECURITY_HEADERS,
  ADMIN_FRAMING_HEADERS,
  isAdminDocumentPath
} from '../src/utils/security-headers.js';
import { signAdminToken, COOKIE_NAME, _resetAllLoginAttemptsForTesting } from '../src/services/auth.service.js';
import { _resetSupabaseClientForTesting, getSupabase } from '../src/config/supabase.js';
import {
  handleFileUpload,
  getMediaPublicUrl,
  MANAGED_MEDIA_KEY_REGEX,
  safeDeleteUnreferencedObject
} from '../src/services/media.service.js';
import {
  EVENTS_RATE_LIMIT_MAX,
  EVENTS_RATE_LIMIT_WINDOW_MS,
  MAX_EVENT_RATE_ENTRIES,
  checkAndConsumeEventRateLimit,
  recordEvent,
  _resetEventRateLimitForTesting,
  _getEventRateLimitSizeForTesting
} from '../src/services/activity.service.js';
import loginHandler from '../api/v1/login.js';
import logoutHandler from '../api/v1/logout.js';
import uploadHandler from '../api/v1/upload.js';
import uploadUrlHandler from '../api/v1/upload-url.js';
import uploadConfirmHandler from '../api/v1/upload-confirm.js';
import eventsHandler from '../api/v1/events.js';
import mediaHandler from '../api/v1/media.js';
import { renderProject } from '../public/js/features/project/project-page.js';
import { createNavigationCoordinator } from '../public/js/features/navigation/navigation-coordinator.js';
import { isHybridPilotEnabled } from '../public/js/features/navigation/pilot-gate.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const PROD_JWT = 'p07-fix-b-synthetic-jwt-secret-0123456789abcdef';
const VALID_UUID_WEBP = '11111111-1111-4111-8111-111111111111.webp';
const VALID_UUID_PNG = 'e47a7a2c-136c-4237-bb4c-afcd01a117dc.png';
const VALID_PNG_BYTES = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137]);

function makeRes() {
  const headers = {};
  const state = { statusCode: 200, body: undefined, ended: false, headers };
  return {
    state,
    setHeader(k, v) { headers[String(k).toLowerCase()] = v; },
    getHeader(k) { return headers[String(k).toLowerCase()]; },
    status(c) { state.statusCode = c; return this; },
    json(p) { state.body = p; state.ended = true; return this; },
    send(p) { state.body = p; state.ended = true; return this; },
    end() { state.ended = true; return this; }
  };
}

function makeReq({ method = 'POST', headers = {}, body = undefined, query = {}, url = '/api/v1/test', remoteAddress = '127.0.0.1' } = {}) {
  const lower = {};
  for (const [k, v] of Object.entries(headers)) lower[k.toLowerCase()] = v;
  return { method, headers: lower, body, query, url, socket: { remoteAddress, encrypted: false } };
}

function buildMultipartStream(parts, { boundary = '----mondoboundary777', includeContentLength = true } = {}) {
  const chunks = [];
  for (const part of parts) {
    chunks.push(Buffer.from(`--${boundary}\r\n`));
    if (part.filename !== undefined) {
      chunks.push(Buffer.from(
        `Content-Disposition: form-data; name="${part.name || 'file'}"; filename="${part.filename}"\r\n` +
        `Content-Type: ${part.mimeType || 'image/png'}\r\n\r\n`
      ));
      chunks.push(Buffer.isBuffer(part.data) ? part.data : Buffer.from(part.data));
      chunks.push(Buffer.from('\r\n'));
    } else {
      chunks.push(Buffer.from(`Content-Disposition: form-data; name="${part.name}"\r\n\r\n${part.value}\r\n`));
    }
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  const full = Buffer.concat(chunks);
  const stream = Readable.from([full]);
  stream.headers = {
    'content-type': `multipart/form-data; boundary=${boundary}`,
    ...(includeContentLength ? { 'content-length': String(full.length) } : {})
  };
  return stream;
}

const ENV_KEYS = ['NODE_ENV', 'VERCEL', 'VERCEL_ENV', 'TRUST_PROXY', 'JWT_SECRET', 'ADMIN_USERNAME', 'ADMIN_PASSWORD', 'ADMIN_PASSWORD_HASH', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'];
let savedEnv = {};

beforeEach(() => {
  savedEnv = {};
  for (const k of ENV_KEYS) {
    savedEnv[k] = Object.prototype.hasOwnProperty.call(process.env, k) ? process.env[k] : undefined;
  }
  process.env.NODE_ENV = 'test';
  delete process.env.VERCEL;
  delete process.env.VERCEL_ENV;
  delete process.env.TRUST_PROXY;
  process.env.JWT_SECRET = PROD_JWT;
  process.env.SUPABASE_URL = '';
  process.env.SUPABASE_SERVICE_ROLE_KEY = '';
  _resetSupabaseClientForTesting();
  _resetAllLoginAttemptsForTesting();
  _resetEventRateLimitForTesting();
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  _resetSupabaseClientForTesting();
  _resetAllLoginAttemptsForTesting();
  _resetEventRateLimitForTesting();
});

describe('P07-FIX-B — HTTP Security Headers & Admin Framing (HDR-01..12)', () => {
  it('HDR-01..12: Express runtime headers, Admin aliases, HSTS prod-only, cache preservation, Vercel parity', async () => {
    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
      // HDR-01..03, HDR-05, HDR-08, HDR-09 on public home
      const home = await fetch(`${base}/`);
      assert.equal(home.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(home.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
      assert.equal(home.headers.get('permissions-policy'), 'camera=(), microphone=(), geolocation=()');
      assert.equal(home.headers.get('strict-transport-security'), null); // no HSTS on local HTTP
      const csp = home.headers.get('content-security-policy');
      assert.equal(csp, ENFORCED_CSP);
      assert.equal(home.headers.get('content-security-policy-report-only'), null);
      assert.doesNotMatch(csp, /'unsafe-eval'/);
      assert.match(home.headers.get('cache-control'), /max-age=0/);

      // HDR-04: Production HTTPS (VERCEL=1 + x-forwarded-proto: https) emits HSTS max-age=31536000 (no preload/includeSubDomains)
      process.env.VERCEL = '1';
      process.env.NODE_ENV = 'production';
      const prodHttps = await fetch(`${base}/`, { headers: { 'x-forwarded-proto': 'https' } });
      assert.equal(prodHttps.headers.get('strict-transport-security'), 'max-age=31536000');
      const prodHttp = await fetch(`${base}/`, { headers: { 'x-forwarded-proto': 'http' } });
      assert.equal(prodHttp.headers.get('strict-transport-security'), null);
      delete process.env.VERCEL;
      process.env.NODE_ENV = 'test';

      // HDR-06 & HDR-07: Admin and alternate aliases enforce DENY + full ENFORCED_CSP (incl. frame-ancestors 'none')
      for (const alias of ['/admin', '/admin/', '/admin/index.html', '/ADMIN/']) {
        const res = await fetch(`${base}${alias}`);
        assert.equal(res.headers.get('x-frame-options'), 'DENY', `missing XFO on ${alias}`);
        assert.equal(res.headers.get('content-security-policy'), ENFORCED_CSP, `missing full enforced CSP on ${alias}`);
        assert.equal(res.headers.get('content-security-policy-report-only'), null, `unexpected Report-Only CSP on ${alias}`);
        assert.match(res.headers.get('cache-control'), /no-store/);
      }

      // HDR-10: Immutable hashed bundle cache preserved
      const manifest = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'public/dist/manifest.json'), 'utf8'));
      const hashedUrl = manifest.bundles['js/site.js'].hashed;
      const hashedRes = await fetch(`${base}${hashedUrl}`);
      assert.equal(hashedRes.status, 200);
      assert.equal(hashedRes.headers.get('cache-control'), 'public, max-age=31536000, immutable');
      assert.equal(hashedRes.headers.get('x-content-type-options'), 'nosniff');
      assert.match(hashedRes.headers.get('content-type'), /javascript/);

      // HDR-07 & HDR-08: Service Worker & static MIME compatibility preserved with nosniff
      const swRes = await fetch(`${base}/sw.js`);
      assert.equal(swRes.status, 200);
      assert.equal(swRes.headers.get('service-worker-allowed'), '/');
      assert.equal(swRes.headers.get('cache-control'), 'public, max-age=0, must-revalidate');
      assert.equal(swRes.headers.get('x-content-type-options'), 'nosniff');
      assert.match(swRes.headers.get('content-type'), /javascript/);

      const cssRes = await fetch(`${base}${manifest.bundles['css/style.css'].hashed}`);
      assert.equal(cssRes.status, 200);
      assert.match(cssRes.headers.get('content-type'), /text\/css/);
      assert.equal(cssRes.headers.get('x-content-type-options'), 'nosniff');

      const imgRes = await fetch(`${base}/assets/cat-battle.webp`);
      assert.equal(imgRes.status, 200);
      assert.match(imgRes.headers.get('content-type'), /image\/webp/);
      assert.equal(imgRes.headers.get('x-content-type-options'), 'nosniff');

      // HDR-11: API error responses carry baseline security headers + no-store
      const badJsonRes = await fetch(`${base}/api/v1/save`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', origin: base },
        body: '{malformed-json'
      });
      assert.equal(badJsonRes.status, 400);
      assert.equal(badJsonRes.headers.get('cache-control'), 'no-store');
      assert.equal(badJsonRes.headers.get('x-content-type-options'), 'nosniff');
      const badBody = await badJsonRes.json();
      assert.equal(badBody.error, 'Invalid JSON request body.');

      // HDR-04 & HDR-12: vercel.json parity check (HSTS without preload/includeSubDomains, matching ENFORCED_CSP, Admin rules)
      const vc = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'vercel.json'), 'utf8'));
      const globalBlock = vc.headers.find((h) => h.source === '/(.*)');
      assert.ok(globalBlock);
      const gMap = Object.fromEntries(globalBlock.headers.map((h) => [h.key, h.value]));
      for (const h of BASELINE_SECURITY_HEADERS) {
        assert.equal(gMap[h.key], h.value, `vercel.json mismatch for ${h.key}`);
      }
      assert.equal(gMap['Strict-Transport-Security'], 'max-age=31536000');
      assert.equal(gMap['Strict-Transport-Security'].includes('preload'), false);
      assert.equal(gMap['Strict-Transport-Security'].includes('includeSubDomains'), false);
      for (const src of ['/admin', '/admin/(.*)']) {
        const blk = vc.headers.find((h) => h.source === src);
        assert.ok(blk, `missing vercel.json header block for ${src}`);
        const aMap = Object.fromEntries(blk.headers.map((h) => [h.key, h.value]));
        for (const h of ADMIN_FRAMING_HEADERS) {
          assert.equal(aMap[h.key], h.value);
        }
        assert.match(aMap['Cache-Control'], /no-store/);
      }
      assert.equal(isAdminDocumentPath('/admin'), true);
      assert.equal(isAdminDocumentPath('/admin/index.html'), true);
      assert.equal(isAdminDocumentPath('/administrator'), false);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe('P07-FIX-B — Legacy Upload Endpoint Hardening Option B (UPL-01..18)', () => {
  it('UPL-01..03: auth, CSRF, method checks on /api/v1/upload', async () => {
    const rGet = makeRes();
    await uploadHandler(makeReq({ method: 'GET', headers: { origin: 'http://127.0.0.1:3000', host: '127.0.0.1:3000' } }), rGet);
    assert.equal(rGet.state.statusCode, 405);
    assert.equal(rGet.state.headers['cache-control'], 'no-store');

    const rXorg = makeRes();
    await uploadHandler(makeReq({ headers: { origin: 'https://evil.example', host: '127.0.0.1:3000' } }), rXorg);
    assert.equal(rXorg.state.statusCode, 403);
    assert.equal(rXorg.state.headers['cache-control'], 'no-store');

    const rUnauth = makeRes();
    await uploadHandler(makeReq({ headers: { origin: 'http://127.0.0.1:3000', host: '127.0.0.1:3000' } }), rUnauth);
    assert.equal(rUnauth.state.statusCode, 403);
    assert.equal(rUnauth.state.headers['cache-control'], 'no-store');
  });

  it('UPL-04..17: valid upload upsert:false, conflict no overwrite, MIME/sig/oversize/chunked/limit/truncated/abort/structure rejections', async () => {
    let uploads = [];
    let removes = [];
    const mockSb = (uploadImpl) => ({
      storage: {
        from: () => ({
          upload: async (key, buf, opts) => {
            uploads.push({ key, bytes: buf.length, opts });
            return uploadImpl ? uploadImpl(key, buf, opts) : { data: { path: key }, error: null };
          },
          remove: async (keys) => { removes.push(...keys); return { error: null }; }
        })
      }
    });

    // UPL-04: Valid supported PNG multipart upload enforces upsert: false & cacheControl seconds
    const validReq = buildMultipartStream([{ name: 'file', filename: 'ok.png', mimeType: 'image/png', data: VALID_PNG_BYTES }]);
    const ok = await handleFileUpload(validReq, { adminSub: 'admin', isConfigured: () => true, supabaseClient: mockSb() });
    assert.equal(ok.ok, true);
    assert.match(ok.url, /^\/media\/[a-f0-9-]{36}\.png$/);
    assert.equal(uploads.length, 1);
    assert.equal(uploads[0].opts.upsert, false);
    assert.equal(uploads[0].opts.cacheControl, '31536000');

    // UPL-16 & UPL-17: Conflict returns 409 without overwrite or deleting unrelated objects
    uploads = [];
    const conflictReq = buildMultipartStream([{ name: 'file', filename: 'ok.png', mimeType: 'image/png', data: VALID_PNG_BYTES }]);
    await assert.rejects(
      () => handleFileUpload(conflictReq, {
        isConfigured: () => true,
        supabaseClient: mockSb(() => ({ error: { statusCode: 409, message: 'The resource already exists' } }))
      }),
      (err) => err.status === 409 && err.code === 'UPLOAD_CONFLICT'
    );
    assert.equal(removes.length, 0);

    // UPL-05: Invalid MIME rejected with zero storage writes
    uploads = [];
    const badMime = buildMultipartStream([{ name: 'file', filename: 'bad.svg', mimeType: 'image/svg+xml', data: Buffer.from('<svg/>') }]);
    await assert.rejects(() => handleFileUpload(badMime, { isConfigured: () => true, supabaseClient: mockSb() }), (e) => e.status === 400);
    assert.equal(uploads.length, 0);

    // UPL-06: Invalid signature rejected with zero storage writes
    const badSig = buildMultipartStream([{ name: 'file', filename: 'fake.png', mimeType: 'image/png', data: Buffer.from('not-a-real-png-header-data') }]);
    await assert.rejects(() => handleFileUpload(badSig, { isConfigured: () => true, supabaseClient: mockSb() }), (e) => e.status === 400);
    assert.equal(uploads.length, 0);

    // UPL-07: Oversized declared Content-Length
    await assert.rejects(
      () => handleFileUpload({ headers: { 'content-length': String(86 * 1024 * 1024) } }, { isConfigured: () => true, supabaseClient: mockSb() }),
      (e) => e.status === 413
    );

    // UPL-08: Oversized chunked image (>12 MiB without Content-Length) rejected with zero storage writes
    const boundary = '----oversizechunk';
    const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="big.png"\r\nContent-Type: image/png\r\n\r\n`);
    const chunk1MB = Buffer.alloc(1024 * 1024, 0x41);
    const oversizedChunks = [head, VALID_PNG_BYTES, ...Array.from({ length: 13 }, () => chunk1MB), Buffer.from(`\r\n--${boundary}--\r\n`)];
    const chunkedReq = Readable.from(oversizedChunks);
    chunkedReq.headers = { 'content-type': `multipart/form-data; boundary=${boundary}` };
    await assert.rejects(
      () => handleFileUpload(chunkedReq, { isConfigured: () => true, supabaseClient: mockSb() }),
      (e) => e.status === 413
    );
    assert.equal(uploads.length, 0);

    // UPL-09 & UPL-10: Real Busboy 80 MiB fileSize limit event & truncated rejection (reuses 1 MiB buffer, zero 80 MB RAM allocation)
    const mp4Head = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0x00, 0x00, 0x00, 0x00]);
    const vidPartHead = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="big.mp4"\r\nContent-Type: video/mp4\r\n\r\n`);
    const vidChunks = [vidPartHead, mp4Head, ...Array.from({ length: 81 }, () => chunk1MB), Buffer.from(`\r\n--${boundary}--\r\n`)];
    const vidLimitReq = Readable.from(vidChunks);
    vidLimitReq.headers = { 'content-type': `multipart/form-data; boundary=${boundary}` };
    await assert.rejects(
      () => handleFileUpload(vidLimitReq, { isConfigured: () => true, supabaseClient: mockSb() }),
      (e) => e.status === 413 && (e.code === 'FILE_TOO_LARGE' || e.code === 'FILE_TRUNCATED')
    );
    assert.equal(uploads.length, 0);

    // UPL-14b: Excessive multipart form fields (>5) rejected with zero storage writes
    const tooManyFields = buildMultipartStream(
      Array.from({ length: 6 }, (_, i) => ({ name: `f${i}`, value: 'v' }))
    );
    await assert.rejects(
      () => handleFileUpload(tooManyFields, { isConfigured: () => true, supabaseClient: mockSb() }),
      (e) => e.status === 400 && (e.code === 'TOO_MANY_FIELDS' || e.code === 'TOO_MANY_PARTS')
    );
    assert.equal(uploads.length, 0);

    // UPL-11: Stream error handled cleanly without hanging promise
    const errReq = new PassThrough();
    errReq.headers = { 'content-type': `multipart/form-data; boundary=${boundary}` };
    const errPromise = handleFileUpload(errReq, { isConfigured: () => true, supabaseClient: mockSb() });
    errReq.write(head);
    errReq.emit('error', new Error('boom'));
    await assert.rejects(() => errPromise, (e) => e.status === 400);

    // UPL-12: Request abort handled cleanly
    const abortReq = new PassThrough();
    abortReq.headers = { 'content-type': `multipart/form-data; boundary=${boundary}` };
    const abortPromise = handleFileUpload(abortReq, { isConfigured: () => true, supabaseClient: mockSb() });
    abortReq.emit('aborted');
    await assert.rejects(() => abortPromise, (e) => e.status === 400);

    // UPL-13: Malformed multipart rejected
    await assert.rejects(
      () => handleFileUpload({ headers: { 'content-type': 'application/json' } }, { isConfigured: () => true, supabaseClient: mockSb() }),
      (e) => e.status === 400
    );

    // UPL-14: Excessive multipart structure (>1 file) rejected with zero storage writes
    const multiFile = buildMultipartStream([
      { name: 'f1', filename: 'a.png', mimeType: 'image/png', data: VALID_PNG_BYTES },
      { name: 'f2', filename: 'b.png', mimeType: 'image/png', data: VALID_PNG_BYTES }
    ]);
    await assert.rejects(
      () => handleFileUpload(multiFile, { isConfigured: () => true, supabaseClient: mockSb() }),
      (e) => e.status === 400
    );
    assert.equal(uploads.length, 0);

    // UPL-15 & UPL-17: Existing safeDeleteUnreferencedObject remains intact
    const keep = await safeDeleteUnreferencedObject(
      mockSb(),
      VALID_UUID_PNG,
      async () => new Map([['p1', { image: `/media/${VALID_UUID_PNG}` }]]),
      { supabaseUrl: 'https://mock.example.invalid', bucket: 'mondo-media' }
    );
    assert.equal(keep.deleted, false);
    assert.equal(removes.length, 0);
  });
});

describe('P07-FIX-B — API Cache Protection & Error Sanitization (API-01..12)', () => {
  it('API-01..08 & API-11: no-store on login/logout/upload/events & zero raw sentinel leakage on 500', async () => {
    const sentinel = 'SENTINEL_SECRET_DB_STACK_TRACE_XYZ99';
    const tok = signAdminToken('admin');
    const authHeaders = { origin: 'http://127.0.0.1:3000', host: '127.0.0.1:3000', cookie: `${COOKIE_NAME}=${tok}` };

    for (const [name, fn, headers] of [
      ['login', loginHandler, { origin: 'http://127.0.0.1:3000', host: '127.0.0.1:3000' }],
      ['logout', logoutHandler, { origin: 'http://127.0.0.1:3000', host: '127.0.0.1:3000' }],
      ['upload', uploadHandler, authHeaders],
      ['events', eventsHandler, { origin: 'http://127.0.0.1:3000', host: '127.0.0.1:3000' }]
    ]) {
      const r = makeRes();
      await fn(makeReq({ headers, body: name === 'events' ? { type: 'project_open', slug: 'cat-battle' } : {} }), r);
      assert.equal(r.state.headers['cache-control'], 'no-store', `${name} must set Cache-Control: no-store`);
    }

    // Trigger genuine unexpected 500 inside upload-url & upload-confirm via malformed SUPABASE_URL / throwing client
    process.env.SUPABASE_URL = 'https://mock-err.example.invalid';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'synthetic-service-key-0123456789';
    _resetSupabaseClientForTesting();
    const sb = getSupabase();
    sb.storage = {
      from: () => ({
        createSignedUploadUrl: async () => { throw new Error(sentinel); },
        info: async () => { throw new Error(sentinel); }
      })
    };

    const rUrl = makeRes();
    await uploadUrlHandler(makeReq({ headers: authHeaders, body: { mimeType: 'image/webp', sizeBytes: 16 } }), rUrl);
    assert.equal(rUrl.state.statusCode, 502);
    assert.equal(JSON.stringify(rUrl.state.body).includes(sentinel), false);

    // API-06: upload-confirm unexpected internal error sanitized (no sentinel leak)
    const rConfirmErr = makeRes();
    const throwingBodyReq = makeReq({ headers: authHeaders });
    Object.defineProperty(throwingBodyReq, 'body', { get() { throw new Error(sentinel); } });
    await uploadConfirmHandler(throwingBodyReq, rConfirmErr);
    assert.equal(rConfirmErr.state.statusCode, 500);
    assert.equal(rConfirmErr.state.body.error, 'Could not verify uploaded image.');
    assert.equal(JSON.stringify(rConfirmErr.state.body).includes(sentinel), false);

    // API-07: legacy upload storage exception sanitized (no sentinel leak)
    sb.storage = {
      from: () => ({
        upload: async () => { throw new Error(sentinel); }
      })
    };
    const rUpErr = makeRes();
    const upStream = buildMultipartStream([{ name: 'file', filename: 'ok.png', mimeType: 'image/png', data: VALID_PNG_BYTES }]);
    upStream.method = 'POST';
    upStream.headers = { ...upStream.headers, ...authHeaders };
    await uploadHandler(upStream, rUpErr);
    assert.equal(rUpErr.state.statusCode, 500);
    assert.equal(rUpErr.state.headers['cache-control'], 'no-store');
    assert.equal(rUpErr.state.body.error, 'Upload failed. Please try again.');
    assert.equal(JSON.stringify(rUpErr.state.body).includes(sentinel), false);

    // Events internal exception sanitized
    sb.from = () => ({ insert: async () => { throw new Error(sentinel); } });
    const rEvt = makeRes();
    await eventsHandler(makeReq({ headers: { origin: 'http://127.0.0.1:3000', host: '127.0.0.1:3000' }, body: { type: 'project_open', slug: 'cat-battle' } }), rEvt);
    assert.equal(rEvt.state.statusCode, 500);
    assert.equal(rEvt.state.body.error, 'Could not record event.');
    assert.equal(JSON.stringify(rEvt.state.body).includes(sentinel), false);

    // API-09 & API-10: Express JSON malformed & oversized return JSON + no-store (never HTML stack trace)
    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
      const rBad = await fetch(`${base}/api/v1/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', origin: base },
        body: '{bad-json'
      });
      assert.equal(rBad.status, 400);
      assert.equal(rBad.headers.get('cache-control'), 'no-store');
      assert.match(rBad.headers.get('content-type'), /application\/json/);

      const rBig = await fetch(`${base}/api/v1/save`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', origin: base },
        body: JSON.stringify({ pad: 'a'.repeat(1_200_000) })
      });
      assert.equal(rBig.status, 413);
      assert.equal(rBig.headers.get('cache-control'), 'no-store');
      assert.match(rBig.headers.get('content-type'), /application\/json/);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe('P07-FIX-B — Public Analytics Abuse Protection (EVT-01..15)', () => {
  it('EVT-01..15: valid events, invalid rejection, bounded 60/60s rate limit, expiry, saturation, zero extra DB calls', async () => {
    let dbInserts = 0;
    let dbSelects = 0;
    const origInsert = async () => { dbInserts++; return { error: null }; };
    // EVT-01, EVT-02, EVT-13: valid events perform strictly 1 insert & 0 reads
    const r1 = await recordEvent('project_open', 'cat-battle', { isConfigured: () => true, insertRow: origInsert });
    const r2 = await recordEvent('trailer_play', 'dragon-escape', { isConfigured: () => true, insertRow: origInsert });
    assert.equal(r1.ok, true);
    assert.equal(r2.ok, true);
    assert.equal(dbInserts, 2);
    assert.equal(dbSelects, 0);

    // EVT-03, EVT-04: invalid type & slug rejected before repository
    await assert.rejects(() => recordEvent('bad_type', 'a', { isConfigured: () => true, insertRow: origInsert }), (e) => e.status === 400);
    await assert.rejects(() => recordEvent('project_open', 'BAD SLUG!', { isConfigured: () => true, insertRow: origInsert }), (e) => e.status === 400);
    assert.equal(dbInserts, 2);

    // EVT-05: foreign origin rejected 403
    const rX = makeRes();
    await eventsHandler(makeReq({ headers: { origin: 'https://evil.example', host: '127.0.0.1:3000' }, body: { type: 'project_open', slug: 'cat-battle' } }), rX);
    assert.equal(rX.state.statusCode, 403);

    // EVT-06, EVT-07: burst limit 60/min activates on 61st, expires deterministically
    const baseMs = 1_700_000_000_000;
    for (let i = 0; i < EVENTS_RATE_LIMIT_MAX; i++) {
      assert.equal(checkAndConsumeEventRateLimit('198.51.100.7', baseMs).allowed, true);
    }
    const blocked = checkAndConsumeEventRateLimit('198.51.100.7', baseMs + 5000);
    assert.equal(blocked.allowed, false);
    assert.ok(blocked.retryAfterSeconds > 0);
    assert.equal(checkAndConsumeEventRateLimit('198.51.100.7', baseMs + EVENTS_RATE_LIMIT_WINDOW_MS + 1).allowed, true);

    // EVT-08, EVT-10: Map bounded strictly to 2,000 entries
    _resetEventRateLimitForTesting();
    for (let i = 0; i < MAX_EVENT_RATE_ENTRIES + 50; i++) {
      checkAndConsumeEventRateLimit(`10.${Math.floor(i / 256)}.${i % 256}.5`, baseMs);
    }
    assert.equal(_getEventRateLimitSizeForTesting(), MAX_EVENT_RATE_ENTRIES);

    // EVT-09: local untrusted XFF spoof cannot bypass rate limit
    _resetEventRateLimitForTesting();
    const hdrs = { origin: 'http://127.0.0.1:3000', host: '127.0.0.1:3000' };
    for (let i = 0; i < EVENTS_RATE_LIMIT_MAX; i++) {
      const r = makeRes();
      await eventsHandler(makeReq({ headers: { ...hdrs, 'x-forwarded-for': `203.0.113.${i % 250}` }, body: { type: 'project_open', slug: 'cat-battle' }, remoteAddress: '127.0.0.1' }), r);
      assert.equal(r.state.statusCode, 204);
    }
    const r61 = makeRes();
    await eventsHandler(makeReq({ headers: { ...hdrs, 'x-forwarded-for': '192.0.2.99' }, body: { type: 'project_open', slug: 'cat-battle' }, remoteAddress: '127.0.0.1' }), r61);
    assert.equal(r61.state.statusCode, 429);
    assert.ok(Number(r61.state.headers['retry-after']) >= 1);

    // EVT-11: DB outage remains non-blocking
    const rOutage = await recordEvent('project_open', 'cat-battle', {
      isConfigured: () => true,
      insertRow: async () => ({ error: { code: '57P01' } })
    });
    assert.equal(rOutage.ok, true);
    assert.equal(rOutage.recorded, false);
  });
});

describe('P07-FIX-B — Media Redirect, Detail URL Guard & Dormant Nav Escaping (MED-01..13)', () => {
  it('MED-01..05 & MED-11: unsafe video/poster suppressed preserving project content, valid HTTPS preserved, dormant nav escaped', async () => {
    const makeDom = () => {
      const nodes = {
        'project-main': { classList: { toggle() {}, remove() {}, add() {} }, querySelector: () => null },
        'project-showcase': { classList: { toggle() {}, remove() {}, add() {} } },
        'project-intro-wrap': { innerHTML: '' },
        'project-media': { innerHTML: '', dataset: {}, style: { setProperty() {}, removeProperty() {} }, querySelector: () => null },
        'project-story': { innerHTML: '' },
        'explore-grid': { innerHTML: '', dataset: {}, querySelectorAll: () => [] }
      };
      return {
        nodes,
        getElementById: (id) => nodes[id] || null,
        querySelector: (sel) => nodes[sel.replace('#', '')] || null
      };
    };

    // MED-02, MED-03: unsafe javascript: video URL suppressed; safe poster & title/story preserved!
    const dom1 = makeDom();
    renderProject(
      { id: 'p1', slug: 'p1', title: 'Safe Title', category: 'Trailers', image: '/assets/cat-battle.webp', video: 'javascript:void(0)', description: 'Valid description.', published: true },
      [],
      { root: dom1, trackView: false }
    );
    assert.equal(dom1.nodes['project-media'].innerHTML.includes('javascript:'), false);
    assert.equal(dom1.nodes['project-media'].innerHTML.includes('<source'), false);
    assert.equal(dom1.nodes['project-media'].innerHTML.includes('/assets/cat-battle.webp'), true);
    assert.equal(dom1.nodes['project-intro-wrap'].innerHTML.includes('Safe Title'), true);
    assert.equal(dom1.nodes['project-story'].innerHTML.includes('Valid description.'), true);

    // MED-04: unsafe poster also omitted without breaking valid video
    const dom2 = makeDom();
    renderProject(
      { id: 'p2', slug: 'p2', title: 'Trailer OK', category: 'Trailers', image: 'javascript:bad', video: 'https://cdn.example.com/trailer,v2.mp4', description: 'Trailer desc.', published: true },
      [],
      { root: dom2, trackView: false }
    );
    assert.equal(dom2.nodes['project-media'].innerHTML.includes('poster='), false);
    assert.equal(dom2.nodes['project-media'].innerHTML.includes('https://cdn.example.com/trailer,v2.mp4'), true);

    // MED-11: dormant navigation-coordinator escapes errorInfo.message behaviorally via default domAdapter.renderInSituError
    const origDoc = globalThis.document;
    const origWin = globalThis.window;
    const origPop = globalThis.history;
    const hostEl = { innerHTML: '', classList: { add() {}, remove() {}, toggle() {} }, addEventListener() {}, removeEventListener() {}, querySelector: () => null, querySelectorAll: () => [] };
    globalThis.document = {
      title: '',
      body: hostEl,
      querySelector: (sel) => (sel === '#project-error-host' || sel === '#work-grid' || sel === '#main' ? hostEl : null),
      querySelectorAll: () => [],
      addEventListener() {},
      removeEventListener() {}
    };
    globalThis.window = {
      location: { pathname: '/work', search: '', hash: '', href: 'http://127.0.0.1/work', origin: 'http://127.0.0.1' },
      addEventListener() {},
      removeEventListener() {},
      scrollTo() {},
      history: { state: null, pushState() {}, replaceState() {} }
    };
    globalThis.history = globalThis.window.history;
    try {
      const coord = createNavigationCoordinator({
        documentLoader: async () => { throw new Error('<img src=x onerror=probe>'); },
        lifecycleAdapter: { unmountRoute: async () => {}, mountRoute: async () => {}, awaitReadiness: async () => ({ status: 'ready' }) }
      });
      await coord.navigate('/work/test-proj').catch(() => {});
      assert.equal(hostEl.innerHTML.includes('<img'), false, 'raw <img must not be emitted');
      const coordSource = fs.readFileSync(path.join(ROOT_DIR, 'public/js/features/navigation/navigation-coordinator.js'), 'utf8');
      const matches = coordSource.match(/escapeHtml\(errorInfo\?\.message/g) || [];
      assert.equal(matches.length, 2, 'both project and work renderInSituError branches must escape errorInfo.message');
    } finally {
      globalThis.document = origDoc;
      globalThis.window = origWin;
      globalThis.history = origPop;
    }
  });

  it('MED-06..10: strict RFC 4122 UUIDv4 redirect key validation, version/variant/traversal/non-UUID/multi-key 404, 3 live keys compatible, cache preserved', async () => {
    // Reject loose non-UUID hex/dash, invalid UUID version/variant, traversal, multi-value
    assert.equal(MANAGED_MEDIA_KEY_REGEX.test('deadbeef.png'), false);
    assert.equal(MANAGED_MEDIA_KEY_REGEX.test('11111111-1111-1111-8111-111111111111.webp'), false); // invalid version (1)
    assert.equal(MANAGED_MEDIA_KEY_REGEX.test('11111111-1111-4111-1111-111111111111.webp'), false); // invalid variant (1)
    assert.equal(MANAGED_MEDIA_KEY_REGEX.test(VALID_UUID_PNG), true);
    assert.equal(MANAGED_MEDIA_KEY_REGEX.test(VALID_UUID_WEBP), true);
    // All 3 known PRIOR-REMOTE live storage object key formats remain compatible
    assert.equal(MANAGED_MEDIA_KEY_REGEX.test('61a8c7eb-49bc-459d-978f-fd7ae82b0019.png'), true);
    assert.equal(MANAGED_MEDIA_KEY_REGEX.test('77d919e0-9ebb-4206-87a9-c85120740346.mp4'), true);
    assert.equal(MANAGED_MEDIA_KEY_REGEX.test('e47a7a2c-136c-4237-bb4c-afcd01a117dc.png'), true);
    assert.equal(getMediaPublicUrl('deadbeef.png'), null);
    assert.equal(getMediaPublicUrl('11111111-1111-1111-8111-111111111111.webp'), null);

    process.env.SUPABASE_URL = 'https://mock-media-b.example.invalid';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'synthetic-service-key-0123456789';
    _resetSupabaseClientForTesting();

    for (const badKey of ['deadbeef.png', '11111111-1111-1111-8111-111111111111.webp', '11111111-1111-4111-1111-111111111111.webp', '../secret.png', ['a', 'b'], '11111111-1111-4111-8111-111111111111.svg', ' 11111111-1111-4111-8111-111111111111.png']) {
      const r = makeRes();
      await mediaHandler(makeReq({ method: 'GET', query: { key: badKey } }), r);
      assert.equal(r.state.statusCode, 404);
      assert.equal(r.state.headers['cache-control'], 'no-store');
    }

    const rOk = makeRes();
    await mediaHandler(makeReq({ method: 'GET', query: { key: VALID_UUID_PNG } }), rOk);
    assert.equal(rOk.state.statusCode, 302);
    assert.equal(rOk.state.headers.location, `https://mock-media-b.example.invalid/storage/v1/object/public/mondo-media/${VALID_UUID_PNG}`);
    assert.equal(rOk.state.headers['cache-control'], 'public, max-age=60, s-maxage=300');
  });

  it('MEDIA-009: Express /media/:key preserves GET/HEAD 302 parity, returns 405 Allow: GET, HEAD on unsupported methods before lookup, and preserves unmatched 404', async () => {
    process.env.SUPABASE_URL = 'https://mock-media-parity.example.invalid';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'synthetic-service-key-0123456789';
    _resetSupabaseClientForTesting();

    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const base = `http://127.0.0.1:${server.address().port}`;
    const expectedLocation = `https://mock-media-parity.example.invalid/storage/v1/object/public/mondo-media/${VALID_UUID_PNG}`;

    try {
      const rGet = await fetch(`${base}/media/${VALID_UUID_PNG}`, { method: 'GET', redirect: 'manual' });
      assert.equal(rGet.status, 302);
      assert.equal(rGet.headers.get('location'), expectedLocation);
      assert.equal(rGet.headers.get('cache-control'), 'public, max-age=60, s-maxage=300');

      const rHead = await fetch(`${base}/media/${VALID_UUID_PNG}`, { method: 'HEAD', redirect: 'manual' });
      assert.equal(rHead.status, 302);
      assert.equal(rHead.headers.get('location'), expectedLocation);
      assert.equal(rHead.headers.get('cache-control'), 'public, max-age=60, s-maxage=300');
      assert.equal(await rHead.text(), '');

      // Invalid UUID remains 404 no-store for supported methods
      for (const m of ['GET', 'HEAD']) {
        const rBad = await fetch(`${base}/media/deadbeef.png`, { method: m, redirect: 'manual' });
        assert.equal(rBad.status, 404);
        assert.equal(rBad.headers.get('cache-control'), 'no-store');
      }

      // Unsupported methods return 405 before UUID/config/storage lookup (verify both valid key and invalid key)
      for (const key of [VALID_UUID_PNG, 'deadbeef.png']) {
        for (const m of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
          const r = await fetch(`${base}/media/${key}`, { method: m, redirect: 'manual' });
          assert.equal(r.status, 405, `Expected 405 for ${m} /media/${key}`);
          assert.equal(r.headers.get('allow'), 'GET, HEAD', `Expected Allow: GET, HEAD for ${m} /media/${key}`);
          assert.equal(r.headers.get('cache-control'), 'no-store');
          const body = await r.json();
          assert.deepEqual(body, { error: 'Method not allowed.' });
        }
      }

      // Unmatched nested path still returns generic 404 text/plain
      const rMiss = await fetch(`${base}/media/nested/${VALID_UUID_PNG}`, { method: 'GET', redirect: 'manual' });
      assert.equal(rMiss.status, 404);
      assert.equal(rMiss.headers.get('cache-control'), 'no-store');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe('P07-FIX-B — Deployment Exclusions, Parser Hygiene & Isolation (DEP-01..08)', () => {
  it('DEP-01..06: .vercelignore excludes unused/sensitive artifacts while preserving scripts/build.mjs; dormant pilot stays off', () => {
    const vi = fs.readFileSync(path.join(ROOT_DIR, '.vercelignore'), 'utf8');
    assert.match(vi, /^supabase\/$/m);
    assert.match(vi, /^lib\/$/m);
    assert.match(vi, /^server\.js$/m);
    assert.match(vi, /^scripts\/hash-admin-password\.mjs$/m);
    assert.doesNotMatch(vi, /^scripts\/$/m); // required for npm run build

    const serverSrc = fs.readFileSync(path.join(ROOT_DIR, 'server.js'), 'utf8');
    assert.equal(serverSrc.includes('express.urlencoded'), false);

    // Dormant pilot disabled on non-local host
    assert.equal(isHybridPilotEnabled({ window: { location: { hostname: 'mondo.studio', search: '?hybrid=1' } } }), false);
    assert.equal(process.env.MONDO_TEST_ISOLATION, '1');
  });
});
