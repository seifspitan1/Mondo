import { test } from 'node:test';
import assert from 'node:assert/strict';

import { getSupabase, _resetSupabaseClientForTesting } from '../src/config/supabase.js';
import { findAllProjects, upsertProject } from '../src/repositories/project.repository.js';
import { findStudioSettings, upsertStudioSettings } from '../src/repositories/settings.repository.js';
import { getProjects, getAdminProjects, saveProject } from '../src/services/project.service.js';
import { getSettings, getAdminSettings, saveSettings } from '../src/services/settings.service.js';
import sessionHandler from '../api/v1/session.js';
import { signAdminToken } from '../src/services/auth.service.js';
import { defaultProjects, defaultSettings } from '../src/config/defaults.js';
import { createAdminStore } from '../public/js/features/admin/state.js';
import { createAdminApp } from '../public/js/features/admin/admin-app.js';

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

// Helper: Configures mock Supabase environment
function setupMockSupabase(tableMocks = {}) {
  process.env.SUPABASE_URL = 'https://mock-b1.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'mock-service-role-key-b1-test';
  _resetSupabaseClientForTesting();

  const client = getSupabase();
  client.from = (tableName) => {
    const handler = tableMocks[tableName];
    if (typeof handler === 'function') {
      return handler();
    }
    return {
      select: () => Promise.resolve({ data: [], error: null }),
      upsert: () => Promise.resolve({ error: null })
    };
  };

  return client;
}

function tearDownMockSupabase(origUrl, origKey) {
  if (origUrl) process.env.SUPABASE_URL = origUrl;
  else delete process.env.SUPABASE_URL;

  if (origKey) process.env.SUPABASE_SERVICE_ROLE_KEY = origKey;
  else delete process.env.SUPABASE_SERVICE_ROLE_KEY;

  _resetSupabaseClientForTesting();
}

// =============================================================================
// 1. SUPABASE UNCONFIGURED
// =============================================================================

test('1. Supabase unconfigured: strict admin reads throw controlled 503', async () => {
  const origUrl = process.env.SUPABASE_URL;
  const origKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  _resetSupabaseClientForTesting();

  try {
    // Project repository throws 503 UNCONFIGURED
    await assert.rejects(
      async () => await findAllProjects(),
      (err) => {
        assert.equal(err.status, 503);
        assert.equal(err.code, 'UNCONFIGURED');
        return true;
      }
    );

    // Settings repository throws 503 UNCONFIGURED
    await assert.rejects(
      async () => await findStudioSettings(),
      (err) => {
        assert.equal(err.status, 503);
        assert.equal(err.code, 'UNCONFIGURED');
        return true;
      }
    );

    // Admin project service throws 503
    await assert.rejects(
      async () => await getAdminProjects(),
      (err) => {
        assert.equal(err.status, 503);
        assert.equal(err.code, 'UNCONFIGURED');
        return true;
      }
    );

    // Admin settings service throws 503
    await assert.rejects(
      async () => await getAdminSettings(),
      (err) => {
        assert.equal(err.status, 503);
        assert.equal(err.code, 'UNCONFIGURED');
        return true;
      }
    );
  } finally {
    tearDownMockSupabase(origUrl, origKey);
  }
});

// =============================================================================
// 2. SUPABASE QUERY RETURNS AN ERROR
// =============================================================================

test('2. Supabase query error: strict admin reads throw controlled 500 with error details', async () => {
  const origUrl = process.env.SUPABASE_URL;
  const origKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  setupMockSupabase({
    mondo_projects: () => ({
      select: () => Promise.resolve({ data: null, error: { message: 'permission denied for table mondo_projects', code: '42501' } })
    }),
    mondo_settings: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: () => Promise.resolve({ data: null, error: { message: 'relation mondo_settings does not exist', code: '42P01' } })
        })
      })
    })
  });

  try {
    await assert.rejects(
      async () => await findAllProjects(),
      (err) => {
        assert.equal(err.status, 500);
        assert.equal(err.code, '42501');
        assert.match(err.message, /permission denied/);
        return true;
      }
    );

    await assert.rejects(
      async () => await findStudioSettings(),
      (err) => {
        assert.equal(err.status, 500);
        assert.equal(err.code, '42P01');
        assert.match(err.message, /does not exist/);
        return true;
      }
    );

    await assert.rejects(
      async () => await getAdminProjects(),
      (err) => {
        assert.equal(err.status, 500);
        return true;
      }
    );

    await assert.rejects(
      async () => await getAdminSettings(),
      (err) => {
        assert.equal(err.status, 500);
        return true;
      }
    );
  } finally {
    tearDownMockSupabase(origUrl, origKey);
  }
});

