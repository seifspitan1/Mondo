import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import app from '../server.js';
import { TEST_PROJECTS } from './fixtures/projects.fixture.js';

test('Brand assets integrity: all authentic marks, wordmark, and favicons exist with non-zero size', () => {
  const brandAssets = [
    'public/assets/mondo-mark.webp',
    'public/assets/mondo-mark-dark.webp',
    'public/assets/mondo-mark-original.webp',
    'public/assets/mondo-wordmark.svg',
    'public/favicon.svg',
    'public/favicon.ico',
    'public/favicon-16x16.png',
    'public/favicon-32x32.png',
    'public/apple-touch-icon.png'
  ];

  for (const asset of brandAssets) {
    assert.ok(fs.existsSync(asset), `Brand asset must exist: ${asset}`);
    const stat = fs.statSync(asset);
    assert.ok(stat.size > 0, `Brand asset must have non-zero size: ${asset} (${stat.size} bytes)`);
  }
});

test('Geometric facet assets integrity: active SVGs exist and contain valid XML markup', () => {
  const facets = [
    'public/assets/facet-button-left.svg',
    'public/assets/facet-button-right.svg',
    'public/assets/facet-button-secondary-left.svg',
    'public/assets/facet-card-bottom-right.svg',
    'public/assets/facet-card-top-left.svg',
    'public/assets/facet-input-leading.svg'
  ];

  for (const facet of facets) {
    assert.ok(fs.existsSync(facet), `Facet SVG must exist: ${facet}`);
    const content = fs.readFileSync(facet, 'utf8');
    assert.ok(content.startsWith('<svg'), `Facet SVG must start with <svg: ${facet}`);
    assert.ok(content.includes('</svg>'), `Facet SVG must close with </svg>: ${facet}`);
    assert.ok(content.includes('viewBox='), `Facet SVG must define a viewBox: ${facet}`);
  }
});

test('Portfolio project media integrity: all migrated project artwork pairs exist on disk', () => {
  for (const project of TEST_PROJECTS) {
    assert.ok(project.image, `Project ${project.slug} must define an image property`);
    const localPath = path.join('public', project.image);
    assert.ok(fs.existsSync(localPath), `Project image must exist on disk: ${localPath}`);
    assert.ok(fs.statSync(localPath).size > 1000, `Project image must be substantial: ${localPath}`);

    // Verify small variant exists for srcset
    const smallPath = localPath.replace('.webp', '-small.webp');
    assert.ok(fs.existsSync(smallPath), `Project small image variant must exist: ${smallPath}`);
  }
});

test('Production HTML reference integrity: all referenced local stylesheets and scripts exist', () => {
  const htmlFiles = [
    'public/index.html',
    'public/work/index.html',
    'public/work/project.html',
    'public/privacy/index.html',
    'public/admin/index.html'
  ];

  for (const htmlFile of htmlFiles) {
    assert.ok(fs.existsSync(htmlFile), `HTML file must exist: ${htmlFile}`);
    const content = fs.readFileSync(htmlFile, 'utf8');

    // Extract all local script sources (raw /js/ or compiled /dist/js/)
    const scriptMatches = [...content.matchAll(/<script\b[^>]*src=["'](\/(?:dist\/)?js\/[^"']+)["']/gi)];
    assert.ok(scriptMatches.length > 0, `HTML file must reference at least one local script: ${htmlFile}`);
    for (const match of scriptMatches) {
      const scriptPath = path.join('public', match[1]);
      assert.ok(fs.existsSync(scriptPath), `Script referenced in ${htmlFile} must exist: ${scriptPath}`);
    }

    // Extract all local stylesheet links (raw /css/ or compiled /dist/css/)
    const cssMatches = [...content.matchAll(/<link\b[^>]*href=["'](\/(?:dist\/)?css\/[^"']+)["']/gi)];
    assert.ok(cssMatches.length > 0, `HTML file must reference at least one local stylesheet: ${htmlFile}`);
    for (const match of cssMatches) {
      const cssPath = path.join('public', match[1]);
      assert.ok(fs.existsSync(cssPath), `CSS referenced in ${htmlFile} must exist: ${cssPath}`);
    }
  }
});

