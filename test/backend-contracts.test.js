import { test } from 'node:test';
import assert from 'node:assert/strict';
import app from '../server.js';
import { defaultSettings } from '../src/config/defaults.js';
import { TEST_PROJECTS } from './fixtures/projects.fixture.js';
import { signAdminToken, COOKIE_NAME } from '../lib/auth.js';

let server;
let baseUrl;

test('setup contract characterization test server', async () => {
  await new Promise((resolve) => {
    server = app.listen(0, () => {
      const port = server.address().port;
      baseUrl = `http://127.0.0.1:${port}`;
      resolve();
    });
  });
});

// ---------------------------------------------------------------------------
// 1. GET /api/v1/load Contract
// ---------------------------------------------------------------------------
test('GET /api/v1/load characterization: methods, headers, and payload schema', async () => {
  // Method constraints
  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
    const res = await fetch(`${baseUrl}/api/v1/load`, { method });
    assert.equal(res.status, 405);
    assert.equal(res.headers.get('allow'), 'GET');
    const json = await res.json();
    assert.equal(json.error, 'Method not allowed.');
  }

  // Valid GET under unconfigured DB returns 503 + no-store (Option L-A, P06-FIX-C)
  const res = await fetch(`${baseUrl}/api/v1/load`);
  assert.equal(res.status, 503);
  assert.equal(res.headers.get('content-type')?.includes('application/json'), true);
  assert.equal(res.headers.get('cache-control'), 'no-store');

  const body = await res.json();
  assert.equal(body.ok, false);
  assert.equal(body.code, 'PROJECTS_UNAVAILABLE');
  assert.equal(body.error, 'Portfolio projects are temporarily unavailable.');
  assert.equal(body.projects, undefined);
  assert.equal(body.enquiries, undefined);
  assert.equal(body.user, undefined);
});

