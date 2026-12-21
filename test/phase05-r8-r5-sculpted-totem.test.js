import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { defaultSettings } from '../src/config/defaults.js';
import { mountHome, unmountHome } from '../public/js/features/home/home-page.js';

const ROOT_DIR = process.cwd();

function createMockClassList(initial = []) {
  const set = new Set(initial);
  return {
    add: (...cls) => cls.forEach((c) => set.add(c)),
    remove: (...cls) => cls.forEach((c) => set.delete(c)),
    contains: (c) => set.has(c),
    toArray: () => [...set]
  };
}

function createPackagesHarness({ stageClasses = ['packages-stage'], initialCards = 3 } = {}) {
  const stageClassList = createMockClassList(stageClasses);
  const gridClassList = createMockClassList(['packages-grid', 'packages-3d-preview']);
  let gridHtml = Array.from(
    { length: initialCards },
    (_, i) => `<article class="package-card"><h3>CARD ${i + 1}</h3></article>`
  ).join('');
  const brandMark = { className: 'packages-brand-mark', tagName: 'IMG' };

  const packagesGrid = {
    id: 'packages-grid',
    classList: gridClassList,
    get className() { return gridClassList.toArray().join(' '); },
    get innerHTML() { return gridHtml; },
    set innerHTML(val) { gridHtml = String(val); },
    querySelectorAll: (sel) => {
      if (sel === '.package-card') {
        const count = (gridHtml.match(/<article\b[^>]*class="[^"]*\bpackage-card\b/g) || []).length;
        return Array.from({ length: count });
      }
      return [];
    }
  };

  const packagesStage = {
    id: 'packages-stage',
    classList: stageClassList,
    get className() { return stageClassList.toArray().join(' '); },
    querySelector: (sel) => (sel === '.packages-brand-mark' ? brandMark : null),
    querySelectorAll: (sel) => (sel === '.packages-brand-mark' ? [brandMark] : [])
  };

  const makeToggleBtn = (active) => {
    const classes = createMockClassList(active ? ['active'] : []);
    const attrs = new Map([['aria-pressed', active ? 'true' : 'false']]);
    const listeners = [];
    return {
      dataset: {},
      classList: classes,
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => attrs.get(k) ?? null,
      addEventListener: (ev, fn) => { if (ev === 'click') listeners.push(fn); },
      click: () => listeners.forEach((fn) => fn()),
      cloneNode: () => makeToggleBtn(classes.contains('active')),
      replaceWith: () => {}
    };
  };

  const btnOneOff = makeToggleBtn(true);
  const btnMonthly = makeToggleBtn(false);

  const mockRoot = {
    body: { dataset: {} },
    documentElement: { classList: { contains: () => false } },
    getElementById: (id) => {
      if (id === 'packages-stage') return packagesStage;
      if (id === 'packages-grid') return packagesGrid;
      return null;
    },
    querySelector: (sel) => {
      if (sel === '#packages-stage') return packagesStage;
      if (sel === '#packages-grid') return packagesGrid;
      return null;
    },
    querySelectorAll: (sel) => (sel === '.segmented button' ? [btnOneOff, btnMonthly] : [])
  };

  return { mockRoot, packagesStage, packagesGrid, btnOneOff, btnMonthly, brandMark };
}

