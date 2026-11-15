import { test } from 'node:test';
import assert from 'node:assert/strict';

import { findEnquiries } from '../src/repositories/enquiry.repository.js';
import { getEnquiries } from '../src/services/enquiry.service.js';
import { getActivityMetrics } from '../src/services/activity.service.js';
import sessionHandler from '../api/v1/session.js';
import { signAdminToken } from '../src/services/auth.service.js';
import { defaultProjects, defaultSettings } from '../src/config/defaults.js';
import { getSupabase, _resetSupabaseClientForTesting } from '../src/config/supabase.js';

import { createAdminStore } from '../public/js/features/admin/state.js';
import { createAdminApp } from '../public/js/features/admin/admin-app.js';
import { generateDashboardShellHtml } from '../public/js/features/admin/dashboard.js';
import { generateInboxTabHtml, renderInboxTab } from '../public/js/features/admin/inbox/inbox-tab.js';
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
      if (sel === '#retry-inbox-btn') return this._retryInboxBtn || (this._retryInboxBtn = createMockElement('button'));
      if (sel === '#lead-search') return this._leadSearch || (this._leadSearch = createMockElement('input'));
      if (sel === '#lead-status-filter') return this._leadStatusFilter || (this._leadStatusFilter = createMockElement('select'));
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
// 1. ENQUIRY REPOSITORY & SERVICE ERROR RESILIENCE
// =============================================================================

test('Enquiry Repository: findEnquiries throws controlled 503 when Supabase is unconfigured', async () => {
  const origUrl = process.env.SUPABASE_URL;
  const origKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;

  try {
    await assert.rejects(
      async () => {
        await findEnquiries(50);
      },
      (err) => {
        assert.equal(err.status, 503);
        assert.equal(err.code, 'UNCONFIGURED');
        assert.match(err.message, /Database service is not configured/);
        return true;
      }
    );
  } finally {
    if (origUrl) process.env.SUPABASE_URL = origUrl;
    if (origKey) process.env.SUPABASE_SERVICE_ROLE_KEY = origKey;
  }
});

test('Enquiry Service: getEnquiries throws controlled 503 when Supabase is unconfigured', async () => {
  const origUrl = process.env.SUPABASE_URL;
  const origKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;

  try {
    await assert.rejects(
      async () => {
        await getEnquiries(500);
      },
      (err) => {
        assert.equal(err.status, 503);
        assert.equal(err.code, 'UNCONFIGURED');
        assert.match(err.message, /Database service is not configured/);
        return true;
      }
    );
  } finally {
    if (origUrl) process.env.SUPABASE_URL = origUrl;
    if (origKey) process.env.SUPABASE_SERVICE_ROLE_KEY = origKey;
  }
});

// =============================================================================
// 2. ACTIVITY SERVICE ERROR RESILIENCE
// =============================================================================

test('Activity Service: getActivityMetrics throws controlled 503 when Supabase is unconfigured', async () => {
  const origUrl = process.env.SUPABASE_URL;
  const origKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;

  try {
    await assert.rejects(
      async () => {
        await getActivityMetrics();
      },
      (err) => {
        assert.equal(err.status, 503);
        assert.equal(err.code, 'UNCONFIGURED');
        assert.match(err.message, /Database service is not configured/);
        return true;
      }
    );
  } finally {
    if (origUrl) process.env.SUPABASE_URL = origUrl;
    if (origKey) process.env.SUPABASE_SERVICE_ROLE_KEY = origKey;
  }
});

