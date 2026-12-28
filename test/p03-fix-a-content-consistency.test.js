import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { defaultSettings } from '../public/js/shared/defaults.js';
import { TEST_PROJECTS as defaultProjects } from './fixtures/projects.fixture.js';
import { mountWork, unmountWork } from '../public/js/features/work/work-page.js';
import { mountHome, unmountHome } from '../public/js/features/home/home-page.js';
import { mountProject, unmountProject, renderProject } from '../public/js/features/project/project-page.js';
import { hydrateStandaloneFooterSocials } from '../public/js/site.js';
import { DEFAULT_X_URL, DEFAULT_DISCORD_URL } from '../public/js/shared/footer-socials.js';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeClassList(initial = []) {
  const set = new Set(initial);
  return {
    add: (...names) => names.forEach((n) => set.add(n)),
    remove: (...names) => names.forEach((n) => set.delete(n)),
    contains: (name) => set.has(name),
    toggle: (name, force) => {
      if (force === undefined) {
        if (set.has(name)) {
          set.delete(name);
          return false;
        }
        set.add(name);
        return true;
      }
      if (force) set.add(name);
      else set.delete(name);
      return Boolean(force);
    }
  };
}

function makeButton({ filter = null, label = '', active = false } = {}) {
  const listeners = new Map();
  const attrs = new Map();
  if (filter !== null) attrs.set('data-filter', filter);
  attrs.set('aria-pressed', active ? 'true' : 'false');
  const btn = {
    textContent: label,
    dataset: {},
    classList: makeClassList(active ? ['active'] : []),
    parentNode: { dummy: true },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    click() {
      const fns = listeners.get('click') || [];
      fns.forEach((fn) => fn({ preventDefault() {}, stopPropagation() {} }));
    },
    getAttribute: (name) => (attrs.has(name) ? attrs.get(name) : null),
    setAttribute: (name, val) => attrs.set(name, String(val)),
    removeAttribute: (name) => attrs.delete(name),
    cloneNode() {
      return makeButton({
        filter,
        label,
        active: btn.classList.contains('active')
      });
    },
    replaceWith(next) {
      btn._replacedWith = next;
    },
    listenerCount: (type) => (listeners.get(type) || []).length
  };
  return btn;
}

function makeWorkCard({ slug, title, image, category }) {
  return {
    getAttribute(name) {
      if (name === 'href') return `/work/${slug}`;
      if (name === 'data-category') return category;
      return null;
    },
    querySelector(sel) {
      if (sel === 'h3') return { textContent: title };
      if (sel === 'img') return { getAttribute: (n) => (n === 'src' ? image : null) };
      if (sel === '.project-meta p') {
        return { textContent: category === 'Trailers' ? 'Game trailer' : 'Game thumbnail' };
      }
      return null;
    }
  };
}

function makeElement({ id = '', innerHTML = '', className = '' } = {}) {
  const attrs = new Map();
  return {
    id,
    innerHTML,
    className,
    hidden: false,
    dataset: {},
    style: {},
    classList: makeClassList(className ? className.split(/\s+/).filter(Boolean) : []),
    getAttribute: (n) => (attrs.has(n) ? attrs.get(n) : null),
    setAttribute: (n, v) => attrs.set(n, String(v)),
    removeAttribute: (n) => attrs.delete(n),
    addEventListener() {},
    removeEventListener() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    focus() {}
  };
}

function makeWorkRoot({ ssrCards, filterButtons, footerEl }) {
  let buttons = filterButtons;
  const grid = {
    id: 'work-grid',
    innerHTML: ssrCards.map((c) => `<a class="project-card" href="${c.getAttribute('href')}">${c.querySelector('h3').textContent}</a>`).join(''),
    dataset: {},
    addEventListener() {},
    querySelector: () => null,
    querySelectorAll(sel) {
      if (sel === '.project-card') return ssrCards;
      return [];
    }
  };
  const root = {
    body: { dataset: {} },
    getElementById: (id) => (id === 'work-grid' ? grid : null),
    querySelector: (sel) => {
      if (sel === '#work-grid') return grid;
      if (sel === '.footer-social-links') return footerEl;
      return null;
    },
    querySelectorAll: (sel) => {
      if (sel === '.filter-list button') return buttons;
      return [];
    },
    _replaceButtons() {
      buttons = buttons.map((b) => b._replacedWith || b);
    }
  };
  return { root, grid };
}

