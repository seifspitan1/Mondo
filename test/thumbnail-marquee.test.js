/**
 * MAINTENANCE-04A & FIX-01 — Cinematic Thumbnail Marquee Unit & Contract Suite
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  MARQUEE_CARD_SIZES,
  MARQUEE_DUAL_ROW_MIN_COUNT,
  MARQUEE_MAX_CYCLE_REPEATS,
  MARQUEE_SINGLE_ROW_MIN_COUNT,
  buildMarqueeSignature,
  buildRowEnrichmentItems,
  computeCycleRepeats,
  partitionMarqueeRows,
  renderMarqueeCard,
  renderThumbnailMarqueeHtml
} from '../public/js/features/work/thumbnail-marquee.js';
import { TEST_PROJECTS } from './fixtures/projects.fixture.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function countAccessibleLinks(html) {
  const ulBlocks = html.match(/<ul\b[^>]*data-marquee-primary="true"[^>]*>[\s\S]*?<\/ul>/g)
    || html.match(/<ul\b[^>]*class="thumbnail-marquee__group"[^>]*>[\s\S]*?<\/ul>/g)
    || [];
  const hrefs = [];
  for (const ul of ulBlocks) {
    for (const m of ul.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>/g)) {
      const tag = m[0];
      assert.equal(tag.includes('tabindex="-1"'), false, 'Primary marquee link must remain keyboard-focusable');
      assert.equal(tag.includes('aria-hidden="true"'), false, 'Primary marquee link must remain accessible');
      hrefs.push(m[1]);
    }
  }
  return hrefs;
}

describe('MAINTENANCE-04A — Cinematic Thumbnail Marquee', () => {
  it('partitions 0 (empty), 1 (static), 2-3 (single moving row), and 4+ (dual opposite rows)', () => {
    assert.deepEqual(partitionMarqueeRows([]), { mode: 'empty', rows: [] });
    assert.deepEqual(
      partitionMarqueeRows([{ ...TEST_PROJECTS[0], published: false }]),
      { mode: 'empty', rows: [] }
    );

    const one = partitionMarqueeRows(TEST_PROJECTS.slice(0, 1));
    assert.equal(one.mode, 'static');
    assert.equal(one.rows.length, 1);
    assert.equal(one.rows[0].length, 1);

    const two = partitionMarqueeRows(TEST_PROJECTS.slice(0, MARQUEE_SINGLE_ROW_MIN_COUNT));
    assert.equal(two.mode, 'marquee');
    assert.equal(two.rows.length, 1);
    assert.equal(two.rows[0].length, 2);

    const three = partitionMarqueeRows(TEST_PROJECTS.slice(0, MARQUEE_DUAL_ROW_MIN_COUNT - 1));
    assert.equal(three.mode, 'marquee');
    assert.equal(three.rows.length, 1);
    assert.equal(three.rows[0].length, 3);

    const four = partitionMarqueeRows(TEST_PROJECTS.slice(0, 4));
    assert.equal(four.mode, 'marquee');
    assert.equal(four.rows.length, 2);
    assert.equal(four.rows[0].length, 2);
    assert.equal(four.rows[1].length, 2);

    const five = partitionMarqueeRows(TEST_PROJECTS);
    assert.equal(five.mode, 'marquee');
    assert.equal(five.rows.length, 2);
    assert.deepEqual(five.rows[0].map((p) => p.slug), ['rainbow-orchard', 'cosmic-egg', 'legendary-orchard']);
    assert.deepEqual(five.rows[1].map((p) => p.slug), ['cat-battle', 'dragon-escape']);

    const twelve = Array.from({ length: 12 }, (_, i) => ({
      ...TEST_PROJECTS[i % TEST_PROJECTS.length],
      id: `p-${i}`,
      slug: `project-${i}`,
      title: `Project ${i}`,
      order: i
    }));
    const many = partitionMarqueeRows(twelve);
    assert.equal(many.mode, 'marquee');
    assert.equal(many.rows[0].length, 6);
    assert.equal(many.rows[1].length, 6);
  });

  it('enriches small dual-row inert cycles with real sibling projects without fabricating or duplicating accessible items', () => {
    const five = partitionMarqueeRows(TEST_PROJECTS);
    const topEnrich = buildRowEnrichmentItems(five.rows, 0);
    const botEnrich = buildRowEnrichmentItems(five.rows, 1);
    assert.deepEqual(topEnrich.map((p) => p.slug), ['cat-battle', 'dragon-escape']);
    assert.deepEqual(botEnrich.map((p) => p.slug), ['cosmic-egg', 'legendary-orchard', 'rainbow-orchard']);

    // Verify rendered HTML still exposes strictly 5 unique accessible links
    const html5 = renderThumbnailMarqueeHtml(TEST_PROJECTS, { cycleRepeats: 1, eager: false });
    const acc5 = countAccessibleLinks(html5);
    assert.equal(acc5.length, 5);
    assert.equal(new Set(acc5).size, 5);

    // Large dual rows (4+ per row) skip cross-row enrichment entirely
    const eight = Array.from({ length: 8 }, (_, i) => ({
      ...TEST_PROJECTS[i % TEST_PROJECTS.length],
      id: `e-${i}`,
      slug: `proj-${i}`,
      title: `Proj ${i}`,
      order: i
    }));
    const parted8 = partitionMarqueeRows(eight);
    assert.deepEqual(buildRowEnrichmentItems(parted8.rows, 0), []);
    assert.deepEqual(buildRowEnrichmentItems(parted8.rows, 1), []);

    // Single-row collections (2-3) never cross-row enrich
    const two = partitionMarqueeRows(TEST_PROJECTS.slice(0, 2));
    assert.deepEqual(buildRowEnrichmentItems(two.rows, 0), []);
  });

  it('bounds loop cycle repeats cleanly across standard and ultrawide viewports', () => {
    assert.equal(computeCycleRepeats(1440, 2400), 1);
    assert.equal(computeCycleRepeats(1440, 1180), 2);
    assert.equal(computeCycleRepeats(1920, 760), 3);
    assert.equal(computeCycleRepeats(8000, 400), MARQUEE_MAX_CYCLE_REPEATS);
    assert.equal(computeCycleRepeats(0, 400), 1);
    assert.equal(computeCycleRepeats(1440, 0), 1);
  });

  it('renders accessible unique links only, hides clones from keyboard/SR, and omits videos', () => {
    const html = renderThumbnailMarqueeHtml(TEST_PROJECTS, { cycleRepeats: 2, eager: false });
    const accessible = countAccessibleLinks(html);
    assert.equal(accessible.length, 5);
    assert.equal(new Set(accessible).size, 5);

    assert.equal(html.includes('<video'), false, 'Marquee must never embed or autoplay video elements');
    assert.equal(html.includes('data-direction="left"'), true);
    assert.equal(html.includes('data-direction="right"'), true);
    assert.equal(html.includes('thumbnail-marquee__toggle'), false, 'Pause/Resume button must be completely removed (FIX-02)');
    assert.equal(html.includes('thumbnail-marquee__controls'), false, 'Pause control wrapper must be completely removed (FIX-02)');
    assert.equal(html.includes('data-paused'), false, 'data-paused state attribute must be completely removed (FIX-02)');
    assert.equal(html.includes('aria-pressed='), false, 'No Pause/Resume aria-pressed button may exist in marquee markup');

    // Every cloned link must remain clickable while inert to keyboard focus and assistive tech
    const cloneLinks = html.match(/<div class="marquee-card" aria-hidden="true" data-marquee-clone="true"><a[^>]+>/g) || [];
    assert.ok(cloneLinks.length > 0);
    for (const tag of cloneLinks) {
      assert.ok(tag.includes('tabindex="-1"'), `Clone link missing tabindex=-1: ${tag}`);
      assert.ok(tag.includes('aria-hidden="true"'), `Clone link missing aria-hidden=true: ${tag}`);
      assert.ok(tag.includes('href="/work/'), `Clone link must preserve real project href: ${tag}`);
    }

    // 1 thumbnail stays static with zero clones and no pause button
    const staticHtml = renderThumbnailMarqueeHtml(TEST_PROJECTS.slice(0, 1));
    assert.equal(staticHtml.includes('data-marquee-mode="static"'), true);
    assert.equal(staticHtml.includes('data-marquee-clone="true"'), false);
    assert.equal(staticHtml.includes('thumbnail-marquee__toggle'), false);
    assert.deepEqual(countAccessibleLinks(staticHtml), ['/work/rainbow-orchard']);

    // 2 thumbnails render one continuous moving row with zero pause button and strictly 2 accessible links
    const twoHtml = renderThumbnailMarqueeHtml(TEST_PROJECTS.slice(0, 2), { cycleRepeats: 2 });
    assert.equal(twoHtml.includes('data-marquee-mode="marquee"'), true);
    assert.equal(twoHtml.includes('data-row-count="1"'), true);
    assert.equal(twoHtml.includes('data-direction="left"'), true);
    assert.equal(twoHtml.includes('data-direction="right"'), false);
    assert.equal(twoHtml.includes('thumbnail-marquee__toggle'), false);
    assert.deepEqual(countAccessibleLinks(twoHtml), ['/work/rainbow-orchard', '/work/cat-battle']);

    // 3 thumbnails render one continuous moving row with strictly 3 accessible links
    const threeHtml = renderThumbnailMarqueeHtml(TEST_PROJECTS.slice(0, 3), { cycleRepeats: 2 });
    assert.equal(threeHtml.includes('data-marquee-mode="marquee"'), true);
    assert.equal(threeHtml.includes('data-row-count="1"'), true);
    assert.deepEqual(countAccessibleLinks(threeHtml), ['/work/rainbow-orchard', '/work/cat-battle', '/work/cosmic-egg']);
  });

  it('reuses responsive WebP srcset, escapes untrusted titles, and keeps lazy loading default', () => {
    const xssProject = {
      ...TEST_PROJECTS[0],
      title: 'Test <img src=x onerror=alert(1)>'
    };
    const cardHtml = renderMarqueeCard(xssProject, { isClone: false, eager: false });
    assert.ok(cardHtml.includes('srcset="/assets/rainbow-orchard-small.webp 800w, /assets/rainbow-orchard.webp 1600w"'));
    assert.ok(cardHtml.includes(`sizes="${MARQUEE_CARD_SIZES}"`));
    assert.ok(cardHtml.includes('loading="lazy"'));
    assert.ok(cardHtml.includes('decoding="async"'));
    assert.equal(cardHtml.includes('<img src=x'), false, 'Project title must be HTML-escaped');
    assert.ok(cardHtml.includes('&lt;img src=x'));

    const cloneHtml = renderMarqueeCard(TEST_PROJECTS[0], { isClone: true, eager: false });
    assert.ok(cloneHtml.includes('alt=""'));
    assert.ok(cloneHtml.includes('tabindex="-1"'));
  });

  it('produces deterministic signatures reflecting edits, ordering, and visibility', () => {
    const sigA = buildMarqueeSignature(TEST_PROJECTS);
    const sigB = buildMarqueeSignature(structuredClone(TEST_PROJECTS));
    assert.equal(sigA, sigB);

    const edited = structuredClone(TEST_PROJECTS);
    edited[0].title = 'Renamed Orchard';
    assert.notEqual(buildMarqueeSignature(edited), sigA);

    const reordered = [TEST_PROJECTS[1], TEST_PROJECTS[0], ...TEST_PROJECTS.slice(2)];
    assert.notEqual(buildMarqueeSignature(reordered), sigA);

    const hidden = structuredClone(TEST_PROJECTS);
    hidden[4].published = false;
    assert.notEqual(buildMarqueeSignature(hidden), sigA);
  });

  it('guards onFocusIn against pointer/clone jumps, removes Pause button/state completely, and removes work.bundle', () => {
    const styleCss = fs.readFileSync(path.join(ROOT_DIR, 'public/css/style.css'), 'utf8');
    const marqueeCss = fs.readFileSync(path.join(ROOT_DIR, 'public/css/components/thumbnail-marquee.css'), 'utf8');
    const marqueeJs = fs.readFileSync(path.join(ROOT_DIR, 'public/js/features/work/thumbnail-marquee.js'), 'utf8');
    const filterJs = fs.readFileSync(path.join(ROOT_DIR, 'public/js/features/work/filter.js'), 'utf8');

    assert.match(styleCss, /@import\s+['"]\.\/components\/thumbnail-marquee\.css['"];/);
    assert.ok(marqueeCss.includes('translate3d('));
    assert.ok(marqueeCss.includes('@media (prefers-reduced-motion: reduce)'));
    assert.ok(marqueeCss.includes(':where('), 'Running rule must use :where() so row :hover/:focus-within pause wins');
    assert.ok(marqueeCss.includes(':has(.marquee-card__link:focus-visible)'), 'Mask lift must apply only on keyboard focus-visible');
    assert.ok(marqueeCss.includes('touch-action: pan-y pinch-zoom;'));
    assert.ok(marqueeCss.includes('--marquee-speed: 30;'));
    assert.equal(marqueeCss.includes('thumbnail-marquee__toggle'), false, 'Pause toggle CSS must be removed');
    assert.equal(marqueeCss.includes('thumbnail-marquee__controls'), false, 'Pause controls CSS must be removed');
    assert.equal(marqueeCss.includes('data-paused'), false, 'data-paused CSS selector must be removed');
    assert.equal(marqueeJs.includes('thumbnail-marquee__toggle'), false, 'Pause toggle markup/handler must be removed');
    assert.equal(marqueeJs.includes('userPaused'), false, 'Unused userPaused state must be removed');
    assert.equal(marqueeJs.includes('data-paused'), false, 'data-paused attribute must be removed');
    assert.ok(marqueeJs.includes('lastInputWasPointer'), 'onFocusIn must guard against pointer-triggered focus jumps');
    assert.ok(marqueeJs.includes("link.closest('[data-marquee-clone=\"true\"]')"), 'onFocusIn must ignore cloned links');
    assert.ok(marqueeJs.includes('isKeyboardFocusVisible'), 'onFocusIn must verify :focus-visible before repositioning');
    assert.equal(filterJs.includes('thumbnail-marquee'), false, 'Shared filter.js must not statically import marquee code');
    assert.equal(fs.existsSync(path.join(ROOT_DIR, 'public/dist/js/work.bundle.js')), false, 'Removed archive work.bundle.js must not exist');
  });
});