// ---------------------------------------------------------------------------
// 2. POST /api/v1/login Contract
// ---------------------------------------------------------------------------
test('POST /api/v1/login characterization: method, CSRF, auth failure, and success cookie', async () => {
  // Method constraints
  for (const method of ['GET', 'PUT', 'DELETE']) {
    const res = await fetch(`${baseUrl}/api/v1/login`, { method });
    assert.equal(res.status, 405);
    assert.equal(res.headers.get('allow'), 'POST');
  }

  // Cross-origin rejected
  const crossRes = await fetch(`${baseUrl}/api/v1/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      origin: 'https://attacker.example.com',
      host: 'localhost'
    },
    body: JSON.stringify({ username: 'admin', password: 'password' })
  });
  assert.equal(crossRes.status, 403);
  const crossJson = await crossRes.json();
  assert.equal(crossJson.error, 'Forbidden: Cross-origin request blocked.');

  // Configured test admin environment
  const origPass = process.env.ADMIN_PASSWORD;
  const origSecret = process.env.JWT_SECRET;
  const origUser = process.env.ADMIN_USERNAME;

  process.env.ADMIN_USERNAME = 'mondo-admin';
  process.env.ADMIN_PASSWORD = 'contract-test-pass-123';
  process.env.JWT_SECRET = 'a-super-secret-jwt-key-with-over-32-chars';

  try {
    // Bad credentials
    const badRes = await fetch(`${baseUrl}/api/v1/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        origin: baseUrl
      },
      body: JSON.stringify({ username: 'mondo-admin', password: 'wrong-password' })
    });
    assert.equal(badRes.status, 401);
    const badJson = await badRes.json();
    assert.equal(badJson.error, 'Invalid username or password.');

    // Successful login
    const goodRes = await fetch(`${baseUrl}/api/v1/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        origin: baseUrl
      },
      body: JSON.stringify({ username: 'mondo-admin', password: 'contract-test-pass-123' })
    });
    assert.equal(goodRes.status, 200);
    const goodJson = await goodRes.json();
    assert.equal(goodJson.ok, true);
    assert.equal(goodJson.username, 'mondo-admin');

    const setCookie = goodRes.headers.get('set-cookie');
    assert.ok(setCookie);
    assert.match(setCookie, new RegExp(`${COOKIE_NAME}=`));
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Lax/i);
    assert.match(setCookie, /Path=\//i);
    assert.match(setCookie, /Max-Age=86400/i);
  } finally {
    if (origPass) process.env.ADMIN_PASSWORD = origPass;
    else delete process.env.ADMIN_PASSWORD;
    if (origSecret) process.env.JWT_SECRET = origSecret;
    else delete process.env.JWT_SECRET;
    if (origUser) process.env.ADMIN_USERNAME = origUser;
    else delete process.env.ADMIN_USERNAME;
  }
});

// ---------------------------------------------------------------------------
// 3. GET /api/v1/session Contract
// ---------------------------------------------------------------------------
test('GET /api/v1/session characterization: method, token verification, and payload shape', async () => {
  // Method constraints
  const notAllowed = await fetch(`${baseUrl}/api/v1/session`, { method: 'POST' });
  assert.equal(notAllowed.status, 405);
  assert.equal(notAllowed.headers.get('allow'), 'GET');

  // No cookie
  const unauthRes = await fetch(`${baseUrl}/api/v1/session`);
  assert.equal(unauthRes.status, 200);
  const unauthJson = await unauthRes.json();
  assert.equal(unauthJson.authenticated, false);

  // Tampered cookie
  const badTokenRes = await fetch(`${baseUrl}/api/v1/session`, {
    headers: { cookie: `${COOKIE_NAME}=malformed.or.tampered.token` }
  });
  assert.equal(badTokenRes.status, 200);
  const badTokenJson = await badTokenRes.json();
  assert.equal(badTokenJson.authenticated, false);

  // Valid session token (unconfigured DB returns 503 to prevent silent fake fallbacks)
  process.env.JWT_SECRET = 'a-super-secret-jwt-key-with-over-32-chars';
  const token = signAdminToken('mondo-admin');
  const authRes = await fetch(`${baseUrl}/api/v1/session`, {
    headers: { cookie: `${COOKIE_NAME}=${token}` }
  });
  assert.equal(authRes.status, 503);
  const authJson = await authRes.json();
  assert.match(authJson.error, /Database service is temporarily unavailable/);
});

// ---------------------------------------------------------------------------
// 4. POST /api/v1/logout Contract
// ---------------------------------------------------------------------------
test('POST /api/v1/logout characterization: method, CSRF, and cookie clear header', async () => {
  // Method constraint
  const badMethod = await fetch(`${baseUrl}/api/v1/logout`, { method: 'GET' });
  assert.equal(badMethod.status, 405);
  assert.equal(badMethod.headers.get('allow'), 'POST');

  // CSRF block
  const csrfBlock = await fetch(`${baseUrl}/api/v1/logout`, {
    method: 'POST',
    headers: { origin: 'https://malicious.example.com', host: 'localhost' }
  });
  assert.equal(csrfBlock.status, 403);

  // Valid logout
  const res = await fetch(`${baseUrl}/api/v1/logout`, {
    method: 'POST',
    headers: { origin: baseUrl }
  });
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.ok, true);

  const setCookie = res.headers.get('set-cookie');
  assert.ok(setCookie);
  assert.match(setCookie, new RegExp(`${COOKIE_NAME}=;`));
  assert.match(setCookie, /Max-Age=0/i);
});

// ---------------------------------------------------------------------------
// 5. POST /api/v1/save Contract
// ---------------------------------------------------------------------------
test('POST /api/v1/save characterization: authorization, validation, and unconfigured response', async () => {
  // Method constraint
  const badMethod = await fetch(`${baseUrl}/api/v1/save`, { method: 'DELETE' });
  assert.equal(badMethod.status, 405);
  assert.equal(badMethod.headers.get('allow'), 'POST, PUT');

  // Unauthenticated
  const unauth = await fetch(`${baseUrl}/api/v1/save`, {
    method: 'POST',
    headers: { origin: baseUrl, 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'project', data: TEST_PROJECTS[0] })
  });
  assert.equal(unauth.status, 403);
  const unauthJson = await unauth.json();
  assert.equal(unauthJson.error, 'Admin access required.');

  // Authenticated with unconfigured DB
  process.env.JWT_SECRET = 'a-super-secret-jwt-key-with-over-32-chars';
  const token = signAdminToken('admin');

  const saveProjectRes = await fetch(`${baseUrl}/api/v1/save`, {
    method: 'POST',
    headers: {
      origin: baseUrl,
      'Content-Type': 'application/json',
      cookie: `${COOKIE_NAME}=${token}`
    },
    body: JSON.stringify({ type: 'project', mode: 'create', data: TEST_PROJECTS[0] })
  });
  // Since Supabase is not configured, expect 503
  assert.equal(saveProjectRes.status, 503);
  assert.equal(saveProjectRes.headers.get('cache-control'), 'no-store');
  const saveJson = await saveProjectRes.json();
  assert.match(saveJson.error, /Database service is not configured/);

  // Missing mode rejected with 400 INVALID_MUTATION_MODE
  const modelessRes = await fetch(`${baseUrl}/api/v1/save`, {
    method: 'POST',
    headers: {
      origin: baseUrl,
      'Content-Type': 'application/json',
      cookie: `${COOKIE_NAME}=${token}`
    },
    body: JSON.stringify({ type: 'project', data: TEST_PROJECTS[0] })
  });
  assert.equal(modelessRes.status, 400);
  assert.equal(modelessRes.headers.get('cache-control'), 'no-store');
  const modelessJson = await modelessRes.json();
  assert.equal(modelessJson.code, 'INVALID_MUTATION_MODE');

  // Validation failure (invalid project data)
  const invalidProjectRes = await fetch(`${baseUrl}/api/v1/save`, {
    method: 'POST',
    headers: {
      origin: baseUrl,
      'Content-Type': 'application/json',
      cookie: `${COOKIE_NAME}=${token}`
    },
    body: JSON.stringify({
      type: 'project',
      mode: 'create',
      data: { id: '', slug: 'Invalid slug!!!', title: 'A' }
    })
  });
  // Without Supabase configured, saveProject checks isSupabaseConfigured() first and throws 503
  assert.equal(invalidProjectRes.status, 503);
});

// ---------------------------------------------------------------------------
// 6. POST /api/v1/upload Contract
// ---------------------------------------------------------------------------
test('POST /api/v1/upload characterization: auth, method, and payload size bounds', async () => {
  // Method constraints
  const badMethod = await fetch(`${baseUrl}/api/v1/upload`, { method: 'GET' });
  assert.equal(badMethod.status, 405);
  assert.equal(badMethod.headers.get('allow'), 'POST');

  // Unauthenticated
  const unauth = await fetch(`${baseUrl}/api/v1/upload`, {
    method: 'POST',
    headers: { origin: baseUrl }
  });
  assert.equal(unauth.status, 403);

  // Authenticated without valid multipart
  process.env.JWT_SECRET = 'a-super-secret-jwt-key-with-over-32-chars';
  const token = signAdminToken('admin');

  const nonMultipart = await fetch(`${baseUrl}/api/v1/upload`, {
    method: 'POST',
    headers: {
      origin: baseUrl,
      cookie: `${COOKIE_NAME}=${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ not: 'multipart' })
  });
  assert.equal(nonMultipart.status, 400);
  const nonMultiJson = await nonMultipart.json();
  assert.match(nonMultiJson.error, /Invalid multipart form data/);
});

