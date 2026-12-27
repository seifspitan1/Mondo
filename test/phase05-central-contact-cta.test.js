import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import app from '../server.js';
import { defaultSettings } from '../src/config/defaults.js';
import { TEST_PROJECTS as defaultProjects } from './fixtures/projects.fixture.js';
import { renderPackagesHtml } from '../public/js/features/packages/package-toggle.js';
import { renderProject } from '../public/js/features/project/project-page.js';
import { renderWorkEmptyState } from '../public/js/features/work/filter.js';
import {
  isValidDiscordContactUrl,
  updateCentralDiscordCta
} from '../public/js/features/home/home-page.js';
import {
  CONTACT_HIGHLIGHT_CLASS,
  CONTACT_HIGHLIGHT_MS,
  clearContactHighlight,
  scrollToAnchor,
  triggerContactHighlight
} from '../public/js/features/navigation/navigation.js';

const ROOT_DIR = process.cwd();

describe('MONDO Phase 05 — Central Discord Contact CTA & Sitewide CTA Routing', () => {
  let server;
  let baseUrl;

  before(async () => {
    await new Promise((resolve) => {
      server = app.listen(0, () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        resolve();
      });
    });
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('1-2. Places exactly one central Discord CTA outside #packages-grid with obsolete package note removed', () => {
    const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'public/index.html'), 'utf8');
    const idMatches = indexHtml.match(/id="contact-mondo"/g) || [];
    const btnMatches = indexHtml.match(/class="contact-discord-btn"/g) || [];
    assert.equal(idMatches.length, 1, 'Homepage must have exactly one id="contact-mondo"');
    assert.equal(btnMatches.length, 1, 'Homepage must have exactly one .contact-discord-btn');

    const gridIdx = indexHtml.indexOf('id="packages-grid"');
    const contactIdx = indexHtml.indexOf('id="contact-mondo"');
    const studioIdx = indexHtml.indexOf('id="studio"');
    assert.ok(gridIdx > 0 && contactIdx > gridIdx && studioIdx > contactIdx, '#contact-mondo must sit after #packages-grid inside #packages');
    assert.equal(indexHtml.includes('package-note'), false, '.package-note must be removed');

    // Must be outside #packages-grid closing </div>
    const betweenGridAndContact = indexHtml.slice(gridIdx, contactIdx);
    const openDivs = (betweenGridAndContact.match(/<div\b/g) || []).length;
    const closeDivs = (betweenGridAndContact.match(/<\/div>/g) || []).length;
    assert.equal(openDivs, closeDivs, '#contact-mondo must reside strictly outside #packages-grid');

    assert.match(indexHtml, /Contact Ozai/);
    assert.match(indexHtml, /via Discord/);
    assert.match(indexHtml, /class="contact-discord-btn__icon"/);
  });

  it('1. Enforces exact central button colors, dimensions, radius, and Admin zero-motion isolation', () => {
    const packagesCss = fs.readFileSync(path.join(ROOT_DIR, 'public/css/components/packages.css'), 'utf8');
    assert.match(packagesCss, /\.package-contact-cta\s*\{[\s\S]*justify-content:\s*center;[\s\S]*scroll-margin-top:/);
    assert.match(packagesCss, /\.contact-discord-btn\s*\{[\s\S]*max-width:\s*400px;[\s\S]*min-height:\s*112px;[\s\S]*border-radius:\s*12px;[\s\S]*border:\s*1px solid #353A42;[\s\S]*background-color:\s*#050608;[\s\S]*color:\s*#FFFFFF;/);
    assert.match(packagesCss, /\.contact-discord-btn:hover\s*\{[\s\S]*background-color:\s*#3F5FFF;[\s\S]*border-color:\s*#3F5FFF;[\s\S]*color:\s*#FFFFFF;/);

    const overridesCss = fs.readFileSync(path.join(ROOT_DIR, 'public/css/responsive/overrides.css'), 'utf8');
    assert.match(overridesCss, /\.package-contact-cta\s*\{[\s\S]*scroll-margin-top:\s*93px;/);

    const adminCss = fs.readFileSync(path.join(ROOT_DIR, 'public/css/pages/admin.css'), 'utf8');
    assert.match(adminCss, /\.admin-page \*[\s\S]*transition:\s*none !important;[\s\S]*animation:\s*none !important;/);
  });

  it('3. Reconnects every former inert CTA across static HTML and dynamic JS renderers with zero inert leftovers', () => {
    const publicFiles = [
      'public/index.html',
      'public/privacy/index.html',
      'public/css/base/typography.css',
      'public/css/components/buttons.css',
      'public/css/components/packages.css',
      'public/css/layout/footer.css',
      'public/css/pages/home.css'
    ];
    for (const rel of publicFiles) {
      const text = fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8');
      assert.equal(text.includes('data-cta-inert'), false, `${rel} must not contain data-cta-inert`);
      assert.doesNotMatch(text, /href=["'][^"']*\/start\b/, `${rel} must not link to /start`);
    }

    const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'public/index.html'), 'utf8');
    const homeLinks = indexHtml.match(/href="\/?#contact-mondo"/g) || [];
    assert.equal(homeLinks.length, 2, 'Homepage must have 2 static #contact-mondo CTA anchors (FAQ, CTA banner; 3 package CTAs render dynamically after P09-FIX-D authoritative hydration)');

    assert.equal(fs.existsSync(path.join(ROOT_DIR, 'public/work/project.html')), false);

    const privacyHtml = fs.readFileSync(path.join(ROOT_DIR, 'public/privacy/index.html'), 'utf8');
    assert.equal((privacyHtml.match(/href="\/#contact-mondo"/g) || []).length, 0);

    // Dynamic package cards (One-off and Monthly)
    for (const monthly of [false, true]) {
      const pkgHtml = renderPackagesHtml(defaultSettings.packages, monthly);
      assert.equal((pkgHtml.match(/href="#contact-mondo"/g) || []).length, 3);
      assert.equal(pkgHtml.includes('id="contact-mondo"'), false);
      assert.equal(pkgHtml.includes('data-cta-inert'), false);
    }

    // Dynamic project detail header omits retired header contact CTA (CTA lives in page banner/packages)
    const intro = { innerHTML: '' };
    const noopEl = { innerHTML: '', firstElementChild: null, querySelector: () => null };
    renderProject(defaultProjects[0], defaultProjects, {
      root: {
        title: '',
        getElementById: (id) => (id === 'project-intro-wrap' ? intro : noopEl),
        querySelector: () => null
      },
      trackEvent: () => {}
    });
    assert.doesNotMatch(intro.innerHTML, /href="\/start|data-cta-inert/);
    assert.match(intro.innerHTML, /<a href="\/#work" class="back-link">/);

    // Dynamic work empty state CTA
    const emptyHtml = renderWorkEmptyState('Trailers');
    assert.match(emptyHtml, /<a class="text-link" href="\/#contact-mondo">/);
    assert.match(emptyHtml, /Let’s talk about your trailer/);
  });

  it('4. Safely validates Studio discordUrl and keeps central CTA on approved default or configured HTTPS Discord link', () => {
    const APPROVED_DEFAULT_DISCORD = 'https://discord.com/users/1156746551968923648';
    assert.equal(defaultSettings.discordUrl, APPROVED_DEFAULT_DISCORD, 'Default discordUrl matches approved Owner Discord profile');
    assert.equal(isValidDiscordContactUrl('https://discord.gg/mondo-studio'), true);
    assert.equal(isValidDiscordContactUrl('https://discord.com/users/123456789'), true);
    assert.equal(isValidDiscordContactUrl('https://www.discord.com/invite/mondo'), true);
    assert.equal(isValidDiscordContactUrl(''), false);
    assert.equal(isValidDiscordContactUrl('https://discord.gg/'), false);
    assert.equal(isValidDiscordContactUrl('http://discord.gg/mondo'), false);
    assert.equal(isValidDiscordContactUrl('https://evil.example/discord'), false);
    assert.equal(isValidDiscordContactUrl('javascript:alert(1)'), false);

    const mockBtn = { innerHTML: '<span>Contact Ozai</span>' };
    const container = {
      innerHTML: '',
      querySelector: () => mockBtn
    };
    const mockRoot = {
      getElementById: (id) => (id === 'contact-mondo' ? container : null),
      querySelector: () => null
    };

    // Empty or invalid override falls back safely to approved default Discord URL
    updateCentralDiscordCta({ discordUrl: '' }, mockRoot);
    assert.match(container.innerHTML, new RegExp(`<a class="contact-discord-btn" href="${APPROVED_DEFAULT_DISCORD.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}" target="_blank" rel="noopener noreferrer" data-contact-destination="discord">`));

    updateCentralDiscordCta({ discordUrl: 'javascript:alert(1)' }, mockRoot);
    assert.match(container.innerHTML, new RegExp(APPROVED_DEFAULT_DISCORD.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));

    updateCentralDiscordCta({ discordUrl: 'https://discord.gg/mondo-official' }, mockRoot);
    assert.match(container.innerHTML, /<a class="contact-discord-btn" href="https:\/\/discord\.gg\/mondo-official" target="_blank" rel="noopener noreferrer" data-contact-destination="discord">/);
  });

  it('5. scrollToAnchor centers #contact-mondo with header/boundary guards and restores temporary 1200ms highlight lifecycle', async () => {
    let scrolledTo = null;
    const classes = new Set();
    let focusCount = 0;
    const btnMock = {
      getBoundingClientRect: () => ({ top: 2910, height: 112 }),
      focus: (opts) => {
        if (opts?.preventScroll) focusCount += 1;
      }
    };
    const sectionMock = {
      id: 'contact-mondo',
      classList: {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        contains: (c) => classes.has(c)
      },
      getBoundingClientRect: () => ({ top: 2910, height: 112 }),
      querySelector: (sel) => (sel === '.contact-discord-btn' ? btnMock : null)
    };
    const servicesMock = {
      id: 'services',
      getBoundingClientRect: () => ({ top: 1200, height: 400 }),
      querySelector: () => null
    };

    const prevDoc = globalThis.document;
    const prevWin = globalThis.window;

    globalThis.document = {
      documentElement: { scrollTop: 0, clientHeight: 900, scrollHeight: 5000 },
      body: { scrollHeight: 5000 },
      getElementById: (id) => (id === 'contact-mondo' ? sectionMock : id === 'services' ? servicesMock : null),
      querySelector: (sel) => (sel === '.site-header' ? { offsetHeight: 87 } : null)
    };
    globalThis.window = {
      scrollY: 0,
      pageYOffset: 0,
      innerWidth: 1440,
      innerHeight: 900,
      location: { hash: '' },
      matchMedia: (q) => ({ matches: q.includes('prefers-reduced-motion') }),
      scrollTo: (opts) => { scrolledTo = opts; }
    };

    try {
      assert.equal(CONTACT_HIGHLIGHT_MS, 1200);
      assert.equal(CONTACT_HIGHLIGHT_CLASS, 'is-contact-highlighted');

      // Reduced motion -> instant centered jump (2910 - (900 - 112)/2 = 2516) + immediate highlight
      const ok = scrollToAnchor('#contact-mondo', { smooth: true });
      assert.equal(ok, true);
      assert.equal(scrolledTo.top, 2516);
      assert.equal(scrolledTo.behavior, 'instant');
      assert.equal(classes.has('is-contact-highlighted'), true);
      assert.equal(focusCount, 1);

      // Navigating to another section clears highlight immediately
      scrollToAnchor('#services', { smooth: true });
      assert.equal(classes.has('is-contact-highlighted'), false);

      // Distant smooth scroll with addEventListener defers highlight until settled arrival (zero premature blue)
      const listeners = new Map();
      globalThis.window.matchMedia = () => ({ matches: false });
      globalThis.window.addEventListener = (type, fn) => listeners.set(type, fn);
      globalThis.window.removeEventListener = (type) => listeners.delete(type);
      const prevRaf = globalThis.requestAnimationFrame;
      globalThis.requestAnimationFrame = undefined;
      try {
        scrollToAnchor('#contact-mondo', { smooth: true });
        assert.equal(scrolledTo.behavior, 'smooth');
        assert.equal(classes.has('is-contact-highlighted'), false, 'Must not highlight prematurely while scrolling');

        // Stale scrollend far from destination is ignored
        globalThis.window.scrollY = 400;
        listeners.get('scrollend')?.();
        assert.equal(classes.has('is-contact-highlighted'), false, 'Stale scrollend must be ignored');

        // Settled arrival activates highlight & removes listeners
        globalThis.window.scrollY = 2516;
        listeners.get('scrollend')?.();
        assert.equal(classes.has('is-contact-highlighted'), true, 'Highlight must activate once settled');
        assert.equal(listeners.size, 0, 'Arrival listeners must be cleaned up');

        // Repeat trigger restarts timer cleanly without premature expiry
        assert.equal(triggerContactHighlight(sectionMock, 80), true);
        await new Promise((r) => setTimeout(r, 40));
        assert.equal(triggerContactHighlight(sectionMock, 100), true);
        await new Promise((r) => setTimeout(r, 60));
        assert.equal(classes.has('is-contact-highlighted'), true, 'Restarted highlight must still be active');
        await new Promise((r) => setTimeout(r, 80));
        assert.equal(classes.has('is-contact-highlighted'), false, 'Highlight must expire cleanly after hold');
      } finally {
        globalThis.requestAnimationFrame = prevRaf;
        clearContactHighlight(globalThis.document);
      }
    } finally {
      globalThis.document = prevDoc;
      globalThis.window = prevWin;
    }
  });

  it('7-8. Preserves /start 404, /api/v1/enquiries 404, and compiled style integrity (bundle budgets moved to test/bundle-budgets.test.js)', async () => {
    const resStart = await fetch(`${baseUrl}/start`, { redirect: 'manual' });
    assert.equal(resStart.status, 404);
    assert.equal(resStart.headers.get('cache-control'), 'no-store');

    const resEnq = await fetch(`${baseUrl}/api/v1/enquiries`, { method: 'POST', headers: { origin: baseUrl } });
    assert.equal(resEnq.status, 404);

    const styleBundle = fs.readFileSync(path.join(ROOT_DIR, 'public/dist/css/style.bundle.css'), 'utf8');
    assert.match(styleBundle, /\.contact-discord-btn/);
    assert.equal(styleBundle.includes('data-cta-inert'), false);
  });
});
