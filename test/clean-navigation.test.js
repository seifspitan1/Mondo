
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  PURE_CROSSFADE_DURATION_MS,
  PURE_CROSSFADE_EASING,
  normalizeCrossfadePath,
  isSupportedCrossfadeRoute,
  isEligibleCrossfadePair,
  isSameDocumentLink,
  isEligibleCrossfadeLink,
  supportsCrossDocumentViewTransition
} from '../public/js/features/transitions/pure-crossfade.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

// ============================================================
// 1. PRESERVED LEGACY ENGINE REMOVAL TESTS
// ============================================================

test('Phase 5B.3A Removal: Legacy transition engine files are completely absent', () => {
  const legacyFiles = [
    path.join(rootDir, 'public', 'js', 'features', 'transitions', 'effects.js'),
    path.join(rootDir, 'public', 'js', 'features', 'transitions', 'transition-engine.js'),
    path.join(rootDir, 'public', 'js', 'features', 'transitions', 'navigation-interceptor.js'),
    path.join(rootDir, 'public', 'css', 'features', 'transitions.css')
  ];

  for (const filePath of legacyFiles) {
    assert.equal(
      fs.existsSync(filePath),
      false,
      `Legacy transition file must not exist: ${path.relative(rootDir, filePath)}`
    );
  }
});

test('Phase 5B.3A Removal: CSS styles have zero transition engine imports or rules', () => {
  const styleCssPath = path.join(rootDir, 'public', 'css', 'style.css');
  assert.ok(fs.existsSync(styleCssPath), 'style.css must exist');
  const styleCss = fs.readFileSync(styleCssPath, 'utf8');

  assert.equal(
    styleCss.includes('transitions.css'),
    false,
    'style.css must not import transitions.css'
  );
  assert.equal(
    styleCss.includes('has-transition'),
    false,
    'style.css must not reference has-transition class'
  );
  assert.equal(
    styleCss.includes('mondo-transition'),
    false,
    'style.css must not reference mondo-transition overlay classes'
  );
});

test('Phase 5B.3A Removal: site.js is clean native navigation with no transition engine code', async () => {
  const siteJsPath = path.join(rootDir, 'public', 'js', 'site.js');
  assert.ok(fs.existsSync(siteJsPath), 'site.js must exist');
  const siteJs = fs.readFileSync(siteJsPath, 'utf8');

  assert.equal(siteJs.includes('transition-engine'), false, 'site.js must not import transition-engine');
  assert.equal(siteJs.includes('navigation-interceptor'), false, 'site.js must not import navigation-interceptor');
  assert.equal(siteJs.includes('effects.js'), false, 'site.js must not import effects.js');
  assert.equal(siteJs.includes('__mondoTransitions'), false, 'site.js must not expose __mondoTransitions');

  const siteModule = await import('../public/js/site.js');

  assert.equal(typeof siteModule.initNavigation, 'function', 'initNavigation must be exported');
  assert.equal(typeof siteModule.escapeHtml, 'function', 'escapeHtml must be exported');
  assert.equal(typeof siteModule.renderProjectCard, 'function', 'renderProjectCard must be exported');
  assert.equal(typeof siteModule.icons, 'object', 'icons must be exported');
  assert.equal(typeof siteModule.track, 'function', 'track must be exported');
  assert.equal(typeof siteModule.initQuietMark, 'function', 'initQuietMark must be exported');

  assert.equal(siteModule.initTransitionEngine, undefined);
  assert.equal(siteModule.startOutbound, undefined);
  assert.equal(siteModule.cleanupTransition, undefined);
  assert.equal(siteModule.selectRandomEffect, undefined);
  assert.equal(siteModule.getLastEffectId, undefined);
  assert.equal(siteModule.saveLastEffectId, undefined);
  assert.equal(siteModule.initNavigationInterceptor, undefined);
  assert.equal(siteModule.isEligibleNavigation, undefined);
  assert.equal(siteModule.EFFECT_CONFIGS, undefined);
  assert.equal(siteModule.APPROVED_EFFECT_IDS, undefined);
});

