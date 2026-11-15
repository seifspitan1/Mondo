import { test } from 'node:test';
import assert from 'node:assert/strict';

import { checkSession } from '../public/js/shared/api.js';
import { createAdminStore } from '../public/js/features/admin/state.js';
import { createAdminApp } from '../public/js/features/admin/admin-app.js';
import { generateServerErrorHtml, renderServerError, handleLogout } from '../public/js/features/admin/auth.js';
import { defaultProjects, defaultSettings } from '../lib/defaults.js';

// Helper for lightweight mock DOM element
function createMockElement(tag = 'div') {
  const listeners = new Map();
  const children = [];
  return {
    tagName: tag.toUpperCase(),
    innerHTML: '',
    disabled: false,
    _listeners: listeners,
    addEventListener(evt, fn) {
      if (!listeners.has(evt)) listeners.set(evt, []);
      listeners.get(evt).push(fn);
    },
    async click() {
      const handlers = listeners.get('click') || [];
      for (const h of handlers) await h({ preventDefault: () => {} });
    },
    querySelector(sel) {
      if (sel === '#admin-retry-btn') return this._retryBtn || (this._retryBtn = createMockElement('button'));
      if (sel === '#admin-error-signout-btn') return this._signoutBtn || (this._signoutBtn = createMockElement('button'));
      if (sel === '.admin-shell') return this._shell;
      if (sel === '#admin-notices') return this._notices || (this._notices = createMockElement('div'));
      if (sel === '#tab-content') return this._tabContent || (this._tabContent = createMockElement('div'));
      if (sel === '#add-project-btn') return createMockElement('button');
      if (sel === '#login-form') return this.innerHTML.includes('id="login-form"') ? createMockElement('form') : null;
      if (sel === '#login-btn') return createMockElement('button');
      return null;
    },
    querySelectorAll(sel) {
      return [];
    }
  };
}

// =============================================================================
// 1. API CLIENT SESSION ERROR SEMANTICS
// =============================================================================