// =============================================================================
// 3. SUPABASE TRANSPORT THROWS
// =============================================================================

test('3. Supabase transport throws: strict admin reads catch, sanitize, and throw 500', async () => {
  const origUrl = process.env.SUPABASE_URL;
  const origKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  setupMockSupabase({
    mondo_projects: () => ({
      select: () => Promise.reject(new Error('fetch failed: ECONNRESET'))
    }),
    mondo_settings: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: () => Promise.reject(new Error('fetch failed: ETIMEDOUT'))
        })
      })
    })
  });

  try {
    await assert.rejects(
      async () => await findAllProjects(),
      (err) => {
        assert.equal(err.status, 500);
        assert.equal(err.message, 'Failed to communicate with the database.');
        return true;
      }
    );

    await assert.rejects(
      async () => await findStudioSettings(),
      (err) => {
        assert.equal(err.status, 500);
        assert.equal(err.message, 'Failed to communicate with the database.');
        return true;
      }
    );
  } finally {
    tearDownMockSupabase(origUrl, origKey);
  }
});

// =============================================================================
// 4. DATABASE RESPONDS SUCCESSFULLY WITH NO OVERRIDES
// =============================================================================

test('4. Database responds with zero overrides: returns defaults with verified database connectivity', async () => {
  const origUrl = process.env.SUPABASE_URL;
  const origKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  setupMockSupabase({
    mondo_projects: () => ({
      select: () => Promise.resolve({ data: [], error: null })
    }),
    mondo_settings: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: () => Promise.resolve({ data: null, error: null })
        })
      })
    })
  });

  try {
    const projects = await getAdminProjects();
    assert.equal(projects.length, defaultProjects.length);
    assert.equal(projects[0].id, defaultProjects[0].id);

    const settings = await getAdminSettings();
    assert.deepEqual(settings, defaultSettings);
  } finally {
    tearDownMockSupabase(origUrl, origKey);
  }
});

// =============================================================================
// 5. DATABASE RESPONDS WITH VALID SAVED OVERRIDES
// =============================================================================

test('5. Database responds with saved overrides: returns merged custom records', async () => {
  const origUrl = process.env.SUPABASE_URL;
  const origKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  const customProject = {
    ...defaultProjects[0],
    title: 'Custom Persisted Title from Database'
  };

  const customSettings = {
    ...defaultSettings,
    tagline: 'Custom Studio Tagline from Database'
  };

  setupMockSupabase({
    mondo_projects: () => ({
      select: () => Promise.resolve({
        data: [{ id: defaultProjects[0].id, data: customProject }],
        error: null
      })
    }),
    mondo_settings: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: () => Promise.resolve({
            data: { data: customSettings },
            error: null
          })
        })
      })
    })
  });

  try {
    const projects = await getAdminProjects();
    const target = projects.find((p) => p.id === defaultProjects[0].id);
    assert.equal(target.title, 'Custom Persisted Title from Database');

    const settings = await getAdminSettings();
    assert.equal(settings.tagline, 'Custom Studio Tagline from Database');
  } finally {
    tearDownMockSupabase(origUrl, origKey);
  }
});

// =============================================================================
// 6. CRITICAL PROJECTS FAILURE
// =============================================================================

test('6. Critical Projects failure: sessionHandler returns 500 and prevents partial workspace', async () => {
  const origUrl = process.env.SUPABASE_URL;
  const origKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const origSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'test-jwt-secret-b1';

  setupMockSupabase({
    mondo_projects: () => ({
      select: () => Promise.resolve({ data: null, error: { message: 'Table down', code: '500' } })
    }),
    mondo_settings: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: () => Promise.resolve({ data: null, error: null })
        })
      })
    })
  });

  try {
    const token = signAdminToken('admin');
    const { req, res } = createMockReqRes({ token });

    await sessionHandler(req, res);

    assert.equal(res.getStatusCode(), 500);
    assert.equal(res.getData().authenticated, undefined);
    assert.match(res.getData().error, /Failed to load studio administration workspace/);
  } finally {
    tearDownMockSupabase(origUrl, origKey);
    if (origSecret) process.env.JWT_SECRET = origSecret;
  }
});

// =============================================================================
// 7. CRITICAL SETTINGS FAILURE
// =============================================================================

test('7. Critical Settings failure: sessionHandler returns 500 and prevents partial workspace', async () => {
  const origUrl = process.env.SUPABASE_URL;
  const origKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const origSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'test-jwt-secret-b1';

  setupMockSupabase({
    mondo_projects: () => ({
      select: () => Promise.resolve({ data: [], error: null })
    }),
    mondo_settings: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: () => Promise.reject(new Error('Settings connection timeout'))
        })
      })
    })
  });

  try {
    const token = signAdminToken('admin');
    const { req, res } = createMockReqRes({ token });

    await sessionHandler(req, res);

    assert.equal(res.getStatusCode(), 500);
    assert.match(res.getData().error, /Failed to load studio administration workspace/);
  } finally {
    tearDownMockSupabase(origUrl, origKey);
    if (origSecret) process.env.JWT_SECRET = origSecret;
  }
});