test('Prototype isolation: standalone prototype HTMLs are excluded from public/', () => {
  const prototypes = [
    'mondo-all-cards-catalog.html',
    'mondo-test.html',
    'mondo-ui.html',
    'test_display_font.html',
    'test_fonts.html',
    'test_verification.html'
  ];

  // Unconditional production non-leak check (does not depend on gitignored local prototypes/)
  for (const proto of prototypes) {
    const publicPath = path.join('public', proto);
    assert.strictEqual(fs.existsSync(publicPath), false, `Prototype must NOT exist in public/: ${publicPath}`);
  }
});

test('Quarantine and reference isolation: starter assets and client reference dirs are excluded from public/', () => {
  const excludedStarters = [
    'file.svg',
    'globe.svg',
    'window.svg'
  ];

  // Unconditional production non-leak checks (do not depend on gitignored local archive/)
  for (const item of excludedStarters) {
    const publicPath = path.join('public', item);
    assert.strictEqual(fs.existsSync(publicPath), false, `Archived starter asset must NOT remain in public/: ${publicPath}`);
  }

  // Verify public/assets/logo and public/ref are completely removed from public serving tree
  assert.strictEqual(fs.existsSync('public/assets/logo'), false, 'public/assets/logo must not exist');
  assert.strictEqual(fs.existsSync('public/ref'), false, 'public/ref must not exist');
});

test('Server static asset delivery: active assets return 200 with appropriate Content-Type', async () => {
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  const assetsToTest = [
    { url: '/assets/mondo-mark.webp', expectedType: 'image/webp' },
    { url: '/assets/mondo-wordmark.svg', expectedType: 'image/svg+xml' },
    { url: '/assets/facet-button-left.svg', expectedType: 'image/svg+xml' },
    { url: '/assets/rainbow-orchard.webp', expectedType: 'image/webp' },
    { url: '/favicon.svg', expectedType: 'image/svg+xml' },
    { url: '/apple-touch-icon.png', expectedType: 'image/png' },
    { url: '/css/style.css', expectedType: 'text/css' },
    { url: '/js/site.js', expectedType: 'application/javascript' }
  ];

  for (const item of assetsToTest) {
    const res = await fetch(`${baseUrl}${item.url}`);
    assert.strictEqual(res.status, 200, `Asset ${item.url} must return 200 OK`);
    const ctype = res.headers.get('content-type') || '';
    assert.ok(ctype.includes(item.expectedType), `Asset ${item.url} must match content-type ${item.expectedType}, got ${ctype}`);
  }

  // Verify isolated prototypes return 404 (with fallback index.html) and do NOT leak into public route
  const res404 = await fetch(`${baseUrl}/mondo-test.html`);
  assert.strictEqual(res404.status, 404, 'Isolated prototype must return 404 from public server');

  const res404Ref = await fetch(`${baseUrl}/ref/card-reference.png`);
  assert.strictEqual(res404Ref.status, 404, 'Isolated ref asset must return 404 from public server');

  server.close();
});

test('Authentic Intro layer PNG integrity (migrated from retired intro/loading-shell suites)', () => {
  const layers = [
    'public/assets/intro/mondo-white.png',
    'public/assets/intro/mondo-black.png',
    'public/assets/intro/mondo-metal.png',
    'public/assets/intro/mondo-rim.png',
    'public/assets/intro/mondo-depth.png'
  ];
  for (const rel of layers) {
    assert.ok(fs.existsSync(rel), `Intro PNG must exist: ${rel}`);
    const buf = fs.readFileSync(rel);
    assert.ok(buf.length > 50000, `Intro PNG must exceed 50KB: ${rel} (${buf.length} B)`);
    assert.strictEqual(buf.readUInt32BE(16), 610, `${rel} width must be 610`);
    assert.strictEqual(buf.readUInt32BE(20), 870, `${rel} height must be 870`);
    if (rel.endsWith('mondo-white.png')) {
      assert.strictEqual(buf.length, 91205, 'mondo-white.png exact byte size must remain 91,205');
      assert.strictEqual(
        crypto.createHash('sha256').update(buf).digest('hex'),
        'df403822fdf20c116165ff7120bf69f9f383f3b219d4a4307ed18fcadc6c9a56',
        'mondo-white.png authentic SHA-256 must match'
      );
    }
  }
});
