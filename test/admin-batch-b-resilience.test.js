import { test } from 'node:test';
import assert from 'node:assert/strict';

import sessionHandler from '../api/v1/session.js';
import { signAdminToken } from '../src/services/auth.service.js';
import { defaultSettings } from '../src/config/defaults.js';
import { TEST_PROJECTS as defaultProjects } from './fixtures/projects.fixture.js';
import { getSupabase, _resetSupabaseClientForTesting } from '../src/config/supabase.js';

import { createAdminStore } from '../public/js/features/admin/state.js';
import { createAdminApp } from '../public/js/features/admin/admin-app.js';
import { generateDashboardShellHtml } from '../public/js/features/admin/dashboard.js';
import { generateProjectsTabHtml } from '../public/js/features/admin/projects/projects-tab.js';

// Helper: Lightweight DOM element mock for headless testing
function createMockElement(tag = 'div') {
  const listeners = new Map();
  const attributes = new Map();
  const children = [];
  return {
    tagName: tag.toUpperCase(),
    innerHTML: '',
    disabled: false,
    _listeners: listeners,
    _attributes: attributes,
    setAttribute(name, val) {
      attributes.set(name, String(val));
    },
    getAttribute(name) {
      return attributes.get(name) || null;
    },
    addEventListener(evt, fn) {
      if (!listeners.has(evt)) listeners.set(evt, []);
      listeners.get(evt).push(fn);
    },
    async click() {
      const handlers = listeners.get('click') || [];
      for (const h of handlers) await h({ preventDefault: () => {} });
    },
    querySelector(sel) {
      if (sel === '.admin-shell') return this._shell;
      if (sel === '#admin-notices') return this._notices || (this._notices = createMockElement('div'));
      if (sel === '#tab-content') return this._tabContent || (this._tabContent = createMockElement('div'));
      return null;
    },
    querySelectorAll(sel) {
      return [];
    }
  };
}

// Helper: Mock req/res for sessionHandler
function createMockReqRes(options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.token) {
    headers.cookie = `mondo_admin_token=${options.token}`;
  }

  const req = {
    method: options.method || 'GET',
    headers,
    socket: { remoteAddress: '127.0.0.1' }
  };

  let statusCode = 200;
  let responseData = null;
  const resHeaders = {};

  const res = {
    setHeader(name, val) {
      resHeaders[name.toLowerCase()] = val;
    },
    getHeader(name) {
      return resHeaders[name.toLowerCase()];
    },
    status(code) {
      statusCode = code;
      return this;
    },
    json(data) {
      responseData = data;
      return this;
    },
    getStatusCode: () => statusCode,
    getData: () => responseData,
    getHeaders: () => resHeaders
  };

  return { req, res };
}

// =============================================================================
// 1. SESSION ORCHESTRATION & FAIL-CLOSED WORKSPACE CONTRACT
// =============================================================================

test('Session Handler: unauthenticated request returns 200 with authenticated: false and no workspace data', async () => {
  const { req, res } = createMockReqRes();
  await sessionHandler(req, res);

  assert.equal(res.getStatusCode(), 200);
  assert.deepEqual(res.getData(), { authenticated: false });
  assert.equal(res.getHeaders()['cache-control'], 'private, no-cache, no-store, must-revalidate');
  assert.equal(res.getData().projects, undefined);
  assert.equal(res.getData().settings, undefined);
  assert.equal(res.getData().enquiries, undefined);
});

test('Session Handler: rejects non-GET methods with 405 and Allow header', async () => {
  const { req, res } = createMockReqRes({ method: 'POST' });
  await sessionHandler(req, res);

  assert.equal(res.getStatusCode(), 405);
  assert.equal(res.getHeaders()['allow'], 'GET');
  assert.match(res.getData().error, /Method not allowed/);
});

test('Session Handler: valid session with unconfigured DB returns 503 and strictly prevents silent fallback', async () => {
  const origUrl = process.env.SUPABASE_URL;
  const origKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const origSecret = process.env.JWT_SECRET;
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  _resetSupabaseClientForTesting();
  process.env.JWT_SECRET = 'test-jwt-secret-batch-b-resilience';

  try {
    const token = signAdminToken('admin');
    const { req, res } = createMockReqRes({ token });

    await sessionHandler(req, res);

    assert.equal(res.getStatusCode(), 503);
    const data = res.getData();

    // Must NOT return authenticated true or fabricated projects/settings
    assert.equal(data.authenticated, undefined);
    assert.match(data.error, /Database service is temporarily unavailable/);

    // Cache-Control header strictly prevents caching
    assert.equal(res.getHeaders()['cache-control'], 'private, no-cache, no-store, must-revalidate');
  } finally {
    if (origUrl) process.env.SUPABASE_URL = origUrl;
    if (origKey) process.env.SUPABASE_SERVICE_ROLE_KEY = origKey;
    if (origSecret) process.env.JWT_SECRET = origSecret;
    else delete process.env.JWT_SECRET;
    _resetSupabaseClientForTesting();
  }
});