function makeHomeRoot({ footerEl, ctaEl }) {
  let toggleBtns = [
    makeButton({ label: 'One-off projects', active: true }),
    makeButton({ label: 'Monthly plans', active: false })
  ];
  const packagesGrid = makeElement({ id: 'packages-grid', innerHTML: '<article class="package-card">SSR One-off</article>' });
  const packagesStage = makeElement({ id: 'packages-stage' });
  const faqList = makeElement({ innerHTML: '' });
  const root = {
    body: { dataset: {} },
    documentElement: { classList: makeClassList() },
    getElementById(id) {
      if (id === 'packages-grid') return packagesGrid;
      if (id === 'packages-stage') return packagesStage;
      if (id === 'contact-mondo') return ctaEl;
      return null;
    },
    querySelector(sel) {
      if (sel === '.faq-list') return faqList;
      if (sel === '.footer-social-links') return footerEl;
      if (sel === '#contact-mondo') return ctaEl;
      if (sel === '#packages-grid') return packagesGrid;
      if (sel === '#packages-stage') return packagesStage;
      return null;
    },
    querySelectorAll(sel) {
      if (sel === '.segmented button') return toggleBtns;
      return [];
    },
    _getToggleButtons: () => toggleBtns,
    _replaceToggleButtons() {
      toggleBtns = toggleBtns.map((b) => b._replacedWith || b);
    }
  };
  return { root, packagesGrid, faqList };
}

function makeProjectRoot({ footerEl } = {}) {
  const main = makeElement({ id: 'project-main' });
  const errorHost = makeElement({ id: 'project-error-host' });
  errorHost.hidden = true;
  const intro = makeElement({ id: 'project-intro-wrap' });
  const media = makeElement({ id: 'project-media' });
  const story = makeElement({ id: 'project-story' });
  const explore = makeElement({ id: 'explore-grid' });
  const showcase = makeElement({ id: 'project-showcase' });
  const map = {
    'project-main': main,
    'project-error-host': errorHost,
    'project-intro-wrap': intro,
    'project-media': media,
    'project-story': story,
    'explore-grid': explore,
    'project-showcase': showcase
  };
  let videoEl = null;
  media.querySelector = (sel) => (sel === 'video' ? videoEl : null);
  const root = {
    body: { dataset: {} },
    documentElement: { classList: makeClassList() },
    getElementById: (id) => map[id] || null,
    querySelector(sel) {
      if (sel === '.footer-social-links') return footerEl || null;
      if (sel === '#project-media video') return videoEl;
      if (sel === '#project-media img') return null;
      if (sel.startsWith('#')) return map[sel.slice(1)] || null;
      return null;
    },
    querySelectorAll: () => [],
    _setVideo(el) {
      videoEl = el;
    }
  };
  return { root, main, errorHost, intro, media, story, explore };
}

const CUSTOM_TRAILER = {
  id: 'custom-trailer-1',
  slug: 'launch-trailer',
  title: 'Launch Trailer',
  category: 'Trailers',
  image: '/assets/rainbow-orchard.webp',
  video: 'https://cdn.example.com/trailer.mp4',
  description: 'High-impact launch trailer.',
  published: true,
  order: 5
};

