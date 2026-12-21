import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT_DIR = process.cwd();

describe('Phase 05-R8-R8: Unified Charcoal Surface Language (Local Only)', () => {
  const surfacesCssPath = path.join(ROOT_DIR, 'public/css/components/mondo-surfaces.css');
  const styleCssPath = path.join(ROOT_DIR, 'public/css/style.css');
  const homeCssPath = path.join(ROOT_DIR, 'public/css/pages/home.css');
  const packages3dCssPath = path.join(ROOT_DIR, 'public/css/components/packages-3d-preview.css');
  const styleBundlePath = path.join(ROOT_DIR, 'public/dist/css/style.bundle.css');
  const manifestPath = path.join(ROOT_DIR, 'public/dist/manifest.json');

  it('1. Defines modular mondo-surfaces.css imported at the end of public/css/style.css with Surface A/B/C custom properties', () => {
    assert.ok(fs.existsSync(surfacesCssPath), 'public/css/components/mondo-surfaces.css must exist');
    const styleCss = fs.readFileSync(styleCssPath, 'utf8');
    assert.match(styleCss, /@import\s+['"]\.\/components\/mondo-surfaces\.css['"];/);

    const css = fs.readFileSync(surfacesCssPath, 'utf8');
    assert.ok(css.includes('--mondo-surface-a-bg'), 'Must define Surface A prominent background token');
    assert.ok(css.includes('--mondo-surface-b-bg'), 'Must define Surface B standard background token');
    assert.ok(css.includes('--mondo-surface-c-hover-bg'), 'Must define Surface C subtle hover token');
    assert.ok(css.includes('--mondo-surface-c-open-bg'), 'Must define Surface C subtle open token');

    // Must never override existing global color tokens
    for (const globalToken of ['--color-bg:', '--color-surface:', '--color-border:', '--color-text:', '--color-ice:']) {
      assert.equal(css.includes(globalToken), false, `Must not overwrite global design token ${globalToken}`);
    }
  });

  it('2. Keeps all five target categories independently scoped and selectively reversible', () => {
    const css = fs.readFileSync(surfacesCssPath, 'utf8');

    // Category A: Unified public buttons (excluding .admin-page and .package-card > .button)
    assert.match(css, /body:not\(\.admin-page\)\s+\.button:not\(\.package-card\s*>\s*\.button\)/);

    // Category B1: Selected Work filters
    assert.match(css, /\.filter-list\s+button\s*\{/);
    assert.match(css, /\.filter-list\s+button\.active\s*\{/);

    // Category B2: Packages segmented toggle
    assert.match(css, /\.segmented\s*\{/);
    assert.match(css, /\.segmented\s*>\s*button\.active\s*\{/);

    // Category B3: Intentional central Discord CTA surface styling
    assert.match(css, /\.contact-discord-btn\s*\{[\s\S]*?border-radius:\s*20px;[\s\S]*?background-color:\s*#121416;/);
    assert.match(css, /#contact-mondo\.is-contact-highlighted\s+\.contact-discord-btn,\s*\.contact-discord-btn:hover\s*\{[\s\S]*?background-color:\s*#3F5FFF;/);

    // Category C: FAQ interactive states (closed remains transparent)
    assert.match(css, /\.faq-list\s+details\s*\{[\s\S]*?background-color:\s*transparent;/);
    assert.match(css, /\.faq-list\s+details:hover[\s\S]*?--mondo-surface-c-hover-bg/);
    assert.match(css, /\.faq-list\s+details\[open\][\s\S]*?--mondo-surface-c-open-bg/);

    // Category D: Final CTA panel
    assert.match(css, /\.cta-banner\s*\{[\s\S]*?--mondo-surface-a-bg/);

    // Category E: Small qualifying portfolio labels
    assert.match(css, /\.video-label,\s*\.project-view\s*\{/);
  });

  it('3. Strictly excludes forbidden global selectors, approved Packages cards/totem, text links, and Admin UI', () => {
    const css = fs.readFileSync(surfacesCssPath, 'utf8');
    const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');

    // Must not use broad unscoped element/class selectors
    assert.equal(/(?:^|[\r\n}])\s*(?:button|section|\.card)\s*\{/m.test(withoutComments), false, 'Must not apply global button/section/.card overrides');

    // Parse actual top-level & nested rule selectors (distinguishing real selectors from :not(...) arguments)
    const ruleSelectors = [];
    const stripNotArgs = (sel) => sel.replace(/:not\([^)]*\)/g, '');
    let idx = 0;
    while (idx < withoutComments.length) {
      const open = withoutComments.indexOf('{', idx);
      if (open === -1) break;
      const prelude = withoutComments.slice(idx, open).trim();
      let depth = 1;
      let j = open + 1;
      while (j < withoutComments.length && depth > 0) {
        if (withoutComments[j] === '{') depth++;
        else if (withoutComments[j] === '}') depth--;
        j++;
      }
      if (prelude && !prelude.startsWith('@media') && !prelude.startsWith(':root')) {
        for (const s of prelude.split(',')) ruleSelectors.push(stripNotArgs(s.trim()));
      } else if (prelude.startsWith('@media')) {
        const inner = withoutComments.slice(open + 1, j - 1);
        for (const m of inner.matchAll(/([^{}]+)\{/g)) {
          for (const s of m[1].split(',')) ruleSelectors.push(stripNotArgs(s.trim()));
        }
      }
      idx = j;
    }

    const forbiddenSelectors = [
      '.package-card',
      '.packages-3d-preview',
      '.packages-totem-rig',
      '.package-badge',
      '.text-link',
      '.site-header',
      '.site-footer',
      '.eyebrow',
      '.admin-page'
    ];
    for (const token of forbiddenSelectors) {
      const offending = ruleSelectors.find((sel) => sel.includes(token));
      assert.equal(offending, undefined, `mondo-surfaces.css must not target protected selector '${token}' (found '${offending}')`);
    }
    // #contact-mondo is only permitted for the intentional Category B3 highlight rule
    const contactSelectors = ruleSelectors.filter((sel) => sel.includes('#contact-mondo'));
    assert.deepEqual(contactSelectors, ['#contact-mondo.is-contact-highlighted .contact-discord-btn']);
  });

  it('4. Preserves baseline home.css, R8-R6 packages-3d-preview.css, and compiled style.bundle.css (size budgets enforced in test/bundle-budgets.test.js)', () => {
    const homeCss = fs.readFileSync(homeCssPath, 'utf8');
    const packages3dCss = fs.readFileSync(packages3dCssPath, 'utf8');
    const styleBundle = fs.readFileSync(styleBundlePath, 'utf8');

    // Baseline home.css .cta-banner remains untouched for clean rollback & existing regression tests
    assert.match(homeCss, /\.cta-banner\s*\{[\s\S]*?background-color:\s*#08090b;/);
    // R8-R6 calm charcoal featured card border intact
    assert.match(packages3dCss, /rgba\(226,\s*230,\s*236,\s*0\.30\)/);

    // Compiled CSS bundle includes the new surface tokens
    assert.ok(styleBundle.includes('--mondo-surface-a-bg'), 'style.bundle.css must bundle Surface A');
    assert.ok(styleBundle.includes('--mondo-surface-b-bg'), 'style.bundle.css must bundle Surface B');
    assert.ok(styleBundle.includes('--mondo-surface-c-open-bg'), 'style.bundle.css must bundle Surface C');
  });
});