// =============================================================================
// 3. SESSION ORCHESTRATION & PARTIAL WORKSPACE CONTRACT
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
    if (table === 'mondo_enquiries') {
      return { select: () => ({ order: () => ({ limit: () => Promise.resolve({ data: [], error: null }) }) }) };
    }
    if (table === 'mondo_events') {
      return { select: () => Promise.resolve({ data: [], error: null }) };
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
    assert.equal(data.availability.projects, 'available');
    assert.equal(data.availability.settings, 'available');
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

test('Admin Store: correctly tracks availability state and handles null values for degraded services', () => {
  const store = createAdminStore();
  const state = store.getState();

  assert.deepEqual(state.availability, {
    projects: 'available',
    settings: 'available',
    enquiries: 'available',
    activity: 'available'
  });

  store.setAvailability({
    projects: 'available',
    settings: 'available',
    enquiries: 'unavailable',
    activity: 'unavailable'
  });

  assert.equal(store.getState().availability.enquiries, 'unavailable');
  assert.equal(store.getState().availability.activity, 'unavailable');

  // Setting null enquiries when unavailable should preserve null rather than coerce to []
  store.setEnquiries(null);
  assert.equal(store.getState().enquiries, null);

  // Setting null activity when unavailable should preserve null rather than coerce to {}
  store.setActivity(null);
  assert.equal(store.getState().activity, null);
});

// =============================================================================
// 5. DASHBOARD METRICS & NAVIGATION DEGRADED RENDERING
// =============================================================================

test('Dashboard Shell: renders "Unavailable" for new enquiries and suppresses lime dot when enquiries are unavailable', () => {
  const state = {
    tab: 'Projects',
    projects: defaultProjects,
    settings: defaultSettings,
    enquiries: null,
    activity: { project_open: 12, enquiry_submitted: 3 },
    availability: {
      projects: 'available',
      settings: 'available',
      enquiries: 'unavailable',
      activity: 'available'
    },
    user: { username: 'admin' }
  };

  const html = generateDashboardShellHtml(state);

  // Must NOT show 00 or 0
  assert.ok(html.includes('<span>New enquiries</span>\n            <strong>Unavailable</strong>'));
  // Must NOT render the lime dot in sidebar navigation
  assert.ok(!html.includes('class="lime-dot"'));
  // Available metrics must still render normally
  assert.ok(html.includes('<span>Project opens · all time</span>\n            <strong>12</strong>'));
});

test('Dashboard Shell: renders "Unavailable" for project opens and briefs when activity is unavailable', () => {
  const state = {
    tab: 'Projects',
    projects: defaultProjects,
    settings: defaultSettings,
    enquiries: [{ id: '1', status: 'New' }],
    activity: null,
    availability: {
      projects: 'available',
      settings: 'available',
      enquiries: 'available',
      activity: 'unavailable'
    },
    user: { username: 'admin' }
  };

  const html = generateDashboardShellHtml(state);

  // Activity counts render "Unavailable"
  assert.ok(html.includes('<span>Project opens · all time</span>\n            <strong>Unavailable</strong>'));
  assert.ok(html.includes('<span>Briefs received · all time</span>\n            <strong>Unavailable</strong>'));

  // Enquiries count renders normally since available
  assert.ok(html.includes('<span>New enquiries</span>\n            <strong>01</strong>'));
  // Lime dot renders since enquiries has New lead
  assert.ok(html.includes('class="lime-dot"'));
});

// =============================================================================
// 6. INBOX TAB WORKSPACE DEGRADED STATE & RETRY
// =============================================================================

test('Inbox Tab: generateInboxTabHtml renders disabled toolbar and degraded notice with #retry-inbox-btn', () => {
  const state = {
    enquiries: null,
    availability: { enquiries: 'unavailable' }
  };

  const html = generateInboxTabHtml(state);

  // Search input and status select must be disabled
  assert.ok(html.includes('id="lead-search" value="" placeholder="Search names, email, or briefs" aria-label="Search enquiries" disabled'));
  assert.ok(html.includes('id="lead-status-filter" aria-label="Filter enquiry status" disabled'));

  // Must display explicit warning
  assert.ok(html.includes('Inbox temporarily unavailable.'));
  assert.ok(html.includes('We couldn’t load client briefs from the database.'));

  // Must NOT display deceptive "Room for your next big project" or "No matching enquiries"
  assert.ok(!html.includes('Room for your next big project.'));
  assert.ok(!html.includes('No matching enquiries.'));

  // Must provide #retry-inbox-btn
  assert.ok(html.includes('id="retry-inbox-btn"'));
});

test('Inbox Tab: renderInboxTab binds #retry-inbox-btn to refreshSession', async () => {
  const store = createAdminStore({
    enquiries: null,
    availability: { enquiries: 'unavailable' }
  });

  const mockContainer = createMockElement('div');
  let refreshCalled = false;

  renderInboxTab(mockContainer, store, {
    refreshSession: async () => {
      refreshCalled = true;
    }
  });

  const retryBtn = mockContainer.querySelector('#retry-inbox-btn');
  assert.ok(retryBtn, 'retry button should be present in container');

  await retryBtn.click();
  assert.equal(refreshCalled, true, 'clicking retry inbox button should trigger refreshSession');
});

// =============================================================================
// 7. UNAFFECTED TABS REMAIN FULLY FUNCTIONAL
// =============================================================================

test('Projects Tab: remains fully functional when enquiries and activity are unavailable', () => {
  const state = {
    projects: defaultProjects,
    settings: defaultSettings,
    enquiries: null,
    activity: null,
    availability: {
      projects: 'available',
      settings: 'available',
      enquiries: 'unavailable',
      activity: 'unavailable'
    },
    editor: null
  };

  const html = generateProjectsTabHtml(state);

  // Projects list is rendered
  assert.ok(html.includes('Portfolio projects'));
  assert.ok(html.includes('id="add-project-btn"'));
  assert.ok(html.includes('admin-project-list'));
  assert.ok(html.includes(defaultProjects[0].title));
});

// =============================================================================
// 8. EDITOR STATE & DIRTY FORM PRESERVATION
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
      enquiries: null,
      activity: null,
      availability: {
        projects: 'available',
        settings: 'available',
        enquiries: 'unavailable',
        activity: 'unavailable'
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
  assert.equal(store.getState().availability.enquiries, 'unavailable');
});

test('Admin App: partial availability renders authenticated dashboard and does not trigger server error screen', async () => {
  const store = createAdminStore();
  const mockRoot = createMockElement('div');

  const mockApiClient = {
    checkSession: async () => ({
      authenticated: true,
      user: { username: 'admin', role: 'admin' },
      projects: defaultProjects,
      settings: defaultSettings,
      enquiries: null,
      activity: null,
      availability: {
        projects: 'available',
        settings: 'available',
        enquiries: 'unavailable',
        activity: 'unavailable'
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
  assert.equal(store.getState().user.username, 'admin');
  assert.equal(store.getState().availability.enquiries, 'unavailable');
});

