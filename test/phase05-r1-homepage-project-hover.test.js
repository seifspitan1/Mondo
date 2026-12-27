import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { TEST_PROJECTS as defaultProjects } from './fixtures/projects.fixture.js';
import { renderProjectCard } from '../public/js/features/work/card.js';
import { renderFilteredProjectsGrid } from '../public/js/features/work/filter.js';

const ROOT_DIR = process.cwd();

describe('MONDO Phase 05-R1 — Homepage Project Thumbnails Monochrome-to-Color Hover', () => {
  it('1. Scopes default monochrome, color hover/focus-visible, transition, and reduced-motion rules strictly to .selected-work', () => {
    const homeCss = fs.readFileSync(path.join(ROOT_DIR, 'public/css/pages/home.css'), 'utf8');

    const hoverMediaMatch = homeCss.match(/@media\s*\(hover:\s*hover\)\s*\{([\s\S]*?)\n\}/);
    assert.ok(hoverMediaMatch, 'home.css must wrap grayscale hover effect inside @media (hover: hover) for touch safety');
    const hoverBlock = hoverMediaMatch[1];

    assert.match(
      hoverBlock,
      /\.selected-work\s+\.project-card\s+\.project-cover\s*>\s*img\s*\{[\s\S]*filter:\s*grayscale\(100%\)\s+brightness\(0\.82\);[\s\S]*transition:\s*transform\s+0\.4s\s+ease-out,\s*filter\s+0\.25s\s+ease-out;/
    );

    assert.match(
      hoverBlock,
      /\.selected-work\s+\.project-card:hover\s+\.project-cover\s*>\s*img,\s*\.selected-work\s+\.project-card:focus-visible\s+\.project-cover\s*>\s*img\s*\{[\s\S]*filter:\s*grayscale\(0%\)\s+brightness\(1\);/
    );

    assert.match(
      homeCss,
      /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{\s*\.selected-work\s+\.project-card\s+\.project-cover\s*>\s*img\s*\{\s*transition:\s*none\s*!important;/
    );

    const styleBundle = fs.readFileSync(path.join(ROOT_DIR, 'public/dist/css/style.bundle.css'), 'utf8');
    assert.match(styleBundle, /\.selected-work\s+\.project-card\s+\.project-cover>img\{filter:grayscale\(100%\)\s*brightness\(\.?82\)/);
    assert.match(styleBundle, /grayscale\(0%\)\s*brightness\(1\)/);
  });

  it('2. Leaves /work, project detail, shared .project-card, and /admin completely unaffected', () => {
    const isolatedCssFiles = [
      'public/css/components/project-cards.css',
      'public/css/pages/work.css',
      'public/css/pages/admin.css'
    ];
    assert.equal(fs.existsSync(path.join(ROOT_DIR, 'public/css/pages/project.css')), false);
    for (const rel of isolatedCssFiles) {
      const css = fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8');
      assert.equal(css.includes('grayscale('), false, `${rel} must not contain grayscale() filter`);
      assert.equal(css.includes('.selected-work'), false, `${rel} must not reference .selected-work`);
    }

    const nonHomeHtmlFiles = [
      'public/privacy/index.html',
      'public/admin/index.html'
    ];
    assert.equal(fs.existsSync(path.join(ROOT_DIR, 'public/work/project.html')), false);
    for (const rel of nonHomeHtmlFiles) {
      const html = fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8');
      assert.equal(html.includes('selected-work'), false, `${rel} must not contain .selected-work`);
    }

    const homeHtml = fs.readFileSync(path.join(ROOT_DIR, 'public/index.html'), 'utf8');
    assert.match(homeHtml, /<section\s+id="work"\s+class="section selected-work">/);
  });

  it('3. Preserves responsive srcset, sizes, lazy loading, and single-image DOM structure in static and dynamic cards', () => {
    const homeHtml = fs.readFileSync(path.join(ROOT_DIR, 'public/index.html'), 'utf8');
    const selectedGrid = homeHtml.match(/<div class="work-grid" id="selected-work-grid"[^>]*>([\s\S]*?)<\/div>\s*<\/section>/);
    assert.ok(selectedGrid, 'Homepage must contain #selected-work-grid inside .selected-work');
    const staticImgs = selectedGrid[1].match(/<img\b[^>]*>/g) || [];
    assert.equal(staticImgs.length, 0, 'Homepage static #selected-work-grid contains 0 hardcoded project cards (DB-only runtime)');

    const cardHtml = renderProjectCard(defaultProjects[0], 0, { eager: false });
    const dynamicImgs = cardHtml.match(/<img\b[^>]*>/g) || [];
    assert.equal(dynamicImgs.length, 1, 'renderProjectCard must render a single cover <img> without duplicate grayscale image');
    assert.ok(cardHtml.includes('class="project-cover"'));
    assert.ok(cardHtml.includes('srcset='));
    assert.ok(cardHtml.includes('sizes='));
    assert.ok(cardHtml.includes('loading="lazy"'));

    const mockGrid = { id: 'selected-work-grid', innerHTML: '' };
    renderFilteredProjectsGrid(mockGrid, defaultProjects, 'Thumbnails', 3);
    assert.equal((mockGrid.innerHTML.match(/<img\b/g) || []).length, 3);
  });
});
