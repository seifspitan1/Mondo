/**
 * MAINTENANCE-04A — Cinematic Thumbnail Marquee Unit & Contract Suite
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
  buildMarqueeSignature,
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
  it('partitions 0, 1, 2, 3, 5, and many published projects without empty tracks', () => {
    assert.deepEqual(partitionMarqueeRows([]), { mode: 'empty', rows: [] });
    assert.deepEqual(
      partitionMarqueeRows([{ ...TEST_PROJECTS[0], published: false }]),
      { mode: 'empty', rows: [] }
    );

    const one = partitionMarqueeRows(TEST_PROJECTS.slice(0, 1));
    assert.equal(one.mode, 'static');
    assert.equal(one.rows.length, 1);
    assert.equal(one.rows[0].length, 1);

    const two = partitionMarqueeRows(TEST_PROJECTS.slice(0, 2));
    assert.equal(two.mode, 'static');
    assert.equal(two.rows.length, 1);
    assert.equal(two.rows[0].length, 2);

    const three = partitionMarqueeRows(TEST_PROJECTS.slice(0, MARQUEE_DUAL_ROW_MIN_COUNT - 1));
    assert.equal(three.mode, 'static');
    assert.equal(three.rows.length, 1);
    assert.equal(three.rows[0].length, 3);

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
    assert.equal(html.includes('class="thumbnail-marquee__toggle"'), true);
    assert.equal(html.includes('aria-pressed="false"'), true);

    // Every cloned link must be inert to both keyboard focus and assistive tech
    const cloneLinks = html.match(/<div class="marquee-card" aria-hidden="true" data-marquee-clone="true"><a[^>]+>/g) || [];
    assert.ok(cloneLinks.length > 0);
    for (const tag of cloneLinks) {
      assert.ok(tag.includes('tabindex="-1"'), `Clone link missing tabindex=-1: ${tag}`);
      assert.ok(tag.includes('aria-hidden="true"'), `Clone link missing aria-hidden=true: ${tag}`);
    }

    // Small static sets produce zero clones and no pause button
    const staticHtml = renderThumbnailMarqueeHtml(TEST_PROJECTS.slice(0, 2));
    assert.equal(staticHtml.includes('data-marquee-mode="static"'), true);
    assert.equal(staticHtml.includes('data-marquee-clone="true"'), false);
    assert.equal(staticHtml.includes('thumbnail-marquee__toggle'), false);
    assert.deepEqual(countAccessibleLinks(staticHtml), ['/work/rainbow-orchard', '/work/cat-battle']);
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

  it('keeps marquee CSS modular, compositor-only, reduced-motion-safe, and free of work.bundle bloat', () => {
    const styleCss = fs.readFileSync(path.join(ROOT_DIR, 'public/css/style.css'), 'utf8');
    const marqueeCss = fs.readFileSync(path.join(ROOT_DIR, 'public/css/components/thumbnail-marquee.css'), 'utf8');
    const filterJs = fs.readFileSync(path.join(ROOT_DIR, 'public/js/features/work/filter.js'), 'utf8');
    const workBundle = fs.readFileSync(path.join(ROOT_DIR, 'public/dist/js/work.bundle.js'), 'utf8');

    assert.match(styleCss, /@import\s+['"]\.\/components\/thumbnail-marquee\.css['"];/);
    assert.ok(marqueeCss.includes('translate3d('));
    assert.ok(marqueeCss.includes('@media (prefers-reduced-motion: reduce)'));
    assert.ok(marqueeCss.includes(':where('), 'Running rule must use :where() so row :hover/:focus-within pause wins');
    assert.ok(marqueeCss.includes('touch-action: pan-y pinch-zoom;'));
    assert.ok(marqueeCss.includes('--marquee-speed: 30;'));
    assert.equal(filterJs.includes('thumbnail-marquee'), false, 'Shared filter.js must not statically import marquee code');
    assert.equal(workBundle.includes('thumbnail-marquee'), false, 'work.bundle.js must remain free of marquee code');
  });
});
