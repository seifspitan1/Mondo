import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';

// Hard safety isolation: guarantee zero connection to Production Supabase in this process
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_SERVICE_ROLE_KEY;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const ADMIN_HTML_PATH = path.join(ROOT_DIR, 'public', 'admin', 'index.html');

const PREVIEW_HOST = '127.0.0.1';
const PREVIEW_PORT = Number(process.env.PREVIEW_PORT || 3006);

const { default: app } = await import('../server.js');
const { defaultSettings } = await import('../src/config/defaults.js');
const { projectSchema, firstError } = await import('../src/schemas/project.schema.js');
const { settingsSchema } = await import('../src/schemas/settings.schema.js');
const { PROJECT_ID_REGEX } = await import('../src/services/project.service.js');

// Hard safety isolation: guarantee zero connection to Production Supabase even after server.js dotenv load
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_SERVICE_ROLE_KEY;

// Isolated local preview fixture (never imported by production runtime or builds)
const DEMO_PREVIEW_PROJECTS = [
  {
    id: 'demo-orchard',
    slug: 'demo-orchard',
    title: 'Demo Orchard Thumbnail',
    category: 'Thumbnails',
    image: '/assets/rainbow-orchard.webp',
    imageSmall: '/assets/rainbow-orchard-small.webp',
    imageWidth: 1600,
    imageHeight: 900,
    imageSmallWidth: 800,
    video: '',
    description: 'Local demo project for visual admin preview only.',
    objective: 'Preview editor interactions without connecting to Supabase.',
    hook: 'In-memory local preview record.',
    role: 'Demo fixture',
    published: true,
    featured: true,
    concept: true,
    order: 0
  },
  {
    id: 'demo-cat',
    slug: 'demo-cat',
    title: 'Demo Cat Thumbnail',
    category: 'Thumbnails',
    image: '/assets/cat-battle.webp',
    imageSmall: '/assets/cat-battle-small.webp',
    imageWidth: 1600,
    imageHeight: 900,
    imageSmallWidth: 800,
    video: '',
    description: 'Local demo project for visual admin preview only.',
    objective: 'Preview ordering interactions without connecting to Supabase.',
    hook: 'In-memory local preview record.',
    role: 'Demo fixture',
    published: true,
    featured: false,
    concept: true,
    order: 1
  },
  {
    id: 'demo-draft',
    slug: 'demo-draft',
    title: 'Demo Hidden Draft',
    category: 'Thumbnails',
    image: '/assets/orchard-upgrade.webp',
    imageSmall: '/assets/orchard-upgrade-small.webp',
    imageWidth: 1600,
    imageHeight: 900,
    imageSmallWidth: 800,
    video: '',
    description: 'Local draft demo project for admin visibility preview.',
    objective: 'Preview unpublished state in local admin.',
    hook: 'In-memory draft preview record.',
    role: 'Demo fixture',
    published: false,
    featured: false,
    concept: true,
    order: 2
  }
];

const DEMO_UPLOAD_IMAGES = [
  '/assets/orchard-upgrade.webp',
  '/assets/dragon-escape.webp',
  '/assets/cosmic-egg.webp',
  '/assets/cat-battle.webp',
  '/assets/rainbow-orchard.webp'
];

function createInitialDemoState() {
  return {
    authenticated: true,
    username: 'local-preview',
    simulateFailure: false,
    uploadCounter: 0,
    projects: structuredClone(DEMO_PREVIEW_PROJECTS),
    settings: structuredClone(defaultSettings)
  };
}

let demo = createInitialDemoState();

function buildPreviewBannerHtml() {
  const failActive = demo.simulateFailure;
  return `
<div id="local-preview-banner" role="region" aria-label="Local demo preview controls" style="position:relative;z-index:20;box-sizing:border-box;max-width:100%;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 14px;padding:8px 16px;background:#14120d;border-bottom:1px solid rgba(245,158,11,0.5);color:#EDF8FF;font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;font-size:12px;line-height:1.4;transition:none;animation:none;">
  <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;">
    <strong style="display:inline-block;padding:2px 6px;border:1px solid #F59E0B;color:#FCD34D;font-size:10px;letter-spacing:0.08em;text-transform:uppercase;">LOCAL DEMO DATA</strong>
    <span style="color:#BAC2CC;">127.0.0.1:${PREVIEW_PORT} · In-memory simulation (no Production credentials or DB writes)</span>
  </div>
  <div style="display:flex;flex-wrap:wrap;align-items:center;gap:6px;">
    <button type="button" id="preview-toggle-fail" style="cursor:pointer;padding:4px 8px;border:1px solid ${failActive ? '#F87171' : 'rgba(237,248,255,0.22)'};background:${failActive ? 'rgba(248,113,113,0.14)' : '#08090B'};color:${failActive ? '#FCA5A5' : '#EDF8FF'};font-size:11px;font-family:inherit;transition:none;">Save/Delete Mode: ${failActive ? 'Simulate 500 Error' : 'Simulate Success'}</button>
    <button type="button" id="preview-reset-btn" style="cursor:pointer;padding:4px 8px;border:1px solid rgba(237,248,255,0.22);background:#08090B;color:#EDF8FF;font-size:11px;font-family:inherit;transition:none;">Reset Demo Data</button>
  </div>
</div>
<script>
(function () {
  var failBtn = document.getElementById('preview-toggle-fail');
  var resetBtn = document.getElementById('preview-reset-btn');
  if (failBtn) {
    failBtn.addEventListener('click', function () {
      fetch('/preview-api/state', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ toggleFailure: true })
      }).then(function () { location.reload(); });
    });
  }
  if (resetBtn) {
    resetBtn.addEventListener('click', function () {
      fetch('/preview-api/reset', { method: 'POST' }).then(function () { location.reload(); });
    });
  }
})();
</script>`;
}

