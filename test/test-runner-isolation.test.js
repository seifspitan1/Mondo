import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  MANIFEST_GROUPS,
  buildSanitizedEnv,
  loadAndValidateManifest,
  normalizeTestRelativePath,
  resolveCliInvocation,
  validateManifest
} from '../scripts/run-isolated-tests.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const RUNNER_PATH = path.join(ROOT_DIR, 'scripts', 'run-isolated-tests.mjs');
const PRELOAD_PATH = path.join(ROOT_DIR, 'scripts', 'test-isolation-preload.mjs');
const PRELOAD_URL = pathToFileURL(PRELOAD_PATH).href;

function makeEmptyGroups() {
  return Object.fromEntries(MANIFEST_GROUPS.map((g) => [g, []]));
}

function withTempWorkspace(setupFn) {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mondo-runner-test-'));
  const tmpTest = path.join(tmpRoot, 'test');
  fs.mkdirSync(tmpTest, { recursive: true });
  try {
    return setupFn({ tmpRoot, tmpTest });
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

describe('P08-FIX-A — Test Runner, Manifest Validation & Command-Scoped Isolation', () => {
  it('1. accepts the real repository test/test-manifest.json and validates all groups', () => {
    const validated = loadAndValidateManifest();
      assert.ok(validated.discoveredCount >= 86, `Expected >=86 discovered executable files, got ${validated.discoveredCount}`);
      assert.equal(
        validated.pathToGroup.size,
        validated.discoveredCount + validated.groups.retired.length
      );
    assert.ok(validated.groups.canonical.length >= 43);
    assert.equal(validated.groups.dormantPilot.length, 6);
    assert.equal(validated.groups.liveOnly.length, 1);
    assert.equal(validated.groups.manualBenchmark.length, 1);
    assert.equal(validated.groups.quarantined.length, 0);
    assert.equal(validated.groups.retired.length, 9);
    assert.equal(validated.groups.pendingOwnerReview.length, 0);
    assert.equal(validated.discoveredCount, validated.groups.canonical.length + validated.groups.dormantPilot.length + validated.groups.liveOnly.length + validated.groups.manualBenchmark.length + validated.groups.pendingOwnerReview.length + validated.groups.quarantined.length);
  });

  it('1b. validates retired archive records fail-closed (missing, executable path, tampered hash, restored executable)', () => {
    withTempWorkspace(({ tmpRoot, tmpTest }) => {
      const archDir = path.join(tmpRoot, 'reports', 'retired');
      fs.mkdirSync(archDir, { recursive: true });
      const archBody = Buffer.from('// archived legacy test\n');
      const archFile = path.join(archDir, 'old.test.js.txt');
      fs.writeFileSync(archFile, archBody);
      const archHash = crypto.createHash('sha256').update(archBody).digest('hex').toUpperCase();

      const base = {
        schemaVersion: '1.0.0',
        groups: {
          ...makeEmptyGroups(),
          retired: [
            {
              path: 'test/old.test.js',
              purpose: 'retired contract',
              disposition: 'RETIRED_ARCHIVED',
              justification: 'approved retirement',
              archivePath: 'reports/retired/old.test.js.txt',
              archiveBytes: archBody.length,
              archiveSha256: archHash
            }
          ]
        }
      };
      assert.equal(validateManifest(base, { rootDir: tmpRoot, testDir: tmpTest }).groups.retired.length, 1);

      // Tampered hash fails closed
      const badHash = structuredClone(base);
      badHash.groups.retired[0].archiveSha256 = '0'.repeat(64);
      assert.throws(() => validateManifest(badHash, { rootDir: tmpRoot, testDir: tmpTest }), /SHA-256 mismatch/);

      // Executable archive extension fails closed
      const execArch = structuredClone(base);
      execArch.groups.retired[0].archivePath = 'reports/retired/old.test.js';
      assert.throws(() => validateManifest(execArch, { rootDir: tmpRoot, testDir: tmpTest }), /invalid or executable archivePath/);

      // Restored executable file inside test/ fails closed
      fs.writeFileSync(path.join(tmpTest, 'old.test.js'), '// restored!\n');
      assert.throws(() => validateManifest(base, { rootDir: tmpRoot, testDir: tmpTest }), /must not exist as an executable file/);
    });
  });

  it('2–7. validates manifest fail-closed: valid, missing entry, duplicate, missing active file, unknown group, invalid path, traversal', () => {
    withTempWorkspace(({ tmpRoot, tmpTest }) => {
      fs.writeFileSync(path.join(tmpTest, 'alpha.test.js'), '// ok\n');
      fs.writeFileSync(path.join(tmpTest, 'beta.test.js'), '// ok\n');
      fs.writeFileSync(path.join(tmpTest, 'perf.bench.js'), '// ok\n');

      // Valid manifest passes
      const valid = {
        schemaVersion: '1.0.0',
        groups: {
          ...makeEmptyGroups(),
          canonical: [
            { path: 'test/alpha.test.js', purpose: 'alpha unit' },
            { path: 'test/beta.test.js', purpose: 'beta unit' }
          ],
          manualBenchmark: [
            {
              path: 'test/perf.bench.js',
              purpose: 'manual bench',
              disposition: 'MANUAL',
              justification: 'Manual only'
            }
          ]
        }
      };
      const res = validateManifest(valid, { rootDir: tmpRoot, testDir: tmpTest });
      assert.equal(res.discoveredCount, 3);

      // Missing / unclassified file detected
      fs.writeFileSync(path.join(tmpTest, 'unclassified.test.js'), '// stray\n');
      assert.throws(
        () => validateManifest(valid, { rootDir: tmpRoot, testDir: tmpTest }),
        /Unclassified executable test file/
      );
      fs.unlinkSync(path.join(tmpTest, 'unclassified.test.js'));

      // Duplicate entry rejected
      const dup = structuredClone(valid);
      dup.groups.dormantPilot.push({
        path: 'test/alpha.test.js',
        purpose: 'dup',
        disposition: 'DORMANT',
        justification: 'dup check'
      });
      assert.throws(
        () => validateManifest(dup, { rootDir: tmpRoot, testDir: tmpTest }),
        /Duplicate test path/
      );

      // Missing active file detected
      const missingFile = structuredClone(valid);
      missingFile.groups.canonical.push({ path: 'test/does-not-exist.test.js', purpose: 'missing' });
      assert.throws(
        () => validateManifest(missingFile, { rootDir: tmpRoot, testDir: tmpTest }),
        /does not exist/
      );

      // Unknown group rejected
      const unknownGroup = structuredClone(valid);
      unknownGroup.groups.sneakyHidden = [];
      assert.throws(
        () => validateManifest(unknownGroup, { rootDir: tmpRoot, testDir: tmpTest }),
        /Unknown manifest group/
      );

      // Invalid paths rejected (backslash, outside test/, non-test extension, NUL, drive-relative)
      for (const badPath of [
        'test\\alpha.test.js',
        'src/foo.test.js',
        'test/notes.txt',
        'test/alpha.test.js\0',
        'C:test/alpha.test.js'
      ]) {
        const bad = structuredClone(valid);
        bad.groups.canonical[0].path = badPath;
        assert.throws(
          () => validateManifest(bad, { rootDir: tmpRoot, testDir: tmpTest }),
          /(Invalid|Unsafe|Traversal)/
        );
      }

      // Directory traversal rejected in manifest and CLI normalizer
      const trav = structuredClone(valid);
      trav.groups.canonical[0].path = 'test/../package.json';
      assert.throws(
        () => validateManifest(trav, { rootDir: tmpRoot, testDir: tmpTest }),
        /(Invalid|Unsafe|Traversal)/
      );
      assert.throws(() => normalizeTestRelativePath('test/../test/alpha.test.js', tmpRoot), /traversal|Unsafe/i);
      assert.throws(() => normalizeTestRelativePath('../outside.test.js', tmpRoot), /traversal|Unsafe|outside/i);
      assert.throws(() => normalizeTestRelativePath('src/config/defaults.js', tmpRoot), /inside test\//);
    });
  });

  it('8–9. refuses liveOnly and manualBenchmark explicit targets via real runner CLI (exit 2)', () => {
    const liveRes = spawnSync(
      process.execPath,
      [RUNNER_PATH, 'test/faq-live-integration.test.js'],
      { cwd: ROOT_DIR, encoding: 'utf8', shell: false }
    );
    assert.equal(liveRes.status, 2);
    assert.match(liveRes.stderr, /Refusing to execute.*liveOnly/);

    const benchRes = spawnSync(
      process.execPath,
      [RUNNER_PATH, 'test/backend-performance.bench.js'],
      { cwd: ROOT_DIR, encoding: 'utf8', shell: false }
    );
    assert.equal(benchRes.status, 2);
    assert.match(benchRes.stderr, /Refusing to execute.*manualBenchmark/);

    const travRes = spawnSync(
      process.execPath,
      [RUNNER_PATH, 'test/../package.json'],
      { cwd: ROOT_DIR, encoding: 'utf8', shell: false }
    );
    assert.equal(travRes.status, 2);
    assert.match(travRes.stderr, /INVALID_TARGET/);

    const retiredRes = spawnSync(
      process.execPath,
      [RUNNER_PATH, 'test/loading-shell.test.js'],
      { cwd: ROOT_DIR, encoding: 'utf8', shell: false }
    );
    assert.equal(retiredRes.status, 2);
    assert.match(retiredRes.stderr, /Refusing to execute.*retired/);
  });

  it('10–11. resolves canonical, dormant, all-offline, and exposes pendingOwnerReview honestly', () => {
    const validated = loadAndValidateManifest();

    const canonInv = resolveCliInvocation([], validated);
    assert.equal(canonInv.group, 'canonical');
    assert.equal(canonInv.targets.length, validated.groups.canonical.length);
    assert.equal(canonInv.pendingCount, validated.groups.pendingOwnerReview.length);

    const dormantInv = resolveCliInvocation(['--group=dormant'], validated);
    assert.equal(dormantInv.group, 'dormantPilot');
    assert.equal(dormantInv.targets.length, 6);

    const allOffInv = resolveCliInvocation(['--group=all-offline'], validated);
    assert.equal(allOffInv.group, 'all-offline');
    assert.equal(
      allOffInv.targets.length,
      validated.groups.canonical.length +
        validated.groups.dormantPilot.length +
        validated.groups.pendingOwnerReview.length
    );
    assert.equal(allOffInv.targets.includes('test/faq-live-integration.test.js'), false);
    assert.equal(allOffInv.targets.includes('test/backend-performance.bench.js'), false);

    assert.throws(() => resolveCliInvocation(['--group=bogus'], validated), /Unknown or disallowed/);
    assert.throws(() => resolveCliInvocation(['--no-isolation'], validated), /Unsupported flag/);
  });

  it('12. propagates nonzero exit code from isolated child process', () => {
    const child = spawnSync(
      process.execPath,
      [`--import=${PRELOAD_URL}`, '-e', 'process.exit(7)'],
      { cwd: ROOT_DIR, env: buildSanitizedEnv(), encoding: 'utf8', shell: false }
    );
    assert.equal(child.status, 7);
  });

  it('13. strips synthetic inherited credentials/NODE_OPTIONS and fails closed on pre-seeded canaries', () => {
    const canaryEnv = {
      ...process.env,
      SUPABASE_URL: 'https://synthetic-canary.supabase.invalid',
      SUPABASE_SERVICE_ROLE_KEY: 'synthetic-sb-canary-value',
      SUPABASE_ANON_KEY: 'synthetic-anon-canary',
      JWT_SECRET: 'synthetic-jwt-canary-value',
      ADMIN_USERNAME: 'synthetic-admin',
      ADMIN_PASSWORD: 'synthetic-password-canary',
      ADMIN_PASSWORD_HASH: 'synthetic-hash-canary',
      R2_ACCESS_KEY_ID: 'synthetic-r2-id',
      R2_SECRET_ACCESS_KEY: 'synthetic-r2-secret',
      R2_CUSTOM_EXTRA: 'synthetic-r2-extra',
      CLOUDFLARE_API_TOKEN: 'synthetic-cf-token',
      VERCEL: '1',
      VERCEL_ENV: 'production',
      VERCEL_OIDC_TOKEN: 'synthetic-oidc-canary',
      NODE_OPTIONS: '--require=/nonexistent-canary-hook.js',
      LD_PRELOAD: '/nonexistent-canary.so',
      NPM_CONFIG_TOKEN: 'synthetic-npm-canary'
    };

    const sanitized = buildSanitizedEnv(canaryEnv);
    assert.equal(sanitized.NODE_ENV, 'test');
    assert.equal(sanitized.MONDO_TEST_ISOLATION, '1');
    assert.equal(sanitized.NODE_OPTIONS, '');
    assert.equal(sanitized.LD_PRELOAD, undefined);
    assert.equal(sanitized.NPM_CONFIG_TOKEN, undefined);
    assert.equal(sanitized.R2_CUSTOM_EXTRA, undefined);
    for (const k of [
      'SUPABASE_URL',
      'SUPABASE_SERVICE_ROLE_KEY',
      'SUPABASE_ANON_KEY',
      'JWT_SECRET',
      'ADMIN_USERNAME',
      'ADMIN_PASSWORD',
      'ADMIN_PASSWORD_HASH',
      'R2_ACCESS_KEY_ID',
      'R2_SECRET_ACCESS_KEY',
      'CLOUDFLARE_API_TOKEN',
      'VERCEL',
      'VERCEL_ENV',
      'VERCEL_OIDC_TOKEN'
    ]) {
      assert.equal(sanitized[k], '', `${k} must be cleared to empty string`);
    }

    // Preload itself must fail closed without printing any canary value
    for (const key of ['SUPABASE_URL', 'JWT_SECRET', 'R2_ACCESS_KEY_ID', 'CLOUDFLARE_API_TOKEN', 'ADMIN_PASSWORD_HASH']) {
      const canaryVal = `SYNTH_CANARY_${key}_NEVER_PRINT`;
      const probe = spawnSync(
        process.execPath,
        [`--import=${PRELOAD_URL}`, '-e', 'process.exit(0)'],
        {
          cwd: ROOT_DIR,
          env: { ...buildSanitizedEnv(), [key]: canaryVal },
          encoding: 'utf8',
          shell: false
        }
      );
      assert.notEqual(probe.status, 0, `Preload must reject non-empty ${key}`);
      assert.match(probe.stderr, /ISOLATION_FAIL_CLOSED/);
      assert.equal(probe.stderr.includes(canaryVal), false, `Preload must never echo value of ${key}`);
    }
  });

  it('14–15. activates preload, neutralizes dotenv.config/configDotenv against temp .env, and allows test-local synthetic setup', () => {
    withTempWorkspace(({ tmpRoot }) => {
      const envFile = path.join(tmpRoot, '.env');
      fs.writeFileSync(envFile, 'SUPABASE_URL=https://dotenv-canary.invalid\nJWT_SECRET=dotenv-canary-secret\n');
      const rootPkgUrl = pathToFileURL(path.join(ROOT_DIR, 'package.json')).href;
      const script = [
        "import { createRequire } from 'node:module';",
        `const req = createRequire(${JSON.stringify(rootPkgUrl)});`,
        "const dotenv = req('dotenv');",
        `const envPath = ${JSON.stringify(envFile)};`,
        "const r1 = dotenv.config({ path: envPath });",
        "const r2 = typeof dotenv.configDotenv === 'function' ? dotenv.configDotenv({ path: envPath }) : { parsed: {} };",
        "const r3 = dotenv.config();",
        "if (process.env.MONDO_TEST_ISOLATION !== '1') throw new Error('missing isolation flag');",
        "if (process.env.SUPABASE_URL !== '' || process.env.JWT_SECRET !== '') throw new Error('dotenv leaked');",
        "process.env.JWT_SECRET = 'post-preload-synthetic-test-jwt-32bytes!';",
        "console.log(JSON.stringify({ r1, r2, r3, setOk: process.env.JWT_SECRET.startsWith('post-preload-') }));"
      ].join('\n');

      const res = spawnSync(
        process.execPath,
        [`--import=${PRELOAD_URL}`, '--input-type=module', '-e', script],
        { cwd: tmpRoot, env: buildSanitizedEnv(), encoding: 'utf8', shell: false }
      );
      assert.equal(res.status, 0, res.stderr);
      const out = JSON.parse(res.stdout.trim());
      assert.deepEqual(out.r1, { parsed: {} });
      assert.deepEqual(out.r2, { parsed: {} });
      assert.deepEqual(out.r3, { parsed: {} });
      assert.equal(out.setOk, true);
    });
  });

  it('16–18. blocks non-loopback fetch/http/https without network calls while allowing loopback test server with clean teardown', async () => {
    // Non-loopback requests must fail inside the preload guard before any socket opens
    await assert.rejects(
      () => fetch('https://example.invalid/blocked'),
      /ISOLATION_BLOCKED_OUTBOUND_FETCH/
    );
    assert.throws(
      () => http.request('http://example.invalid/blocked'),
      /ISOLATION_BLOCKED_OUTBOUND_HTTP/
    );
    assert.throws(
      () => https.request({ hostname: 'example.invalid', path: '/blocked' }),
      /ISOLATION_BLOCKED_OUTBOUND_HTTP/
    );
    assert.throws(
      () => http.request('http://127.0.0.1:1/override', { hostname: 'example.invalid' }),
      /ISOLATION_BLOCKED_OUTBOUND_HTTP/
    );

    // Loopback test server works cleanly and shuts down with zero leaked listeners
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(`ok:${req.url}`);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = server.address();
      const fRes = await fetch(`http://127.0.0.1:${port}/fetch-ping`);
      assert.equal(fRes.status, 200);
      assert.equal(await fRes.text(), 'ok:/fetch-ping');

      const hText = await new Promise((resolve, reject) => {
        const req = http.get(`http://127.0.0.1:${port}/http-ping`, (res) => {
          let body = '';
          res.on('data', (c) => (body += c));
          res.on('end', () => resolve(body));
        });
        req.on('error', reject);
      });
      assert.equal(hText, 'ok:/http-ping');
    } finally {
      await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    }
    assert.equal(server.listening, false);
  });
});