test('checkSession returns { authenticated: false } when backend returns 200 with authenticated: false', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    assert.equal(url, '/api/v1/session');
    return {
      ok: true,
      status: 200,
      async json() {
        return { authenticated: false };
      }
    };
  };

  try {
    const result = await checkSession();
    assert.deepEqual(result, { authenticated: false });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('checkSession returns { authenticated: false } when backend returns HTTP 401', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: false,
    status: 401,
    async json() {
      return { error: 'Unauthorized' };
    }
  });

  try {
    const result = await checkSession();
    assert.deepEqual(result, { authenticated: false });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('checkSession returns authenticated payload on HTTP 200 success', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    async json() {
      return {
        authenticated: true,
        user: { username: 'studio_director', role: 'admin' },
        projects: defaultProjects,
        settings: defaultSettings,
        enquiries: [],
        activity: {}
      };
    }
  });

  try {
    const result = await checkSession();
    assert.equal(result.authenticated, true);
    assert.equal(result.user.username, 'studio_director');
    assert.equal(result.projects.length, defaultProjects.length);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('checkSession throws serverErr on HTTP 500 without converting to false', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: false,
    status: 500,
    async json() {
      return { error: 'Failed to load studio administration workspace.' };
    }
  });

  try {
    await assert.rejects(
      async () => await checkSession(),
      (err) => {
        assert.equal(err.status, 500);
        assert.equal(err.isServerError, true);
        assert.equal(err.message, 'Failed to load studio administration workspace.');
        return true;
      }
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('checkSession throws serverErr on HTTP 503 service unavailable', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: false,
    status: 503,
    async json() {
      return { error: 'Database service is temporarily unavailable.' };
    }
  });

  try {
    await assert.rejects(
      async () => await checkSession(),
      (err) => {
        assert.equal(err.status, 503);
        assert.equal(err.isServerError, true);
        return true;
      }
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('checkSession throws netErr on network transport failure', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new TypeError('Failed to fetch');
  };

  try {
    await assert.rejects(
      async () => await checkSession(),
      (err) => {
        assert.equal(err.status, 0);
        assert.equal(err.isNetworkError, true);
        assert.match(err.message, /Network error/i);
        return true;
      }
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// =============================================================================
// 2. SERVER ERROR UI AND RECOVERABILITY
// =============================================================================

test('generateServerErrorHtml renders connection issue title, retry button, and signout button', () => {
  const html = generateServerErrorHtml('Temporary upstream database timeout.');
  assert.match(html, /WORKSPACE UNAVAILABLE/);
  assert.match(html, /Connection issue/);
  assert.match(html, /Temporary upstream database timeout\./);
  assert.match(html, /id="admin-retry-btn"/);
  assert.match(html, /id="admin-error-signout-btn"/);
  assert.match(html, /Retry connection/);
  assert.match(html, /Sign out/);
});

test('renderServerError binds retry callback and triggers onRetry on click', async () => {
  let retryClicked = false;
  const mockDom = createMockElement('div');

  renderServerError(mockDom, 'Database error', {}, async () => {
    retryClicked = true;
  });

  const btn = mockDom.querySelector('#admin-retry-btn');
  assert.ok(btn, 'Retry button must exist');
  await btn.click();
  assert.equal(retryClicked, true, 'Clicking retry button must trigger onRetry callback');
});

// =============================================================================
// 3. ADMIN APP LIFECYCLE & RETRY RESTORATION
// =============================================================================

test('createAdminApp renders recoverable server error on HTTP 500 without logging out user', async () => {
  const store = createAdminStore();
  const mockRoot = createMockElement('div');

  const mockApi = {
    async checkSession() {
      const err = new Error('Database service is not configured.');
      err.status = 503;
      err.isServerError = true;
      throw err;
    }
  };

  const app = createAdminApp({
    store,
    apiClient: mockApi,
    getRoot: () => mockRoot
  });

  await app.init();

  // Root should contain the recoverable error markup, NOT the login form
  assert.match(mockRoot.innerHTML, /id="admin-retry-btn"/);
  assert.match(mockRoot.innerHTML, /WORKSPACE UNAVAILABLE/);
  assert.match(mockRoot.innerHTML, /Database service is not configured\./);
  assert.doesNotMatch(mockRoot.innerHTML, /id="login-form"/);
});

test('createAdminApp Retry restores dashboard after transient server failure', async () => {
  const store = createAdminStore();
  let attempt = 0;
  const mockRoot = createMockElement('div');

  const mockApi = {
    async checkSession() {
      attempt++;
      if (attempt === 1) {
        const err = new Error('Transient 500 server error');
        err.status = 500;
        err.isServerError = true;
        throw err;
      }
      return {
        authenticated: true,
        user: { username: 'recovered_admin' },
        projects: defaultProjects,
        settings: defaultSettings,
        enquiries: [],
        activity: {}
      };
    }
  };

  const app = createAdminApp({
    store,
    apiClient: mockApi,
    getRoot: () => mockRoot
  });

  // 1. Initial load fails with transient 500
  await app.init();
  assert.equal(attempt, 1);
  assert.match(mockRoot.innerHTML, /id="admin-retry-btn"/);
  assert.equal(store.getState().user, null);

  // 2. User clicks Retry connection
  await app.refreshSession();
  assert.equal(attempt, 2);

  // 3. Dashboard is successfully hydrated and rendered!
  assert.equal(store.getState().user.username, 'recovered_admin');
  assert.match(mockRoot.innerHTML, /admin-shell/);
  assert.match(mockRoot.innerHTML, /THE STUDIO WORKSPACE/);
});

test('createAdminApp renders login form for genuinely unauthenticated session (200 with false)', async () => {
  const store = createAdminStore();
  const mockRoot = createMockElement('div');

  const mockApi = {
    async checkSession() {
      return { authenticated: false };
    }
  };

  const app = createAdminApp({
    store,
    apiClient: mockApi,
    getRoot: () => mockRoot
  });

  await app.init();
  assert.match(mockRoot.innerHTML, /id="login-form"/);
  assert.match(mockRoot.innerHTML, /STUDIO ACCESS/);
  assert.doesNotMatch(mockRoot.innerHTML, /id="admin-retry-btn"/);
});