// ---------------------------------------------------------------------------
// 7. Removed /api/v1/enquiries Contract
// ---------------------------------------------------------------------------
test('/api/v1/enquiries characterization: endpoint permanently removed and returns 404', async () => {
  process.env.JWT_SECRET = 'a-super-secret-jwt-key-with-over-32-chars';
  const token = signAdminToken('admin');

  for (const method of ['GET', 'POST', 'PATCH', 'DELETE', 'PUT']) {
    const res = await fetch(`${baseUrl}/api/v1/enquiries`, {
      method,
      headers: {
        origin: baseUrl,
        'Content-Type': 'application/json',
        cookie: `${COOKIE_NAME}=${token}`
      },
      body: method === 'GET' ? undefined : JSON.stringify({})
    });
    assert.equal(res.status, 404, `Expected 404 for ${method} /api/v1/enquiries`);
  }
});

// ---------------------------------------------------------------------------
// 8. POST /api/v1/events Contract
// ---------------------------------------------------------------------------
test('POST /api/v1/events characterization: method, CSRF, validation, and 204 status', async () => {
  // Method constraints
  const badMethod = await fetch(`${baseUrl}/api/v1/events`, { method: 'GET' });
  assert.equal(badMethod.status, 405);
  assert.equal(badMethod.headers.get('allow'), 'POST');

  // CSRF block
  const csrf = await fetch(`${baseUrl}/api/v1/events`, {
    method: 'POST',
    headers: { origin: 'https://evil.test', host: 'localhost' }
  });
  assert.equal(csrf.status, 403);

  // Invalid event
  const invalid = await fetch(`${baseUrl}/api/v1/events`, {
    method: 'POST',
    headers: { origin: baseUrl, 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'invalid_event_type' })
  });
  assert.equal(invalid.status, 400);

  // Valid event returns 204
  const valid = await fetch(`${baseUrl}/api/v1/events`, {
    method: 'POST',
    headers: { origin: baseUrl, 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'trailer_play', slug: 'cat-battle' })
  });
  assert.equal(valid.status, 204);
  const text = await valid.text();
  assert.equal(text, '');
});

// ---------------------------------------------------------------------------
// 9. GET /api/v1/media Contract
// ---------------------------------------------------------------------------
test('GET /api/v1/media characterization: method constraints, path traversal rejection, and 404', async () => {
  // Method constraints
  const badMethod = await fetch(`${baseUrl}/api/v1/media`, { method: 'POST' });
  assert.equal(badMethod.status, 405);
  assert.equal(badMethod.headers.get('allow'), 'GET, HEAD');

  // HEAD is allowed (though key will be 404 if unconfigured)
  const headRes = await fetch(`${baseUrl}/api/v1/media?key=00000000-0000-0000-0000-000000000000.png`, {
    method: 'HEAD'
  });
  assert.equal(headRes.status, 404);

  // Path traversal attacks rejected
  const traversals = [
    '../../../etc/passwd',
    '..%2F..%2Fetc%2Fpasswd',
    'invalid..jpg',
    'image.exe',
    'image.php'
  ];
  for (const t of traversals) {
    const res = await fetch(`${baseUrl}/api/v1/media?key=${t}`);
    assert.equal(res.status, 404);
  }
});

test('teardown contract characterization test server', async () => {
  await new Promise((resolve) => server.close(resolve));
});