test('Session Handler: authenticated request with healthy mocked services returns full workspace availability', async () => {
  const origUrl = process.env.SUPABASE_URL;
  const origKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const origSecret = process.env.JWT_SECRET;

  process.env.SUPABASE_URL = 'https://mock-healthy.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'mock-service-role-key-healthy';
  process.env.JWT_SECRET = 'test-jwt-secret-batch-b-resilience';
  _resetSupabaseClientForTesting();

  const client = getSupabase();
  client.from = (table) => {
    if (table === 'mondo_projects') {
      return { select: () => Promise.resolve({ data: [], error: null }) };
    }
    if (table === 'mondo_settings') {
      return { select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }) }) };
    }
    return { select: () => Promise.resolve({ data: [], error: null }) };
  };

  try {
    const token = signAdminToken('admin');
    const { req, res } = createMockReqRes({ token });

    await sessionHandler(req, res);

    const data = res.getData();
    assert.equal(res.getStatusCode(), 200);
    assert.equal(data.authenticated, true);
    assert.deepEqual(data.availability, {
      projects: 'available',
      settings: 'available'
    });
    assert.equal(data.enquiries, undefined);
    assert.equal(data.activity, undefined);
  } finally {
    if (origUrl) process.env.SUPABASE_URL = origUrl;
    else delete process.env.SUPABASE_URL;
    if (origKey) process.env.SUPABASE_SERVICE_ROLE_KEY = origKey;
    else delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (origSecret) process.env.JWT_SECRET = origSecret;
    else delete process.env.JWT_SECRET;
    _resetSupabaseClientForTesting();
  }
});

// =============================================================================
// 4. ADMIN STATE STORE AVAILABILITY SETTERS & CONTRACT
// =============================================================================

test('Admin Store: tracks Projects/Settings availability without legacy enquiry/activity fields', () => {
  const store = createAdminStore();
  const state = store.getState();

  assert.deepEqual(state.availability, {
    projects: 'available',
    settings: 'available'
  });
  assert.equal(state.enquiries, undefined);
  assert.equal(state.activity, undefined);

  store.setAvailability({
    projects: 'available',
    settings: 'unavailable'
  });

  assert.equal(store.getState().availability.settings, 'unavailable');
});

// =============================================================================
// 3. DASHBOARD SHELL OMITS INBOX & METRICS STRIP
// =============================================================================

test('Dashboard Shell: renders only Projects, Packages, Studio without metrics strip or Inbox dot', () => {
  const state = {
    tab: 'Projects',
    projects: defaultProjects,
    settings: defaultSettings,
    availability: {
      projects: 'available',
      settings: 'available'
    },
    user: { username: 'admin' }
  };

  const html = generateDashboardShellHtml(state);

  assert.ok(html.includes('data-tab="Projects"'));
  assert.ok(html.includes('data-tab="Packages"'));
  assert.ok(html.includes('data-tab="Studio"'));
  assert.ok(!html.includes('data-tab="Inbox"'));
  assert.ok(!html.includes('class="admin-metrics"'));
  assert.ok(!html.includes('Published projects'));
  assert.ok(!html.includes('New enquiries'));
  assert.ok(!html.includes('Project opens · all time'));
  assert.ok(!html.includes('Briefs received · all time'));
  assert.ok(!html.includes('class="lime-dot"'));
});

// =============================================================================
// 4. UNAFFECTED TABS REMAIN FULLY FUNCTIONAL
// =============================================================================

test('Projects Tab: remains fully functional cleanly with streamlined state', () => {
  const state = {
    projects: defaultProjects,
    settings: defaultSettings,
    availability: {
      projects: 'available',
      settings: 'available'
    },
    editor: null
  };

  const html = generateProjectsTabHtml(state);

  // Projects list is rendered
  assert.ok(html.includes('admin-toolbar'));
  assert.ok(html.includes('id="add-project-btn"'));
  assert.ok(html.includes('admin-project-list'));
  assert.ok(html.includes(defaultProjects[0].title));
});

// =============================================================================
// 5. EDITOR STATE & DIRTY FORM PRESERVATION
// =============================================================================

test('Admin App: preserves active editor and dirty state across session refresh', async () => {
  const store = createAdminStore();

  // Simulate an open editor in dirty state
  store.setEditor({ id: 'proj-1', title: 'Work In Progress Custom Title' });
  store.setDirty(true);

  const mockApiClient = {
    checkSession: async () => ({
      authenticated: true,
      user: { username: 'admin', role: 'admin' },
      projects: defaultProjects,
      settings: defaultSettings,
      availability: {
        projects: 'available',
        settings: 'available'
      }
    })
  };

  const app = createAdminApp({
    store,
    apiClient: mockApiClient,
    getRoot: () => createMockElement('div')
  });

  await app.refreshSession();

  // Active editor and dirty state must NOT be cleared or overwritten
  assert.deepEqual(store.getState().editor, { id: 'proj-1', title: 'Work In Progress Custom Title' });
  assert.equal(store.getState().dirty, true);
  assert.equal(store.getState().availability.projects, 'available');
  assert.equal(store.getState().availability.settings, 'available');
});

test('Admin App: healthy session renders authenticated dashboard without inbox or metrics strip', async () => {
  const store = createAdminStore();
  const mockRoot = createMockElement('div');

  const mockApiClient = {
    checkSession: async () => ({
      authenticated: true,
      user: { username: 'admin', role: 'admin' },
      projects: defaultProjects,
      settings: defaultSettings,
      availability: {
        projects: 'available',
        settings: 'available'
      }
    })
  };

  const app = createAdminApp({
    store,
    apiClient: mockApiClient,
    getRoot: () => mockRoot
  });

  await app.refreshSession();

  // Root should contain admin shell, not server error screen or login screen
  assert.ok(mockRoot.innerHTML.includes('class="admin-shell"'));
  assert.ok(!mockRoot.innerHTML.includes('admin-server-error'));
  assert.ok(!mockRoot.innerHTML.includes('id="login-form"'));
  assert.ok(!mockRoot.innerHTML.includes('data-tab="Inbox"'));
  assert.ok(!mockRoot.innerHTML.includes('admin-metrics'));
  assert.equal(store.getState().user.username, 'admin');
  assert.equal(store.getState().availability.projects, 'available');
});

