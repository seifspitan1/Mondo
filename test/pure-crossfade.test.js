
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
    normalizeCrossfadePath,
    isSupportedCrossfadeRoute,
    isEligibleCrossfadePair,
    prefersReducedMotion,
    supportsCrossDocumentViewTransition,
    HERO_LANDING_INTENT_KEY,
    HERO_LANDING_INTENT_MAX_AGE_MS,
    isHomepageHeroLink,
    initPureCrossfade
} from '../public/js/features/transitions/pure-crossfade.js';
import {
    HERO_LANDING_INTENT_KEY as MORPH_INTENT_KEY,
    HERO_LANDING_INTENT_MAX_AGE_MS as MORPH_INTENT_MAX_AGE_MS,
    consumeHeroLandingIntent,
    createMorphAndVisibilityController
} from '../public/js/features/film/film-morph-and-visibility.js';

test('Normalizes public routes', () => {
    assert.equal(normalizeCrossfadePath('/work/'), '/work');
    assert.equal(normalizeCrossfadePath('/index.html'), '/');
});

test('Accepts supported public routes', () => {
    for (const path of ['/', '/privacy']) {
        assert.equal(isSupportedCrossfadeRoute(path), true);
    }
});

test('Rejects excluded routes', () => {
    for (const path of ['/admin', '/api/v1/load', '/assets/logo.png', '/work', '/work/', '/work/project.html', '/work/rainbow-orchard']) {
        assert.equal(isSupportedCrossfadeRoute(path), false);
    }
});

test('Validates cross-page navigation', () => {
    assert.equal(isEligibleCrossfadePair('/', '/privacy'), true);
    assert.equal(isEligibleCrossfadePair('/', '/work/rainbow-orchard'), false);
    assert.equal(isEligibleCrossfadePair('/privacy', '/privacy/'), false);
    assert.equal(isEligibleCrossfadePair('/admin', '/privacy'), false);
    assert.equal(isEligibleCrossfadePair('/', '/work'), false);
});

test('Detects native transition support', () => {
    assert.equal(
        supportsCrossDocumentViewTransition({
            onpageswap: null,
            onpagereveal: null
        }),
        true
    );
    assert.equal(supportsCrossDocumentViewTransition({}), false);
});

test('Respects reduced motion', () => {
    assert.equal(
        prefersReducedMotion({
            matchMedia: () => ({ matches: true })
        }),
        true
    );
});

test('CSS defines crossfade and reduced-motion behavior', () => {
    const css = readFileSync(
        new URL('../public/css/features/pure-crossfade.css', import.meta.url),
        'utf8'
    );

    assert.match(css, /navigation:\s*auto/);
    assert.match(css, /animation-duration:\s*340ms/);
    assert.match(css, /prefers-reduced-motion:\s*reduce/);
});

// =========================================================================
// P09-FIX-D2: Internal Homepage Navigation — Settled Hero Landing
// =========================================================================

let d2InstanceSeq = 0;
async function freshCrossfade() {
    const u = new URL('../public/js/features/transitions/pure-crossfade.js', import.meta.url);
    u.searchParams.set('d2test', String(++d2InstanceSeq));
    return import(u.href);
}

function makeD2Anchor(rawHref, attrs = {}) {
    return {
        href: new URL(rawHref, 'http://localhost:3005').href,
        getAttribute: (n) => (n === 'href' ? rawHref : (attrs[n] ?? null)),
        hasAttribute: (n) => Object.prototype.hasOwnProperty.call(attrs, n)
    };
}

function makeD2Env({ pathname = '/', hash = '', navType = 'navigate', native = true, reduced = false, initialStorage = {} } = {}) {
    const docListeners = new Map();
    const winListeners = new Map();
    const storage = new Map(Object.entries(initialStorage));
    const classes = new Set();
    const scrolled = [];
    const settledCalls = [];
    const pushedUrls = [];
    let highlightCleared = 0;

    const location = new URL(pathname + hash, 'http://localhost:3005');
    const document = {
        documentElement: { style: { background: '' }, classList: { contains: (c) => classes.has(c), remove: (...cs) => cs.forEach((c) => classes.delete(c)) } },
        body: { style: { opacity: '', transition: '', pointerEvents: '' }, offsetHeight: 100 },
        addEventListener: (k, fn) => docListeners.set(k, fn),
        querySelector: () => null
    };
    const window = {
        location,
        scrollY: 1200,
        sessionStorage: {
            getItem: (k) => (storage.has(k) ? storage.get(k) : null),
            setItem: (k, v) => storage.set(k, String(v)),
            removeItem: (k) => storage.delete(k)
        },
        performance: { getEntriesByType: () => [{ type: navType }] },
        history: { pushState: (_s, _t, url) => { pushedUrls.push(url); } },
        matchMedia: () => ({ matches: reduced }),
        addEventListener: (k, fn) => winListeners.set(k, fn),
        stop: () => {},
        scrollTo: (opts) => { scrolled.push(opts); },
        __MONDO_CLEAR_CONTACT_HIGHLIGHT__: () => { highlightCleared += 1; },
        __MONDO_SCROLL_TO_SETTLED_HERO__: (opts) => { settledCalls.push(opts); return true; }
    };
    if (native) {
        window.onpageswap = null;
        window.onpagereveal = null;
    }
    return { document, window, storage, docListeners, winListeners, scrolled, settledCalls, pushedUrls, getHighlightCleared: () => highlightCleared };
}