test('Phase 5B.3A Removal: HTML pages contain zero transition hooks or session keys', () => {
  const htmlPages = [
    path.join(rootDir, 'public', 'index.html'),
    path.join(rootDir, 'public', 'work', 'project.html'),
    path.join(rootDir, 'public', 'privacy', 'index.html')
  ];

  for (const pagePath of htmlPages) {
    const content = fs.readFileSync(pagePath, 'utf8');
    const rel = path.relative(rootDir, pagePath);

    assert.equal(content.includes('mondo_transition_pending'), false, `${rel} must not check mondo_transition_pending`);
    assert.equal(content.includes('mondo_last_transition_effect'), false, `${rel} must not reference mondo_last_transition_effect`);
    assert.equal(content.includes('has-transition'), false, `${rel} must not contain has-transition class`);
    assert.equal(content.includes('mondo-transition-overlay'), false, `${rel} must not contain mondo-transition-overlay`);

    assert.ok(
      content.includes('meta name="color-scheme" content="dark"'),
      `${rel} must preserve dark color-scheme metadata`
    );
    assert.ok(
      content.includes('meta name="theme-color" content="#08090b"'),
      `${rel} must preserve dark theme-color metadata`
    );
  }
});

test('Phase 5B.3A / P06-UAT-R2: Homepage removes Intro gate while retaining Intro assets and modules on disk', () => {
  const indexHtml = fs.readFileSync(path.join(rootDir, 'public', 'index.html'), 'utf8');

  assert.equal(indexHtml.includes('id="mondo-intro"'), false);
  assert.equal(indexHtml.includes('id="mondo-intro-stage"'), false);
  assert.equal(indexHtml.includes('mondo_intro_shown'), false);
  assert.equal(indexHtml.includes('has-intro'), false);
  assert.equal(indexHtml.includes('/js/intro.js'), false);

  assert.equal(indexHtml.includes('/assets/intro/mondo-white.png'), false);
  assert.equal(indexHtml.includes('/assets/intro/mondo-black.png'), false);
  assert.equal(indexHtml.includes('/assets/intro/mondo-metal.png'), false);
  assert.equal(indexHtml.includes('/assets/intro/mondo-rim.png'), false);
  assert.equal(indexHtml.includes('/assets/intro/mondo-depth.png'), false);

  // Clean Morph Film Frame-0 poster preload & brand preload preserved (migrated from retired intro-preload-optimization)
  assert.ok(
    indexHtml.includes('<link rel="preload" as="image" href="/assets/mondo-mark.webp" type="image/webp" />'),
    'Homepage must preload /assets/mondo-mark.webp'
  );
  assert.ok(
    indexHtml.includes('<link rel="preload" as="image" href="/assets/film/a-r5/poster-frame0-1080p.v5.webp" type="image/webp" fetchpriority="high" />'),
    'Homepage must preload Film Frame-0 poster with fetchpriority="high"'
  );

  const assets = [
    'mondo-white.png',
    'mondo-black.png',
    'mondo-metal.png',
    'mondo-rim.png',
    'mondo-depth.png'
  ];

  for (const asset of assets) {
    const assetPath = path.join(rootDir, 'public', 'assets', 'intro', asset);
    assert.ok(fs.existsSync(assetPath), `Intro asset ${asset} must exist`);
  }

  assert.ok(fs.existsSync(path.join(rootDir, 'public', 'css', 'features', 'intro.css')));
  assert.ok(fs.existsSync(path.join(rootDir, 'public', 'js', 'features', 'intro', 'intro.js')));
  assert.ok(fs.existsSync(path.join(rootDir, 'public', 'js', 'intro.js')));
});

// ============================================================
// 2. PURE CROSSFADE TEST HELPERS
// ============================================================

// Each controller test uses an isolated module instance because
// initPureCrossfade intentionally has a module-level idempotency guard.

let instanceNumber = 0;

async function freshCrossfadeModule() {
  const url = new URL(
    '../public/js/features/transitions/pure-crossfade.js',
    import.meta.url
  );

  url.searchParams.set('testInstance', String(++instanceNumber));
  return import(url.href);
}

function makeAnchor(rawHref, attrs = {}) {
  return {
    href: new URL(rawHref, 'http://localhost:3005').href,

    getAttribute(name) {
      return name === 'href'
        ? rawHref
        : (attrs[name] ?? null);
    },

    hasAttribute(name) {
      return Object.prototype.hasOwnProperty.call(attrs, name);
    }
  };
}

function makeClick(anchor, overrides = {}) {
  return {
    defaultPrevented: false,
    button: 0,
    target: {
      closest: () => anchor
    },

    preventDefault() {
      this.defaultPrevented = true;
    },

    ...overrides
  };
}