const previewApp = express();
previewApp.use('/api/v1', express.json({ limit: '1mb' }));
previewApp.use('/preview-api', express.json({ limit: '256kb' }));

// Loopback-only preview controls
previewApp.post('/preview-api/state', (req, res) => {
  if (req.body?.toggleFailure) {
    demo.simulateFailure = !demo.simulateFailure;
  }
  if (typeof req.body?.simulateFailure === 'boolean') {
    demo.simulateFailure = req.body.simulateFailure;
  }
  res.json({
    ok: true,
    simulateFailure: demo.simulateFailure
  });
});

previewApp.post('/preview-api/reset', (req, res) => {
  demo = createInitialDemoState();
  res.json({ ok: true });
});

// Serve compiled Admin HTML with clearly labeled LOCAL DEMO DATA header
previewApp.get(['/admin', '/admin/', '/admin/index.html'], (req, res) => {
  const html = fs.readFileSync(ADMIN_HTML_PATH, 'utf8');
  const taggedHtml = html
    .replace('<title>Admin — MONDO</title>', '<title>Admin (LOCAL DEMO DATA) — MONDO</title>')
    .replace('<div id="admin-root">', `${buildPreviewBannerHtml()}\n  <div id="admin-root">`);
  res.setHeader('Content-Type', 'text/html; charset=UTF-8');
  res.setHeader('Cache-Control', 'private, no-cache, no-store, must-revalidate');
  res.send(taggedHtml);
});

// Mock Admin API endpoints (in-memory only, zero DB interaction)
previewApp.get('/api/v1/session', (req, res) => {
  res.setHeader('Cache-Control', 'private, no-cache, no-store, must-revalidate');
  if (!demo.authenticated) {
    return res.status(200).json({ authenticated: false });
  }
  return res.status(200).json({
    authenticated: true,
    user: { username: `${demo.username} (LOCAL DEMO)`, role: 'admin' },
    projects: demo.projects,
    settings: demo.settings,
    availability: {
      projects: 'available',
      settings: 'available'
    }
  });
});

previewApp.post('/api/v1/login', (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) {
    return res.status(401).json({ error: 'Enter any non-empty demo username and password to re-enter preview.' });
  }
  demo.authenticated = true;
  demo.username = String(username).trim() || 'local-preview';
  return res.status(200).json({ ok: true, username: demo.username });
});

previewApp.post('/api/v1/logout', (req, res) => {
  demo.authenticated = false;
  return res.status(200).json({ ok: true });
});