test('D2: intent key and TTL stay synchronized between pure-crossfade and film-morph-and-visibility', () => {
    assert.equal(HERO_LANDING_INTENT_KEY, 'mondo_hero_landing_intent');
    assert.equal(HERO_LANDING_INTENT_KEY, MORPH_INTENT_KEY);
    assert.equal(HERO_LANDING_INTENT_MAX_AGE_MS, MORPH_INTENT_MAX_AGE_MS);
});

test('D2: isHomepageHeroLink selects only explicit internal root links without hash/query/external/new-tab', () => {
    const win = { location: new URL('http://localhost:3005/work') };
    assert.equal(isHomepageHeroLink(makeD2Anchor('/'), win), true);
    assert.equal(isHomepageHeroLink(makeD2Anchor('/index.html'), win), true);
    assert.equal(isHomepageHeroLink(makeD2Anchor('/#packages'), win), false);
    assert.equal(isHomepageHeroLink(makeD2Anchor('/#services'), win), false);
    assert.equal(isHomepageHeroLink(makeD2Anchor('/?utm_source=test'), win), false);
    assert.equal(isHomepageHeroLink(makeD2Anchor('/work'), win), false);
    assert.equal(isHomepageHeroLink(makeD2Anchor('/privacy'), win), false);
    assert.equal(isHomepageHeroLink(makeD2Anchor('/', { target: '_blank' }), win), false);
    assert.equal(isHomepageHeroLink(makeD2Anchor('/', { download: '' }), win), false);
    assert.equal(isHomepageHeroLink(makeD2Anchor('/', { rel: 'external' }), win), false);
    assert.equal(isHomepageHeroLink(makeD2Anchor('https://example.com/'), win), false);
});

test('D2: cross-page logo click records one-shot intent; non-hero, modified, Escape, bfcache, and non-root loads clear it', async () => {
    const mod = await freshCrossfade();
    const env = makeD2Env({ pathname: '/privacy', native: true });
    const prevLoc = globalThis.location;
    globalThis.location = env.window.location;
    try {
        // Stale intent cleared on non-root route init
        env.storage.set(HERO_LANDING_INTENT_KEY, JSON.stringify({ to: '/', mode: 'settled-hero', ts: Date.now() }));
        mod.initPureCrossfade({ document: env.document, window: env.window });
        assert.equal(env.storage.has(HERO_LANDING_INTENT_KEY), false);

        // Modified click & middle click do not record intent
        env.docListeners.get('click')({ defaultPrevented: false, button: 0, ctrlKey: true, target: { closest: () => makeD2Anchor('/') }, preventDefault() {} });
        assert.equal(env.storage.has(HERO_LANDING_INTENT_KEY), false);
        env.docListeners.get('click')({ defaultPrevented: false, button: 1, target: { closest: () => makeD2Anchor('/') }, preventDefault() {} });
        assert.equal(env.storage.has(HERO_LANDING_INTENT_KEY), false);

        // Intentional click on / logo sets one-shot intent
        env.docListeners.get('click')({ defaultPrevented: false, button: 0, target: { closest: () => makeD2Anchor('/') }, preventDefault() {} });
        assert.equal(env.storage.has(HERO_LANDING_INTENT_KEY), true);
        const saved = JSON.parse(env.storage.get(HERO_LANDING_INTENT_KEY));
        assert.equal(saved.to, '/');
        assert.equal(saved.mode, 'settled-hero');

        // Explicit anchor click clears pending intent
        env.docListeners.get('click')({ defaultPrevented: false, button: 0, target: { closest: () => makeD2Anchor('/#packages') }, preventDefault() {} });
        assert.equal(env.storage.has(HERO_LANDING_INTENT_KEY), false);

        // bfcache restore clears pending intent
        env.storage.set(HERO_LANDING_INTENT_KEY, JSON.stringify({ to: '/', mode: 'settled-hero', ts: Date.now() }));
        env.winListeners.get('pageshow')({ persisted: true });
        assert.equal(env.storage.has(HERO_LANDING_INTENT_KEY), false);
    } finally {
        globalThis.location = prevLoc;
    }

    // Fallback Escape abort clears intent
    const fbMod = await freshCrossfade();
    const fbEnv = makeD2Env({ pathname: '/privacy', native: false });
    globalThis.location = fbEnv.window.location;
    try {
        fbMod.initPureCrossfade({ document: fbEnv.document, window: fbEnv.window });
        fbEnv.docListeners.get('click')({ defaultPrevented: false, button: 0, target: { closest: () => makeD2Anchor('/') }, preventDefault() {} });
        assert.equal(fbEnv.storage.has(HERO_LANDING_INTENT_KEY), true);
        fbEnv.docListeners.get('keydown')({ key: 'Escape' });
        assert.equal(fbEnv.storage.has(HERO_LANDING_INTENT_KEY), false);
    } finally {
        globalThis.location = prevLoc;
    }
});

