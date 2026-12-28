import http from 'node:http';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import app from '../server.js';
import { defaultSettings } from '../src/config/defaults.js';
import { TEST_PROJECTS as defaultProjects } from './fixtures/projects.fixture.js';
import { _resetSupabaseClientForTesting } from '../src/config/supabase.js';
import { getProjectBySlug } from '../src/services/project.service.js';
import { settingsSchema } from '../src/schemas/settings.schema.js';
import { matchesSignature, allowedMediaTypes } from '../src/utils/signatures.js';
import { renderProjectCard } from '../public/js/features/work/card.js';
import { renderPackageCard, renderPackagesHtml } from '../public/js/features/packages/package-toggle.js';
import { generateDashboardShellHtml } from '../public/js/features/admin/dashboard.js';
import { createAdminStore } from '../public/js/features/admin/state.js';
import { uploadProjectMedia } from '../public/js/features/admin/projects/project-upload.js';

let server;
let baseUrl;

test('setup cross-layer integration test server', async () => {
  await new Promise((resolve) => {
    server = app.listen(0, () => {
      const port = server.address().port;
      baseUrl = `http://127.0.0.1:${port}`;
      resolve();
    });
  });
});

// ---------------------------------------------------------------------------
// Scenario A: Project Publishing Cross-Layer Journey
// ---------------------------------------------------------------------------
test('Scenario A — Project Publishing: Full cross-layer lifecycle from Admin to public views', async () => {
  const testProject = {
    id: crypto.randomUUID(),
    slug: 'stellar-odyssey',
    title: 'Stellar Odyssey',
    category: 'Trailers',
    description: 'An epic space voyage trailer showcasing cinematic battles and deep exploration.',
    image: '/assets/cosmic-egg.webp',
    smallImage: '/assets/cosmic-egg-small.webp',
    published: true,
    order: 10,
    tags: ['Space', 'Trailer', 'Sci-Fi'],
    video: 'https://youtube.com/watch?v=sample-video-123',
    featured: true
  };

  const hiddenProject = {
    id: crypto.randomUUID(),
    slug: 'secret-draft',
    title: 'Secret Unannounced Game',
    category: 'Thumbnails',
    description: 'Internal confidential pitch concept.',
    image: '/assets/dragon-escape.webp',
    smallImage: '/assets/dragon-escape-small.webp',
    published: false,
    order: 99,
    tags: ['Unreleased'],
    featured: false
  };

  // 1. Unconfigured DB fails closed with 503 no-store (DB-only cutover, zero seeded fallback)
  const origUrl = process.env.SUPABASE_URL;
  const origKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  _resetSupabaseClientForTesting();

  const dbRows = [...defaultProjects, hiddenProject].map((p) => ({
    id: p.id,
    slug: p.slug,
    data: p,
    updated_at: '2026-12-20T00:00:00.000Z'
  }));
  const mockDb = http.createServer((req, res) => {
    const reqUrl = new URL(req.url, 'http://127.0.0.1');
    if (reqUrl.pathname.startsWith('/rest/v1/mondo_projects')) {
      const total = dbRows.length;
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Content-Range': `0-${total - 1}/${total}`
      });
      res.end(JSON.stringify(dbRows));
      return;
    }
    if (reqUrl.pathname.startsWith('/rest/v1/mondo_settings')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify([]));
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ message: 'Not found' }));
  });

  try {
    const unconfRes = await fetch(`${baseUrl}/api/v1/load`);
    assert.equal(unconfRes.status, 503);
    assert.equal(unconfRes.headers.get('cache-control'), 'no-store');

    await new Promise((resolve) => mockDb.listen(0, '127.0.0.1', resolve));
    process.env.SUPABASE_URL = `http://127.0.0.1:${mockDb.address().port}`;
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'synthetic-service-role-key-cross-layer';
    _resetSupabaseClientForTesting();

    const resPublic = await fetch(`${baseUrl}/api/v1/load`);
    assert.equal(resPublic.status, 200);
    const publicData = await resPublic.json();
    assert.equal(publicData.ok, true);
    assert.equal(publicData.projects.length, 5);

    // 2. Verify non-linking project card HTML rendering (MAINTENANCE-04A-FIX-03)
    const renderedCard = renderProjectCard(testProject, 0);
    assert.match(renderedCard, /Stellar Odyssey/);
    assert.match(renderedCard, /<article class="project-card" data-slug="stellar-odyssey"/);
    assert.doesNotMatch(renderedCard, /href="\/work\//);
    assert.match(renderedCard, /cosmic-egg\.webp/);
    assert.match(renderedCard, /video-label/);

    // 3. Verify that hidden projects are excluded from public lists
    const renderedHiddenCard = renderProjectCard(hiddenProject, 1);
    assert.match(renderedHiddenCard, /Secret Unannounced Game/);
    assert.equal(publicData.projects.some(p => p.slug === hiddenProject.slug), false);

    // 4. Verify slug resolution via project service
    const foundDefault = await getProjectBySlug('rainbow-orchard');
    assert.ok(foundDefault);
    assert.equal(foundDefault.title, 'Rainbow Orchard');

    const missingSlug = await getProjectBySlug('non-existent-game-slug');
    assert.equal(missingSlug, null);
  } finally {
    if (mockDb.listening) await new Promise((resolve) => mockDb.close(resolve));
    if (origUrl !== undefined) process.env.SUPABASE_URL = origUrl;
    else delete process.env.SUPABASE_URL;
    if (origKey !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = origKey;
    else delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    _resetSupabaseClientForTesting();
  }
});

