import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { defaultSettings } from '../src/config/defaults.js';
import { TEST_PROJECTS as defaultProjects } from './fixtures/projects.fixture.js';
import { getSupabase, _resetSupabaseClientForTesting } from '../src/config/supabase.js';
import { safeUrl, mediaUrl } from '../src/schemas/common.js';
import {
  packageSchema,
  settingsSchema,
  isValidDiscordStudioUrl as isValidDiscordServer,
  isValidXStudioUrl as isValidXServer
} from '../src/schemas/settings.schema.js';
import {
  findStudioSettings,
  normalizeLegacyStudioLinksForRead
} from '../src/repositories/settings.repository.js';
import { getSettings, saveSettings as saveSettingsService } from '../src/services/settings.service.js';
import {
  normalizePackageFeatures,
  renderPackagesTab
} from '../public/js/features/admin/packages/packages-tab.js';
import { createAdminStore } from '../public/js/features/admin/state.js';
import {
  DEFAULT_X_URL,
  DEFAULT_DISCORD_URL,
  isValidDiscordStudioUrl as isValidDiscordClient,
  isValidXStudioUrl as isValidXClient,
  updateFooterSocials
} from '../public/js/shared/footer-socials.js';
import {
  isValidDiscordContactUrl,
  updateCentralDiscordCta
} from '../public/js/features/home/home-page.js';
import {
  loadPublicContent,
  adminLogin,
  checkSession,
  adminLogout,
  saveProject,
  reorderProjects,
  saveSettings,
  uploadMedia
} from '../public/js/shared/api.js';

function withMockSupabase(mondoSettingsFactory, fn) {
  const origUrl = process.env.SUPABASE_URL;
  const origKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  process.env.SUPABASE_URL = 'https://mock-p03-fix-b.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'mock-service-role-key-p03-fix-b';
  _resetSupabaseClientForTesting();

  const client = getSupabase();
  let writeCount = 0;
  client.from = (table) => {
    if (table === 'mondo_settings') {
      return mondoSettingsFactory({
        onWrite() {
          writeCount += 1;
        }
      });
    }
    throw new Error(`Unexpected table query: ${table}`);
  };

  return Promise.resolve()
    .then(() => fn({ getWriteCount: () => writeCount }))
    .finally(() => {
      if (origUrl !== undefined) process.env.SUPABASE_URL = origUrl;
      else delete process.env.SUPABASE_URL;
      if (origKey !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = origKey;
      else delete process.env.SUPABASE_SERVICE_ROLE_KEY;
      _resetSupabaseClientForTesting();
    });
}

function mockFetchResponse({ status = 200, body = '', contentType = 'application/json' } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (k) => (String(k).toLowerCase() === 'content-type' ? contentType : null)
    },
    async text() {
      return body;
    },
    async json() {
      return JSON.parse(body);
    }
  };
}

