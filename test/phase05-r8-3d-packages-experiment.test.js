import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { defaultSettings } from '../src/config/defaults.js';
import { renderPackageCard } from '../public/js/features/packages/package-toggle.js';
import { mountHome, unmountHome } from '../public/js/features/home/home-page.js';

const ROOT_DIR = process.cwd();

describe('MONDO Phase 05-R8-R3 — Orbital Perspective & Central Mask Refinement (Local Only)', () => {
  it('1. Scopes the orbital 3D package experiment cleanly via .packages-3d-preview on #packages-grid and imports packages-3d-preview.css', () => {
    const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'public/index.html'), 'utf8');
    const styleCss = fs.readFileSync(path.join(ROOT_DIR, 'public/css/style.css'), 'utf8');
    const previewCssPath = path.join(ROOT_DIR, 'public/css/components/packages-3d-preview.css');

    assert.ok(fs.existsSync(previewCssPath), 'public/css/components/packages-3d-preview.css must exist');
    assert.match(
      indexHtml,
      /<div class="packages-grid packages-3d-preview" id="packages-grid"(?:\s+[^>]*)?>/,
      '#packages-grid in public/index.html must include the reversible .packages-3d-preview class'
    );
    assert.match(
      styleCss,
      /@import\s+['"]\.\/components\/packages-3d-preview\.css['"];/,
      'public/css/style.css must import ./components/packages-3d-preview.css'
    );
  });

  it('2. Enforces strict selector isolation under .packages-3d-preview and preserves baseline packages.css', () => {
    const previewCss = fs.readFileSync(path.join(ROOT_DIR, 'public/css/components/packages-3d-preview.css'), 'utf8');
    const baselinePackagesCss = fs.readFileSync(path.join(ROOT_DIR, 'public/css/components/packages.css'), 'utf8');

    const withoutComments = previewCss.replace(/\/\*[\s\S]*?\*\//g, '');
    const selectorMatches = [...withoutComments.matchAll(/([^{}@]+)\{[^{}]*\}/g)];
    assert.ok(selectorMatches.length > 15, 'Must contain scoped CSS rules');

    for (const match of selectorMatches) {
      const selectorGroup = match[1].trim();
      const individualSelectors = selectorGroup.split(',').map((s) => s.trim()).filter(Boolean);
      for (const sel of individualSelectors) {
        assert.ok(
          sel.startsWith('.packages-3d-preview'),
          `Every selector in packages-3d-preview.css must be scoped under .packages-3d-preview, found: "${sel}"`
        );
      }
    }

    assert.match(baselinePackagesCss, /\.package-card\s*\{[\s\S]*?background-color:\s*var\(--color-surface\);/);
    assert.match(baselinePackagesCss, /\.contact-discord-btn\s*\{[\s\S]*?border-radius:\s*12px;/);
  });

  it('3. Completely removes per-card rear circles and duplicate background rectangles', () => {
    const previewCss = fs.readFileSync(path.join(ROOT_DIR, 'public/css/components/packages-3d-preview.css'), 'utf8');

    assert.equal(previewCss.includes('--pkg3d-x'), false, 'Must not include horizontal secondary rectangle offset');
    assert.equal(previewCss.includes('--pkg3d-y'), false, 'Must not include vertical secondary rectangle offset');

    assert.match(
      previewCss,
      /\.packages-3d-preview\s+\.package-card::before,\s*\.packages-3d-preview\s+\.package-card::after\s*\{\s*content:\s*none\s*!important;\s*display:\s*none\s*!important;\s*\}/
    );
  });

  it('4. Renders the central MONDO brand mark (::after) using the single authoritative /assets/mondo-mark.webp asset and preserves minimal elliptical orbital grounding (::before)', () => {
    const previewCss = fs.readFileSync(path.join(ROOT_DIR, 'public/css/components/packages-3d-preview.css'), 'utf8');

    // Central MONDO mark behind middle card uses ONLY the single authoritative /assets/mondo-mark.webp asset
    assert.equal(previewCss.includes('mondo-mark-dark.webp'), false, 'Central mask must not use dark-mask replacement asset');
    assert.equal(/\b(?:brightness|contrast|saturate)\s*\(/.test(previewCss), false, 'Central mask must not use color/material-altering filters');
    assert.match(
      previewCss,
      /\.packages-3d-preview\.packages-grid::after,[\s\S]*?left:\s*50%;[\s\S]*?top:\s*-124px;[\s\S]*?width:\s*142px;[\s\S]*?height:\s*193px;[\s\S]*?pointer-events:\s*none;[\s\S]*?background-image:\s*url\(['"]\/assets\/mondo-mark\.webp['"]\);[\s\S]*?background-size:\s*contain;/
    );

    // Minimal elliptical orbital grounding beneath the 3-card arrangement
    assert.match(
      previewCss,
      /\.packages-3d-preview\.packages-grid::before,[\s\S]*?bottom:\s*-22px;[\s\S]*?height:\s*152px;[\s\S]*?pointer-events:\s*none;[\s\S]*?border-radius:\s*50%;/
    );
  });

  it('5. Implements refined elevated camera perspective (negative rotateX) and front-arc orbital staging for exactly 3 packages with decoupled .highlighted', () => {
    const previewCss = fs.readFileSync(path.join(ROOT_DIR, 'public/css/components/packages-3d-preview.css'), 'utf8');

    // Shared elevated orbital perspective stage
    assert.match(previewCss, /perspective:\s*1120px;/);
    assert.match(previewCss, /perspective-origin:\s*50%\s+22%;/);
    assert.match(previewCss, /transform-style:\s*preserve-3d;/);

    // Exactly-3-cards selectors with coordinated downward-looking negative rotateX pitch and inward rotateY
    assert.match(
      previewCss,
      /\.packages-3d-preview\s+\.package-card:first-child:nth-last-child\(3\)\s*\{[\s\S]*?transform:\s*translate3d\(0,\s*12px,\s*-40px\)\s+rotateY\(9deg\)\s+rotateX\(-4\.8deg\);/
    );
    assert.match(
      previewCss,
      /\.packages-3d-preview\s+\.package-card:nth-child\(2\):nth-last-child\(2\)\s*\{[\s\S]*?z-index:\s*3;[\s\S]*?transform:\s*translate3d\(0,\s*-8px,\s*34px\)\s+rotateX\(-4deg\);/
    );
    assert.match(
      previewCss,
      /\.packages-3d-preview\s+\.package-card:nth-child\(3\):last-child\s*\{[\s\S]*?transform:\s*translate3d\(0,\s*12px,\s*-40px\)\s+rotateY\(-9deg\)\s+rotateX\(-4\.8deg\);/
    );

    // Featured (.highlighted) visual emphasis remains decoupled from card index (Phase 05-R8-R6 calm charcoal silver-gray rim)
    assert.match(
      previewCss,
      /\.packages-3d-preview\s+\.package-card\.highlighted\s*\{[\s\S]*?border-color:\s*rgba\(226,\s*230,\s*236,\s*0\.30\);/
    );

    // Mobile/tablet (<= 1023px) resets orbital transforms and hides desktop central mask & floor
    assert.match(
      previewCss,
      /@media\s*\(max-width:\s*1023px\)\s*\{[\s\S]*?perspective:\s*none;[\s\S]*?display:\s*none;[\s\S]*?transform:\s*translate3d\(0,\s*0,\s*0\);/
    );
  });

  it('6. Preserves MONDO dark charcoal identity and package content structure without competitor styling or icons beside names', () => {
    const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'public/index.html'), 'utf8');
    const previewCss = fs.readFileSync(path.join(ROOT_DIR, 'public/css/components/packages-3d-preview.css'), 'utf8');

    assert.equal(/#3F5FFF/i.test(previewCss), false, '3D package cards must not use bright blue full-card fills');

    assert.match(
      previewCss,
      /\.packages-3d-preview\s+\.package-card\s*>\s*\.button\s*\{[\s\S]*?clip-path:\s*none;[\s\S]*?border-radius:\s*13px;/
    );

    // P09-FIX-D: initial HTML holds 3 neutral dimension-reserving placeholders (zero stale names/prices/links)
    const packagesGridMatch = indexHtml.match(/<div class="packages-grid packages-3d-preview" id="packages-grid"[^>]*>([\s\S]*?)<\/div>\s*<div class="package-contact-cta"/);
    assert.ok(packagesGridMatch, 'public/index.html must include #packages-grid before #contact-mondo');
    assert.match(indexHtml, /id="packages-grid"[^>]*data-packages-state="loading"[^>]*aria-busy="true"/);
    const packagesGridHtml = packagesGridMatch[1];
    assert.equal((packagesGridHtml.match(/class="package-skeleton\b/g) || []).length, 3);
    assert.equal((packagesGridHtml.match(/package-skeleton--featured/g) || []).length, 1);
    assert.doesNotMatch(packagesGridHtml, /MONDO LAB|MONDO LAUNCH|YOUR NEXT MOVE|Request a quote|Let’s talk|<a\b|<button\b/);

    for (const pkg of defaultSettings.packages) {
      const html = renderPackageCard(pkg, 0, pkg.monthly);
      assert.match(html, new RegExp(`<h3>${pkg.name}</h3>`), `Package heading for ${pkg.name} must contain plain text only`);
      const h3Inner = html.match(/<h3>([\s\S]*?)<\/h3>/)?.[1] || '';
      assert.equal(/<(?:svg|img|span)/i.test(h3Inner), false, 'Must not inject icons or badges inside package <h3>');
    }
  });

  it('7. Preserves resting orbital orientation on hover and respects prefers-reduced-motion accessibility rules', () => {
    const previewCss = fs.readFileSync(path.join(ROOT_DIR, 'public/css/components/packages-3d-preview.css'), 'utf8');

    assert.match(
      previewCss,
      /\.packages-3d-preview\s+\.package-card:first-child:nth-last-child\(3\):hover\s*\{\s*transform:\s*translate3d\(0,\s*8px,\s*-32px\)\s+rotateY\(9deg\)\s+rotateX\(-4\.8deg\);/
    );
    assert.match(
      previewCss,
      /\.packages-3d-preview\s+\.package-card:nth-child\(2\):nth-last-child\(2\):hover\s*\{\s*transform:\s*translate3d\(0,\s*-12px,\s*40px\)\s+rotateX\(-4deg\);/
    );
    assert.match(
      previewCss,
      /\.packages-3d-preview\s+\.package-card:nth-child\(3\):last-child:hover\s*\{\s*transform:\s*translate3d\(0,\s*8px,\s*-32px\)\s+rotateY\(-9deg\)\s+rotateX\(-4\.8deg\);/
    );
    assert.match(
      previewCss,
      /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?transition:\s*none\s*!important;/
    );
  });

  it('8. Preserves One-off / Monthly package toggle behavior, dynamic rendering, and CTA links', async () => {
    let gridHtml = '';
    const packagesGrid = {
      id: 'packages-grid',
      className: 'packages-grid packages-3d-preview',
      get innerHTML() { return gridHtml; },
      set innerHTML(val) { gridHtml = String(val); }
    };

    const makeToggleBtn = (active) => {
      const classes = new Set(active ? ['active'] : []);
      const attrs = new Map([['aria-pressed', active ? 'true' : 'false']]);
      const listeners = [];
      return {
        dataset: {},
        classList: {
          add: (c) => classes.add(c),
          remove: (c) => classes.delete(c),
          contains: (c) => classes.has(c)
        },
        setAttribute: (k, v) => attrs.set(k, String(v)),
        getAttribute: (k) => attrs.get(k) ?? null,
        addEventListener: (ev, fn) => { if (ev === 'click') listeners.push(fn); },
        click: () => listeners.forEach((fn) => fn()),
        cloneNode: () => makeToggleBtn(classes.has('active')),
        replaceWith: () => { }
      };
    };

    const btnOneOff = makeToggleBtn(true);
    const btnMonthly = makeToggleBtn(false);

    const mockRoot = {
      body: { dataset: {} },
      documentElement: { classList: { contains: () => false } },
      getElementById: (id) => (id === 'packages-grid' ? packagesGrid : null),
      querySelector: (sel) => (sel === '#packages-grid' ? packagesGrid : null),
      querySelectorAll: (sel) => (sel === '.segmented button' ? [btnOneOff, btnMonthly] : [])
    };

    await mountHome({
      root: mockRoot,
      fetchContent: async () => ({ ok: true, projects: [], settings: defaultSettings })
    });

    assert.equal(packagesGrid.className, 'packages-grid packages-3d-preview');
    assert.equal((packagesGrid.innerHTML.match(/<article class="package-card/g) || []).length, 3);
    assert.ok(packagesGrid.innerHTML.includes('MONDO LAB'));
    assert.ok(packagesGrid.innerHTML.includes('MONDO LAUNCH'));
    assert.ok(packagesGrid.innerHTML.includes('READY TO LAUNCH'));
    assert.ok(packagesGrid.innerHTML.includes('YOUR NEXT MOVE'));

    btnMonthly.click();
    assert.equal(btnMonthly.getAttribute('aria-pressed'), 'true');
    assert.equal(btnOneOff.getAttribute('aria-pressed'), 'false');
    assert.equal((packagesGrid.innerHTML.match(/<article class="package-card/g) || []).length, 3);
    assert.ok(packagesGrid.innerHTML.includes('MONDO LOOP'));
    assert.equal(packagesGrid.innerHTML.includes('/ ONGOING'), false);
    assert.ok(packagesGrid.innerHTML.includes('KEEP THE MOMENTUM'));
    assert.ok(packagesGrid.innerHTML.includes('per month'));

    btnOneOff.click();
    assert.equal(btnOneOff.getAttribute('aria-pressed'), 'true');
    assert.ok(packagesGrid.innerHTML.includes('MONDO LAB'));
    assert.equal(packagesGrid.innerHTML.includes('/ PROJECT'), false);
    assert.ok(packagesGrid.innerHTML.includes('READY TO LAUNCH'));

    unmountHome({ root: mockRoot });
  });

  it('9. Compiles refined orbital 3D rules into public/dist/css/style.bundle.css and keeps manifest.json in sync', () => {
    const bundlePath = path.join(ROOT_DIR, 'public/dist/css/style.bundle.css');
    const manifestPath = path.join(ROOT_DIR, 'public/dist/manifest.json');

    assert.ok(fs.existsSync(bundlePath), 'style.bundle.css must exist');
    assert.ok(fs.existsSync(manifestPath), 'manifest.json must exist');

    const bundleCss = fs.readFileSync(bundlePath, 'utf8');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

    assert.ok(bundleCss.includes('.packages-3d-preview'), 'style.bundle.css must include .packages-3d-preview rules');
    assert.match(bundleCss, /perspective:\s*1120px/, 'style.bundle.css must include 1120px orbital perspective stage');
    assert.match(bundleCss, /rotateX\(-4\.8deg\)/, 'style.bundle.css must include negative rotateX downward camera pitch');
    assert.match(bundleCss, /rotateY\(9deg\)/, 'style.bundle.css must include left card 9deg orbital Y-rotation');
    assert.match(bundleCss, /rotateY\(-9deg\)/, 'style.bundle.css must include right card -9deg orbital Y-rotation');
    assert.equal(fs.statSync(bundlePath).size, manifest.bundles['css/style.css'].size);
  });
});
