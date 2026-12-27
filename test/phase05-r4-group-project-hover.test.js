import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import app from '../server.js';
import { TEST_PROJECTS as defaultProjects } from './fixtures/projects.fixture.js';
import { renderProjectCard } from '../public/js/features/work/card.js';
import { renderFilteredProjectsGrid, setupWorkFilter } from '../public/js/features/work/filter.js';

const ROOT_DIR = process.cwd();

function createMockFilterDom(initialHtml = '') {
  const listeners = new Map();
  const makeButton = (filter, active = false) => {
    const classes = new Set(active ? ['active'] : []);
    const attrs = new Map([
      ['data-filter', filter],
      ['aria-pressed', active ? 'true' : 'false']
    ]);
    return {
      dataset: {},
      classList: {
        add(c) { classes.add(c); },
        remove(c) { classes.delete(c); },
        contains(c) { return classes.has(c); }
      },
      getAttribute(k) { return attrs.get(k) ?? null; },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      addEventListener(type, fn) {
        if (!listeners.has(this)) listeners.set(this, new Map());
        listeners.get(this).set(type, fn);
      },
      click() {
        listeners.get(this)?.get('click')?.();
      }
    };
  };

  const buttons = [
    makeButton('All', true),
    makeButton('Thumbnails', false),
    makeButton('Trailers', false)
  ];

  const grid = {
    id: 'selected-work-grid',
    innerHTML: initialHtml,
    querySelectorAll(sel) {
      if (sel !== '.project-card') return [];
      const matches = grid.innerHTML.match(/<article\s+class="project-card"[\s\S]*?<\/article>/g) || [];
      return matches.map((chunk) => {
        const slug = chunk.match(/data-slug="([^"]+)"/)?.[1] || '';
        const title = chunk.match(/<h3>([^<]+)<\/h3>/)?.[1] || '';
        const src = chunk.match(/<img[^>]*src="([^"]+)"/)?.[1] || '';
        return {
          getAttribute: (k) => (k === 'data-slug' ? slug : null),
          querySelector: (q) => {
            if (q === 'h3') return { textContent: title };
            if (q === 'img') return { getAttribute: (k) => (k === 'src' ? src : null) };
            return null;
          }
        };
      });
    }
  };

  const root = {
    querySelectorAll(sel) {
      return sel === '.selected-work .filter-list button' ? buttons : [];
    },
    getElementById(id) {
      return id === 'selected-work-grid' ? grid : null;
    },
    querySelector(sel) {
      return sel === '#selected-work-grid' ? grid : null;
    }
  };

  return { root, grid, buttons };
}