// ---------------------------------------------------------------------------
// Scenario B: Package Updates Cross-Layer Journey
// ---------------------------------------------------------------------------
test('Scenario B — Package Updates: Hydration, toggle switching, and CTA routing', async () => {
  const testPackages = [
    {
      id: 'custom-lab',
      name: 'MONDO ULTRA LAB',
      subtitle: 'Find your strongest hook with custom thumbnails.',
      price: '$1,950',
      cadence: 'per creative sprint',
      highlighted: false,
      monthly: false,
      features: ['5 custom thumbnails', 'Full A/B test strategy', 'Direct Slack access']
    },
    {
      id: 'custom-monthly',
      name: 'STUDIO PARTNER',
      subtitle: 'A steady flow of high-converting creative.',
      price: '$4,800',
      cadence: 'per month',
      highlighted: true,
      monthly: true,
      features: ['Weekly thumbnail pipeline', 'Monthly cinematic trailer', 'Dedicated creative lead']
    }
  ];

  // 1. Render One-Off view
  const oneOffHtml = renderPackagesHtml(testPackages, false);
  assert.match(oneOffHtml, /MONDO ULTRA LAB/);
  assert.match(oneOffHtml, /\$1,950/);
  assert.ok(!oneOffHtml.includes('STUDIO PARTNER'));

  // 2. Render Monthly view
  const monthlyHtml = renderPackagesHtml(testPackages, true);
  assert.match(monthlyHtml, /STUDIO PARTNER/);
  assert.match(monthlyHtml, /\$4,800/);
  assert.match(monthlyHtml, /KEEP THE MOMENTUM/);
  assert.ok(!monthlyHtml.includes('MONDO ULTRA LAB'));

  // 3. Verify Package CTA preserves label and routes to #contact-mondo
  const cardHtml = renderPackageCard(testPackages[0], 0, false);
  assert.match(cardHtml, /<a class="button button-outline" href="#contact-mondo">/);
  assert.match(cardHtml, /Let’s talk ULTRA LAB/);
  assert.doesNotMatch(cardHtml, /href="\/start|data-cta-inert/);
});

// ---------------------------------------------------------------------------
// Scenario C: Admin Dashboard & Settings Schema Cross-Layer Alignment
// ---------------------------------------------------------------------------
test('Scenario C — Admin Dashboard Shell & Settings Parity: Only Projects, Packages, Studio and valid schema', async () => {
  const parsed = settingsSchema.safeParse(defaultSettings);
  assert.equal(parsed.success, true);

  const store = createAdminStore({
    tab: 'Inbox',
    projects: defaultProjects,
    settings: parsed.data
  });
  // Retired tab name safely normalizes to Projects
  assert.equal(store.getState().tab, 'Projects');

  const html = generateDashboardShellHtml(store.getState());
  assert.match(html, /data-tab="Projects"/);
  assert.match(html, /data-tab="Packages"/);
  assert.match(html, /data-tab="Studio"/);
  assert.doesNotMatch(html, /data-tab="Inbox"|admin-metrics|New enquiries|Briefs received/);
});

// ---------------------------------------------------------------------------
// Scenario D: Upload and Media Binary Signatures
// ---------------------------------------------------------------------------
test('Scenario D — Upload & Media Signatures: Header enforcement and size constraints', async () => {
  // Valid PNG magic header (must be at least 12 bytes)
  const pngHeader = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D]);
  assert.equal(matchesSignature('image/png', pngHeader), true);

  // Valid JPEG magic header (at least 12 bytes)
  const jpegHeader = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01]);
  assert.equal(matchesSignature('image/jpeg', jpegHeader), true);

  // Valid WebP magic header
  const webpHeader = Buffer.from('RIFF0000WEBPVP8 ', 'ascii');
  assert.equal(matchesSignature('image/webp', webpHeader), true);

  // Spoofed header rejection (HTML disguised as PNG)
  const fakePng = Buffer.from('<html><script>alert(1)</script></html>', 'ascii');
  assert.equal(matchesSignature('image/png', fakePng), false);

  // Size bounds
  assert.equal(allowedMediaTypes['image/png'].maxBytes, 12 * 1024 * 1024);
  assert.equal(allowedMediaTypes['video/mp4'].maxBytes, 80 * 1024 * 1024);
});