describe('MONDO Phase 05-R8-R5 (Reconciled R9) — Static Original MONDO Brand Mark Contract', () => {
  it('1. Renders exactly one unmodified /assets/mondo-mark.webp <img> matching the navbar logo with zero 3D markup', () => {
    const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'public/index.html'), 'utf8');

    // Navbar asset match
    const navMatch = indexHtml.match(/<img[^>]*src="([^"]+)"[^>]*class="brand-mark"/);
    assert.ok(navMatch, 'Navbar .brand-mark img must exist');
    assert.equal(navMatch[1], '/assets/mondo-mark.webp');

    // Packages stage markup (no abandoned .packages-sculpted-totem opt-in class)
    const stageOpenIdx = indexHtml.indexOf('id="packages-stage"');
    assert.ok(stageOpenIdx > -1, '#packages-stage must exist');
    const stageSlice = indexHtml.slice(Math.max(0, stageOpenIdx - 80), stageOpenIdx + 420);
    assert.match(stageSlice, /<div class="packages-stage" id="packages-stage">/);
    assert.equal(stageSlice.includes('packages-sculpted-totem'), false);

    // Exactly one .packages-brand-mark img directly in the Packages stage
    const markMatches = indexHtml.match(/<img[^>]*class="packages-brand-mark"[^>]*>/g) || [];
    assert.equal(markMatches.length, 1, 'Must render exactly one Packages .packages-brand-mark <img>');
    const markTag = markMatches[0];
    assert.match(markTag, /src="\/assets\/mondo-mark\.webp"/, 'Must reuse exact navbar asset');
    assert.match(markTag, /width="633"/, 'Must declare canonical natural width 633');
    assert.match(markTag, /height="861"/, 'Must declare canonical natural height 861');
    assert.match(markTag, /aria-hidden="true"/, 'Decorative centerpiece mark must be aria-hidden');
    assert.equal(markTag.includes('mondo-mark-dark.webp'), false, 'Must never reference duplicate/dark asset');
    assert.equal(markTag.includes('style='), false, 'Must carry zero inline style transforms or filters');

    // Zero obsolete 3D elements or markup anywhere in index.html
    for (const forbidden of ['packages-totem-rig', 'totem3d-webgl-canvas', 'totem3d-mesh-svg', 'totem3d-front-mark', 'data-totem-variant']) {
      assert.equal(indexHtml.includes(forbidden), false, `index.html must not contain obsolete 3D artifact: ${forbidden}`);
    }
  });

  it('2. Deletes obsolete 3D source files cleanly and imports only packages-brand-mark.css', () => {
    const styleCss = fs.readFileSync(path.join(ROOT_DIR, 'public/css/style.css'), 'utf8');
    const markCssPath = path.join(ROOT_DIR, 'public/css/components/packages-brand-mark.css');

    assert.ok(fs.existsSync(markCssPath), 'public/css/components/packages-brand-mark.css must exist');
    assert.match(styleCss, /@import\s+['"]\.\/components\/packages-brand-mark\.css['"];/);
    assert.equal(styleCss.includes('packages-sculpted-totem.css'), false, 'style.css must not import removed sculpted totem CSS');

    for (const removed of [
      'public/js/features/packages/totem-webgl.js',
      'public/js/features/packages/sculpted-totem.js',
      'public/css/components/packages-sculpted-totem.css'
    ]) {
      assert.equal(fs.existsSync(path.join(ROOT_DIR, removed)), false, `Removed 3D file must not remain on disk: ${removed}`);
    }
  });

  it('3. Strictly scopes packages-brand-mark.css under .packages-stage with zero filters, shadows, transforms, or animations', () => {
    const markCss = fs.readFileSync(path.join(ROOT_DIR, 'public/css/components/packages-brand-mark.css'), 'utf8');
    const withoutComments = markCss.replace(/\/\*[\s\S]*?\*\//g, '');

    const selectorMatches = [...withoutComments.matchAll(/([^{}@]+)\{[^{}]*\}/g)];
    assert.ok(selectorMatches.length >= 6, 'Must define scoped static brand mark CSS rules');

    for (const match of selectorMatches) {
      const individualSelectors = match[1].trim().split(',').map((s) => s.trim()).filter(Boolean);
      for (const sel of individualSelectors) {
        assert.ok(
          sel.startsWith('.packages-stage'),
          `Every selector in packages-brand-mark.css must be scoped under .packages-stage, found: "${sel}"`
        );
      }
    }

    // Legacy R8-R4 ::after suppressed; orbital grounding ::before untouched
    assert.match(withoutComments, /\.packages-stage\s*>\s*\.packages-3d-preview\.packages-grid::after\s*\{\s*content:\s*none;\s*display:\s*none;\s*\}/);
    assert.equal(withoutComments.includes('::before'), false, 'Must NOT disable or alter .packages-grid::before orbital grounding');

    // Exact responsive placement contract across desktop, compact desktop, tablet/mobile, and narrow mobile
    assert.match(withoutComments, /top:\s*-164px;/, 'Desktop mark must sit at top: -164px');
    assert.match(withoutComments, /width:\s*158\.25px;/, 'Desktop mark must preserve 158.25px canonical width');
    assert.match(withoutComments, /height:\s*auto;/, 'Mark height must be auto to preserve natural 633:861 aspect ratio');
    assert.match(withoutComments, /top:\s*-140px;/, 'Compact desktop (1024-1180px) must sit at top: -140px');
    assert.match(withoutComments, /width:\s*133px;/, 'Compact desktop width must be 133px');
    assert.match(withoutComments, /width:\s*126px;/, 'Tablet/mobile width must be 126px');
    assert.match(withoutComments, /width:\s*114px;/, 'Narrow mobile (<= 380px) width must be 114px');
    assert.match(withoutComments, /\.packages-stage\.is-non-orbital-count\s*>\s*\.packages-brand-mark\s*\{\s*display:\s*none;\s*\}/);

    // Zero visual filters, artificial shadows, opacity tweaks, transforms, WebGL, or animations
    for (const forbidden of [
      'filter:',
      'drop-shadow',
      'box-shadow',
      'opacity:',
      'transform:',
      'perspective',
      'rotateX',
      'rotateY',
      '@keyframes',
      'animation:',
      'transition:',
      'will-change'
    ]) {
      assert.equal(withoutComments.includes(forbidden), false, `packages-brand-mark.css must not include "${forbidden}"`);
    }
  });

  it('4. Keeps One-off / Monthly toggle cycles, hydration, and remounts idempotent with non-orbital state cleanly reset', async () => {
    const h = createPackagesHarness({ initialCards: 3 });

    await mountHome({
      root: h.mockRoot,
      fetchContent: async () => ({ ok: true, projects: [], settings: defaultSettings })
    });

    assert.equal(h.packagesStage.classList.contains('is-non-orbital-count'), false);
    assert.equal(h.packagesStage.querySelectorAll('.packages-brand-mark').length, 1);
    assert.ok(h.packagesGrid.innerHTML.includes('READY TO LAUNCH'));

    for (let cycle = 0; cycle < 4; cycle++) {
      h.btnMonthly.click();
      assert.equal(h.packagesStage.classList.contains('is-non-orbital-count'), false, `Monthly cycle ${cycle} keeps mark visible for 3 cards`);
      assert.ok(h.packagesGrid.innerHTML.includes('KEEP THE MOMENTUM'));
      assert.equal(h.packagesStage.querySelectorAll('.packages-brand-mark').length, 1);

      h.btnOneOff.click();
      assert.equal(h.packagesStage.classList.contains('is-non-orbital-count'), false, `One-off cycle ${cycle} keeps mark visible for 3 cards`);
      assert.ok(h.packagesGrid.innerHTML.includes('READY TO LAUNCH'));
      assert.equal(h.packagesStage.querySelectorAll('.packages-brand-mark').length, 1);
    }

    unmountHome({ root: h.mockRoot });
    assert.equal(h.packagesStage.classList.contains('is-non-orbital-count'), false);

    await mountHome({
      root: h.mockRoot,
      fetchContent: async () => ({ ok: true, projects: [], settings: defaultSettings })
    });
    assert.equal(h.packagesStage.classList.contains('is-non-orbital-count'), false);
    assert.equal(h.packagesStage.querySelectorAll('.packages-brand-mark').length, 1);
    unmountHome({ root: h.mockRoot });
  });

  it('5. Hides the static centerpiece mark on non-3 package counts (2 or 4 cards) and restores cleanly for 3 cards', async () => {
    const h = createPackagesHarness({ initialCards: 3 });
    const twoCardSettings = {
      ...defaultSettings,
      packages: [
        ...defaultSettings.packages.filter((p) => !p.monthly).slice(0, 2),
        ...defaultSettings.packages.filter((p) => p.monthly)
      ]
    };

    await mountHome({
      root: h.mockRoot,
      fetchContent: async () => ({ ok: true, projects: [], settings: twoCardSettings })
    });

    assert.equal(h.packagesStage.classList.contains('is-non-orbital-count'), true, '2 one-off cards must hide centerpiece mark');

    h.btnMonthly.click();
    assert.equal(h.packagesStage.classList.contains('is-non-orbital-count'), false, '3 monthly cards must restore centerpiece mark');

    unmountHome({ root: h.mockRoot });
    assert.equal(h.packagesStage.classList.contains('is-non-orbital-count'), false, 'unmountHome must clear non-orbital class');

    const fourCardSettings = {
      ...defaultSettings,
      packages: [
        ...defaultSettings.packages.filter((p) => !p.monthly),
        { ...defaultSettings.packages[0], id: 'extra-one-off', name: 'MONDO EXTRA' },
        ...defaultSettings.packages.filter((p) => p.monthly)
      ]
    };
    await mountHome({
      root: h.mockRoot,
      fetchContent: async () => ({ ok: true, projects: [], settings: fourCardSettings })
    });
    assert.equal(h.packagesStage.classList.contains('is-non-orbital-count'), true, '4 one-off cards must hide centerpiece mark');
    unmountHome({ root: h.mockRoot });
  });

  it('6. Scopes narrow-mobile Packages segmented toggle fix cleanly under max-width: 639px without altering desktop/tablet', () => {
    const overridesCss = fs.readFileSync(path.join(ROOT_DIR, 'public/css/responsive/overrides.css'), 'utf8');
    const mobileIdx = overridesCss.indexOf('@media (max-width: 639px)');
    assert.ok(mobileIdx > -1);
    const mobileSlice = overridesCss.slice(mobileIdx);

    assert.match(mobileSlice, /#packages\s+\.section-heading\s*\{[\s\S]*?flex-direction:\s*column;/);
    assert.match(mobileSlice, /#packages\s+\.package-heading-aside\s*\{[\s\S]*?width:\s*100%;/);
    assert.match(mobileSlice, /#packages\s+\.segmented\s*\{[\s\S]*?grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\);[\s\S]*?width:\s*100%;/);
    assert.equal(overridesCss.slice(0, mobileIdx).includes('#packages .segmented'), false, 'Desktop/tablet CSS must not alter #packages .segmented');
  });

  it('7. Keeps production bundles free of all abandoned 3D/WebGL/Design Lab code (size budgets enforced in test/bundle-budgets.test.js)', () => {
    const homeBundle = fs.readFileSync(path.join(ROOT_DIR, 'public/dist/js/home.bundle.js'), 'utf8');
    const siteBundle = fs.readFileSync(path.join(ROOT_DIR, 'public/dist/js/site.bundle.js'), 'utf8');
    const styleBundle = fs.readFileSync(path.join(ROOT_DIR, 'public/dist/css/style.bundle.css'), 'utf8');

    assert.ok(styleBundle.includes('.packages-brand-mark'), 'style.bundle.css must include .packages-brand-mark rules');
    assert.ok(homeBundle.includes('is-non-orbital-count'), 'home.bundle.js must include non-orbital mark visibility toggle');

    const forbidden = [
      'sculpted-totem',
      'totem-webgl',
      'totem3d',
      'packages-totem-rig',
      'packages-sculpted-totem',
      'MONDO_MASK_LOOPS',
      'topview-raised',
      'gl_FragColor',
      'webgl',
      'WebGL',
      'sampleStudioReflect',
      'uMarkTex',
      'lab-topbar',
      'lab-subbar',
      'medallion-svg',
      'relief-svg',
      'topview16',
      'THREE.WebGLRenderer'
    ];
    for (const token of forbidden) {
      assert.equal(homeBundle.includes(token), false, `home.bundle.js must not contain abandoned 3D/lab token: ${token}`);
      assert.equal(siteBundle.includes(token), false, `site.bundle.js must not contain abandoned 3D/lab token: ${token}`);
      assert.equal(styleBundle.includes(token), false, `style.bundle.css must not contain abandoned 3D/lab token: ${token}`);
    }
  });
});
