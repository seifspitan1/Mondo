import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { renderProjectCard } from '../public/js/features/work/card.js';

const ROOT_DIR = process.cwd();

describe('Phase 05-R8-R10: Unify Project Card Navigation Cue & Remove Standalone /work Archive (FIX-02)', () => {
  const r9CssPath = path.join(ROOT_DIR, 'public/css/components/selected-work-cards.css');
  const r10CssPath = path.join(ROOT_DIR, 'public/css/components/work-archive-cards.css');
  const styleCssPath = path.join(ROOT_DIR, 'public/css/style.css');
  const homeHtmlPath = path.join(ROOT_DIR, 'public/index.html');
  const workHtmlPath = path.join(ROOT_DIR, 'public/work/index.html');
  const cardJsPath = path.join(ROOT_DIR, 'public/js/features/work/card.js');
  const styleBundlePath = path.join(ROOT_DIR, 'public/dist/css/style.bundle.css');
  const manifestPath = path.join(ROOT_DIR, 'public/dist/manifest.json');

  it('1. Unified Non-Navigating Card Surface: Removes .project-view and duplicate svg arrows on active card markup (FIX-03)', () => {
    const sampleProject = {
      slug: 'test-project',
      title: 'Test Project Title',
      category: 'Thumbnails',
      image: '/assets/rainbow-orchard.webp'
    };
    const renderedHtml = renderProjectCard(sampleProject, 0);
    assert.match(renderedHtml, /^<article class="project-card" data-slug="test-project"/, 'Rendered card must be non-linking <article>');
    assert.doesNotMatch(renderedHtml, /class="project-view"/, 'Rendered card must omit retired .project-view link cue');
    assert.doesNotMatch(renderedHtml, /href="\/work\//, 'Rendered card must omit retired /work/:slug href');
    assert.doesNotMatch(renderedHtml, /<div class="project-meta">[\s\S]*?<svg[\s\S]*?<\/div>/, 'Rendered card .project-meta must NOT contain duplicate svg arrow');

    const cardJsContent = fs.readFileSync(cardJsPath, 'utf8');
    assert.doesNotMatch(cardJsContent, /\$\{icons\.arrowUpRight\(21\)\}/, 'card.js must not contain lower-right arrowUpRight(21)');

    const homeHtml = fs.readFileSync(homeHtmlPath, 'utf8');
    const homeCardsMatch = homeHtml.match(/<a class="project-card"[\s\S]*?<\/a>/g) || [];
    assert.equal(homeCardsMatch.length, 0, 'Homepage static HTML must contain 0 hardcoded project cards (DB-only runtime)');

    const r9Css = fs.readFileSync(r9CssPath, 'utf8');
    assert.match(r9Css, /\.project-meta\s*>\s*svg\s*\{[\s\S]*?display:\s*none\s*!important;/);
  });

  it('2. Removes standalone /work archive HTML, archive-only CSS, and work-archive-cards import cleanly', () => {
    assert.equal(fs.existsSync(workHtmlPath), false, 'public/work/index.html must be removed');
    assert.equal(fs.existsSync(r10CssPath), false, 'public/css/components/work-archive-cards.css must be removed');
    const styleCss = fs.readFileSync(styleCssPath, 'utf8');
    assert.doesNotMatch(styleCss, /@import\s+['"]\.\/components\/work-archive-cards\.css['"];/, 'style.css must not import removed work-archive-cards.css');
  });

  it('3. Typography Refinement: Preserves refined title & meta typography on Homepage Selected Work cards', () => {
    const r9Css = fs.readFileSync(r9CssPath, 'utf8');
    const prefix = '.selected-work #selected-work-grid .project-card';

    assert.match(
      r9Css,
      new RegExp(`${escapeRegex(prefix)}\\s+\\.project-meta\\s+h3\\s*\\{[\\s\\S]*?font-size:\\s*16\\.5px;[\\s\\S]*?font-weight:\\s*700;[\\s\\S]*?letter-spacing:\\s*-0\\.02em;`),
      'Homepage Selected Work must declare refined title h3 typography'
    );
    assert.match(
      r9Css,
      new RegExp(`${escapeRegex(prefix)}:hover\\s+\\.project-meta\\s+h3`),
      'Homepage Selected Work must style title hover state'
    );
    assert.match(
      r9Css,
      new RegExp(`${escapeRegex(prefix)}\\s+\\.project-meta\\s+p\\s*\\{[\\s\\S]*?font-size:\\s*11\\.5px;[\\s\\S]*?font-weight:\\s*500;[\\s\\S]*?color:\\s*#8E96A2;`),
      'Homepage Selected Work must declare refined meta/category p typography'
    );
  });

  it('4. Production bundle contains selected-work card rules and omits removed archive rules', () => {
    assert.ok(fs.existsSync(styleBundlePath), 'style.bundle.css must exist');
    assert.ok(fs.existsSync(manifestPath), 'manifest.json must exist');

    const bundleCss = fs.readFileSync(styleBundlePath, 'utf8');
    assert.equal(bundleCss.includes('--work-card-radius:16px') || bundleCss.includes('--work-card-radius: 16px'), false);
    assert.ok(bundleCss.includes('--selected-work-card-radius:16px') || bundleCss.includes('--selected-work-card-radius: 16px'));
  });
});

function escapeRegex(string) {
  return string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