// ---------------------------------------------------------------------------
// Scenario E: Concurrency, Race Conditions, & Failure Recovery
// ---------------------------------------------------------------------------
test('Scenario E — Concurrency & Failure Recovery: Upload guards and unconfigured DB handling', async () => {
  // 1. Editor switching during upload guard
  let state = {
    editor: { id: 'project-1', title: 'Original Project' },
    uploading: false,
    updatedFields: null,
    notices: []
  };

  const mockStore = {
    getState: () => state,
    setUploading: (val) => { state.uploading = Boolean(val); },
    updateEditor: (fields) => { state.updatedFields = fields; },
    notice: (msg, isError) => { state.notices.push({ msg, isError }); }
  };

  let renderCount = 0;
  const mockRender = () => { renderCount++; };

  const fakeFile = { name: 'cover.png', size: 1024 };

  // Context mock with delayed resolution
  const mockUpload = async () => {
    // Simulate user switching editor during upload latency
    state.editor = { id: 'project-2', title: 'Switched Project' };
    return { ok: true, url: '/media/uploaded-key.png' };
  };

  await uploadProjectMedia(fakeFile, 'image', mockStore, mockRender, { uploadMedia: mockUpload });

  // Guard must NOT update the switched editor!
  assert.equal(state.updatedFields, null);
  assert.equal(state.uploading, false);

  // 2. Removed public submission endpoint returns 404 cleanly
  const resRemoved = await fetch(`${baseUrl}/api/v1/enquiries`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Origin': baseUrl
    },
    body: JSON.stringify({
      id: crypto.randomUUID(),
      name: 'Safe User',
      email: 'safe@test.com',
      service: 'Game Thumbnails',
      goal: 'Testing safe 404 after endpoint removal.',
      consent: true
    })
  });
  assert.equal(resRemoved.status, 404);
  const json = await resRemoved.json();
  assert.match(json.error, /not found/i);
});

test('teardown cross-layer integration test server', async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
});
