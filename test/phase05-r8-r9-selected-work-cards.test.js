import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT_DIR = process.cwd();

describe('Phase 05-R8-R9: Soften Selected Work Project Cards & Remove Lower Corner Mark (Local Only)', () => {
  const r9CssPath = path.join(ROOT_DIR, 'public/css/components/selected-work-cards.css');
  const styleCssPath = path.join(ROOT_DIR, 'public/css/style.css');
  const projectCardsCssPath = path.join(ROOT_DIR, 'public/css/components/project-cards.css');
  const homeCssPath = path.join(ROOT_DIR, 'public/css/pages/home.css');
  const workCssPath = path.join(ROOT_DIR, 'public/css/pages/work.css');
  const surfacesCssPath = path.join(ROOT_DIR, 'public/css/components/mondo-surfaces.css');
  const styleBundlePath = path.join(ROOT_DIR, 'public/dist/css/style.bundle.css');
  const manifestPath = path.join(ROOT_DIR, 'public/dist/manifest.json');

  it('1. Defines modular selected-work-cards.css imported at the end of public/css/style.css', () => {
    assert.ok(fs.existsSync(r9CssPath), 'public/css/components/selected-work-cards.css must exist');
    const styleCss = fs.readFileSync(styleCssPath, 'utf8');
    assert.match(styleCss, /@import\s+['"]\.\/components\/selected-work-cards\.css['"];/);
  });

  it('2. Applies rounded corners consistently across container, cover, and meta and removes lower corner ::after mark', () => {
    const css = fs.readFileSync(r9CssPath, 'utf8');

    // Outer card rounded container + clipping
    assert.match(
      css,
      /\.selected-work\s+#selected-work-grid\s+\.project-card\s*\{[\s\S]*?--selected-work-card-radius:\s*16px;[\s\S]*?border-radius:\s*var\(--selected-work-card-radius\);[\s\S]*?overflow:\s*hidden;/
    );

    // Lower-right decorative corner mark disabled completely
    assert.match(
      css,
      /\.selected-work\s+#selected-work-grid\s+\.project-card::after\s*\{[\s\S]*?content:\s*none;[\s\S]*?display:\s*none;/
    );

    // Upper thumbnail/cover clipping matches inner radius
    assert.match(
      css,
      /\.selected-work\s+#selected-work-grid\s+\.project-card\s+\.project-cover\s*\{[\s\S]*?border-radius:\s*var\(--selected-work-card-inner-radius\)\s+var\(--selected-work-card-inner-radius\)\s+0\s+0;[\s\S]*?overflow:\s*hidden;/
    );

    // Lower text/content footer matches inner radius
    assert.match(
      css,
      /\.selected-work\s+#selected-work-grid\s+\.project-card\s+\.project-meta\s*\{[\s\S]*?border-radius:\s*0\s+0\s+var\(--selected-work-card-inner-radius\)\s+var\(--selected-work-card-inner-radius\);/
    );
  });

  it('3. Strictly scopes every selector to .selected-work #selected-work-grid and never touches protected sections or /work', () => {
    const css = fs.readFileSync(r9CssPath, 'utf8');
    const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');

    // Extract selector lines before '{' (ignoring @media lines)
    const ruleHeaders = [...withoutComments.matchAll(/([^{}]+)\{/g)]
      .map((m) => m[1].trim())
      .filter((h) => h && !h.startsWith('@media'));

    assert.ok(ruleHeaders.length >= 4, 'Must define scoped Selected Work card rules');
    for (const header of ruleHeaders) {
      for (const sel of header.split(',').map((s) => s.trim())) {
        assert.ok(
          sel.startsWith('.selected-work #selected-work-grid .project-card'),
          `Every selector in selected-work-cards.css must be strictly scoped to .selected-work #selected-work-grid .project-card, found: ${sel}`
        );
      }
    }

    // Protected sections & global tokens must never appear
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
      '.work-page-grid',
      '#work-grid',
      '.filter-list',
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
        `selected-work-cards.css must strictly exclude protected selector/token: ${token}`
      );
    }
  });

  it('4. Preserves baseline project-cards.css, home.css, work.css, mondo-surfaces.css, and compiled bundle (size budgets enforced in test/bundle-budgets.test.js)', () => {
    const cardsCss = fs.readFileSync(projectCardsCssPath, 'utf8');
    const homeCss = fs.readFileSync(homeCssPath, 'utf8');
    const workCss = fs.readFileSync(workCssPath, 'utf8');
    const surfacesCss = fs.readFileSync(surfacesCssPath, 'utf8');
    const styleBundle = fs.readFileSync(styleBundlePath, 'utf8');

    // Baseline project-cards.css keeps original sharp border-radius: 0 and facet-card-bottom-right.svg for /work & rollback
    assert.match(cardsCss, /\.project-card,\s*\.mondo-card\s*\{[\s\S]*?border-radius:\s*0;/);
    assert.ok(cardsCss.includes('facet-card-bottom-right.svg'));
    assert.equal(cardsCss.includes('.selected-work'), false);
    assert.equal(workCss.includes('.selected-work'), false);

    // Baseline home.css R4 group hover & R8-R8 mondo-surfaces.css remain intact
    assert.match(homeCss, /#selected-work-grid:has\(\.project-card:hover\)/);
    assert.ok(surfacesCss.includes('--mondo-surface-a-bg'));

    // Compiled CSS bundle includes the scoped R8-R9 rules
    assert.ok(styleBundle.includes('--selected-work-card-radius'), 'style.bundle.css must bundle R8-R9 card radius');
    assert.match(
      styleBundle,
      /\.selected-work #selected-work-grid \.project-card:after\{content:none;display:none\}/,
      'style.bundle.css must bundle lower corner mark removal'
    );
  });
});
