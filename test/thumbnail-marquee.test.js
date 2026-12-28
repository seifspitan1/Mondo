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

function countAccessibleImages(html) {
  const ulBlocks = html.match(/<ul\b[^>]*data-marquee-primary="true"[^>]*>[\s\S]*?<\/ul>/g)
    || html.match(/<ul\b[^>]*class="thumbnail-marquee__group"[^>]*>[\s\S]*?<\/ul>/g)
    || [];
  const alts = [];
  for (const ul of ulBlocks) {
    assert.equal(/<a\b/i.test(ul), false, 'Marquee cards must not render navigation links (FIX-03)');
    assert.equal(/href=/i.test(ul), false, 'Marquee cards must not contain href attributes (FIX-03)');
    assert.equal(/tabindex=/i.test(ul), false, 'Non-interactive marquee cards must not add tab stops (FIX-03)');
    assert.equal(ul.includes('marquee-card__title'), false, 'Marquee cards must not render visible titles (FIX-03)');
    for (const m of ul.matchAll(/<img\b[^>]*alt="([^"]*)"[^>]*>/g)) {
      assert.ok(m[1].length > 0, 'Primary marquee image must carry meaningful alt text');
      alts.push(m[1]);
    }
  }
  return alts;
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

    // Verify rendered HTML exposes strictly 5 unique accessible images with meaningful alt text
    const html5 = renderThumbnailMarqueeHtml(TEST_PROJECTS, { cycleRepeats: 1, eager: false });
    const acc5 = countAccessibleImages(html5);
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

  it('renders non-navigating title-free thumbnails with accessible alt text, inert clones, and zero videos', () => {
    const html = renderThumbnailMarqueeHtml(TEST_PROJECTS, { cycleRepeats: 2, eager: false });
    const accessible = countAccessibleImages(html);
    assert.equal(accessible.length, 5);
    assert.equal(new Set(accessible).size, 5);

    assert.equal(html.includes('<video'), false, 'Marquee must never embed or autoplay video elements');
    assert.equal(/<a\b/i.test(html), false, 'Marquee must contain zero anchor links (FIX-03)');
    assert.equal(html.includes('href='), false, 'Marquee must contain zero href attributes (FIX-03)');
    assert.equal(html.includes('marquee-card__title'), false, 'Marquee must omit visible title elements (FIX-03)');
    assert.equal(html.includes('data-direction="left"'), true);
    assert.equal(html.includes('data-direction="right"'), true);
    assert.equal(html.includes('thumbnail-marquee__toggle'), false, 'Pause/Resume button must be completely removed (FIX-02)');
    assert.equal(html.includes('thumbnail-marquee__controls'), false, 'Pause control wrapper must be completely removed (FIX-02)');
    assert.equal(html.includes('data-paused'), false, 'data-paused state attribute must be completely removed (FIX-02)');
    assert.equal(html.includes('aria-pressed='), false, 'No Pause/Resume aria-pressed button may exist in marquee markup');

    // Every clone stays aria-hidden with empty alt and zero links/titles
    const clones = html.match(/<div class="marquee-card" aria-hidden="true" data-marquee-clone="true">[\s\S]*?<\/div><\/div>/g) || [];
    assert.ok(clones.length > 0);
    for (const chunk of clones) {
      assert.equal(chunk.includes('alt=""'), true, `Clone img missing empty alt: ${chunk}`);
      assert.equal(/<a\b/i.test(chunk), false, `Clone must not render a link: ${chunk}`);
      assert.equal(chunk.includes('marquee-card__title'), false, `Clone must not render a title: ${chunk}`);
    }

    // 1 thumbnail stays static with zero clones and no pause button
    const staticHtml = renderThumbnailMarqueeHtml(TEST_PROJECTS.slice(0, 1));
    assert.equal(staticHtml.includes('data-marquee-mode="static"'), true);
    assert.equal(staticHtml.includes('data-marquee-clone="true"'), false);
    assert.equal(staticHtml.includes('thumbnail-marquee__toggle'), false);
    assert.deepEqual(countAccessibleImages(staticHtml), ['Rainbow Orchard — game thumbnail']);

    // 2 thumbnails render one continuous moving row with zero pause button and strictly 2 accessible images
    const twoHtml = renderThumbnailMarqueeHtml(TEST_PROJECTS.slice(0, 2), { cycleRepeats: 2 });
    assert.equal(twoHtml.includes('data-marquee-mode="marquee"'), true);
    assert.equal(twoHtml.includes('data-row-count="1"'), true);
    assert.equal(twoHtml.includes('data-direction="left"'), true);
    assert.equal(twoHtml.includes('data-direction="right"'), false);
    assert.equal(twoHtml.includes('thumbnail-marquee__toggle'), false);
    assert.deepEqual(countAccessibleImages(twoHtml), ['Rainbow Orchard — game thumbnail', 'Cat Battles — game thumbnail']);

    // 3 thumbnails render one continuous moving row with strictly 3 accessible images
    const threeHtml = renderThumbnailMarqueeHtml(TEST_PROJECTS.slice(0, 3), { cycleRepeats: 2 });
    assert.equal(threeHtml.includes('data-marquee-mode="marquee"'), true);
    assert.equal(threeHtml.includes('data-row-count="1"'), true);
    assert.deepEqual(countAccessibleImages(threeHtml), [
      'Rainbow Orchard — game thumbnail',
      'Cat Battles — game thumbnail',
      'The Cosmic Upgrade — game thumbnail'
    ]);
  });

  it('reuses responsive WebP srcset, escapes untrusted alt text, omits visible titles, and keeps lazy loading default', () => {
    const xssProject = {
      ...TEST_PROJECTS[0],
      title: 'Test <img src=x onerror=alert(1)>'
    };
    const cardHtml = renderMarqueeCard(xssProject, { isClone: false, eager: false });
    assert.ok(cardHtml.includes('srcset="/assets/rainbow-orchard-small.webp 800w, /assets/rainbow-orchard.webp 1600w"'));
    assert.ok(cardHtml.includes(`sizes="${MARQUEE_CARD_SIZES}"`));
    assert.ok(cardHtml.includes('loading="lazy"'));
    assert.ok(cardHtml.includes('decoding="async"'));
    assert.equal(cardHtml.includes('<img src=x'), false, 'Project title in alt must be HTML-escaped');
    assert.ok(cardHtml.includes('alt="Test &lt;img src=x'));
    assert.equal(cardHtml.includes('marquee-card__title'), false);
    assert.equal(cardHtml.includes('href='), false);

    const cloneHtml = renderMarqueeCard(TEST_PROJECTS[0], { isClone: true, eager: false });
    assert.ok(cloneHtml.includes('alt=""'));
    assert.equal(/<a\b/i.test(cloneHtml), false);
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

  it('removes Pause button/state, links, titles, focus handlers, and retired bundles cleanly', () => {
    const styleCss = fs.readFileSync(path.join(ROOT_DIR, 'public/css/style.css'), 'utf8');
    const marqueeCss = fs.readFileSync(path.join(ROOT_DIR, 'public/css/components/thumbnail-marquee.css'), 'utf8');
    const marqueeJs = fs.readFileSync(path.join(ROOT_DIR, 'public/js/features/work/thumbnail-marquee.js'), 'utf8');
    const filterJs = fs.readFileSync(path.join(ROOT_DIR, 'public/js/features/work/filter.js'), 'utf8');

    assert.match(styleCss, /@import\s+['"]\.\/components\/thumbnail-marquee\.css['"];/);
    assert.ok(marqueeCss.includes('translate3d('));
    assert.ok(marqueeCss.includes('@media (prefers-reduced-motion: reduce)'));
    assert.ok(marqueeCss.includes(':where('), 'Running rule must use :where() so row :hover pause wins');
    assert.ok(marqueeCss.includes('cursor: default;'), 'Non-navigating thumbnails must use default cursor');
    assert.ok(marqueeCss.includes('touch-action: pan-y pinch-zoom;'));
    assert.ok(marqueeCss.includes('--marquee-speed: 30;'));
    assert.equal(marqueeCss.includes('marquee-card__link'), false, 'Link styles must be removed');
    assert.equal(marqueeCss.includes('marquee-card__title'), false, 'Title styles must be removed');
    assert.equal(marqueeCss.includes('thumbnail-marquee__toggle'), false, 'Pause toggle CSS must be removed');
    assert.equal(marqueeCss.includes('thumbnail-marquee__controls'), false, 'Pause controls CSS must be removed');
    assert.equal(marqueeCss.includes('data-paused'), false, 'data-paused CSS selector must be removed');
    assert.equal(marqueeJs.includes('marquee-card__link'), false, 'Link markup/handler must be removed');
    assert.equal(marqueeJs.includes('marquee-card__title'), false, 'Title markup must be removed');
    assert.equal(marqueeJs.includes('onFocusIn'), false, 'Navigation-only focus handler must be removed');
    assert.equal(marqueeJs.includes('thumbnail-marquee__toggle'), false, 'Pause toggle markup/handler must be removed');
    assert.equal(marqueeJs.includes('userPaused'), false, 'Unused userPaused state must be removed');
    assert.equal(marqueeJs.includes('data-paused'), false, 'data-paused attribute must be removed');
    assert.equal(filterJs.includes('thumbnail-marquee'), false, 'Shared filter.js must not statically import marquee code');
    assert.equal(fs.existsSync(path.join(ROOT_DIR, 'public/dist/js/work.bundle.js')), false, 'Removed archive work.bundle.js must not exist');
    assert.equal(fs.existsSync(path.join(ROOT_DIR, 'public/dist/js/project.bundle.js')), false, 'Removed detail project.bundle.js must not exist');
  });
});