describe('MONDO Phase 05-R4 — Group Color Reveal on Homepage Project Hover', () => {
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

  it('1. Defines pure-CSS :has() group color reveal, instant mouseout semantics, and @supports fallback inside @media (hover: hover)', () => {
    const homeCss = fs.readFileSync(path.join(ROOT_DIR, 'public/css/pages/home.css'), 'utf8');
    const styleBundle = fs.readFileSync(path.join(ROOT_DIR, 'public/dist/css/style.bundle.css'), 'utf8');

    const hoverMediaMatch = homeCss.match(/@media\s*\(hover:\s*hover\)\s*\{([\s\S]*?)\r?\n\}/);
    assert.ok(hoverMediaMatch, 'home.css must wrap grayscale and group hover inside @media (hover: hover)');
    const hoverBlock = hoverMediaMatch[1];

    // Default monochrome state + bidirectional smooth filter transition
    assert.match(
      hoverBlock,
      /\.selected-work\s+\.project-card\s+\.project-cover\s*>\s*img\s*\{[\s\S]*?filter:\s*grayscale\(100%\)\s+brightness\(0\.82\);[\s\S]*?transition:\s*transform\s+0\.4s\s+ease-out,\s*filter\s+0\.25s\s+ease-out;/
    );

    // Safe fallback for legacy browsers lacking :has()
    assert.match(
      hoverBlock,
      /@supports\s+not\s+selector\(:has\(\*\)\)\s*\{[\s\S]*?\.selected-work\s+\.project-card:hover\s+\.project-cover\s*>\s*img,\s*\.selected-work\s+\.project-card:focus-visible\s+\.project-cover\s*>\s*img\s*\{\s*filter:\s*grayscale\(0%\)\s+brightness\(1\);\s*\}/
    );

    // Group hover & keyboard focus reveal scoped to #selected-work-grid
    const groupRuleMatch = hoverBlock.match(
      /\.selected-work\s+#selected-work-grid:has\(\.project-card:hover\)\s+\.project-card\s+\.project-cover\s*>\s*img,\s*\.selected-work\s+#selected-work-grid:has\(\.project-card:focus-visible\)\s+\.project-card\s+\.project-cover\s*>\s*img\s*\{([^}]*)\}/
    );
    assert.ok(groupRuleMatch, 'home.css must define :has(.project-card:hover) and :has(.project-card:focus-visible) group reveal');
    const groupDecls = groupRuleMatch[1].trim();
    assert.equal(groupDecls, 'filter: grayscale(0%) brightness(1);', 'Group reveal rule must only alter filter (no scale/lift/border on non-hovered cards)');

    // Compiled bundle verification
    assert.match(
      styleBundle,
      /@media\(hover:hover\)\{[\s\S]*?@supports not selector\(:has\(\*\)\)\{\.selected-work \.project-card:hover \.project-cover>img,\.selected-work \.project-card:focus-visible \.project-cover>img\{filter:grayscale\(0%\) brightness\(1\)\}\}\.selected-work #selected-work-grid:has\(\.project-card:hover\) \.project-card \.project-cover>img,\.selected-work #selected-work-grid:has\(\.project-card:focus-visible\) \.project-card \.project-cover>img\{filter:grayscale\(0%\) brightness\(1\)\}\}/
    );
  });

  it('2. Enforces strict interaction scope: heading, filters, explore link, and empty grid space cannot trigger group color', () => {
    const homeHtml = fs.readFileSync(path.join(ROOT_DIR, 'public/index.html'), 'utf8');
    const homeCss = fs.readFileSync(path.join(ROOT_DIR, 'public/css/pages/home.css'), 'utf8');
    const styleBundle = fs.readFileSync(path.join(ROOT_DIR, 'public/dist/css/style.bundle.css'), 'utf8');

    const sectionMatch = homeHtml.match(/<section\s+id="work"\s+class="section selected-work">([\s\S]*?)<\/section>/);
    assert.ok(sectionMatch);
    const sectionHtml = sectionMatch[1];

    const gridStart = sectionHtml.indexOf('<div class="work-grid" id="selected-work-grid"');
    assert.ok(gridStart > 0);
    const beforeGrid = sectionHtml.slice(0, gridStart);
    const gridAndAfter = sectionHtml.slice(gridStart);

    // Heading, signature mark, and filter buttons sit outside #selected-work-grid; Explore all work CTA removed (FIX-03)
    assert.ok(beforeGrid.includes('SELECTED WORK'));
    assert.ok(beforeGrid.includes('mondo-mark--signature'));
    assert.equal(sectionHtml.includes('Explore all work'), false);
    assert.ok(beforeGrid.includes('class="filter-list"'));
    assert.equal(gridAndAfter.includes('filter-list'), false);

    // Must never activate via container :hover (which would trigger on empty grid space or section padding)
    for (const css of [homeCss, styleBundle]) {
      assert.equal(css.includes('#selected-work-grid:hover'), false, 'Empty grid hover must not activate color reveal');
      assert.equal(css.includes('.selected-work:hover'), false, 'Section hover must not activate color reveal');
      assert.equal(css.includes('.work-grid:hover'), false, 'Generic work-grid hover must not exist');
      assert.equal(css.includes('.work-toolbar:hover'), false, 'Toolbar hover must not activate color reveal');
    }
  });

  it('3. Preserves group color structure across category filtering (Thumbnails/Trailers/All) and dynamic hydration', () => {
    const { root, grid, buttons } = createMockFilterDom('');
    const reordered = [defaultProjects[3], defaultProjects[2], defaultProjects[1], defaultProjects[0]];

    // Dynamic hydration replaces static grid cards with all reordered cards inside #selected-work-grid (Phase 05-R7: no 3-card limit)
    setupWorkFilter(reordered, { root });
    const hydratedCards = grid.querySelectorAll('.project-card');
    assert.equal(hydratedCards.length, 4);
    assert.equal(hydratedCards[0].getAttribute('data-slug'), defaultProjects[3].slug);
    assert.equal((grid.innerHTML.match(/class="project-cover"/g) || []).length, 4);

    // Filter to Thumbnails -> preserves .project-card > .project-cover > img inside #selected-work-grid
    buttons[1].click();
    assert.equal(buttons[1].classList.contains('active'), true);
    const thumbCards = grid.querySelectorAll('.project-card');
    assert.equal(thumbCards.length, 4);
    assert.ok(grid.innerHTML.includes('srcset='));
    assert.ok(grid.innerHTML.includes('loading="lazy"'));

    // Filter to Trailers (0 default trailers) -> .empty-state renders with 0 .project-card elements
    buttons[2].click();
    assert.equal(grid.querySelectorAll('.project-card').length, 0);
    assert.ok(grid.innerHTML.includes('class="empty-state"'));

    // Filter to Trailers when dynamic trailers exist -> renders only matching trailer .project-card elements
    const withOneTrailer = [
      { ...defaultProjects[0], category: 'Trailers', video: 'https://example.com/trailer.mp4' },
      ...defaultProjects.slice(1)
    ];
    renderFilteredProjectsGrid(grid, withOneTrailer, 'Trailers');
    assert.equal(grid.querySelectorAll('.project-card').length, 1);

    // Filter back to All -> restores all 4 cards
    buttons[0].click();
    assert.equal(grid.querySelectorAll('.project-card').length, 4);
  });

  it('4. Supports keyboard :focus-visible group reveal, prefers-reduced-motion instant toggle, and touch-only full color', () => {
    const homeCss = fs.readFileSync(path.join(ROOT_DIR, 'public/css/pages/home.css'), 'utf8');
    const styleBundle = fs.readFileSync(path.join(ROOT_DIR, 'public/dist/css/style.bundle.css'), 'utf8');
    const cardsCss = fs.readFileSync(path.join(ROOT_DIR, 'public/css/components/project-cards.css'), 'utf8');

    // Every grayscale() rule in home.css must reside strictly inside @media (hover: hover)
    const hoverMediaMatch = homeCss.match(/@media\s*\(hover:\s*hover\)\s*\{([\s\S]*?)\r?\n\}/);
    assert.ok(hoverMediaMatch);
    const outsideHoverCss = homeCss.replace(hoverMediaMatch[0], '');
    assert.equal(outsideHoverCss.includes('grayscale('), false, 'Touch devices (hover: none) must never receive grayscale() filter');

    // Reduced motion rule disables transition cleanly in source and bundle
    assert.match(
      homeCss,
      /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{\s*\.selected-work\s+\.project-card\s+\.project-cover\s*>\s*img\s*\{\s*transition:\s*none\s*!important;\s*\}\s*\}/
    );
    assert.match(
      styleBundle,
      /@media\(prefers-reduced-motion:reduce\)\{\.selected-work \.project-card \.project-cover>img\{transition:none!important\}\}/
    );

    // Keyboard focus outline remains preserved on individual focused card
    assert.match(cardsCss, /\.project-card:focus-visible,[\s\S]*outline:\s*2px solid var\(--color-ice\);[\s\S]*outline-offset:\s*4px;/);
  });

  it('5. Isolates /work, /work/:slug, and /admin completely and preserves individual card lift/scale/border', async () => {
    const cardsCss = fs.readFileSync(path.join(ROOT_DIR, 'public/css/components/project-cards.css'), 'utf8');
    const workCss = fs.readFileSync(path.join(ROOT_DIR, 'public/css/pages/work.css'), 'utf8');
    const adminCss = fs.readFileSync(path.join(ROOT_DIR, 'public/css/pages/admin.css'), 'utf8');
    assert.equal(fs.existsSync(path.join(ROOT_DIR, 'public/css/pages/project.css')), false);

    for (const [name, css] of [
      ['project-cards.css', cardsCss],
      ['work.css', workCss],
      ['admin.css', adminCss]
    ]) {
      assert.equal(css.includes('grayscale('), false, `${name} must not apply grayscale`);
      assert.equal(css.includes('.selected-work'), false, `${name} must not target .selected-work`);
      assert.equal(css.includes('#selected-work-grid'), false, `${name} must not target #selected-work-grid`);
      assert.equal(/:has\(\s*\.project-card/.test(css), false, `${name} must not include group :has(.project-card...) rule`);
    }

    // Individual lift, border, zoom, and view badge remain strictly per-.project-card:hover
    assert.match(cardsCss, /\.project-card:hover,[\s\S]*border-color:\s*var\(--color-ice\);[\s\S]*transform:\s*translateY\(-2px\);/);
    assert.match(cardsCss, /\.project-card:hover\s+\.project-cover>img\s*\{[\s\S]*transform:\s*scale\(1\.025\);/);

    // Verify routes and CSS bundle delivery over HTTP (retired /work and /work/:slug redirect 301 -> /#work)
    for (const route of ['/', '/admin']) {
      const res = await fetch(`${baseUrl}${route}`);
      assert.equal(res.status, 200, `Expected 200 for ${route}`);
    }
    const workRedirect = await fetch(`${baseUrl}/work`, { redirect: 'manual' });
    assert.equal(workRedirect.status, 301);
    assert.equal(workRedirect.headers.get('location'), '/#work');
    const http = await import('node:http');
    const { _resetSupabaseClientForTesting } = await import('../src/config/supabase.js');
    const prevUrl = process.env.SUPABASE_URL;
    const prevKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const mockDb = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1');
      if (u.pathname === '/rest/v1/mondo_projects') {
        const rows = defaultProjects.slice(0, 1).map((p) => ({
          id: p.id,
          slug: p.slug,
          data: JSON.stringify(p),
          updated_at: '2026-12-20T00:00:00.000Z'
        }));
        res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Range': '0-0/1' });
        return res.end(JSON.stringify(rows));
      }
      res.writeHead(404);
      return res.end();
    });
    await new Promise((resolve) => mockDb.listen(0, '127.0.0.1', resolve));
    process.env.SUPABASE_URL = `http://127.0.0.1:${mockDb.address().port}`;
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'synthetic-hover-test-key-0123456789';
    _resetSupabaseClientForTesting();
    try {
      const projRes = await fetch(`${baseUrl}/work/rainbow-orchard`, { redirect: 'manual' });
      assert.equal(projRes.status, 301, 'Expected 301 redirect for published /work/rainbow-orchard');
      assert.equal(projRes.headers.get('location'), '/#work');
    } finally {
      await new Promise((resolve) => mockDb.close(resolve));
      if (prevUrl !== undefined) process.env.SUPABASE_URL = prevUrl;
      else delete process.env.SUPABASE_URL;
      if (prevKey !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = prevKey;
      else delete process.env.SUPABASE_SERVICE_ROLE_KEY;
      _resetSupabaseClientForTesting();
    }
    const cssRes = await fetch(`${baseUrl}/dist/css/style.bundle.css`);
    assert.equal(cssRes.status, 200);
    const servedCss = await cssRes.text();
    assert.match(servedCss, /#selected-work-grid:has\(\.project-card:hover\)/);

    // Ensure renderProjectCard still produces single-image markup without extra DOM wrappers
    const cardHtml = renderProjectCard(defaultProjects[0], 0, { eager: false });
    assert.equal((cardHtml.match(/<img\b/g) || []).length, 1);
  });
});