previewApp.post('/api/v1/save', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!demo.authenticated) {
    return res.status(401).json({ error: 'Session expired.' });
  }
  if (demo.simulateFailure) {
    const isReorderAttempt = req.body?.type === 'reorder';
    return res.status(500).json({
      error: isReorderAttempt
        ? 'LOCAL DEMO DATA: Simulated reorder failure (previous order restored).'
        : 'LOCAL DEMO DATA: Simulated save failure (no changes persisted).'
    });
  }
  const { type, mode, data } = req.body || {};
  if (type === 'reorder') {
    const orderedIds = Array.isArray(data?.orderedIds) ? data.orderedIds : data;
    if (!Array.isArray(orderedIds) || orderedIds.length !== demo.projects.length) {
      return res.status(409).json({ error: 'Project list changed while reordering. Refresh to see the latest order.', code: 'REORDER_CONFLICT' });
    }
    const existingById = new Map(demo.projects.map((p) => [p.id, p]));
    const uniqueIds = new Set(orderedIds);
    if (uniqueIds.size !== orderedIds.length || !orderedIds.every((id) => existingById.has(id))) {
      return res.status(409).json({ error: 'Project list changed while reordering. Refresh to see the latest order.', code: 'REORDER_CONFLICT' });
    }
    demo.projects = orderedIds.map((id, index) => {
      const record = existingById.get(id);
      if (!record) return null;
      return projectSchema.parse({
        ...record,
        order: index
      });
    }).filter(Boolean);
    return res.status(200).json({ ok: true, projects: demo.projects, simulated: true });
  }
  if (type === 'project' && data && data.id) {
    if (mode !== 'create' && mode !== 'update') {
      return res.status(400).json({ error: 'Project save mode must be "create" or "update".', code: 'INVALID_MUTATION_MODE' });
    }
    const parsed = projectSchema.safeParse(data);
    if (!parsed.success) {
      return res.status(400).json({ error: firstError(parsed.error) });
    }
    const saved = parsed.data;
    if (mode === 'create') {
      if (demo.projects.some((p) => p.id === saved.id)) {
        return res.status(409).json({ error: 'A project with this ID already exists.', code: 'PROJECT_ID_CONFLICT' });
      }
      if (demo.projects.some((p) => p.slug === saved.slug)) {
        return res.status(409).json({ error: 'This project URL is already in use.', code: 'SLUG_CONFLICT' });
      }
      demo.projects = [...demo.projects, saved].sort(
        (a, b) => Number(a.order ?? 0) - Number(b.order ?? 0) || String(a.title || '').localeCompare(String(b.title || ''))
      );
      return res.status(200).json({ ok: true, project: saved, mode: 'create', simulated: true });
    }
    const idx = demo.projects.findIndex((p) => p.id === saved.id);
    if (idx === -1) {
      return res.status(404).json({ error: 'This project no longer exists. Refresh your project list before continuing.', code: 'PROJECT_NOT_FOUND' });
    }
    if (demo.projects.some((p) => p.slug === saved.slug && p.id !== saved.id)) {
      return res.status(409).json({ error: 'This project URL is already in use.', code: 'SLUG_CONFLICT' });
    }
    demo.projects = [...demo.projects.filter((p) => p.id !== saved.id), saved].sort(
      (a, b) => Number(a.order ?? 0) - Number(b.order ?? 0) || String(a.title || '').localeCompare(String(b.title || ''))
    );
    return res.status(200).json({ ok: true, project: saved, mode: 'update', simulated: true });
  }
  if (type === 'settings' && data) {
    const parsed = settingsSchema.safeParse(data);
    if (!parsed.success) {
      return res.status(400).json({ error: firstError(parsed.error) });
    }
    demo.settings = structuredClone(parsed.data);
    return res.status(200).json({ ok: true, settings: demo.settings, simulated: true });
  }
  return res.status(400).json({ error: 'Unsupported save payload in local preview.' });
});

previewApp.post('/api/v1/delete', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!demo.authenticated) {
    return res.status(401).json({ error: 'Authentication required.' });
  }
  if (demo.simulateFailure) {
    return res.status(500).json({
      error: 'LOCAL DEMO DATA: Simulated delete failure (project retained).'
    });
  }
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({ error: 'Invalid request body.' });
  }
  const keys = Object.keys(body);
  if (keys.length !== 1 || keys[0] !== 'id') {
    return res.status(400).json({ error: 'Request must specify exactly one project ID.' });
  }
  const id = body.id;
  if (
    typeof id !== 'string' ||
    id.length === 0 ||
    id.length > 100 ||
    id !== id.trim() ||
    !PROJECT_ID_REGEX.test(id)
  ) {
    return res.status(400).json({ error: 'Provide a valid project ID.' });
  }
  const idx = demo.projects.findIndex((p) => p.id === id);
  if (idx === -1) {
    return res.status(404).json({ error: 'Project not found.' });
  }
  demo.projects = demo.projects.filter((p) => p.id !== id);
  return res.status(200).json({ ok: true, id, simulated: true });
});

previewApp.post('/api/v1/upload', (req, res) => {
  if (!demo.authenticated) {
    return res.status(401).json({ error: 'Session expired.' });
  }
  if (demo.simulateFailure) {
    return res.status(500).json({ error: 'LOCAL DEMO DATA: Simulated upload failure.' });
  }
  const nextUrl = DEMO_UPLOAD_IMAGES[demo.uploadCounter % DEMO_UPLOAD_IMAGES.length];
  demo.uploadCounter += 1;
  return res.status(200).json({ url: nextUrl, simulated: true });
});

previewApp.get('/api/v1/load', (req, res) => {
  res.setHeader('Cache-Control', 'private, no-cache, no-store, must-revalidate');
  const orderedPublished = [...demo.projects]
    .filter((p) => p.published)
    .sort((a, b) => Number(a.order ?? 0) - Number(b.order ?? 0));
  return res.status(200).json({
    ok: true,
    projects: orderedPublished,
    settings: demo.settings,
    simulated: true
  });
});

// Delegate all CSS/JS/asset/public page routes to the real Express static & bundle router
previewApp.use(app);

const server = http.createServer(previewApp);
server.listen(PREVIEW_PORT, PREVIEW_HOST, () => {
  console.log(`MONDO Local Admin Visual Preview (DEMO DATA ONLY) running at http://${PREVIEW_HOST}:${PREVIEW_PORT}/admin/`);
  console.log(`Bound strictly to loopback ${PREVIEW_HOST}:${PREVIEW_PORT}. Real database untouched.`);
});