function createPage({
  pathname = '/',
  native = false,
  reduced = false,
  saved = {}
} = {}) {
  const docListeners = new Map();
  const winListeners = new Map();
  const storage = new Map(Object.entries(saved));
  const classes = new Set();

  let stopCount = 0;

  const document = {
    documentElement: {
      style: {
        background: ''
      },

      classList: {
        contains: (name) => classes.has(name),
        remove: (...names) => {
          names.forEach((name) => classes.delete(name));
        }
      }
    },

    body: {
      style: {
        opacity: '',
        transition: '',
        pointerEvents: ''
      },
      offsetHeight: 100
    },

    addEventListener: (name, callback) => {
      docListeners.set(name, callback);
    },

    querySelector: () => null
  };

  const window = {
    location: new URL(pathname, 'http://localhost:3005'),

    sessionStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key)
    },

    matchMedia: () => ({
      matches: reduced
    }),

    addEventListener: (name, callback) => {
      winListeners.set(name, callback);
    },

    stop: () => {
      stopCount++;
    },

    scrollTo: () => { }
  };

  if (native) {
    window.onpageswap = null;
    window.onpagereveal = null;
  }

  return {
    document,
    window,
    storage,
    classes,
    docListeners,
    winListeners,
    getStopCount: () => stopCount
  };
}

async function withLocation(location, callback) {
  const previous = globalThis.location;
  globalThis.location = location;

  try {
    return await callback();
  } finally {
    globalThis.location = previous;
  }
}

// ============================================================
// 3. PURE CROSSFADE INTEGRATION
// ============================================================

test('Pure Crossfade: 340ms configuration and real entrypoint are present', async () => {
  const entry = path.join(
    rootDir,
    'public/js/features/transitions/pure-crossfade.js'
  );

  assert.ok(fs.existsSync(entry));
  assert.equal(PURE_CROSSFADE_DURATION_MS, 340);
  assert.equal(PURE_CROSSFADE_EASING, 'ease-in-out');

  const module = await freshCrossfadeModule();
  assert.equal(typeof module.initPureCrossfade, 'function');

  const styleCss = fs.readFileSync(
    path.join(rootDir, 'public/css/style.css'),
    'utf8'
  );

  assert.ok(
    styleCss.includes('./features/pure-crossfade.css')
  );
});

test('Pure Crossfade: only approved public routes can transition', () => {
  const supported = [
    '/',
    '/index.html',
    '/work/sample-project',
    '/privacy/'
  ];

  for (const route of supported) {
    assert.equal(
      isSupportedCrossfadeRoute(route),
      true,
      `Expected public route: ${route}`
    );
  }

  const excluded = [
    '/admin',
    '/api/v1/load',
    '/assets/film/file.mp4',
    '/dist/js/site.bundle.js',
    '/start',
    '/work',
    '/work/',
    '/work/project.html',
    '/work/admin',
    '/work/x/y'
  ];

  for (const route of excluded) {
    assert.equal(
      isSupportedCrossfadeRoute(route),
      false,
      `Expected excluded route: ${route}`
    );
  }

  assert.equal(
    normalizeCrossfadePath('/work/index.html'),
    '/work'
  );

  assert.equal(
    isEligibleCrossfadePair('/', '/work/project-one'),
    true
  );

  assert.equal(
    isEligibleCrossfadePair('/work', '/work/'),
    false
  );

  assert.equal(
    isEligibleCrossfadePair('/admin', '/work'),
    false
  );
});

test('Pure Crossfade: native support detection requires both lifecycle events', () => {
  assert.equal(
    supportsCrossDocumentViewTransition({
      onpageswap: null,
      onpagereveal: null
    }),
    true
  );

  assert.equal(
    supportsCrossDocumentViewTransition({
      onpageswap: null
    }),
    false
  );

  assert.equal(
    supportsCrossDocumentViewTransition({}),
    false
  );
});

// ============================================================
// 4. NAVIGATION ELIGIBILITY
// ============================================================

