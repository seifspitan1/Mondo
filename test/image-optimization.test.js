import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderProjectCard, buildProjectImageAttrs, DYNAMIC_CARD_SIZES, DYNAMIC_DETAIL_SIZES } from '../public/js/features/work/card.js';
import { TEST_PROJECTS as defaultProjects } from './fixtures/projects.fixture.js';
import { waitForImageDecode } from '../public/js/shared/readiness.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const publicDir = path.join(rootDir, 'public');
const assetsDir = path.join(publicDir, 'assets');

// Helper to parse image dimensions from WebP RIFF
function getWebpDimensions(buffer) {
  if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WEBP') {
    return null;
  }
  const chunkType = buffer.toString('ascii', 12, 16);
  if (chunkType === 'VP8 ') {
    const width = buffer.readUInt16LE(26) & 0x3fff;
    const height = buffer.readUInt16LE(28) & 0x3fff;
    return { width, height };
  } else if (chunkType === 'VP8L') {
    const b0 = buffer[21];
    const b1 = buffer[22];
    const b2 = buffer[23];
    const b3 = buffer[24];
    const width = 1 + (((b1 & 0x3f) << 8) | b0);
    const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
    return { width, height };
  }
  return null;
}

describe('MONDO Phase 5D-C.2C: Image Optimization & Viewport Delivery', () => {

  describe('1. Responsive Derivative Integrity on Disk', () => {
    const EXPECTED_DERIVATIVES = [
      { base: 'rainbow-orchard', expectedWidth: 800, expectedHeight: 450 },
      { base: 'cat-battle', expectedWidth: 800, expectedHeight: 450 },
      { base: 'cosmic-egg', expectedWidth: 800, expectedHeight: 450 },
      { base: 'dragon-escape', expectedWidth: 800, expectedHeight: 483 },
      { base: 'orchard-upgrade', expectedWidth: 800, expectedHeight: 450 }
    ];

    it('all 5 responsive -small.webp derivative files exist in public/assets', () => {
      for (const item of EXPECTED_DERIVATIVES) {
        const fullPath = path.join(assetsDir, `${item.base}-small.webp`);
        assert.ok(fs.existsSync(fullPath), `${item.base}-small.webp must exist on disk`);
      }
    });

    it('all responsive derivatives match targeted 800px width and correct aspect ratio', () => {
      for (const item of EXPECTED_DERIVATIVES) {
        const fullPath = path.join(assetsDir, `${item.base}-small.webp`);
        const buf = fs.readFileSync(fullPath);
        const dims = getWebpDimensions(buf);
        assert.ok(dims, `Could not parse WebP dimensions for ${item.base}-small.webp`);
        assert.equal(dims.width, item.expectedWidth, `${item.base}-small.webp width must match ${item.expectedWidth}`);
        assert.equal(dims.height, item.expectedHeight, `${item.base}-small.webp height must match ${item.expectedHeight}`);
      }
    });

    it('each -small.webp variant provides >60% byte size reduction compared to 1600w original', () => {
      for (const item of EXPECTED_DERIVATIVES) {
        const origPath = path.join(assetsDir, `${item.base}.webp`);
        const smallPath = path.join(assetsDir, `${item.base}-small.webp`);
        const origSize = fs.statSync(origPath).size;
        const smallSize = fs.statSync(smallPath).size;
        const savingsPct = ((origSize - smallSize) / origSize) * 100;
        assert.ok(savingsPct > 60, `${item.base}-small.webp must provide >60% savings (was ${savingsPct.toFixed(1)}%)`);
      }
    });
  });

  describe('2. Project Detail Hero Responsive Rendering', () => {
    it('buildProjectImageAttrs derives srcset only from explicit DB metadata (no retired LOCAL_PROJECTS heuristic)', () => {
      const dynamic = buildProjectImageAttrs({
        image: '/assets/rainbow-orchard.webp',
        imageSmall: '/assets/rainbow-orchard-small.webp',
        imageWidth: 1600,
        imageHeight: 900,
        imageSmallWidth: 800
      }, { context: 'detail' });
      assert.equal(dynamic.isDynamicResponsive, true);
      assert.equal(dynamic.srcset, '/assets/rainbow-orchard-small.webp 800w, /assets/rainbow-orchard.webp 1600w');
      assert.equal(dynamic.sizes, DYNAMIC_DETAIL_SIZES);

      const legacy = buildProjectImageAttrs({ image: '/assets/rainbow-orchard.webp' }, { context: 'detail' });
      assert.equal(legacy.isDynamicResponsive, false);
      assert.equal(legacy.srcset, '');
      assert.equal(legacy.sizes, '');
      assert.equal(legacy.width, 1600);
      assert.equal(legacy.height, 900);
    });

    it('project-page.js source delegates hero responsive attrs to buildProjectImageAttrs and keeps fetchpriority="high"', () => {
      const projectPagePath = path.join(publicDir, 'js', 'features', 'project', 'project-page.js');
      const content = fs.readFileSync(projectPagePath, 'utf8');

      assert.ok(content.includes("buildProjectImageAttrs(p, { context: 'detail' })"), 'Must delegate to buildProjectImageAttrs');
      assert.equal(content.includes('LOCAL_PROJECTS.some'), false, 'Retired LOCAL_PROJECTS heuristic must stay removed');
      assert.ok(content.includes('srcset='), 'Must emit srcset when metadata pair exists');
      assert.ok(content.includes('sizes='), 'Must emit sizes when metadata pair exists');
      assert.ok(content.includes('fetchpriority="high"'), 'Must preserve fetchpriority="high" on critical hero');
      assert.ok(content.includes('decoding="sync"'), 'Must preserve decoding="sync" on critical hero');
    });

    it('project.bundle.js contains compiled DB-metadata responsive image logic', () => {
      const bundlePath = path.join(publicDir, 'dist', 'js', 'project.bundle.js');
      assert.ok(fs.existsSync(bundlePath), 'project.bundle.js must exist');
      const bundleContent = fs.readFileSync(bundlePath, 'utf8');
      assert.ok(bundleContent.includes('isDynamicResponsive'), 'project.bundle.js must contain buildProjectImageAttrs logic');
      assert.ok(bundleContent.includes('min(53vw, 683px)'), 'project.bundle.js must contain DYNAMIC_DETAIL_SIZES');
    });
  });

  describe('3. Critical Hero Priority & Anti-Pattern Prevention', () => {
    it('hero image does NOT have loading="lazy"', () => {
      const projectPagePath = path.join(publicDir, 'js', 'features', 'project', 'project-page.js');
      const content = fs.readFileSync(projectPagePath, 'utf8');
      // Look at the mediaEl rendering block
      const mediaBlock = content.slice(content.indexOf('// 2. Large Media Section'), content.indexOf('// 3. Project Story & Facts'));
      assert.equal(
        mediaBlock.includes('loading="lazy"'),
        false,
        'Critical project hero image must NEVER have loading="lazy"'
      );
    });

    it('public/work/index.html renders zero static project cards after DB-only cutover and shows neutral skeleton', () => {
      const workHtml = fs.readFileSync(path.join(publicDir, 'work', 'index.html'), 'utf8');
      const matches = [...workHtml.matchAll(/class="project-cover"/g)];
      assert.equal(matches.length, 0, 'Must contain 0 static project cards after P06-FIX-C DB-only cutover');
      assert.ok(workHtml.includes('data-catalog-state="loading"'));
      assert.ok(workHtml.includes('class="work-skeleton"'));
    });

    it('renderProjectCard generator applies responsive srcset and DYNAMIC_CARD_SIZES from explicit DB metadata', () => {
      const project = {
        ...defaultProjects[0],
        imageSmall: '/assets/rainbow-orchard-small.webp',
        imageWidth: 1600,
        imageHeight: 900,
        imageSmallWidth: 800
      };
      const html = renderProjectCard(project, 0);
      assert.ok(html.includes('srcset="/assets/rainbow-orchard-small.webp 800w, /assets/rainbow-orchard.webp 1600w"'));
      assert.ok(html.includes(`sizes="${DYNAMIC_CARD_SIZES}"`));
      assert.ok(html.includes('width="1600" height="900"'));
      assert.ok(html.includes('decoding="async"'));
      assert.ok(html.includes('loading="eager"'), 'First card must be eager');

      const lazyHtml = renderProjectCard(project, 4);
      assert.ok(lazyHtml.includes('loading="lazy"'), '5th card must be lazy');
    });
  });

  describe('4. Readiness Coordinator Compatibility with Responsive Images', () => {
    it('waitForImageDecode correctly resolves when given an element with srcset', async () => {
      const mockImg = {
        complete: true,
        naturalWidth: 800,
        naturalHeight: 450,
        currentSrc: '/assets/rainbow-orchard-small.webp',
        src: '/assets/rainbow-orchard.webp',
        srcset: '/assets/rainbow-orchard-small.webp 800w, /assets/rainbow-orchard.webp 1600w',
        decode: async () => {}
      };

      const result = await waitForImageDecode(mockImg, 1000);
      assert.equal(result.status, 'decoded', 'waitForImageDecode must resolve with status decoded');
    });
  });

  describe('5. HTML Entrypoint Image Intrinsic Dimensions & Decoding', () => {
    const entrypoints = [
      'index.html',
      'work/index.html',
      'work/project.html',
      'privacy/index.html'
    ];

    it('all public HTML entrypoint images declare explicit width and height', () => {
      for (const file of entrypoints) {
        const filePath = path.join(publicDir, file);
        const html = fs.readFileSync(filePath, 'utf8');
        const imgTags = html.match(/<img[^>]+>/g) || [];
        for (const tag of imgTags) {
          assert.ok(
            tag.includes('width=') && tag.includes('height='),
            `Image in ${file} must declare width and height: ${tag}`
          );
        }
      }
    });

    it('footer brand mark declares decoding="async" and oversized watermark is absent across public HTML entrypoints', () => {
      for (const file of entrypoints) {
        const filePath = path.join(publicDir, file);
        const html = fs.readFileSync(filePath, 'utf8');
        const footerMatch = html.match(/<footer[^>]*>([\s\S]*?)<\/footer>/);
        assert.ok(footerMatch, `footer must exist in ${file}`);
        assert.equal(footerMatch[1].includes('footer-bg-logo'), false, `footer-bg-logo must be absent in ${file}`);
        const brandMarkMatch = footerMatch[1].match(/<img[^>]+class="[^"]*brand-mark[^"]*"[^>]*>/);
        assert.ok(brandMarkMatch, `footer brand-mark must exist in ${file}`);
        assert.ok(
          brandMarkMatch[0].includes('decoding="async"'),
          `footer brand-mark in ${file} must have decoding="async"`
        );
      }
    });
  });

});