test('D2: same-page logo click on / invokes settled-hero scroll without scrolling to top 0', async () => {
    const mod = await freshCrossfade();
    const env = makeD2Env({ pathname: '/', hash: '#packages', native: true });
    const prevLoc = globalThis.location;
    globalThis.location = env.window.location;
    try {
        mod.initPureCrossfade({ document: env.document, window: env.window });
        let prevented = false;
        env.docListeners.get('click')({
            defaultPrevented: false,
            button: 0,
            target: { closest: () => makeD2Anchor('/') },
            preventDefault() { prevented = true; }
        });
        assert.equal(prevented, true);
        assert.deepEqual(env.settledCalls, [{ smooth: true }]);
        assert.equal(env.scrolled.length, 0);
        assert.deepEqual(env.pushedUrls, ['/']);
        assert.equal(env.getHighlightCleared(), 1);
    } finally {
        globalThis.location = prevLoc;
    }
});

test('D2: consumeHeroLandingIntent is one-shot and defers to hash anchors, reload, back_forward, and expiry', () => {
    const makeWin = ({ hash = '', navType = 'navigate', value = null } = {}) => {
        const s = new Map();
        if (value !== null) s.set(HERO_LANDING_INTENT_KEY, value);
        return {
            location: { hash },
            performance: { getEntriesByType: () => [{ type: navType }] },
            sessionStorage: {
                getItem: (k) => (s.has(k) ? s.get(k) : null),
                removeItem: (k) => s.delete(k)
            },
            _map: s
        };
    };

    const valid = JSON.stringify({ to: '/', mode: 'settled-hero', ts: Date.now() });

    const wOk = makeWin({ value: valid });
    assert.equal(consumeHeroLandingIntent(wOk), true);
    assert.equal(wOk._map.has(HERO_LANDING_INTENT_KEY), false);
    assert.equal(consumeHeroLandingIntent(wOk), false);

    const wHash = makeWin({ hash: '#packages', value: valid });
    assert.equal(consumeHeroLandingIntent(wHash), false);
    assert.equal(wHash._map.has(HERO_LANDING_INTENT_KEY), false);

    const wReload = makeWin({ navType: 'reload', value: valid });
    assert.equal(consumeHeroLandingIntent(wReload), false);
    assert.equal(wReload._map.has(HERO_LANDING_INTENT_KEY), false);

    const wBf = makeWin({ navType: 'back_forward', value: valid });
    assert.equal(consumeHeroLandingIntent(wBf), false);
    assert.equal(wBf._map.has(HERO_LANDING_INTENT_KEY), false);

    const wExpired = makeWin({ value: JSON.stringify({ to: '/', mode: 'settled-hero', ts: Date.now() - HERO_LANDING_INTENT_MAX_AGE_MS - 1000 }) });
    assert.equal(consumeHeroLandingIntent(wExpired), false);

    const wBad = makeWin({ value: '{bad-json' });
    assert.equal(consumeHeroLandingIntent(wBad), false);
});

