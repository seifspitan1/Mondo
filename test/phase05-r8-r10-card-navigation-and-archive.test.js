import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { renderProjectCard } from '../public/js/features/work/card.js';

const ROOT_DIR = process.cwd();

describe('Phase 05-R8-R10: Unify Project Card Navigation Cue & Upgrade Work Archive Cards (Local Only)', () => {
  const r9CssPath = path.join(ROOT_DIR, 'public/css/components/selected-work-cards.css');
  const r10CssPath = path.join(ROOT_DIR, 'public/css/components/work-archive-cards.css');
  const styleCssPath = path.join(ROOT_DIR, 'public/css/style.css');
  const projectCardsCssPath = path.join(ROOT_DIR, 'public/css/components/project-cards.css');
  const homeHtmlPath = path.join(ROOT_DIR, 'public/index.html');
  const workHtmlPath = path.join(ROOT_DIR, 'public/work/index.html');
  const cardJsPath = path.join(ROOT_DIR, 'public/js/features/work/card.js');
  const styleBundlePath = path.join(ROOT_DIR, 'public/dist/css/style.bundle.css');
  const manifestPath = path.join(ROOT_DIR, 'public/dist/manifest.json');

  it('1. Unified Single Navigation Cue: Exactly ONE navigation cue per card across HTML, JS template, and CSS overrides', () => {
    // 1A. JS template generator renders .project-view and NO lower-right SVG
    const sampleProject = {
      slug: 'test-project',
      title: 'Test Project Title',
      category: 'Thumbnails',
      image: '/assets/rainbow-orchard.webp'
    };
    const renderedHtml = renderProjectCard(sampleProject, 0);
    assert.match(renderedHtml, /class="project-view"/, 'Rendered card must include top-right .project-view cue');
    assert.doesNotMatch(renderedHtml, /<div class="project-meta">[\s\S]*?<svg[\s\S]*?<\/div>/, 'Rendered card .project-meta must NOT contain duplicate svg arrow');

    const cardJsContent = fs.readFileSync(cardJsPath, 'utf8');
    assert.doesNotMatch(cardJsContent, /\$\{icons\.arrowUpRight\(21\)\}/, 'card.js must not contain lower-right arrowUpRight(21)');

    // 1B. Homepage static shell omits hardcoded SSR project cards after P06-FIX-C DB-only cutover
    const homeHtml = fs.readFileSync(homeHtmlPath, 'utf8');
    const homeCardsMatch = homeHtml.match(/<a class="project-card"[\s\S]*?<\/a>/g) || [];
    assert.equal(homeCardsMatch.length, 0, 'Homepage static HTML must contain 0 hardcoded project cards (DB-only runtime)');

    // 1C. /work archive static shell omits hardcoded SSR project cards after P06-FIX-C DB-only cutover
    const workHtml = fs.readFileSync(workHtmlPath, 'utf8');
    const workCardsMatch = workHtml.match(/<a class="project-card"[\s\S]*?<\/a>/g) || [];
    assert.equal(workCardsMatch.length, 0, '/work archive static HTML must contain 0 hardcoded project cards (DB-only runtime)');

    // 1D. Both CSS modules enforce .project-meta > svg suppression as safeguard
    const r9Css = fs.readFileSync(r9CssPath, 'utf8');
    assert.match(r9Css, /\.project-meta\s*>\s*svg\s*\{[\s\S]*?display:\s*none\s*!important;/);
    const r10Css = fs.readFileSync(r10CssPath, 'utf8');
    assert.match(r10Css, /\.project-meta\s*>\s*svg\s*\{[\s\S]*?display:\s*none\s*!important;/);
  });

  it('2. Upgrade /work archive cards to refined visual language (softened corners, thumbnail clipping, facet removal)', () => {
    assert.ok(fs.existsSync(r10CssPath), 'public/css/components/work-archive-cards.css must exist');
    const styleCss = fs.readFileSync(styleCssPath, 'utf8');
    assert.match(styleCss, /@import\s+['"]\.\/components\/work-archive-cards\.css['"];/, 'style.css must import work-archive-cards.css');

    const css = fs.readFileSync(r10CssPath, 'utf8');

    // Outer card rounded geometry & charcoal surface
    assert.match(
      css,
      /\.work-page-grid\s+#work-grid\s+\.project-card\s*\{[\s\S]*?--work-card-radius:\s*16px;[\s\S]*?border-radius:\s*var\(--work-card-radius\);[\s\S]*?overflow:\s*hidden;[\s\S]*?background-color:\s*var\(--color-surface\);/
    );

    // Decorative lower corner mark removed completely
    assert.match(
      css,
      /\.work-page-grid\s+#work-grid\s+\.project-card::after\s*\{[\s\S]*?content:\s*none;[\s\S]*?display:\s*none;/
    );

    // Upper cover / thumbnail clipping along rounded corners
    assert.match(
      css,
      /\.work-page-grid\s+#work-grid\s+\.project-card\s+\.project-cover\s*\{[\s\S]*?border-radius:\s*var\(--work-card-inner-radius\)\s+var\(--work-card-inner-radius\)\s+0\s+0;[\s\S]*?overflow:\s*hidden;/
    );

    // Lower meta matches lower radius with balanced padding
    assert.match(
      css,
      /\.work-page-grid\s+#work-grid\s+\.project-card\s+\.project-meta\s*\{[\s\S]*?border-radius:\s*0\s+0\s+var\(--work-card-inner-radius\)\s+var\(--work-card-inner-radius\);[\s\S]*?padding:\s*15px\s+18px\s+16px;/
    );

    // Narrow mobile responsiveness (<= 380px)
    assert.match(
      css,
      /@media\s*\(max-width:\s*380px\)[\s\S]*?\.work-page-grid\s+#work-grid\s+\.project-card\s*\{[\s\S]*?--work-card-radius:\s*14px;/
    );
  });

  it('3. Typography Refinement: Crisp title weight & quiet, elegant category line on both Homepage and /work', () => {
    const r9Css = fs.readFileSync(r9CssPath, 'utf8');
    const r10Css = fs.readFileSync(r10CssPath, 'utf8');

    for (const [name, css, prefix] of [
      ['Homepage Selected Work', r9Css, '.selected-work #selected-work-grid .project-card'],
      ['/work Archive', r10Css, '.work-page-grid #work-grid .project-card']
    ]) {
      // Title typography (font-size 16.5px, font-weight 700, letter-spacing -0.02em)
      assert.match(
        css,
        new RegExp(`${escapeRegex(prefix)}\\s+\\.project-meta\\s+h3\\s*\\{[\\s\\S]*?font-size:\\s*16\\.5px;[\\s\\S]*?font-weight:\\s*700;[\\s\\S]*?letter-spacing:\\s*-0\\.02em;`),
        `${name} must declare refined title h3 typography`
      );

      // Title hover color shift to var(--color-ice)
      assert.match(
        css,
        new RegExp(`${escapeRegex(prefix)}:hover\\s+\\.project-meta\\s+h3`),
        `${name} must style title hover state`
      );

      // Meta/category typography (font-size 11.5px, font-weight 500, letter-spacing 0.02em, color #8E96A2)
      assert.match(
        css,
        new RegExp(`${escapeRegex(prefix)}\\s+\\.project-meta\\s+p\\s*\\{[\\s\\S]*?font-size:\\s*11\\.5px;[\\s\\S]*?font-weight:\\s*500;[\\s\\S]*?color:\\s*#8E96A2;`),
        `${name} must declare refined meta/category p typography`
      );
    }
  });

  it('4. Strict Isolation: Selectors are strictly scoped and never touch protected sections', () => {
    const css = fs.readFileSync(r10CssPath, 'utf8');
    const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');

    const ruleHeaders = [...withoutComments.matchAll(/([^{}]+)\{/g)]
      .map((m) => m[1].trim())
      .filter((h) => h && !h.startsWith('@media'));

    assert.ok(ruleHeaders.length >= 5, 'Must define scoped /work archive card rules');
    for (const header of ruleHeaders) {
      for (const sel of header.split(',').map((s) => s.trim())) {
        assert.ok(
          sel.startsWith('.work-page-grid #work-grid .project-card'),
          `Every selector in work-archive-cards.css must be strictly scoped to .work-page-grid #work-grid .project-card, found: ${sel}`
        );
      }
    }

    const forbidden = [
      '.package-card',
      '.packages-3d-preview',
      '.packages-totem-rig',
      '.contact-discord-btn',
      '#contact-mondo',
      '.faq-list',
      '.hero',
      '.services-list',
      '.service-row',
      '.cta-banner',
      '.site-header',
      '.site-footer',
      '.selected-work',
      '#selected-work-grid',
      '--color-bg:',
      '--color-surface:',
      '--color-border:',
      '--color-text:',
      '--color-ice:'
    ];
    for (const token of forbidden) {
      assert.equal(
        withoutComments.includes(token),
        false,
        `work-archive-cards.css must strictly exclude protected selector/token: ${token}`
      );
    }
  });

  it('5. Production bundle contains updated rules and manifest is intact', () => {
    assert.ok(fs.existsSync(styleBundlePath), 'style.bundle.css must exist');
    assert.ok(fs.existsSync(manifestPath), 'manifest.json must exist');

    const bundleCss = fs.readFileSync(styleBundlePath, 'utf8');
    assert.ok(bundleCss.includes('--work-card-radius:16px') || bundleCss.includes('--work-card-radius: 16px'));
    assert.ok(bundleCss.includes('--selected-work-card-radius:16px') || bundleCss.includes('--selected-work-card-radius: 16px'));
  });
});

function escapeRegex(string) {
  return string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
