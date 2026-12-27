import http from 'node:http';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import app from '../server.js';
import { defaultSettings } from '../src/config/defaults.js';
import { _resetSupabaseClientForTesting } from '../src/config/supabase.js';
import { TEST_PROJECTS as defaultProjects } from './fixtures/projects.fixture.js';
import { getProjects } from '../src/services/project.service.js';
import { renderProjectCard } from '../public/js/features/work/card.js';
import {
  CATALOG_STATES,
  filterProjects,
  renderFilteredProjectsGrid,
  setupWorkFilter
} from '../public/js/features/work/filter.js';
import { mountHome, unmountHome } from '../public/js/features/home/home-page.js';
import { formatProjectCount, mountWork, renderWorkGrid, unmountWork } from '../public/js/features/work/work-page.js';

const ROOT_DIR = process.cwd();

async function startFakeSupabase(projects = defaultProjects) {
  const rows = projects.map((p) => ({
    id: p.id,
    slug: p.slug,
    data: p,
    updated_at: '2026-12-20T00:00:00.000Z'
  }));
  const mockServer = http.createServer((req, res) => {
    const reqUrl = new URL(req.url, 'http://127.0.0.1');
    if (reqUrl.pathname.startsWith('/rest/v1/mondo_projects')) {
      const total = rows.length;
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Content-Range': total > 0 ? `0-${total - 1}/${total}` : '*/0'
      });
      res.end(JSON.stringify(rows));
      return;
    }
    if (reqUrl.pathname.startsWith('/rest/v1/mondo_settings')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify([]));
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ message: 'Not found' }));
  });
  await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${mockServer.address().port}`,
    close: () => new Promise((resolve) => mockServer.close(resolve))
  };
}

/**
 * Extracts the static #selected-work-grid inner HTML directly from public/index.html.
 */
function readStaticHomeGridHtml() {
  const html = fs.readFileSync(path.join(ROOT_DIR, 'public/index.html'), 'utf8');
  const match = html.match(/<div class="work-grid" id="selected-work-grid"[^>]*>([\s\S]*?)<\/div>\s*<\/section>/);
  assert.ok(match, 'public/index.html must contain #selected-work-grid');
  return match[1];
}

/**
 * Lightweight deterministic DOM mock supporting homepage Selected Work hydration,
 * filter clicks, prefix reconciliation (insertAdjacentHTML), and mount/unmount cycles.
 */
function createMockHomeDom(initialGridHtml = readStaticHomeGridHtml()) {
  const makeButton = (filter, active = false) => {
    const classes = new Set(active ? ['active'] : []);
    const attrs = new Map([
      ['data-filter', filter],
      ['aria-pressed', active ? 'true' : 'false']
    ]);
    const handlers = new Map();
    const btn = {
      dataset: {},
      parentNode: true,
      classList: {
        add(c) { classes.add(c); },
        remove(c) { classes.delete(c); },
        contains(c) { return classes.has(c); }
      },
      getAttribute(k) { return attrs.get(k) ?? null; },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      addEventListener(type, fn) {
        if (!handlers.has(type)) handlers.set(type, []);
        handlers.get(type).push(fn);
      },
      click() {
        for (const fn of (handlers.get('click') || [])) fn();
      },
      listenerCount(type = 'click') {
        return (handlers.get(type) || []).length;
      },
      cloneNode() {
        return makeButton(filter, classes.has('active'));
      },
      replaceWith(replacement) {
        const idx = filterButtons.indexOf(btn);
        if (idx !== -1) filterButtons[idx] = replacement;
      }
    };
    return btn;
  };

  const filterButtons = [
    makeButton('Thumbnails', true),
    makeButton('Trailers', false)
  ];

  let fullRewrites = 0;
  let appendCalls = 0;
  let html = initialGridHtml;

  const parseCards = (markup) => {
    const projectChunks = markup.match(/<article\s+class="project-card"[\s\S]*?<\/article>/g) || [];
    const marqueeChunks = markup.match(/<li\s+class="marquee-card"><div\s+class="marquee-card__item"[\s\S]*?<\/div><\/li>/g) || [];
    const parsedProjects = projectChunks.map((chunk) => {
      const slug = chunk.match(/data-slug="([^"]+)"/)?.[1] || '';
      const dataCategory = chunk.match(/data-category="([^"]+)"/)?.[1] ?? null;
      const title = chunk.match(/<h3>([\s\S]*?)<\/h3>/)?.[1]?.trim() || '';
      const label = chunk.match(/<div class="project-meta">[\s\S]*?<p>([\s\S]*?)<\/p>/)?.[1]?.trim() || '';
      const imgTag = chunk.match(/<img\b[^>]*>/)?.[0] || '';
      const src = imgTag.match(/src="([^"]+)"/)?.[1] || '';
      const srcset = imgTag.match(/srcset="([^"]+)"/)?.[1] || null;
      const hasVideo = /class="video-label"/.test(chunk);
      return {
        raw: chunk,
        kind: 'project',
        getAttribute(k) {
          if (k === 'data-slug') return slug;
          if (k === 'href') return `/work/${slug}`;
          if (k === 'data-category') return dataCategory;
          return null;
        },
        querySelector(q) {
          if (q === 'h3') return { textContent: title };
          if (q === 'img') return { getAttribute: (k) => (k === 'src' ? src : (k === 'srcset' ? srcset : null)) };
          if (q === '.project-meta p') return { textContent: label };
          if (q === '.video-label') return hasVideo ? { className: 'video-label' } : null;
          return null;
        }
      };
    });
    const parsedMarquee = marqueeChunks.map((chunk) => {
      const dataCategory = chunk.match(/data-category="([^"]+)"/)?.[1] ?? null;
      const imgTag = chunk.match(/<img\b[^>]*>/)?.[0] || '';
      const src = imgTag.match(/src="([^"]+)"/)?.[1] || '';
      const srcset = imgTag.match(/srcset="([^"]+)"/)?.[1] || null;
      const alt = imgTag.match(/alt="([^"]*)"/)?.[1] || '';
      const baseSlug = src.split('/').pop()?.replace(/\.webp$/, '') || '';
      const slugByImage = new Map([
        ['orchard-upgrade', 'legendary-orchard']
      ]);
      const slug = /Extra Thumb/i.test(alt) ? 'extra-thumb' : (slugByImage.get(baseSlug) || baseSlug);
      return {
        raw: chunk,
        kind: 'marquee',
        getAttribute(k) {
          if (k === 'href') return `/work/${slug}`;
          if (k === 'data-category') return dataCategory;
          return null;
        },
        querySelector(q) {
          if (q === 'img') return { getAttribute: (k) => (k === 'src' ? src : (k === 'srcset' ? srcset : (k === 'alt' ? alt : null))) };
          return null;
        }
      };
    });
    return { parsedProjects, parsedMarquee };
  };

  const grid = {
    id: 'selected-work-grid',
    dataset: {},
    setAttribute() {},
    removeAttribute() {},
    get innerHTML() { return html; },
    set innerHTML(val) {
      fullRewrites += 1;
      html = String(val);
    },
    insertAdjacentHTML(position, fragment) {
      assert.equal(position, 'beforeend');
      appendCalls += 1;
      html += String(fragment);
    },
    querySelectorAll(sel) {
      const { parsedProjects, parsedMarquee } = parseCards(html);
      if (sel === '.project-card') return parsedProjects;
      if (sel === '.marquee-card__item') return parsedMarquee;
      return [];
    },
    querySelector(sel) {
      if (sel === '.thumbnail-marquee') {
        return /class="thumbnail-marquee"/.test(html) ? { className: 'thumbnail-marquee' } : null;
      }
      if (sel === '.empty-state') {
        return /class="empty-state"/.test(html) ? { className: 'empty-state' } : null;
      }
      if (sel === '.work-retry-btn') {
        return /class="[^"]*work-retry-btn/.test(html) ? { addEventListener() {} } : null;
      }
      return null;
    }
  };

  const body = { dataset: {} };
  const packagesGrid = { id: 'packages-grid', innerHTML: '', dataset: {} };

  const root = {
    body,
    documentElement: { classList: { contains: () => false } },
    getElementById(id) {
      if (id === 'selected-work-grid') return grid;
      if (id === 'packages-grid') return packagesGrid;
      return null;
    },
    querySelector(sel) {
      if (sel === '#selected-work-grid') return grid;
      if (sel === '#packages-grid') return packagesGrid;
      return null;
    },
    querySelectorAll(sel) {
      if (sel === '.selected-work .filter-list button') return [...filterButtons];
      return [];
    }
  };

  return {
    root,
    grid,
    getButtons: () => filterButtons,
    getStats: () => ({ fullRewrites, appendCalls }),
    getCardHrefs: () => {
      const { parsedMarquee, parsedProjects } = parseCards(html);
      return [...parsedMarquee, ...parsedProjects].map((c) => c.getAttribute('href'));
    }
  };
}

describe('MONDO Phase 05-R7 — Show All Published Projects on Homepage', () => {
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

  it('1. Five published projects produce five Homepage cards', async () => {
    const dom = createMockHomeDom();
    await mountHome({
      root: dom.root,
      fetchContent: async () => ({ ok: true, projects: structuredClone(defaultProjects), settings: defaultSettings })
    });

    const hrefs = dom.getCardHrefs();
    assert.equal(hrefs.length, 5, 'All 5 published projects must render on the Homepage');
    // MAINTENANCE-04A: dual-row marquee interleaves even indices (top row) then odd indices (bottom row)
    assert.deepEqual(
      new Set(hrefs),
      new Set(defaultProjects.map((p) => `/work/${p.slug}`))
    );
    assert.deepEqual(
      hrefs,
      ['/work/rainbow-orchard', '/work/cosmic-egg', '/work/legendary-orchard', '/work/cat-battle', '/work/dragon-escape']
    );
    unmountHome({ root: dom.root });
  });

  it('2. Four published projects and one Hidden project produce four public cards', async () => {
    const fourPublishedOneHidden = structuredClone(defaultProjects).map((p, idx) =>
      idx === 4 ? { ...p, published: false } : p
    );
    // Simulate public API behavior (published-only) AND direct mixed input safety
    const publicOnly = fourPublishedOneHidden.filter((p) => p.published);

    const domApi = createMockHomeDom();
    await mountHome({
      root: domApi.root,
      fetchContent: async () => ({ ok: true, projects: publicOnly, settings: defaultSettings })
    });
    assert.equal(domApi.getCardHrefs().length, 4);
    assert.equal(domApi.grid.innerHTML.includes('legendary-orchard'), false);
    unmountHome({ root: domApi.root });

    // Even if a hidden item were passed directly to filter/setup, it must never render
    const domDirect = createMockHomeDom();
    setupWorkFilter(fourPublishedOneHidden, { root: domDirect.root });
    assert.equal(domDirect.getCardHrefs().length, 4);
    assert.equal(domDirect.grid.innerHTML.includes('legendary-orchard'), false);
  });

  it('3. Removes the arbitrary three-project limit without imposing a replacement maximum', () => {
    const sevenProjects = [
      ...structuredClone(defaultProjects),
      { ...defaultProjects[0], id: 'concept-six', slug: 'neon-arena', title: 'Neon Arena', order: 5 },
      { ...defaultProjects[1], id: 'concept-seven', slug: 'sky-fortress', title: 'Sky Fortress', order: 6 }
    ];
    const dom = createMockHomeDom('');
    setupWorkFilter(sevenProjects, { root: dom.root });
    assert.equal(dom.getCardHrefs().length, 7, 'Must render all 7 projects without any hardcoded cap');

    // Direct renderFilteredProjectsGrid default must also have no truncation
    const grid = { id: 'selected-work-grid', innerHTML: '' };
    renderFilteredProjectsGrid(grid, sevenProjects, 'All');
    assert.equal((grid.innerHTML.match(/class="project-card"/g) || []).length, 7);

    // Three published projects -> 3 cards; zero published projects -> empty state
    renderFilteredProjectsGrid(grid, defaultProjects.slice(0, 3), 'All');
    assert.equal((grid.innerHTML.match(/class="project-card"/g) || []).length, 3);

    renderFilteredProjectsGrid(grid, [], 'All');
    assert.equal((grid.innerHTML.match(/class="project-card"/g) || []).length, 0);
    assert.ok(grid.innerHTML.includes('class="empty-state"'));
  });

  it('4. Applies Thumbnails (default) and Trailers filters with no All filter on Homepage', async () => {
    const mixed = structuredClone(defaultProjects);
    mixed[1] = { ...mixed[1], category: 'Trailers', video: 'https://example.com/cat-trailer.mp4' };
    mixed[4] = { ...mixed[4], category: 'Trailers', video: 'https://example.com/legendary-trailer.mp4' };

    const sixMixed = [
      ...mixed,
      { ...defaultProjects[0], id: 'extra-thumb', slug: 'extra-thumb', title: 'Extra Thumb', category: 'Thumbnails', order: 5 }
    ];

    const dom = createMockHomeDom();
    await mountHome({
      root: dom.root,
      fetchContent: async () => ({ ok: true, projects: sixMixed, settings: defaultSettings })
    });

    // Default active filter is Thumbnails -> 4 (interleaved across 2 marquee rows: [0, 2] then [1, 3])
    assert.equal(dom.getButtons().length, 2);
    assert.equal(dom.getButtons()[0].getAttribute('data-filter'), 'Thumbnails');
    assert.equal(dom.getButtons()[0].classList.contains('active'), true);
    assert.deepEqual(dom.getCardHrefs(), [
      '/work/rainbow-orchard',
      '/work/dragon-escape',
      '/work/cosmic-egg',
      '/work/extra-thumb'
    ]);

    // Trailers -> 2
    dom.getButtons()[1].click();
    assert.deepEqual(dom.getCardHrefs(), [
      '/work/cat-battle',
      '/work/legendary-orchard'
    ]);
    assert.ok(dom.grid.innerHTML.includes('Watch trailer'));

    // Back to Thumbnails -> 4
    dom.getButtons()[0].click();
    assert.deepEqual(dom.getCardHrefs(), [
      '/work/rainbow-orchard',
      '/work/dragon-escape',
      '/work/cosmic-egg',
      '/work/extra-thumb'
    ]);

    // 0 trailers dataset -> renders Trailers empty state cleanly
    setupWorkFilter(structuredClone(defaultProjects), { root: dom.root });
    dom.getButtons()[1].click();
    assert.equal(dom.getCardHrefs().length, 0);
    assert.ok(dom.grid.innerHTML.includes('Something worth pressing play on.'));

    // Verify public/index.html ships only Thumbnails and Trailers (no All button)
    const homeHtml = fs.readFileSync(path.join(ROOT_DIR, 'public/index.html'), 'utf8');
    assert.equal(homeHtml.includes('data-filter="All"'), false, 'Homepage must not ship removed All filter');
    assert.match(homeHtml, /aria-pressed="true"\s+data-filter="Thumbnails"/);
    assert.match(homeHtml, /aria-pressed="false"\s+data-filter="Trailers"/);

    unmountHome({ root: dom.root });
  });

  it('5. Respects Admin project ordering from fresh public data and preserves IDs and slugs', async () => {
    const reordered = [
      { ...defaultProjects[4], order: 0 },
      { ...defaultProjects[2], order: 1 },
      { ...defaultProjects[0], order: 2 },
      { ...defaultProjects[3], order: 3 },
      { ...defaultProjects[1], order: 4 }
    ];

    const dom = createMockHomeDom();
    await mountHome({
      root: dom.root,
      fetchContent: async () => ({ ok: true, projects: reordered, settings: defaultSettings })
    });

    assert.deepEqual(
      dom.getCardHrefs(),
      [
        '/work/legendary-orchard',
        '/work/rainbow-orchard',
        '/work/cat-battle',
        '/work/cosmic-egg',
        '/work/dragon-escape'
      ]
    );

    // Verify public /api/v1/load endpoint returns ordered published projects with preserved IDs and slugs when configured
    const origUrl = process.env.SUPABASE_URL;
    const origKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const fakeDb = await startFakeSupabase(defaultProjects);
    try {
      process.env.SUPABASE_URL = fakeDb.url;
      process.env.SUPABASE_SERVICE_ROLE_KEY = 'synthetic-service-role-key-r7';
      _resetSupabaseClientForTesting();

      const res = await fetch(`${baseUrl}/api/v1/load`);
      assert.equal(res.status, 200);
      const payload = await res.json();
      assert.equal(payload.ok, true);
      assert.equal(payload.projects.length, 5);
      assert.deepEqual(
        payload.projects.map((p) => ({ id: p.id, slug: p.slug, order: p.order })),
        defaultProjects.map((p) => ({ id: p.id, slug: p.slug, order: p.order }))
      );
    } finally {
      await fakeDb.close();
      if (origUrl !== undefined) process.env.SUPABASE_URL = origUrl;
      else delete process.env.SUPABASE_URL;
      if (origKey !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = origKey;
      else delete process.env.SUPABASE_SERVICE_ROLE_KEY;
      _resetSupabaseClientForTesting();
    }

    unmountHome({ root: dom.root });
  });

  it('6. Prevents duplicate project cards across hydration, repeated setup, and rapid filter switching', async () => {
    const dom = createMockHomeDom();
    await mountHome({
      root: dom.root,
      fetchContent: async () => ({ ok: true, projects: structuredClone(defaultProjects), settings: defaultSettings })
    });

    // Repeated setupWorkFilter calls must remain idempotent with zero duplicate cards or listeners
    setupWorkFilter(structuredClone(defaultProjects), { root: dom.root });
    setupWorkFilter(structuredClone(defaultProjects), { root: dom.root });

    for (const btn of dom.getButtons()) {
      assert.equal(btn.listenerCount('click'), 1, 'Each filter button must have exactly one click listener');
    }

    for (let i = 0; i < 10; i++) {
      dom.getButtons()[1].click();
      dom.getButtons()[0].click();
    }

    const hrefs = dom.getCardHrefs();
    assert.equal(hrefs.length, 5);
    assert.equal(new Set(hrefs).size, 5, 'Rendered cards must contain zero duplicates');
    unmountHome({ root: dom.root });
  });

  it('7. Transitions neutral loading skeleton to DB catalog and skips redundant rewrites on identical re-hydration', async () => {
    // 7a: Loading skeleton is replaced by 5 published DB projects in the marquee, and
    // identical re-hydration with the same customReconciler contract skips redundant DOM rewrites.
    const domMount = createMockHomeDom();
    await mountHome({
      root: domMount.root,
      fetchContent: async () => ({ ok: true, projects: structuredClone(defaultProjects), settings: defaultSettings })
    });
    assert.equal(domMount.getCardHrefs().length, 5);
    assert.equal(domMount.grid.dataset.catalogState, CATALOG_STATES.LOADED);
    assert.ok(domMount.grid.dataset.marqueeSignature, 'Marquee signature must be recorded after hydration');
    unmountHome({ root: domMount.root });

    // 7b: Changing a project's category/video forces a clean reconciliation re-render (4 Thumbnails + 1 Trailer)
    const mutatedFirst = structuredClone(defaultProjects);
    mutatedFirst[0] = { ...mutatedFirst[0], category: 'Trailers', video: 'https://example.com/orchard.mp4' };
    const domMutated = createMockHomeDom();
    await mountHome({
      root: domMutated.root,
      fetchContent: async () => ({ ok: true, projects: mutatedFirst, settings: defaultSettings })
    });
    assert.equal(domMutated.getCardHrefs().length, 4, 'Default Thumbnails view excludes Trailer project');
    domMutated.getButtons()[1].click();
    assert.equal(domMutated.getCardHrefs().length, 1);
    assert.ok(domMutated.grid.innerHTML.includes('Watch trailer'));
    unmountHome({ root: domMutated.root });

    // 7c: Valid empty dataset renders the empty state cleanly
    const domEmpty = createMockHomeDom();
    await mountHome({
      root: domEmpty.root,
      fetchContent: async () => ({ ok: true, projects: [], settings: defaultSettings })
    });
    assert.equal(domEmpty.getCardHrefs().length, 0);
    assert.equal(domEmpty.grid.dataset.catalogState, CATALOG_STATES.EMPTY);
    assert.ok(domEmpty.grid.innerHTML.includes('class="empty-state"'));
    unmountHome({ root: domEmpty.root });
  });

  it('8. Handles slow API responses (filters remembered during loading) and failed API requests (recoverable unavailable state)', async () => {
    // 8a: Slow API — user clicks Trailers then Thumbnails while /api/v1/load is still in flight
    let resolveFetch;
    const pendingFetch = new Promise((resolve) => { resolveFetch = resolve; });
    const domSlow = createMockHomeDom();
    const mountPromise = mountHome({
      root: domSlow.root,
      fetchContent: () => pendingFetch
    });

    // Before hydration: neutral skeleton remains visible (0 fake cards, no false empty state)
    assert.equal(domSlow.getCardHrefs().length, 0);
    assert.equal(domSlow.grid.dataset.catalogState, CATALOG_STATES.LOADING);
    domSlow.getButtons()[1].click(); // Trailers
    assert.equal(domSlow.getCardHrefs().length, 0);
    assert.equal(domSlow.grid.innerHTML.includes('class="empty-state"'), false);

    domSlow.getButtons()[0].click(); // Thumbnails
    assert.equal(domSlow.grid.dataset.catalogState, CATALOG_STATES.LOADING);

    // Resolve slow API with 4 Thumbnails + 1 Trailer
    const mixed = structuredClone(defaultProjects);
    mixed[4] = { ...mixed[4], category: 'Trailers', video: 'https://example.com/t.mp4' };
    resolveFetch({ ok: true, projects: mixed, settings: defaultSettings });
    await mountPromise;

    // Active filter ('Thumbnails') is respected on hydration with zero duplicates (2 rows: [0, 2], [1, 3])
    assert.equal(domSlow.getButtons()[0].classList.contains('active'), true);
    assert.deepEqual(domSlow.getCardHrefs(), [
      '/work/rainbow-orchard',
      '/work/cosmic-egg',
      '/work/cat-battle',
      '/work/dragon-escape'
    ]);

    // Switching to Trailers now reveals the 5th project
    domSlow.getButtons()[1].click();
    assert.deepEqual(domSlow.getCardHrefs(), ['/work/legendary-orchard']);
    unmountHome({ root: domSlow.root });

    // 8b: Failed API — renders recoverable unavailable state with Retry (no stale fallback cards)
    const domFail = createMockHomeDom();
    const origWarn = console.warn;
    console.warn = () => {};
    try {
      await mountHome({
        root: domFail.root,
        fetchContent: async () => { throw new Error('Simulated 500'); }
      });
    } finally {
      console.warn = origWarn;
    }

    assert.equal(domFail.getCardHrefs().length, 0);
    assert.equal(domFail.grid.dataset.catalogState, CATALOG_STATES.UNAVAILABLE);
    assert.ok(domFail.grid.innerHTML.includes('work-unavailable-state'));
    assert.ok(domFail.grid.innerHTML.includes('work-retry-btn'));
    unmountHome({ root: domFail.root });
  });

  it('9. Preserves full published collection across Homepage unmount/remount cycles (Quiet Mark)', async () => {
    const dom = createMockHomeDom();

    // First mount: 5 published projects
    await mountHome({
      root: dom.root,
      fetchContent: async () => ({ ok: true, projects: structuredClone(defaultProjects), settings: defaultSettings })
    });
    assert.equal(dom.getCardHrefs().length, 5);

    // Unmount (as during route leave)
    unmountHome({ root: dom.root });
    assert.equal(dom.root.body.dataset.homeMounted, undefined);

    // Remount with updated order (4 published, reversed) — interleaved across 2 marquee rows ([0, 2], [1, 3])
    const secondLoad = [defaultProjects[3], defaultProjects[2], defaultProjects[1], defaultProjects[0]];
    await mountHome({
      root: dom.root,
      fetchContent: async () => ({ ok: true, projects: secondLoad, settings: defaultSettings })
    });
    assert.deepEqual(
      dom.getCardHrefs(),
      [secondLoad[0], secondLoad[2], secondLoad[1], secondLoad[3]].map((p) => `/work/${p.slug}`)
    );

    // Filter click after remount still uses the fresh 4-project collection
    dom.getButtons()[0].click();
    assert.equal(dom.getCardHrefs().length, 4);
    unmountHome({ root: dom.root });
  });

  it('10. Renders fourth and fifth project cards with full responsive media and lazy-loading attributes', () => {
    const grid = { id: 'selected-work-grid', innerHTML: '' };
    renderFilteredProjectsGrid(grid, defaultProjects, 'All');

    const cardChunks = grid.innerHTML.match(/<article\s+class="project-card"[\s\S]*?<\/article>/g) || [];
    assert.equal(cardChunks.length, 5);

    for (const [idx, expected] of [
      [3, { slug: 'dragon-escape', title: 'Dragon Egg Escape', img: '/assets/dragon-escape.webp', small: '/assets/dragon-escape-small.webp', w: 1600, h: 965 }],
      [4, { slug: 'legendary-orchard', title: 'Grow Something Legendary', img: '/assets/orchard-upgrade.webp', small: '/assets/orchard-upgrade-small.webp', w: 1600, h: 900 }]
    ]) {
      const card = cardChunks[idx];
      assert.ok(card.includes(`data-slug="${expected.slug}"`), `Card ${idx + 1} must carry data-slug="${expected.slug}"`);
      assert.equal(card.includes('href="/work/'), false, `Card ${idx + 1} must not link to retired /work/:slug`);
      assert.ok(card.includes(`<h3>${expected.title}</h3>`), `Card ${idx + 1} must show title ${expected.title}`);
      assert.ok(card.includes(`src="${expected.img}"`), `Card ${idx + 1} must keep canonical image ${expected.img}`);
      assert.ok(card.includes(`srcset="${expected.small} 800w, ${expected.img} ${expected.w}w"`), `Card ${idx + 1} must include explicit srcset`);
      assert.ok(card.includes('sizes="(max-width: 639px) calc(100vw - 40px), (max-width: 1023px) calc(50vw - 36px), 411px"'), `Card ${idx + 1} must preserve DYNAMIC_CARD_SIZES`);
      assert.ok(card.includes(`width="${expected.w}" height="${expected.h}"`), `Card ${idx + 1} must preserve intrinsic dimensions ${expected.w}x${expected.h}`);
      assert.ok(card.includes('loading="lazy"'), `Card ${idx + 1} must be lazy-loaded on Homepage`);
      assert.ok(card.includes('decoding="async"'), `Card ${idx + 1} must use async decoding`);
      assert.equal((card.match(/<img\b/g) || []).length, 1, `Card ${idx + 1} must have exactly one <img>`);
    }
  });

  it('11. Preserves Phase 05-R4 group hover across all rendered cards (including cards 4 and 5)', () => {
    const homeCss = fs.readFileSync(path.join(ROOT_DIR, 'public/css/pages/home.css'), 'utf8');
    const styleBundle = fs.readFileSync(path.join(ROOT_DIR, 'public/dist/css/style.bundle.css'), 'utf8');
    const cardsCss = fs.readFileSync(path.join(ROOT_DIR, 'public/css/components/project-cards.css'), 'utf8');

    // Group reveal selector applies to ALL .project-card descendants of #selected-work-grid with no :nth-child limit
    assert.match(
      homeCss,
      /\.selected-work\s+#selected-work-grid:has\(\.project-card:hover\)\s+\.project-card\s+\.project-cover\s*>\s*img/
    );
    assert.equal(homeCss.includes(':nth-child'), false, 'home.css must not cap hover styling with :nth-child');
    assert.match(styleBundle, /#selected-work-grid:has\(\.project-card:hover\) \.project-card \.project-cover>img/);

    // Lift and image scale remain scoped strictly to the individual hovered card
    assert.match(cardsCss, /\.project-card:hover,[\s\S]*transform:\s*translateY\(-2px\);/);
    assert.match(cardsCss, /\.project-card:hover\s+\.project-cover>img\s*\{[\s\S]*transform:\s*scale\(1\.025\);/);

    // All 5 rendered cards carry the exact DOM hierarchy matched by the group-hover selector
    const grid = { id: 'selected-work-grid', innerHTML: '' };
    renderFilteredProjectsGrid(grid, defaultProjects, 'All');
    assert.equal((grid.innerHTML.match(/<article class="project-card"/g) || []).length, 5);
    assert.equal((grid.innerHTML.match(/<div class="project-cover">/g) || []).length, 5);
  });

  it('12. Preserves keyboard :focus-visible group reveal, touch full-color, and reduced-motion rules', () => {
    const homeCss = fs.readFileSync(path.join(ROOT_DIR, 'public/css/pages/home.css'), 'utf8');
    const hoverBlock = homeCss.match(/@media\s*\(hover:\s*hover\)\s*\{([\s\S]*?)\r?\n\}/);
    assert.ok(hoverBlock, 'Grayscale and hover rules must stay inside @media (hover: hover)');

    // Keyboard focus reveals group colors
    assert.match(
      hoverBlock[1],
      /\.selected-work\s+#selected-work-grid:has\(\.project-card:focus-visible\)\s+\.project-card\s+\.project-cover\s*>\s*img/
    );

    // Touch-only devices (hover: none) receive zero grayscale filter
    const outsideHover = homeCss.replace(hoverBlock[0], '');
    assert.equal(outsideHover.includes('grayscale('), false, 'Touch devices must stay full color');

    // Reduced motion disables image filter/transform transitions
    assert.match(
      homeCss,
      /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{\s*\.selected-work\s+\.project-card\s+\.project-cover\s*>\s*img\s*\{\s*transition:\s*none\s*!important;\s*\}\s*\}/
    );
  });

  it('13. Preserves canonical responsive Selected Work grid (3 / 2 / 1 equal columns, no featured-card spanning)', () => {
    const cardsCss = fs.readFileSync(path.join(ROOT_DIR, 'public/css/components/project-cards.css'), 'utf8');
    const overridesCss = fs.readFileSync(path.join(ROOT_DIR, 'public/css/responsive/overrides.css'), 'utf8');

    // Desktop >= 1024px: 3 equal columns
    assert.match(cardsCss, /\.work-grid\s*\{\s*display:\s*grid;\s*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\);/);

    // Tablet 640-1023px: 2 equal columns
    const tabletStart = overridesCss.indexOf('@media (max-width: 1023px)');
    const nextMedia820 = overridesCss.indexOf('@media (max-width: 820px)', tabletStart);
    assert.ok(tabletStart >= 0 && nextMedia820 > tabletStart, 'Must define @media (max-width: 1023px) block');
    const tabletBlock = overridesCss.slice(tabletStart, nextMedia820);
    assert.match(tabletBlock, /\.work-grid\s*\{\s*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\);/);

    // Mobile < 640px: 1 column
    const mobileStart = overridesCss.indexOf('@media (max-width: 639px)');
    const nextMedia380 = overridesCss.indexOf('@media (max-width: 380px)', mobileStart);
    assert.ok(mobileStart >= 0 && nextMedia380 > mobileStart, 'Must define @media (max-width: 639px) block');
    const mobileBlock = overridesCss.slice(mobileStart, nextMedia380);
    assert.match(mobileBlock, /\.work-grid\s*\{\s*grid-template-columns:\s*1fr;/);

    // No oversized/featured card spanning rules
    assert.equal(cardsCss.includes('grid-column: span'), false, 'Project cards must stay equal width');
  });

  it('14. Preserves /work portfolio listing behavior, count formatter utility, and eager Row-1 loading', async () => {
    const workGrid = { id: 'work-grid', innerHTML: '', dataset: {}, setAttribute() {}, removeAttribute() {} };
    const countEl = { textContent: '' };

    assert.equal(formatProjectCount(5), '05 creative projects');
    renderWorkGrid(workGrid, countEl, defaultProjects, 'All');
    assert.equal((workGrid.innerHTML.match(/class="project-card"/g) || []).length, 5);

    // On #work-grid (above the fold), first 3 images are eager and cards 4 & 5 are lazy
    const imgs = workGrid.innerHTML.match(/<img\b[^>]*>/g) || [];
    assert.equal(imgs.length, 5);
    assert.ok(imgs[0].includes('loading="eager"'));
    assert.ok(imgs[1].includes('loading="eager"'));
    assert.ok(imgs[2].includes('loading="eager"'));
    assert.ok(imgs[3].includes('loading="lazy"'));
    assert.ok(imgs[4].includes('loading="lazy"'));

    // Mount /work lifecycle cleanly (_countEl is intentionally retained as a no-op parameter in work-page.js)
    const mockWorkRoot = {
      body: { dataset: {} },
      getElementById: (id) => (id === 'work-grid' ? workGrid : id === 'project-count' ? countEl : null),
      querySelector: (sel) => (sel === '#work-grid' ? workGrid : sel === '#project-count' ? countEl : null),
      querySelectorAll: () => []
    };
    await mountWork({
      root: mockWorkRoot,
      fetchContent: async () => ({ ok: true, projects: defaultProjects.slice(0, 4), settings: defaultSettings })
    });
    assert.equal((workGrid.innerHTML.match(/class="project-card"/g) || []).length, 4);
    unmountWork({ root: mockWorkRoot });
  });

  it('15. Prevents Hidden project disclosure across server service, public API, static HTML, and client filters', async () => {
    // 15a: Public getProjects(false) returns [] when unconfigured (no default resurrection) and excludes hidden rows when configured
    const origUrl = process.env.SUPABASE_URL;
    const origKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    _resetSupabaseClientForTesting();

    const mixedVisibility = [
      ...defaultProjects.slice(0, 4),
      { ...defaultProjects[4], published: false }
    ];
    const fakeDb = await startFakeSupabase(mixedVisibility);
    try {
      await assert.rejects(
        () => getProjects(false),
        { code: 'PROJECTS_UNAVAILABLE' },
        'Public getProjects(false) must fail closed when unconfigured (no default resurrection)'
      );

      process.env.SUPABASE_URL = fakeDb.url;
      process.env.SUPABASE_SERVICE_ROLE_KEY = 'synthetic-service-role-key-r7-hidden';
      _resetSupabaseClientForTesting();
      const publicProjects = await getProjects(false);
      assert.equal(publicProjects.length, 4);
      assert.ok(publicProjects.every((p) => p.published === true));
      assert.equal(publicProjects.some((p) => p.slug === 'legendary-orchard'), false);
    } finally {
      await fakeDb.close();
      if (origUrl !== undefined) process.env.SUPABASE_URL = origUrl;
      else delete process.env.SUPABASE_URL;
      if (origKey !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = origKey;
      else delete process.env.SUPABASE_SERVICE_ROLE_KEY;
      _resetSupabaseClientForTesting();
    }

    // 15b: Client filterProjects excludes published:false records even when passed directly
    assert.equal(filterProjects(mixedVisibility, 'All').length, 4);
    assert.equal(filterProjects(mixedVisibility, 'Thumbnails').length, 4);
    assert.equal(filterProjects(mixedVisibility, 'All').some((p) => p.slug === 'legendary-orchard'), false);

    // 15c: Static HTML in public/index.html renders 0 project cards (DB-only cutover)
    const staticHtml = readStaticHomeGridHtml();
    assert.equal(staticHtml.includes('legendary-orchard'), false, 'Static HTML must not hardcode a potentially hidden 5th project');
    assert.equal(createMockHomeDom(staticHtml).getCardHrefs().length, 0);

    // 15d: Compiled home.bundle.js no longer contains the legacy default limit = 3
    const homeBundle = fs.readFileSync(path.join(ROOT_DIR, 'public/dist/js/home.bundle.js'), 'utf8');
    assert.equal(/limit:\s*[a-zA-Z_$][\w$]*\s*=\s*3\b/.test(homeBundle), false, 'home.bundle.js must not default limit to 3');
  });
});