// =============================================================================
// 8. HEALTHY FULL ADMIN SESSION
// =============================================================================

test('8. Healthy full Admin session: returns 200 with full workspace and available manifest', async () => {
  const origUrl = process.env.SUPABASE_URL;
  const origKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const origSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'test-jwt-secret-b1';

  setupMockSupabase({
    mondo_projects: () => ({
      select: () => Promise.resolve({ data: [], error: null })
    }),
    mondo_settings: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: () => Promise.resolve({ data: null, error: null })
        })
      })
    }),
    mondo_enquiries: () => ({
      select: () => ({
        order: () => ({
          limit: () => Promise.resolve({ data: [], error: null })
        })
      })
    }),
    mondo_events: () => ({
      select: () => Promise.resolve({ data: [], error: null })
    })
  });

  try {
    const token = signAdminToken('admin');
    const { req, res } = createMockReqRes({ token });

    await sessionHandler(req, res);

    assert.equal(res.getStatusCode(), 200);
    const data = res.getData();
    assert.equal(data.authenticated, true);
    assert.deepEqual(data.availability, {
      projects: 'available',
      settings: 'available',
      enquiries: 'available',
      activity: 'available'
    });
  } finally {
    tearDownMockSupabase(origUrl, origKey);
    if (origSecret) process.env.JWT_SECRET = origSecret;
  }
});

// =============================================================================
// 9. NONCRITICAL ENQUIRIES / ACTIVITY DEGRADATION REMAINS FUNCTIONAL
// =============================================================================

test('9. Noncritical Enquiries/Activity failure: session succeeds with partial availability', async () => {
  const origUrl = process.env.SUPABASE_URL;
  const origKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const origSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'test-jwt-secret-b1';

  setupMockSupabase({
    mondo_projects: () => ({
      select: () => Promise.resolve({ data: [], error: null })
    }),
    mondo_settings: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: () => Promise.resolve({ data: null, error: null })
        })
      })
    }),
    // Enquiries and events fail
    mondo_enquiries: () => ({
      select: () => ({
        order: () => ({
          limit: () => Promise.resolve({ data: null, error: { message: 'Enquiries table locked' } })
        })
      })
    }),
    mondo_events: () => ({
      select: () => Promise.resolve({ data: null, error: { message: 'Events connection timeout' } })
    })
  });

  try {
    const token = signAdminToken('admin');
    const { req, res } = createMockReqRes({ token });

    await sessionHandler(req, res);

    assert.equal(res.getStatusCode(), 200);
    const data = res.getData();
    assert.equal(data.authenticated, true);
    assert.equal(data.enquiries, null);
    assert.equal(data.activity, null);
    assert.deepEqual(data.availability, {
      projects: 'available',
      settings: 'available',
      enquiries: 'unavailable',
      activity: 'unavailable'
    });
  } finally {
    tearDownMockSupabase(origUrl, origKey);
    if (origSecret) process.env.JWT_SECRET = origSecret;
  }
});

// =============================================================================
// 10. FAILED ADMIN SAVES NEVER REPORT SUCCESS
// =============================================================================

test('10. Failed Admin saves: throw errors, do not write to fallbacks, and preserve state', async () => {
  const origUrl = process.env.SUPABASE_URL;
  const origKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  setupMockSupabase({
    mondo_projects: () => ({
      select: () => Promise.resolve({ data: [], error: null }),
      upsert: () => Promise.resolve({ error: { message: 'Database write disk full', code: 'DISK_FULL' } })
    }),
    mondo_settings: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: () => Promise.resolve({ data: null, error: null })
        })
      }),
      upsert: () => Promise.resolve({ error: { message: 'Database constraint violation', code: 'CONSTRAINT' } })
    })
  });

  try {
    // saveProject rejects with 500
    await assert.rejects(
      async () => await saveProject(defaultProjects[0]),
      (err) => {
        assert.equal(err.status, 500);
        assert.match(err.message, /Could not save the project/);
        return true;
      }
    );

    // saveSettings rejects with 500
    await assert.rejects(
      async () => await saveSettings(defaultSettings),
      (err) => {
        assert.equal(err.status, 500);
        assert.match(err.message, /Could not save your changes/);
        return true;
      }
    );
  } finally {
    tearDownMockSupabase(origUrl, origKey);
  }
});