describe('MONDO P03-FIX-A — Public Content Consistency', () => {
  let prevDocument;

  beforeEach(() => {
    prevDocument = globalThis.document;
    globalThis.document = {
      title: '',
      body: { dataset: {} },
      documentElement: { classList: makeClassList() },
      activeElement: null
    };
  });

  afterEach(() => {
    globalThis.document = prevDocument;
  });

  it('LOGIC-001 (DB-only): /work shows neutral loading, preserves active filter on late load, and renders recoverable unavailable state on failure', async () => {
    const btnAll = makeButton({ filter: 'All', active: true });
    const btnThumbs = makeButton({ filter: 'Thumbnails', active: false });
    const btnTrailers = makeButton({ filter: 'Trailers', active: false });
    const footerEl = makeElement({ innerHTML: '<a href="https://x.com/gfx_ozai">X</a>' });
    const { root, grid } = makeWorkRoot({ ssrCards: [], filterButtons: [btnAll, btnThumbs, btnTrailers], footerEl });
    const apiCall = deferred();

    const mountPromise = mountWork({ root, fetchContent: () => apiCall.promise });

    // Click Trailers while loading: remembered without showing a false empty state
    btnTrailers.click();
    assert.match(grid.innerHTML, /work-skeleton/);
    assert.doesNotMatch(grid.innerHTML, /empty-state|Rainbow Orchard/);

    // API resolves WITH a trailer and valid settings: active Trailers filter is preserved (NOT reset to All)
    apiCall.resolve({
      ok: true,
      projects: [...defaultProjects, CUSTOM_TRAILER],
      settings: {
        ...defaultSettings,
        xUrl: 'https://x.com/mondo_live',
        discordUrl: 'https://discord.gg/mondo-live'
      }
    });
    await mountPromise;

    assert.match(grid.innerHTML, /Launch Trailer/);
    assert.doesNotMatch(grid.innerHTML, /Rainbow Orchard/);
    assert.equal(btnTrailers.classList.contains('active'), true);
    assert.match(footerEl.innerHTML, /href="https:\/\/x\.com\/mondo_live"/);
    assert.match(footerEl.innerHTML, /href="https:\/\/discord\.gg\/mondo-live"/);

    unmountWork({ root });
    root._replaceButtons();

    // API failure path: recoverable unavailable UI with Retry (never fake SSR cards or empty state)
    const failFooter = makeElement({ innerHTML: '<a href="https://x.com/gfx_ozai">X</a>' });
    const failRoot = makeWorkRoot({
      ssrCards: [],
      filterButtons: [
        makeButton({ filter: 'All', active: true }),
        makeButton({ filter: 'Thumbnails', active: false })
      ],
      footerEl: failFooter
    });
    const origWarn = console.warn;
    console.warn = () => {};
    try {
      await mountWork({ root: failRoot.root, fetchContent: async () => { throw new Error('offline'); } });
    } finally {
      console.warn = origWarn;
    }
    assert.match(failRoot.grid.innerHTML, /work-unavailable-state|temporarily unavailable/i);
    assert.match(failRoot.grid.innerHTML, /Try again/);
    failRoot.root.querySelectorAll('.filter-list button')[1].click();
    assert.match(failRoot.grid.innerHTML, /work-unavailable-state/);
    assert.doesNotMatch(failRoot.grid.innerHTML, /Rainbow Orchard/);
    assert.match(failFooter.innerHTML, /https:\/\/x\.com\/gfx_ozai/);
    unmountWork({ root: failRoot.root });
  });

  it('LOGIC-001 (DB-only): /work handles empty dataset, stale response after unmount, and repeated mount/unmount cleanly', async () => {
    const btnAll = makeButton({ filter: 'All', active: true });
    const btnThumbs = makeButton({ filter: 'Thumbnails', active: false });
    const footerEl = makeElement({ innerHTML: 'STATIC_FOOTER' });
    const { root, grid } = makeWorkRoot({
      ssrCards: [],
      filterButtons: [btnAll, btnThumbs],
      footerEl
    });

    // Empty authoritative response renders calm empty state (not unavailable)
    await mountWork({ root, fetchContent: async () => ({ ok: true, projects: [], settings: defaultSettings }) });
    assert.match(grid.innerHTML, /empty-state/);
    assert.doesNotMatch(grid.innerHTML, /work-unavailable-state/);
    unmountWork({ root });
    root._replaceButtons();

    // Stale response after unmount must not touch grid or footer
    const staleFooter = makeElement({ innerHTML: 'STATIC_FOOTER' });
    const stale = makeWorkRoot({
      ssrCards: [],
      filterButtons: [makeButton({ filter: 'All', active: true })],
      footerEl: staleFooter
    });
    const pending = deferred();
    const p = mountWork({ root: stale.root, fetchContent: () => pending.promise });
    unmountWork({ root: stale.root });
    pending.resolve({
      ok: true,
      projects: [],
      settings: { ...defaultSettings, xUrl: 'https://x.com/should-not-apply' }
    });
    await p;
    assert.equal(staleFooter.innerHTML, 'STATIC_FOOTER');
    assert.doesNotMatch(stale.grid.innerHTML, /empty-state/);

    // Repeated mount/unmount binds exactly 1 click listener per button
    stale.root._replaceButtons();
    await mountWork({ root: stale.root, fetchContent: async () => ({ ok: true, projects: defaultProjects, settings: defaultSettings }) });
    const secondMountBtn = stale.root.querySelectorAll('.filter-list button')[0];
    assert.equal(secondMountBtn.listenerCount('click'), 1);
    unmountWork({ root: stale.root });
  });

  it('LOGIC-002 & LOGIC-005: homepage hydrates footer + CTA, rejects invalid URLs, and toggles Monthly before load / on failure', async () => {
    const footerEl = makeElement({ innerHTML: 'STATIC_FOOTER' });
    const ctaEl = makeElement({ id: 'contact-mondo', innerHTML: '' });
    const { root, packagesGrid } = makeHomeRoot({ footerEl, ctaEl });
    const pending = deferred();

    const mountPromise = mountHome({ root, fetchContent: () => pending.promise });

    // P09-FIX-D: Early toggle to Monthly BEFORE API resolves keeps neutral placeholders
    // and does NOT render hardcoded default monthly packages.
    const [, monthlyBtn] = root._getToggleButtons();
    monthlyBtn.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.match(packagesGrid.innerHTML, /package-skeleton/);
    assert.doesNotMatch(packagesGrid.innerHTML, /MONDO LOOP|MONDO PLUS|MONDO STUDIO/);
    assert.equal(packagesGrid.dataset.packagesState, 'loading');
    assert.equal(packagesGrid.getAttribute('aria-busy'), 'true');

    // Invalid footer URLs fall back safely to canonical defaults; loaded packages render requested Monthly tab
    const customMonthly = [{
      id: 'custom-m',
      name: 'CUSTOM RETAINER',
      subtitle: 'Live override',
      price: '$1,000',
      cadence: 'per month',
      features: ['Custom item'],
      monthly: true,
      highlighted: true
    }];
    pending.resolve({
      ok: true,
      projects: defaultProjects,
      settings: {
        ...defaultSettings,
        xUrl: 'javascript:alert(1)',
        discordUrl: 'http://insecure.discord.gg/bad',
        packages: customMonthly
      }
    });
    await mountPromise;

    assert.match(packagesGrid.innerHTML, /CUSTOM RETAINER/);
    assert.equal(packagesGrid.dataset.packagesState, 'loaded');
    assert.equal(packagesGrid.dataset.packagesFallback, undefined);
    assert.equal(packagesGrid.getAttribute('aria-busy'), null);
    assert.match(footerEl.innerHTML, new RegExp(`href="${DEFAULT_X_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`));
    assert.match(footerEl.innerHTML, new RegExp(`href="${DEFAULT_DISCORD_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`));
    assert.match(ctaEl.innerHTML, new RegExp(`href="${DEFAULT_DISCORD_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`));

    unmountHome({ root });
    root._replaceToggleButtons();

    // API failure path: degraded fallback leaves loading state deterministically and Monthly still works
    const failFooter = makeElement({ innerHTML: 'STATIC_FOOTER' });
    const failCta = makeElement({ id: 'contact-mondo', innerHTML: '' });
    const failHome = makeHomeRoot({ footerEl: failFooter, ctaEl: failCta });
    const origWarn = console.warn;
    console.warn = () => {};
    try {
      await mountHome({ root: failHome.root, fetchContent: async () => { throw new Error('network down'); } });
    } finally {
      console.warn = origWarn;
    }
    assert.equal(failHome.packagesGrid.dataset.packagesState, 'fallback');
    assert.equal(failHome.packagesGrid.dataset.packagesFallback, 'true');
    assert.equal(failHome.packagesGrid.getAttribute('aria-busy'), null);
    failHome.root._getToggleButtons()[1].click();
    await new Promise((r) => setTimeout(r, 20));
    assert.match(failHome.packagesGrid.innerHTML, /MONDO LOOP/);
    assert.equal(failFooter.innerHTML, 'STATIC_FOOTER');
    unmountHome({ root: failHome.root });
  });

  it('LOGIC-002: standalone footer hydration fetches once on /privacy and skips pages with dedicated loaders', async () => {
    const privacyFooter = makeElement({ innerHTML: 'STATIC_PRIVACY_FOOTER' });
    let privacyCalls = 0;
    const privacyRoot = {
      getElementById: () => null,
      querySelector: (sel) => (sel === '.footer-social-links' ? privacyFooter : null)
    };
    const applied = await hydrateStandaloneFooterSocials({
      root: privacyRoot,
      fetchContent: async () => {
        privacyCalls += 1;
        return {
          ok: true,
          settings: {
            xUrl: 'https://x.com/privacy_test',
            discordUrl: 'https://discord.gg/privacy-test'
          }
        };
      }
    });
    assert.equal(applied, true);
    assert.equal(privacyCalls, 1);
    assert.match(privacyFooter.innerHTML, /href="https:\/\/x\.com\/privacy_test"/);
    assert.match(privacyFooter.innerHTML, /href="https:\/\/discord\.gg\/privacy-test"/);

    // Pages that already load content (#selected-work-grid, #work-grid, #project-main) make 0 extra requests
    for (const markerId of ['selected-work-grid', 'work-grid', 'project-main']) {
      let calls = 0;
      const skipped = await hydrateStandaloneFooterSocials({
        root: {
          getElementById: (id) => (id === markerId ? {} : null),
          querySelector: (sel) => (sel === '.footer-social-links' ? privacyFooter : null)
        },
        fetchContent: async () => {
          calls += 1;
          return { settings: defaultSettings };
        }
      });
      assert.equal(skipped, false);
      assert.equal(calls, 0);
    }

    // Failure on /privacy leaves static fallback intact
    const fallbackFooter = makeElement({ innerHTML: 'KEEP_STATIC' });
    const failed = await hydrateStandaloneFooterSocials({
      root: {
        getElementById: () => null,
        querySelector: (sel) => (sel === '.footer-social-links' ? fallbackFooter : null)
      },
      fetchContent: async () => { throw new Error('offline'); }
    });
    assert.equal(failed, false);
    assert.equal(fallbackFooter.innerHTML, 'KEEP_STATIC');
  });

  it('LOGIC-004 & LOGIC-002 (DB-only): unpublished former default slug never renders synchronously, yields not-found, clears related cards/video, and ignores stale unmount', async () => {
    const footerEl = makeElement({ innerHTML: 'STATIC_FOOTER' });
    const { root, main, errorHost, explore } = makeProjectRoot({ footerEl });
    let paused = false;
    let loaded = false;
    root._setVideo({
      pause() { paused = true; },
      removeAttribute() {},
      load() { loaded = true; }
    });

    const pending = deferred();
    const mountPromise = mountProject({
      root,
      slug: 'rainbow-orchard',
      fetchContent: () => pending.promise,
      trackEvent: () => {}
    });

    // No hardcoded synchronous render before authoritative DB response resolves
    assert.equal(main.classList.contains('has-project-not-found'), false);
    assert.equal(explore.innerHTML, '');
    assert.equal(paused, true);
    assert.equal(loaded, true);

    // Authoritative response omits rainbow-orchard (unpublished)
    pending.resolve({
      ok: true,
      projects: defaultProjects.filter((p) => p.slug !== 'rainbow-orchard'),
      settings: {
        ...defaultSettings,
        xUrl: 'https://x.com/project_live',
        discordUrl: 'https://discord.gg/project-live'
      }
    });
    await mountPromise;

    assert.equal(main.classList.contains('has-project-not-found'), true);
    assert.match(errorHost.innerHTML, /Project not found\./);
    assert.equal(explore.innerHTML, '');
    assert.match(footerEl.innerHTML, /href="https:\/\/x\.com\/project_live"/);
    assert.match(footerEl.innerHTML, /href="https:\/\/discord\.gg\/project-live"/);

    unmountProject({ root });

    // Stale response after unmount must not trigger 404 or footer mutation
    const staleFooter = makeElement({ innerHTML: 'STATIC_FOOTER' });
    const stale = makeProjectRoot({ footerEl: staleFooter });
    const stalePending = deferred();
    const staleMount = mountProject({
      root: stale.root,
      slug: 'cat-battle',
      fetchContent: () => stalePending.promise,
      trackEvent: () => {}
    });
    unmountProject({ root: stale.root });
    stalePending.resolve({
      ok: true,
      projects: [],
      settings: { ...defaultSettings, xUrl: 'https://x.com/stale-ignored' }
    });
    await staleMount;
    assert.equal(staleFooter.innerHTML, 'STATIC_FOOTER');
    assert.equal(stale.main.classList.contains('has-project-not-found'), false);
  });

  it('LOGIC-004 & LOGIC-010: unknown slug clears related cards; 0 or 1 published project clears #explore-grid', async () => {
    const footerEl = makeElement({ innerHTML: 'STATIC_FOOTER' });
    const { root, main, explore } = makeProjectRoot({ footerEl });
    explore.innerHTML = '<a class="project-card" href="/work/stale">Stale Card</a>';

    await mountProject({
      root,
      slug: 'does-not-exist',
      fetchContent: async () => ({
        ok: true,
        projects: [defaultProjects[0]],
        settings: { ...defaultSettings, xUrl: 'https://x.com/unknown_slug_test' }
      }),
      trackEvent: () => {}
    });

    assert.equal(main.classList.contains('has-project-not-found'), true);
    assert.equal(explore.innerHTML, '');
    assert.match(footerEl.innerHTML, /href="https:\/\/x\.com\/unknown_slug_test"/);
    unmountProject({ root });

    // Direct renderProject with 1 project (only self) clears stale #explore-grid
    const oneRoot = makeProjectRoot();
    oneRoot.explore.innerHTML = '<a class="project-card" href="/work/old-card">Old</a>';
    renderProject(defaultProjects[0], [defaultProjects[0]], { root: oneRoot.root, trackView: false });
    assert.equal(oneRoot.explore.innerHTML, '');

    // Empty array also clears #explore-grid
    oneRoot.explore.innerHTML = '<a class="project-card" href="/work/old-card">Old</a>';
    renderProject(defaultProjects[0], [], { root: oneRoot.root, trackView: false });
    assert.equal(oneRoot.explore.innerHTML, '');
  });

  it('Public HTML cleanup, services/process non-interactivity & footer safety (migrated from retired P04A/P05-R2/R5/R6 suites)', () => {
    const rootDir = process.cwd();
    const publicPages = [
      'public/index.html',
      'public/privacy/index.html'
    ];
    assert.equal(fs.existsSync(path.join(rootDir, 'public/work/project.html')), false);

    for (const rel of publicPages) {
      const html = fs.readFileSync(path.join(rootDir, rel), 'utf8');
      assert.doesNotMatch(html, /href=["'][^"']*\/start\b|data-cta-inert/, `${rel} must omit /start and inert CTAs`);
      const footerMatch = html.match(/<footer\s+class="site-footer container">([\s\S]*?)<\/footer>/);
      assert.ok(footerMatch, `${rel} must contain site-footer`);
      const footer = footerMatch[1];
      assert.equal(footer.includes('footer-bg-mark'), false);
      assert.equal(footer.includes('footer-bg-logo'), false);
      assert.doesNotMatch(footer, /studio\s+access/i);
      assert.doesNotMatch(footer, /href=["']\/admin\/?["']/i);
      assert.equal(footer.includes('brand-divider'), false);
      assert.match(footer, /<img src="\/assets\/mondo-mark\.webp" alt="MONDO Mark" class="brand-mark" width="54" height="74"/);
      assert.match(footer, /<img src="\/assets\/mondo-wordmark\.svg" alt="MONDO" class="brand-wordmark" width="170" height="36"/);
      assert.match(footer, /<a class="footer-privacy-link" href="\/privacy">Privacy<\/a>/);
      assert.match(footer, /© <span id="footer-year">2027<\/span> MONDO/);
      assert.match(footer, /Developed by <a class="footer-credit__author" data-developer-credit href="https:\/\/x\.com\/Spitan176" target="_blank" rel="noopener noreferrer">Spitan<\/a>/);
      assert.doesNotMatch(footer, /Crafted by/i);
    }

    const indexHtml = fs.readFileSync(path.join(rootDir, 'public/index.html'), 'utf8');
    assert.equal(indexHtml.includes('package-note'), false);
    const servicesHtml = indexHtml.match(/<section id="services"[\s\S]*?<\/section>/)?.[0] || '';
    assert.equal((servicesHtml.match(/<article class="service-row">/g) || []).length, 3);
    assert.equal(servicesHtml.includes('<a '), false);
    assert.equal(servicesHtml.includes('<button'), false);
    assert.equal(servicesHtml.includes('service-arrow'), false);
    const processHtml = indexHtml.match(/<section id="process"[\s\S]*?<\/section>/)?.[0] || '';
    assert.ok(processHtml.length > 0);
    assert.equal(processHtml.includes('<svg'), false);
  });
});