test('Pure Crossfade: same-document links are not cross-page transitions', async () => {
  await withLocation(
    new URL('/', 'http://localhost:3005'),
    () => {
      for (const href of [
        '/#services',
        '/#packages',
        '/#process',
        '#services',
        '/'
      ]) {
        const anchor = makeAnchor(href);

        assert.equal(
          isSameDocumentLink(anchor),
          true,
          `Same-document: ${href}`
        );

        assert.equal(
          isEligibleCrossfadeLink(anchor),
          false,
          `No transition: ${href}`
        );
      }

      for (const href of ['/privacy', '/work/sample-project']) {
        const anchor = makeAnchor(href);

        assert.equal(isSameDocumentLink(anchor), false);
        assert.equal(isEligibleCrossfadeLink(anchor), true);
      }
    }
  );

  await withLocation(
    new URL('/index.html', 'http://localhost:3005'),
    () => {
      assert.equal(
        isSameDocumentLink(makeAnchor('/#services')),
        true
      );

      assert.equal(
        isEligibleCrossfadeLink(makeAnchor('/')),
        false
      );
    }
  );

  await withLocation(
    new URL('/privacy', 'http://localhost:3005'),
    () => {
      assert.equal(
        isEligibleCrossfadeLink(makeAnchor('/#services')),
        true
      );

      assert.equal(
        isEligibleCrossfadeLink(makeAnchor('/work/sample-project')),
        true
      );
    }
  );

  await withLocation(
    new URL('/work/sample-project', 'http://localhost:3005'),
    () => {
      assert.equal(
        isEligibleCrossfadeLink(makeAnchor('/privacy')),
        true
      );
      assert.equal(
        isEligibleCrossfadeLink(makeAnchor('/#work')),
        true
      );
    }
  );
});

test('Pure Crossfade: external, download, new-tab and excluded links are never intercepted', async () => {
  await withLocation(
    new URL('/', 'http://localhost:3005'),
    () => {
      const excluded = [
        makeAnchor('https://example.com/work'),
        makeAnchor('/work', { target: '_blank' }),
        makeAnchor('/work', { download: '' }),
        makeAnchor('/work', { rel: 'external' }),
        makeAnchor('/admin'),
        makeAnchor('/api/v1/load')
      ];

      for (const anchor of excluded) {
        assert.equal(
          isEligibleCrossfadeLink(anchor),
          false
        );
      }
    }
  );
});

// ============================================================
// 5. LEGACY CLEANUP & ADMIN ISOLATION
// ============================================================

test('Pure Crossfade: old Quiet Mark artifacts are cleared on initialization', async () => {
  const page = createPage({
    saved: {
      mondo_quiet_mark_pending: 'legacy'
    }
  });

  page.document.documentElement.style.background = '#000';
  page.classes.add('is-quiet-mark-inbound');
  page.classes.add('is-project-css-pending');

  const module = await freshCrossfadeModule();

  module.initPureCrossfade({
    document: page.document,
    window: page.window
  });

  assert.equal(
    page.storage.has('mondo_quiet_mark_pending'),
    false
  );

  assert.equal(
    page.classes.has('is-quiet-mark-inbound'),
    false
  );

  assert.equal(
    page.classes.has('is-project-css-pending'),
    false
  );

  assert.equal(
    page.document.documentElement.style.background,
    ''
  );
});

test('Pure Crossfade: admin routes never register transition listeners', async () => {
  const page = createPage({
    pathname: '/admin'
  });

  const module = await freshCrossfadeModule();

  module.initPureCrossfade({
    document: page.document,
    window: page.window
  });

  assert.equal(page.docListeners.size, 0);
  assert.equal(page.winListeners.size, 0);
});

// ============================================================
// 6. FALLBACK NAVIGATION & CANCELLATION
// ============================================================

test('Pure Crossfade: fallback click fades out and Escape cancels safely', async () => {
  const page = createPage();
  const module = await freshCrossfadeModule();

  await withLocation(page.window.location, () => {
    module.initPureCrossfade({
      document: page.document,
      window: page.window
    });

    const event = makeClick(makeAnchor('/privacy'));
    page.docListeners.get('click')(event);

    assert.equal(event.defaultPrevented, true);
    assert.equal(page.document.body.style.opacity, '0');

    assert.match(
      page.document.body.style.transition,
      /opacity 170ms ease-in-out/
    );

    assert.equal(
      page.document.body.style.pointerEvents,
      'none'
    );

    assert.equal(
      JSON.parse(
        page.storage.get('mondo_pure_crossfade_pending')
      ).to,
      '/privacy'
    );

    page.docListeners.get('keydown')({
      key: 'Escape'
    });

    assert.equal(page.getStopCount(), 1);
    assert.equal(page.document.body.style.opacity, '');
    assert.equal(page.document.body.style.pointerEvents, '');

    assert.equal(
      page.storage.has('mondo_pure_crossfade_pending'),
      false
    );
  });
});