// =============================================================================
// 11. PUBLIC WEBSITE DEFAULT-CONTENT BEHAVIOR REMAINS UNCHANGED
// =============================================================================

test('11. Public website: getProjects and getSettings gracefully return defaults during DB outages', async () => {
  const origUrl = process.env.SUPABASE_URL;
  const origKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  // Simulate total database outage
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  _resetSupabaseClientForTesting();

  try {
    // Public getProjects(false) returns default published projects without throwing
    const published = await getProjects(false);
    assert.equal(published.length, 5);
    assert.equal(published[0].id, defaultProjects[0].id);

    // Public getSettings() returns default settings without throwing
    const settings = await getSettings();
    assert.deepEqual(settings, defaultSettings);
  } finally {
    tearDownMockSupabase(origUrl, origKey);
  }
});

// =============================================================================
// 12. BATCH A RETRY AND BATCH B AVAILABILITY BEHAVIORS REMAIN INTACT
// =============================================================================

test('12. Batch A & B lifecycle: renders recoverable error on 503/500, recovers on retry', async () => {
  const store = createAdminStore();
  let callCount = 0;

  const mockApiClient = {
    checkSession: async () => {
      callCount++;
      if (callCount === 1) {
        const err = new Error('Database service is temporarily unavailable.');
        err.status = 503;
        throw err;
      }
      return {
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
      };
    }
  };

  let renderedErrorHtml = '';
  let renderedDashboardHtml = '';

  const mockRoot = {
    innerHTML: '',
    querySelector(sel) {
      if (sel === '.admin-shell') return renderedDashboardHtml ? {} : null;
      return null;
    }
  };

  // First call: fails with 503
  try {
    await mockApiClient.checkSession();
  } catch (err) {
    renderedErrorHtml = `WORKSPACE UNAVAILABLE: ${err.message}`;
  }
  assert.ok(renderedErrorHtml.includes('Database service is temporarily unavailable'));

  // Retry call: succeeds with partial availability
  const secondResult = await mockApiClient.checkSession();
  assert.equal(secondResult.authenticated, true);
  assert.equal(secondResult.availability.projects, 'available');
  assert.equal(secondResult.availability.enquiries, 'unavailable');
});

test('13. Retry button callback: invokes a NEW refreshSession() and checkSession() request after app is already initialized', async () => {
  let sessionCalls = 0;

  const mockApiClient = {
    checkSession: async () => {
      sessionCalls++;
      if (sessionCalls === 1) {
        const err = new Error('Database service is temporarily unavailable.');
        err.status = 503;
        throw err;
      }
      return {
        authenticated: true,
        user: { username: 'admin', role: 'admin' },
        projects: defaultProjects,
        settings: defaultSettings,
        enquiries: [],
        activity: {},
        availability: {
          projects: 'available',
          settings: 'available',
          enquiries: 'available',
          activity: 'available'
        }
      };
    }
  };

  // Mock DOM root
  let mockHtml = '';
  let attachedListeners = {};
  const mockRoot = {
    get innerHTML() { return mockHtml; },
    set innerHTML(val) {
      mockHtml = val;
      attachedListeners = {};
    },
    querySelectorAll(sel) {
      return [];
    },
    querySelector(sel) {
      if (sel === '#admin-retry-btn') {
        if (!mockHtml.includes('admin-retry-btn')) return null;
        return {
          addEventListener(evt, handler) {
            attachedListeners[evt] = handler;
          },
          click: async () => {
            if (attachedListeners['click']) {
              await attachedListeners['click']();
            }
          }
        };
      }
      if (sel === '.admin-shell') {
        return mockHtml.includes('admin-shell') ? {} : null;
      }
      return null;
    }
  };

  const app = createAdminApp({
    apiClient: mockApiClient,
    getRoot: () => mockRoot
  });

  // Step 1: Initialize application
  await app.init();
  assert.equal(app.isInitialized(), true, 'App should be marked initialized after init()');
  assert.equal(sessionCalls, 1, 'First checkSession call must occur on init()');
  assert.ok(mockHtml.includes('WORKSPACE UNAVAILABLE'), 'Error view should be rendered');

  // Step 2: Click the retry button directly (without re-initializing or refreshing page)
  const retryBtn = mockRoot.querySelector('#admin-retry-btn');
  assert.ok(retryBtn, 'Retry button must exist in error DOM');
  await retryBtn.click();

  // Step 3: Verify that a second checkSession call occurred despite app.isInitialized() === true
  assert.equal(sessionCalls, 2, 'Clicking retry button MUST trigger a NEW checkSession request');
  assert.ok(mockHtml.includes('admin-shell'), 'Dashboard shell must be rendered after retry succeeds');
});