test('D2: morph controller lands at settled hero on desktop intent, preserves external opening, stays at 0 on mobile/reduced, and cleans up', () => {
    const prevWin = globalThis.window;
    const prevDoc = globalThis.document;

    const makeEl = (h = 100, w = 1440) => {
        const cls = new Set();
        return {
            style: { setProperty() {}, clipPath: '', transform: '', opacity: '', width: '', height: '', borderRadius: '', pointerEvents: '' },
            offsetHeight: h,
            offsetWidth: w,
            tabIndex: 0,
            classList: {
                add: (...cs) => cs.forEach((c) => cls.add(c)),
                remove: (...cs) => cs.forEach((c) => cls.delete(c)),
                contains: (c) => cls.has(c),
                toggle: (c, force) => (force === undefined ? (cls.has(c) ? (cls.delete(c), false) : (cls.add(c), true)) : (force ? cls.add(c) : cls.delete(c), Boolean(force)))
            },
            setAttribute() {},
            addEventListener() {},
            removeEventListener() {},
            getBoundingClientRect: () => ({ left: 0, top: 0, right: w, bottom: h, width: w, height: h })
        };
    };

    const runCase = ({ vw = 1440, vh = 900, reduced = false, withIntent = false }) => {
        let curY = 0;
        const sceneEl = makeEl(vh + Math.round(vh * 1.5), vw);
        sceneEl.classList.add('is-covering-header');
        sceneEl.getBoundingClientRect = () => ({ left: 0, top: -curY, right: vw, bottom: sceneEl.offsetHeight - curY, width: vw, height: sceneEl.offsetHeight });
        const stickyEl = makeEl(vh, vw);
        const slotEl = makeEl(360, 640);
        slotEl.getBoundingClientRect = () => ({ left: 700, top: 180, right: 1340, bottom: 540, width: 640, height: 360 });
        const store = new Map();
        if (withIntent) store.set(HERO_LANDING_INTENT_KEY, JSON.stringify({ to: '/', mode: 'settled-hero', ts: Date.now() }));

        globalThis.document = {
            hidden: false,
            documentElement: { style: { setProperty() {} }, clientWidth: vw, clientHeight: vh },
            fonts: null
        };
        globalThis.window = {
            innerWidth: vw,
            innerHeight: vh,
            scrollY: 0,
            pageYOffset: 0,
            location: { hash: '' },
            performance: { getEntriesByType: () => [{ type: 'navigate' }] },
            sessionStorage: {
                getItem: (k) => (store.has(k) ? store.get(k) : null),
                removeItem: (k) => store.delete(k)
            },
            matchMedia: () => ({ matches: false }),
            scrollTo: ({ top }) => {
                curY = top;
                globalThis.window.scrollY = top;
                globalThis.window.pageYOffset = top;
            },
            addEventListener() {},
            removeEventListener() {},
            setTimeout: () => 0,
            clearTimeout() {}
        };

        const ctrl = createMorphAndVisibilityController({
            elements: {
                headerEl: makeEl(87, vw),
                sceneEl,
                stickyEl,
                heroStageEl: makeEl(vh - 87, vw),
                heroCopyEl: makeEl(300, 500),
                bgMarkEl: makeEl(400, 300),
                slotEl,
                discWrap: makeEl(76, vw),
                clipEl: makeEl(vh, vw),
                frameEl: makeEl(vh, vw),
                soundBtn: makeEl(48, 48),
                scrollCueBtn: makeEl(40, 40),
                resilienceWrap: null,
                manualControlsWrap: null,
                revEls: [],
                lineEls: []
            },
            reducedMotion: reduced
        });
        return { ctrl, curY: () => curY, sceneEl, store, hasGlobal: () => typeof globalThis.window.__MONDO_SCROLL_TO_SETTLED_HERO__ === 'function' };
    };

    try {
        // Desktop internal logo landing: lands directly at settled hero (range = 1350px)
        const dIn = runCase({ vw: 1440, vh: 900, withIntent: true });
        assert.equal(dIn.curY(), 1350);
        assert.equal(dIn.ctrl.progress(), 1);
        assert.equal(dIn.sceneEl.classList.contains('is-covering-header'), false);
        assert.equal(dIn.store.has(HERO_LANDING_INTENT_KEY), false);
        assert.equal(dIn.hasGlobal(), true);
        dIn.ctrl.destroy();
        assert.equal(dIn.hasGlobal(), false);

        // Desktop direct external entry: stays at fullscreen opening (0)
        const dExt = runCase({ vw: 1440, vh: 900, withIntent: false });
        assert.equal(dExt.curY(), 0);
        assert.equal(dExt.ctrl.progress(), 0);
        assert.equal(dExt.sceneEl.classList.contains('is-covering-header'), true);
        dExt.ctrl.destroy();

        // Mobile (<=1023px) with intent: stays at 0 (no desktop morph offset applied)
        const mob = runCase({ vw: 390, vh: 844, withIntent: true });
        assert.equal(mob.curY(), 0);
        mob.ctrl.destroy();

        // Reduced motion with intent: stays at 0
        const rm = runCase({ vw: 1440, vh: 900, reduced: true, withIntent: true });
        assert.equal(rm.curY(), 0);
        rm.ctrl.destroy();
    } finally {
        globalThis.window = prevWin;
        globalThis.document = prevDoc;
    }
});