describe('MONDO P03-FIX-B — Admin Validation & Error Contracts', () => {
  // ===========================================================================
  // LOGIC-006: PACKAGE FEATURE TEXTAREA NORMALIZATION
  // ===========================================================================

  it('LOGIC-006: normalizes LF/CRLF, leading/trailing/multiple blank lines, preserves order & duplicates, and enforces min(1)', () => {
    // Normal features
    assert.deepEqual(
      normalizePackageFeatures('3 distinct thumbnail concepts\nExport-ready images\nCreative direction & review'),
      ['3 distinct thumbnail concepts', 'Export-ready images', 'Creative direction & review']
    );

    // Trailing newline, leading blank lines, multiple blank/whitespace lines, CRLF, surrounding spaces
    assert.deepEqual(
      normalizePackageFeatures('\r\n\n  First deliverable  \r\n   \r\n\t\nSecond — 4K master\r\n\n'),
      ['First deliverable', 'Second — 4K master']
    );

    // Duplicate non-empty entries and order preserved
    const withDupes = normalizePackageFeatures('Weekly sync\nAsset pack\nWeekly sync\n');
    assert.deepEqual(withDupes, ['Weekly sync', 'Asset pack', 'Weekly sync']);

    // All-empty / whitespace-only input produces [] and is rejected by packageSchema (min(1) intact)
    const allBlank = normalizePackageFeatures('  \r\n\t\n   ');
    assert.deepEqual(allBlank, []);
    const invalidPkg = { ...defaultSettings.packages[0], features: allBlank };
    assert.equal(packageSchema.safeParse(invalidPkg).success, false);

    // Round-trip save/load semantics across renderPackagesTab -> settingsSchema
    const settingsCopy = structuredClone(defaultSettings);
    const store = createAdminStore({ tab: 'Packages', settings: settingsCopy });
    let capturedInputHandler = null;
    const fakeTextarea = {
      addEventListener(type, fn) {
        if (type === 'input') capturedInputHandler = fn;
      }
    };
    const fakeArticle = {
      getAttribute: (n) => (n === 'data-idx' ? '0' : null),
      querySelector: (sel) => (sel === '.pkg-features' ? fakeTextarea : null)
    };
    const fakeContainer = {
      innerHTML: '',
      querySelector: () => null,
      querySelectorAll: (sel) => (sel === '.package-editor' ? [fakeArticle] : [])
    };

    renderPackagesTab(fakeContainer, store);
    assert.equal(typeof capturedInputHandler, 'function');

    capturedInputHandler({
      target: {
        value: '\r\n  3 distinct thumbnail concepts \r\n\r\nExport-ready images\n  \nCreative direction & review\r\n'
      }
    });

    assert.deepEqual(store.getState().settings.packages[0].features, [
      '3 distinct thumbnail concepts',
      'Export-ready images',
      'Creative direction & review'
    ]);
    const parsed = settingsSchema.safeParse(store.getState().settings);
    assert.equal(parsed.success, true);

    // Reloaded textarea join -> normalize round-trip
    const reloadedText = parsed.data.packages[0].features.join('\n');
    assert.deepEqual(normalizePackageFeatures(reloadedText), parsed.data.packages[0].features);
  });

  // ===========================================================================
  // LOGIC-007: STUDIO URL VALIDATION ALIGNMENT & READ-SAFE LEGACY FALLBACK
  // ===========================================================================

  it('LOGIC-007: enforces aligned HTTPS & destination rules across server schema and public UI while preserving valid & empty values', () => {
    const validDiscordUrls = [
      'https://discord.gg/mondo-studio',
      'https://discord.com/users/1156746551968923648',
      'https://discord.com/invite/mondo',
      'https://www.discord.com/invite/mondo'
    ];
    for (const url of validDiscordUrls) {
      assert.equal(isValidDiscordServer(url), true, `Expected server valid Discord URL: ${url}`);
      assert.equal(isValidDiscordClient(url), true, `Expected footer valid Discord URL: ${url}`);
      assert.equal(isValidDiscordContactUrl(url), true, `Expected CTA valid Discord URL: ${url}`);
      assert.equal(
        settingsSchema.safeParse({ ...defaultSettings, discordUrl: url }).success,
        true,
        `settingsSchema should accept ${url}`
      );
    }

    const validXUrls = [
      'https://x.com/gfx_ozai',
      'https://www.x.com/mondo_studio',
      'https://twitter.com/gfx_ozai',
      'https://www.twitter.com/mondo_studio'
    ];
    for (const url of validXUrls) {
      assert.equal(isValidXServer(url), true, `Expected server valid X URL: ${url}`);
      assert.equal(isValidXClient(url), true, `Expected footer valid X URL: ${url}`);
      assert.equal(
        settingsSchema.safeParse({ ...defaultSettings, xUrl: url }).success,
        true,
        `settingsSchema should accept ${url}`
      );
    }

    // Optional empty values (and whitespace trimmed to '') are accepted by schema and fall back safely in public UI
    const emptyParsed = settingsSchema.safeParse({ ...defaultSettings, discordUrl: '   ', xUrl: '' });
    assert.equal(emptyParsed.success, true);
    assert.equal(emptyParsed.data.discordUrl, '');
    assert.equal(emptyParsed.data.xUrl, '');

    // Rejected cases: legacy HTTP, bare Discord/X roots, credentials, deceptive hostnames, unsafe schemes, malformed
    const invalidDiscordUrls = [
      'http://discord.gg/mondo-studio',
      'http://discord.com/users/1156746551968923648',
      'https://discord.com',
      'https://discord.com/',
      'https://discord.com///',
      'https://discord.gg/',
      'https://www.discord.com/',
      'https://discord.com/?invite=mondo',
      'https://discord.com/#contact',
      'https://user:pass@discord.gg/mondo',
      'https://admin@discord.com/users/123',
      'https://discord.com.evil.com/invite/mondo',
      'https://evil-discord.com/users/123',
      'https://discord.gg.attacker.io/mondo',
      'https://sub.discord.com/invite/mondo',
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'not-a-valid-url'
    ];
    for (const bad of invalidDiscordUrls) {
      assert.equal(isValidDiscordServer(bad), false, `Server must reject Discord URL: ${bad}`);
      assert.equal(isValidDiscordClient(bad), false, `Footer must reject Discord URL: ${bad}`);
      assert.equal(isValidDiscordContactUrl(bad), false, `CTA must reject Discord URL: ${bad}`);
      assert.equal(
        settingsSchema.safeParse({ ...defaultSettings, discordUrl: bad }).success,
        false,
        `settingsSchema must reject Discord URL: ${bad}`
      );
    }

    const invalidXUrls = [
      'http://x.com/gfx_ozai',
      'http://twitter.com/gfx_ozai',
      'https://x.com',
      'https://x.com/',
      'https://twitter.com/',
      'https://user:pass@x.com/gfx_ozai',
      'https://x.com.evil.com/gfx_ozai',
      'https://evil-twitter.com/gfx_ozai',
      'https://sub.x.com/gfx_ozai',
      'javascript:alert(1)',
      'ftp://x.com/gfx_ozai',
      'not-a-valid-url'
    ];
    for (const bad of invalidXUrls) {
      assert.equal(isValidXServer(bad), false, `Server must reject X URL: ${bad}`);
      assert.equal(isValidXClient(bad), false, `Footer must reject X URL: ${bad}`);
      assert.equal(
        settingsSchema.safeParse({ ...defaultSettings, xUrl: bad }).success,
        false,
        `settingsSchema must reject X URL: ${bad}`
      );
    }

    // Both public renderers fall back safely on deceptive / bare-root / HTTP links
    const footerNode = { innerHTML: '', hidden: false, removeAttribute() {} };
    updateFooterSocials(
      {
        xUrl: 'https://x.com.evil.com/phish',
        discordUrl: 'https://discord.com/'
      },
      { querySelector: (sel) => (sel === '.footer-social-links' ? footerNode : null) }
    );
    assert.match(footerNode.innerHTML, new RegExp(`href="${DEFAULT_X_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`));
    assert.match(footerNode.innerHTML, new RegExp(`href="${DEFAULT_DISCORD_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`));

    const ctaNode = { innerHTML: '', querySelector: () => null };
    updateCentralDiscordCta(
      { discordUrl: 'https://discord.com.evil.com/invite/mondo' },
      { getElementById: (id) => (id === 'contact-mondo' ? ctaNode : null) }
    );
    assert.match(ctaNode.innerHTML, new RegExp(`href="${DEFAULT_DISCORD_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`));

    // Unrelated project mediaUrl contract remains completely unchanged
    assert.equal(safeUrl.safeParse('http://example.com').success, false);
    assert.equal(safeUrl.safeParse('https://example.com').success, true);
    assert.equal(mediaUrl.safeParse('/assets/rainbow-orchard.webp').success, true);
    assert.equal(mediaUrl.safeParse('/media/123e4567-e89b-12d3-a456-426614174000.mp4').success, true);
    assert.equal(mediaUrl.safeParse('https://cdn.example.com/trailer.mp4').success, true);
    assert.equal(mediaUrl.safeParse('http://cdn.example.com/trailer.mp4').success, false);
  });

  it('LOGIC-007: read-time normalization preserves custom packages/FAQs without mutating raw object or writing to DB, while new writes strictly reject', async () => {
    const legacyStoredRow = {
      ...structuredClone(defaultSettings),
      email: 'studio@mondo.example',
      xUrl: 'http://x.com/legacy_http_handle',
      discordUrl: 'https://discord.com/',
      tagline: 'Custom persisted studio tagline from database.',
      packages: [
        {
          id: 'custom-retainer',
          name: 'CUSTOM RETAINER',
          subtitle: 'Persisted custom package',
          price: '$4,500',
          cadence: 'per month',
          features: ['Custom weekly thumbnails', 'Custom launch trailer'],
          monthly: true,
          highlighted: true
        }
      ],
      faqs: [
        {
          question: 'Custom persisted FAQ question?',
          answer: 'Custom persisted FAQ answer.'
        }
      ]
    };

    // Snapshot to prove zero mutation of raw fetched object
    const rawBefore = structuredClone(legacyStoredRow);

    await withMockSupabase(
      ({ onWrite }) => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: { data: legacyStoredRow }, error: null })
          })
        }),
        upsert: async () => {
          onWrite();
          return { error: null };
        },
        update: async () => {
          onWrite();
          return { error: null };
        },
        insert: async () => {
          onWrite();
          return { error: null };
        }
      }),
      async ({ getWriteCount }) => {
        // 1. Read path succeeds, normalizes ONLY invalid legacy links to '', and preserves custom content
        const loaded = await findStudioSettings();
        assert.ok(loaded);
        assert.equal(loaded.xUrl, '');
        assert.equal(loaded.discordUrl, '');
        assert.equal(loaded.email, 'studio@mondo.example');
        assert.equal(loaded.tagline, 'Custom persisted studio tagline from database.');
        assert.equal(loaded.packages.length, 1);
        assert.equal(loaded.packages[0].name, 'CUSTOM RETAINER');
        assert.equal(loaded.faqs.length, 1);
        assert.equal(loaded.faqs[0].question, 'Custom persisted FAQ question?');

        // 2. Raw fetched object was NOT mutated
        assert.deepEqual(legacyStoredRow, rawBefore);
        assert.equal(legacyStoredRow.xUrl, 'http://x.com/legacy_http_handle');
        assert.equal(legacyStoredRow.discordUrl, 'https://discord.com/');

        // 3. Zero unintended database writes during read
        assert.equal(getWriteCount(), 0);

        // 4. Write path strictly rejects legacy HTTP / bare Discord root / deceptive links with 400 and 0 writes
        for (const invalidWrite of [
          legacyStoredRow,
          { ...defaultSettings, xUrl: 'http://x.com/gfx_ozai' },
          { ...defaultSettings, discordUrl: 'http://discord.gg/mondo' },
          { ...defaultSettings, discordUrl: 'https://discord.com/' },
          { ...defaultSettings, discordUrl: 'https://discord.com.evil.com/invite/mondo' },
          { ...defaultSettings, xUrl: 'https://user:pass@x.com/gfx_ozai' }
        ]) {
          await assert.rejects(
            () => saveSettingsService(invalidWrite),
            (err) => {
              assert.equal(err.status, 400);
              return true;
            }
          );
        }
        assert.equal(getWriteCount(), 0);
      }
    );

    // 5. Unrelated schema error (e.g. invalid tagline < 5 chars) still returns null -> defaultSettings fallback
    const rowWithUnrelatedError = {
      ...structuredClone(defaultSettings),
      xUrl: 'http://x.com/legacy_http_handle',
      tagline: 'bad'
    };
    await withMockSupabase(
      ({ onWrite }) => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: { data: rowWithUnrelatedError }, error: null })
          })
        }),
        upsert: async () => {
          onWrite();
          return { error: null };
        }
      }),
      async ({ getWriteCount }) => {
        const directRead = await findStudioSettings();
        assert.equal(directRead, null);
        const publicFallback = await getSettings();
        assert.deepEqual(publicFallback, defaultSettings);
        assert.equal(getWriteCount(), 0);
      }
    );

    // Direct helper check: non-objects pass through untouched
    assert.equal(normalizeLegacyStudioLinksForRead(null), null);
    const arr = [1, 2];
    assert.equal(normalizeLegacyStudioLinksForRead(arr), arr);
  });

  // ===========================================================================
  // LOGIC-011: SAFE JSON & NON-JSON API ERROR HANDLING
  // ===========================================================================

  it('LOGIC-011: handles valid JSON, 400 validation errors, 401/403, 413 text/HTML, 502/504 HTML, empty bodies, malformed JSON, and network rejections without SyntaxError', async () => {
    const origFetch = globalThis.fetch;
    const origXhr = globalThis.XMLHttpRequest;

    try {
      // 1. Valid JSON success shapes preserved
      globalThis.fetch = async (url) => {
        if (url === '/api/v1/load') {
          return mockFetchResponse({
            status: 200,
            body: JSON.stringify({ ok: true, projects: defaultProjects, settings: defaultSettings })
          });
        }
        return mockFetchResponse({ status: 200, body: JSON.stringify({ ok: true }) });
      };
      const loaded = await loadPublicContent();
      assert.equal(loaded.ok, true);
      assert.equal(loaded.projects.length, 5);

      // Empty 204/200 on adminLogout succeeds cleanly
      globalThis.fetch = async () => mockFetchResponse({ status: 204, body: '' });
      assert.deepEqual(await adminLogout(), { ok: true });

      // 2. HTTP 400 JSON validation error (including message containing "at ") preserved verbatim
      globalThis.fetch = async () =>
        mockFetchResponse({
          status: 400,
          body: JSON.stringify({ error: 'Array must contain at least 1 element(s)' })
        });
      await assert.rejects(
        () => saveSettings(defaultSettings),
        (err) => {
          assert.equal(err instanceof SyntaxError, false);
          assert.equal(err.status, 400);
          assert.equal(err.message, 'Array must contain at least 1 element(s)');
          return true;
        }
      );

      // 3. HTTP 401 / 403 non-JSON responses
      globalThis.fetch = async () =>
        mockFetchResponse({ status: 401, body: 'Unauthorized', contentType: 'text/plain' });
      assert.deepEqual(await checkSession(), { authenticated: false });

      await assert.rejects(
        () => adminLogin('admin', 'wrong'),
        (err) => {
          assert.equal(err instanceof SyntaxError, false);
          assert.equal(err.status, 401);
          assert.match(err.message, /Invalid username or password/i);
          return true;
        }
      );

      globalThis.fetch = async () =>
        mockFetchResponse({
          status: 403,
          body: '<!DOCTYPE html><html><body><h1>403 Forbidden</h1></body></html>',
          contentType: 'text/html'
        });
      await assert.rejects(
        () => saveProject(defaultProjects[0]),
        (err) => {
          assert.equal(err instanceof SyntaxError, false);
          assert.equal(err.status, 403);
          assert.doesNotMatch(err.message, /<html|<!DOCTYPE/i);
          assert.match(err.message, /session expired or access was denied/i);
          return true;
        }
      );

      // 4. HTTP 413 plain-text / HTML platform payload error (fetch & XHR upload paths)
      delete globalThis.XMLHttpRequest;
      globalThis.fetch = async () =>
        mockFetchResponse({
          status: 413,
          body: 'FUNCTION_PAYLOAD_TOO_LARGE: Request Entity Too Large',
          contentType: 'text/plain'
        });
      let fetchProcessingCalled = false;
      await assert.rejects(
        () =>
          uploadMedia(
            { name: 'huge.mp4', size: 10 * 1024 * 1024 },
            { onProcessing: () => { fetchProcessingCalled = true; } }
          ),
        (err) => {
          assert.equal(err instanceof SyntaxError, false);
          assert.equal(err.status, 413);
          assert.match(err.message, /too large/i);
          return true;
        }
      );
      assert.equal(fetchProcessingCalled, true);

      // XHR upload path: preserves progress + processing + cancellation + 413 HTML handling
      class MockXHR {
        constructor() {
          this.status = 413;
          this.responseText = '<html><head><title>413 Request Entity Too Large</title></head><body>nginx</body></html>';
          this._listeners = new Map();
          this.upload = {
            _listeners: new Map(),
            addEventListener(type, fn) {
              this._listeners.set(type, fn);
            }
          };
        }
        open() {}
        addEventListener(type, fn) {
          this._listeners.set(type, fn);
        }
        abort() {
          const fn = this._listeners.get('abort');
          if (fn) fn();
        }
        send() {
          const prog = this.upload._listeners.get('progress');
          if (prog) prog({ lengthComputable: true, loaded: 50, total: 100 });
          const upLoad = this.upload._listeners.get('load');
          if (upLoad) upLoad();
          const load = this._listeners.get('load');
          if (load) load();
        }
      }
      globalThis.XMLHttpRequest = MockXHR;
      const progressEvents = [];
      let xhrProcessing = false;
      await assert.rejects(
        () =>
          uploadMedia(
            { name: 'trailer.mp4', size: 100 },
            {
              onProgress: (p) => progressEvents.push(p),
              onProcessing: () => { xhrProcessing = true; }
            }
          ),
        (err) => {
          assert.equal(err instanceof SyntaxError, false);
          assert.equal(err.status, 413);
          assert.doesNotMatch(err.message, /<html|nginx/i);
          assert.match(err.message, /too large/i);
          return true;
        }
      );
      assert.equal(progressEvents.length, 1);
      assert.equal(progressEvents[0].percent, 50);
      assert.equal(xhrProcessing, true);

      // Pre-aborted signal still cancels XHR upload cleanly
      const abortCtrl = new AbortController();
      abortCtrl.abort();
      await assert.rejects(
        () => uploadMedia({ name: 'cancel.png', size: 10 }, { signal: abortCtrl.signal }),
        /Upload was cancelled\./
      );

      // 5. HTTP 502 / 504 HTML gateway responses
      globalThis.fetch = async () =>
        mockFetchResponse({
          status: 502,
          body: '<!DOCTYPE html><html><body><h1>502 Bad Gateway</h1></body></html>',
          contentType: 'text/html'
        });
      await assert.rejects(
        () => reorderProjects(['concept-orchard']),
        (err) => {
          assert.equal(err instanceof SyntaxError, false);
          assert.equal(err.status, 502);
          assert.doesNotMatch(err.message, /<html|<!DOCTYPE/i);
          assert.match(err.message, /timed out or is temporarily unavailable/i);
          return true;
        }
      );

      globalThis.fetch = async () =>
        mockFetchResponse({
          status: 504,
          body: '<html><body>504 Gateway Time-out</body></html>',
          contentType: 'text/html'
        });
      await assert.rejects(
        () => checkSession(),
        (err) => {
          assert.equal(err instanceof SyntaxError, false);
          assert.equal(err.status, 504);
          assert.equal(err.isServerError, true);
          assert.doesNotMatch(err.message, /<html/i);
          return true;
        }
      );

      // 6. Empty error body & malformed JSON (on error and on 200 OK)
      globalThis.fetch = async () => mockFetchResponse({ status: 500, body: '' });
      await assert.rejects(
        () => saveSettings(defaultSettings),
        (err) => {
          assert.equal(err instanceof SyntaxError, false);
          assert.equal(err.status, 500);
          assert.equal(err.message, 'Could not save settings.');
          return true;
        }
      );

      globalThis.fetch = async () => mockFetchResponse({ status: 200, body: '{malformed-json' });
      await assert.rejects(
        () => saveProject(defaultProjects[0]),
        (err) => {
          assert.equal(err instanceof SyntaxError, false);
          assert.equal(err.status, 200);
          assert.match(err.message, /Invalid response received/i);
          return true;
        }
      );

      // JSON body whose `.error` field contains raw HTML is sanitized to fallback
      globalThis.fetch = async () =>
        mockFetchResponse({
          status: 502,
          body: JSON.stringify({ error: '<html><body>Upstream proxy crash</body></html>' })
        });
      await assert.rejects(
        () => saveSettings(defaultSettings),
        (err) => {
          assert.doesNotMatch(err.message, /<html/i);
          assert.match(err.message, /timed out or is temporarily unavailable/i);
          return true;
        }
      );

      // 7. Unexpected network transport rejection
      globalThis.fetch = async () => {
        throw new TypeError('Failed to fetch');
      };
      await assert.rejects(
        () => saveSettings(defaultSettings),
        (err) => {
          assert.equal(err.status, 0);
          assert.equal(err.isNetworkError, true);
          assert.match(err.message, /Network error/i);
          return true;
        }
      );
    } finally {
      globalThis.fetch = origFetch;
      if (origXhr === undefined) delete globalThis.XMLHttpRequest;
      else globalThis.XMLHttpRequest = origXhr;
    }
  });
});