test('Pure Crossfade: fallback ignores modified clicks and reduced motion', async () => {
  for (const reduced of [false, true]) {
    const page = createPage({ reduced });
    const module = await freshCrossfadeModule();

    await withLocation(page.window.location, () => {
      module.initPureCrossfade({
        document: page.document,
        window: page.window
      });

      const event = makeClick(
        makeAnchor('/work'),
        { ctrlKey: !reduced }
      );

      page.docListeners.get('click')(event);

      assert.equal(event.defaultPrevented, false);
      assert.equal(page.document.body.style.opacity, '');
    });
  }
});

test('Pure Crossfade: same-page hash scrolling remains delegated to Navigation', async () => {
  const page = createPage();
  const calls = [];

  page.window.__MONDO_SCROLL_TO_ANCHOR__ = (...args) => {
    calls.push(args);
    return true;
  };

  const module = await freshCrossfadeModule();

  await withLocation(page.window.location, () => {
    module.initPureCrossfade({
      document: page.document,
      window: page.window
    });

    const event = makeClick(
      makeAnchor('/#services')
    );

    page.docListeners.get('click')(event);

    assert.equal(event.defaultPrevented, true);

    assert.deepEqual(
      calls,
      [
        [
          '#services',
          {
            smooth: true,
            updateHistory: true
          }
        ]
      ]
    );

    assert.equal(
      page.document.body.style.opacity,
      ''
    );
  });
});

// ============================================================
// 7. NATIVE VIEW TRANSITION LIFECYCLE
// ============================================================

test('Pure Crossfade: native transitions do not delay link clicks and skip excluded routes', async () => {
  const page = createPage({
    native: true
  });

  const module = await freshCrossfadeModule();

  await withLocation(page.window.location, () => {
    module.initPureCrossfade({
      document: page.document,
      window: page.window
    });

    const click = makeClick(
      makeAnchor('/work')
    );

    page.docListeners.get('click')(click);

    assert.equal(
      click.defaultPrevented,
      false
    );

    let skips = 0;

    const viewTransition = {
      skipTransition: () => {
        skips++;
      }
    };

    page.winListeners.get('pageswap')({
      activation: {
        from: {
          url: 'http://localhost:3005/'
        },
        entry: {
          url: 'http://localhost:3005/privacy'
        }
      },
      viewTransition
    });

    assert.equal(
      skips,
      0,
      'Supported cross-document navigation must not be skipped'
    );

    page.winListeners.get('pageswap')({
      activation: {
        from: {
          url: 'http://localhost:3005/'
        },
        entry: {
          url: 'http://localhost:3005/admin'
        }
      },
      viewTransition
    });

    assert.equal(
      skips,
      1,
      'Admin navigation must skip transition'
    );

    page.winListeners.get('pageswap')({
      activation: {
        navigationType: 'reload'
      },
      viewTransition
    });

    assert.equal(
      skips,
      2,
      'Reload must skip transition'
    );
  });
});

// ============================================================
// 8. FALLBACK TOKEN VALIDATION & PAGE RESTORATION
// ============================================================

test('Pure Crossfade: stale inbound fallback token does not hide the page', async () => {
  const page = createPage({
    saved: {
      mondo_pure_crossfade_pending: JSON.stringify({
        to: '/',
        ts: Date.now() - 20000
      })
    }
  });

  const module = await freshCrossfadeModule();

  module.initPureCrossfade({
    document: page.document,
    window: page.window
  });

  assert.equal(
    page.storage.has('mondo_pure_crossfade_pending'),
    false
  );

  assert.equal(
    page.document.body.style.opacity,
    ''
  );
});

test('Pure Crossfade: inbound fallback fades in and bfcache restore clears opacity', async () => {
  const page = createPage({
    pathname: '/privacy',
    saved: {
      mondo_pure_crossfade_pending: JSON.stringify({
        to: '/privacy',
        ts: Date.now()
      })
    }
  });

  const module = await freshCrossfadeModule();

  module.initPureCrossfade({
    document: page.document,
    window: page.window
  });

  assert.equal(
    page.storage.has('mondo_pure_crossfade_pending'),
    false
  );

  assert.equal(
    page.document.body.style.opacity,
    '1'
  );

  assert.match(
    page.document.body.style.transition,
    /opacity 170ms ease-in-out/
  );

  page.winListeners.get('pageshow')({
    persisted: true
  });

  assert.equal(
    page.document.body.style.opacity,
    ''
  );

  assert.equal(
    page.document.body.style.pointerEvents,
    ''
  );
});
