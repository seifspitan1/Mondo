/**
 * Deterministic, manifest-validated, sanitized subprocess runner for MONDO offline tests.
 *
 * Guarantees (command-scoped isolation — NOT an OS-level sandbox):
 * - Strips parent credentials, deployment flags, and inherited NODE_OPTIONS/preload env vars.
 * - Preloads scripts/test-isolation-preload.mjs (fails closed on injected secrets, disables dotenv,
 *   blocks non-loopback fetch/http/https).
 * - Validates test/test-manifest.json fail-closed against every executable test file on disk.
 * - Refuses liveOnly, manualBenchmark, quarantined, retired, unknown, or unsafe targets.
 * - Never hides unresolved pendingOwnerReview entries behind an unqualified green exit 0.
 *
 * Usage:
 *   npm test                                           (runs canonical; exits 3 if pendingOwnerReview non-empty)
 *   npm run test:isolated -- --group=canonical
 *   npm run test:isolated -- --group=dormant
 *   npm run test:isolated -- --group=all-offline       (canonical + dormantPilot + pendingOwnerReview)
 *   npm run test:isolated -- test/example.test.js ...  (validated explicit offline targets)
 */

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const TEST_DIR = path.join(ROOT_DIR, 'test');
const MANIFEST_PATH = path.join(TEST_DIR, 'test-manifest.json');
const PRELOAD_PATH = path.join(__dirname, 'test-isolation-preload.mjs');
const PRELOAD_URL = pathToFileURL(PRELOAD_PATH).href;

export const MANIFEST_GROUPS = Object.freeze([
  'canonical',
  'dormantPilot',
  'liveOnly',
  'manualBenchmark',
  'pendingOwnerReview',
  'quarantined',
  'retired'
]);

const NON_CANONICAL_GROUPS = new Set([
  'dormantPilot',
  'liveOnly',
  'manualBenchmark',
  'pendingOwnerReview',
  'quarantined',
  'retired'
]);

const BLOCKED_EXPLICIT_GROUPS = new Set([
  'liveOnly',
  'manualBenchmark',
  'quarantined',
  'retired'
]);

const EXECUTABLE_TEST_RE = /\.(test|spec|bench)\.(js|mjs|cjs|ts)$/i;
const VALID_MANIFEST_PATH_RE = /^test\/[A-Za-z0-9_./-]+\.(test|spec|bench)\.(js|mjs|cjs|ts)$/i;

const OS_ENV_ALLOWLIST = Object.freeze([
  'PATH',
  'Path',
  'SystemRoot',
  'SYSTEMROOT',
  'WINDIR',
  'PATHEXT',
  'COMSPEC',
  'TEMP',
  'TMP',
  'TMPDIR',
  'HOME',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'ProgramFiles',
  'ProgramFiles(x86)',
  'SystemDrive',
  'NUMBER_OF_PROCESSORS',
  'LANG',
  'LC_ALL'
]);

export const CLEARED_ENV_KEYS = Object.freeze([
  'NODE_OPTIONS',
  'SUPABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY',
  'SUPABASE_ANON_KEY',
  'SUPABASE_STORAGE_BUCKET',
  'JWT_SECRET',
  'ADMIN_USERNAME',
  'ADMIN_PASSWORD',
  'ADMIN_PASSWORD_HASH',
  'R2_ACCESS_KEY_ID',
  'R2_SECRET_ACCESS_KEY',
  'R2_ACCOUNT_ID',
  'R2_BUCKET',
  'R2_PUBLIC_URL',
  'CLOUDFLARE_API_TOKEN',
  'CLOUDFLARE_ACCOUNT_ID',
  'VERCEL',
  'VERCEL_ENV',
  'VERCEL_URL',
  'VERCEL_PROJECT_ID',
  'VERCEL_ORG_ID',
  'VERCEL_OIDC_TOKEN',
  'TRUST_PROXY',
  'FORCE_SECURE_COOKIE'
]);

export function buildSanitizedEnv(sourceEnv = process.env) {
  const env = {};
  for (const key of OS_ENV_ALLOWLIST) {
    if (sourceEnv[key] !== undefined) {
      env[key] = sourceEnv[key];
    }
  }
  env.NODE_ENV = 'test';
  env.MONDO_TEST_ISOLATION = '1';
  for (const key of CLEARED_ENV_KEYS) {
    env[key] = '';
  }
  return env;
}

export function normalizeTestRelativePath(rawPath, rootDir = ROOT_DIR) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    throw new Error('Invalid empty test target path.');
  }
  const trimmed = rawPath.trim();
  if (trimmed.includes('\0')) {
    throw new Error(`Invalid NUL byte in test path '${trimmed}'.`);
  }
  if (/^[A-Za-z]:/.test(trimmed) && !path.isAbsolute(trimmed)) {
    throw new Error(`Invalid drive-relative path '${trimmed}'.`);
  }

  let relPosix;
  if (path.isAbsolute(trimmed)) {
    const absNorm = path.resolve(trimmed);
    const rel = path.relative(rootDir, absNorm);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new Error(`Test path '${rawPath}' is outside the repository root.`);
    }
    relPosix = rel.split(path.sep).join('/');
  } else {
    relPosix = trimmed.replace(/\\/g, '/').replace(/^\.\//, '');
  }

  if (relPosix.includes('..') || relPosix.startsWith('/') || relPosix.includes('//')) {
    throw new Error(`Unsafe or traversal test path rejected: '${rawPath}'.`);
  }
  if (!relPosix.startsWith('test/') || !VALID_MANIFEST_PATH_RE.test(relPosix)) {
    throw new Error(`Test path '${rawPath}' must be a valid executable file inside test/.`);
  }
  return relPosix;
}

function assertSafeRealFilePath(relPosix, rootDir, testDir) {
  const realRoot = fs.realpathSync(rootDir);
  const realTestDir = fs.realpathSync(testDir);
  const candidateAbs = path.resolve(rootDir, ...relPosix.split('/'));
  if (!fs.existsSync(candidateAbs)) {
    throw new Error(`Test file does not exist on disk: '${relPosix}'.`);
  }
  const lst = fs.lstatSync(candidateAbs);
  if (lst.isSymbolicLink()) {
    throw new Error(`Symlink test path rejected: '${relPosix}'.`);
  }
  if (!lst.isFile()) {
    throw new Error(`Test path is not a regular file: '${relPosix}'.`);
  }
  const realCandidate = fs.realpathSync(candidateAbs);
  const prefixTest = realTestDir.endsWith(path.sep) ? realTestDir : realTestDir + path.sep;
  const prefixRoot = realRoot.endsWith(path.sep) ? realRoot : realRoot + path.sep;
  if (!realCandidate.startsWith(prefixTest) || !realCandidate.startsWith(prefixRoot)) {
    throw new Error(`Resolved path escapes test/: '${relPosix}'.`);
  }
  return candidateAbs;
}

export function discoverExecutableTestFiles(testDir = TEST_DIR, rootDir = ROOT_DIR) {
  const discovered = [];
  const realTestDir = fs.realpathSync(testDir);

  function walk(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        if (EXECUTABLE_TEST_RE.test(entry.name)) {
          throw new Error(`Symlink executable test entry detected inside test/: '${entry.name}'.`);
        }
        continue;
      }
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && EXECUTABLE_TEST_RE.test(entry.name)) {
        const realFull = fs.realpathSync(full);
        const prefix = realTestDir.endsWith(path.sep) ? realTestDir : realTestDir + path.sep;
        if (!realFull.startsWith(prefix)) {
          throw new Error(`Discovered file escapes test/: '${entry.name}'.`);
        }
        discovered.push(path.relative(rootDir, full).split(path.sep).join('/'));
      }
    }
  }

  walk(testDir);
  return discovered.sort();
}

export function validateManifest(manifest, { rootDir = ROOT_DIR, testDir = path.join(rootDir, 'test') } = {}) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error('Manifest must be a JSON object.');
  }
  if (!manifest.schemaVersion || typeof manifest.schemaVersion !== 'string') {
    throw new Error('Manifest must define a string schemaVersion.');
  }
  if (!manifest.groups || typeof manifest.groups !== 'object' || Array.isArray(manifest.groups)) {
    throw new Error('Manifest must define a groups object.');
  }

  const groupNames = Object.keys(manifest.groups);
  for (const name of groupNames) {
    if (!MANIFEST_GROUPS.includes(name)) {
      throw new Error(`Unknown manifest group '${name}'.`);
    }
  }
  for (const required of MANIFEST_GROUPS) {
    if (!Array.isArray(manifest.groups[required])) {
      throw new Error(`Manifest group '${required}' must be an array.`);
    }
  }

  const seenPaths = new Map();
  const normalizedGroups = {};

  for (const group of MANIFEST_GROUPS) {
    normalizedGroups[group] = [];
    for (const entry of manifest.groups[group]) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        throw new Error(`Invalid entry in group '${group}': expected object.`);
      }
      if (typeof entry.path !== 'string' || !entry.path.trim()) {
        throw new Error(`Entry in group '${group}' is missing a valid string path.`);
      }
      if (entry.path.includes('\\') || !VALID_MANIFEST_PATH_RE.test(entry.path)) {
        throw new Error(`Invalid manifest path '${entry.path}' in group '${group}' (use normalized POSIX test/... path).`);
      }
      if (entry.path.includes('..') || entry.path.includes('//')) {
        throw new Error(`Traversal path rejected in manifest group '${group}': '${entry.path}'.`);
      }
      if (typeof entry.purpose !== 'string' || !entry.purpose.trim()) {
        throw new Error(`Entry '${entry.path}' in group '${group}' must document a non-empty purpose.`);
      }
      if (NON_CANONICAL_GROUPS.has(group)) {
        if (typeof entry.disposition !== 'string' || !entry.disposition.trim()) {
          throw new Error(`Entry '${entry.path}' in non-canonical group '${group}' must specify disposition.`);
        }
        if (typeof entry.justification !== 'string' || !entry.justification.trim()) {
          throw new Error(`Entry '${entry.path}' in non-canonical group '${group}' must specify justification.`);
        }
      }
      if (seenPaths.has(entry.path)) {
        throw new Error(
          `Duplicate test path '${entry.path}' in groups '${seenPaths.get(entry.path)}' and '${group}'.`
        );
      }
      seenPaths.set(entry.path, group);

      if (group === 'canonical' || group === 'dormantPilot' || group === 'liveOnly') {
        if (/\.bench\.(js|mjs|cjs|ts)$/i.test(entry.path)) {
          throw new Error(`Benchmark file '${entry.path}' is not permitted in group '${group}'.`);
        }
      }
      if (group === 'manualBenchmark' && !/\.bench\.(js|mjs|cjs|ts)$/i.test(entry.path)) {
        throw new Error(`Non-benchmark file '${entry.path}' is not permitted in manualBenchmark.`);
      }
      if (group !== 'retired') {
        assertSafeRealFilePath(entry.path, rootDir, testDir);
      } else {
        // Fail closed if a retired executable file is accidentally restored inside test/
        const restoredAbs = path.resolve(rootDir, ...entry.path.split('/'));
        if (fs.existsSync(restoredAbs)) {
          throw new Error(`Retired test '${entry.path}' must not exist as an executable file in test/.`);
        }
        // Validate non-executable archive integrity when archive metadata is recorded
        if (typeof entry.archivePath !== 'string' || !entry.archivePath.trim()) {
          throw new Error(`Retired entry '${entry.path}' must declare a non-empty archivePath.`);
        }
        if (
          entry.archivePath.includes('\\') ||
          entry.archivePath.includes('..') ||
          entry.archivePath.includes('//') ||
          !entry.archivePath.startsWith('reports/') ||
          EXECUTABLE_TEST_RE.test(entry.archivePath)
        ) {
          throw new Error(`Retired entry '${entry.path}' has invalid or executable archivePath '${entry.archivePath}'.`);
        }
        const archiveAbs = path.resolve(rootDir, ...entry.archivePath.split('/'));
        if (!fs.existsSync(archiveAbs)) {
          throw new Error(`Archived file for retired entry '${entry.path}' does not exist: '${entry.archivePath}'.`);
        }
        const archStat = fs.lstatSync(archiveAbs);
        if (archStat.isSymbolicLink() || !archStat.isFile()) {
          throw new Error(`Archive path for '${entry.path}' must be a regular non-symlink file: '${entry.archivePath}'.`);
        }
        const realRoot = fs.realpathSync(rootDir);
        const realArch = fs.realpathSync(archiveAbs);
        const rootPrefix = realRoot.endsWith(path.sep) ? realRoot : realRoot + path.sep;
        if (!realArch.startsWith(rootPrefix)) {
          throw new Error(`Archive path for '${entry.path}' escapes repository root: '${entry.archivePath}'.`);
        }
        if (typeof entry.archiveSha256 === 'string' && entry.archiveSha256.trim()) {
          const buf = fs.readFileSync(archiveAbs);
          if (typeof entry.archiveBytes === 'number' && buf.length !== entry.archiveBytes) {
            throw new Error(`Archive byte size mismatch for '${entry.path}': expected ${entry.archiveBytes}, got ${buf.length}.`);
          }
          const actualSha = crypto.createHash('sha256').update(buf).digest('hex').toUpperCase();
          if (actualSha !== entry.archiveSha256.toUpperCase()) {
            throw new Error(`Archive SHA-256 mismatch for '${entry.path}': expected ${entry.archiveSha256}, got ${actualSha}.`);
          }
        }
      }

      normalizedGroups[group].push(entry);
    }
  }

  const discovered = discoverExecutableTestFiles(testDir, rootDir);
  const unclassified = discovered.filter((p) => !seenPaths.has(p));
  if (unclassified.length > 0) {
    throw new Error(`Unclassified executable test file(s) found on disk: ${unclassified.join(', ')}`);
  }

  // Ensure every non-retired entry still exists (already verified via assertSafeRealFilePath)
  // and detect any stray renamed/missing entries.
  const discoveredSet = new Set(discovered);
  const missingActive = [];
  for (const [p, g] of seenPaths.entries()) {
    if (g !== 'retired' && !discoveredSet.has(p)) {
      missingActive.push(`${p} (${g})`);
    }
  }
  if (missingActive.length > 0) {
    throw new Error(`Manifest entry missing from discovery: ${missingActive.join(', ')}`);
  }

  return {
    schemaVersion: manifest.schemaVersion,
    groups: normalizedGroups,
    pathToGroup: seenPaths,
    discoveredCount: discovered.length
  };
}

export function loadAndValidateManifest({
  manifestPath = MANIFEST_PATH,
  rootDir = ROOT_DIR,
  testDir = TEST_DIR
} = {}) {
  const raw = fs.readFileSync(manifestPath, 'utf8');
  const parsed = JSON.parse(raw);
  return validateManifest(parsed, { rootDir, testDir });
}

export function resolveCliInvocation(rawArgs, validated, { rootDir = ROOT_DIR, testDir = TEST_DIR } = {}) {
  const groupCounts = Object.fromEntries(MANIFEST_GROUPS.map((g) => [g, validated.groups[g].length]));

  if (rawArgs.length === 0) {
    return {
      mode: 'group',
      group: 'canonical',
      targets: validated.groups.canonical.map((e) => e.path),
      groupCounts,
      pendingCount: validated.groups.pendingOwnerReview.length,
      pendingPaths: validated.groups.pendingOwnerReview.map((e) => e.path)
    };
  }

  const groupArgs = rawArgs.filter((a) => a.startsWith('--group='));
  const otherFlags = rawArgs.filter((a) => a.startsWith('-') && !a.startsWith('--group='));
  const positional = rawArgs.filter((a) => !a.startsWith('-'));

  if (otherFlags.length > 0) {
    throw new Error(`Unsupported flag(s): ${otherFlags.join(', ')}`);
  }
  if (groupArgs.length > 1 || (groupArgs.length === 1 && positional.length > 0)) {
    throw new Error('Specify either a single --group=<name> OR explicit test file path(s), not both.');
  }

  if (groupArgs.length === 1) {
    const requested = groupArgs[0].slice('--group='.length).trim();
    if (requested === 'canonical') {
      return {
        mode: 'group',
        group: 'canonical',
        targets: validated.groups.canonical.map((e) => e.path),
        groupCounts,
        pendingCount: validated.groups.pendingOwnerReview.length,
        pendingPaths: validated.groups.pendingOwnerReview.map((e) => e.path)
      };
    }
    if (requested === 'dormant') {
      return {
        mode: 'group',
        group: 'dormantPilot',
        targets: validated.groups.dormantPilot.map((e) => e.path),
        groupCounts,
        pendingCount: validated.groups.pendingOwnerReview.length,
        pendingPaths: validated.groups.pendingOwnerReview.map((e) => e.path)
      };
    }
    if (requested === 'all-offline') {
      const targets = [
        ...validated.groups.canonical,
        ...validated.groups.dormantPilot,
        ...validated.groups.pendingOwnerReview
      ].map((e) => e.path);
      return {
        mode: 'group',
        group: 'all-offline',
        targets,
        groupCounts,
        pendingCount: validated.groups.pendingOwnerReview.length,
        pendingPaths: validated.groups.pendingOwnerReview.map((e) => e.path)
      };
    }
    throw new Error(`Unknown or disallowed --group='${requested}'. Allowed: canonical, dormant, all-offline.`);
  }

  const targets = [];
  const seen = new Set();
  for (const arg of positional) {
    const rel = normalizeTestRelativePath(arg, rootDir);
    const group = validated.pathToGroup.get(rel);
    if (!group) {
      throw new Error(`Explicit target '${rel}' is not registered in test/test-manifest.json.`);
    }
    if (BLOCKED_EXPLICIT_GROUPS.has(group)) {
      throw new Error(`Refusing to execute '${rel}' (group '${group}') via isolated offline runner.`);
    }
    assertSafeRealFilePath(rel, rootDir, testDir);
    if (!seen.has(rel)) {
      seen.add(rel);
      targets.push(rel);
    }
  }
  return {
    mode: 'explicit',
    group: 'explicit',
    targets,
    groupCounts,
    pendingCount: validated.groups.pendingOwnerReview.length,
    pendingPaths: validated.groups.pendingOwnerReview.map((e) => e.path)
  };
}

function printSummaryHeader(invocation) {
  const c = invocation.groupCounts;
  console.log(
    `[isolated-tests] Manifest inventory: canonical=${c.canonical}, dormantPilot=${c.dormantPilot}, ` +
    `liveOnly=${c.liveOnly}, manualBenchmark=${c.manualBenchmark}, pendingOwnerReview=${c.pendingOwnerReview}, ` +
    `quarantined=${c.quarantined}, retired=${c.retired}`
  );
  if (invocation.mode === 'group' && invocation.group === 'canonical') {
    console.log(
      `[isolated-tests] Running ACTIVE canonical suite (${invocation.targets.length} file(s)). ` +
      `Non-run groups: dormantPilot=${c.dormantPilot}, liveOnly=${c.liveOnly}, manualBenchmark=${c.manualBenchmark}, ` +
      `pendingOwnerReview=${c.pendingOwnerReview}, quarantined=${c.quarantined}, retired=${c.retired}.`
    );
  } else if (invocation.mode === 'group' && invocation.group === 'dormantPilot') {
    console.log(
      `[isolated-tests] Running DORMANT Option C Hybrid Pilot suite (${invocation.targets.length} file(s)). ` +
      `Not active production coverage.`
    );
  } else if (invocation.mode === 'group' && invocation.group === 'all-offline') {
    console.log(
      `[isolated-tests] Running ALL-OFFLINE .test.js suite (${invocation.targets.length} file(s): ` +
      `canonical + dormantPilot + pendingOwnerReview). Excluded: liveOnly=${c.liveOnly}, ` +
      `manualBenchmark=${c.manualBenchmark}, quarantined=${c.quarantined}, retired=${c.retired}.`
    );
  } else {
    console.log(`[isolated-tests] Running explicit validated target(s): ${invocation.targets.join(', ')}`);
  }
}

function main() {
  let validated;
  try {
    validated = loadAndValidateManifest();
  } catch (err) {
    console.error(`[isolated-tests] MANIFEST_VALIDATION_FAILED: ${err.message}`);
    process.exit(2);
  }

  let invocation;
  try {
    invocation = resolveCliInvocation(process.argv.slice(2), validated);
  } catch (err) {
    console.error(`[isolated-tests] INVALID_TARGET: ${err.message}`);
    process.exit(2);
  }

  printSummaryHeader(invocation);

  if (invocation.targets.length === 0) {
    console.error('[isolated-tests] No executable test targets resolved.');
    process.exit(2);
  }

  const result = spawnSync(
    process.execPath,
    [`--import=${PRELOAD_URL}`, '--test', ...invocation.targets],
    {
      cwd: ROOT_DIR,
      env: buildSanitizedEnv(),
      stdio: 'inherit',
      shell: false
    }
  );

  if (result.error) {
    console.error('[isolated-tests] Failed to spawn isolated test process:', result.error.message);
    process.exit(1);
  }
  if (result.signal) {
    console.error(`[isolated-tests] Isolated test process terminated by signal: ${result.signal}`);
    process.exit(1);
  }
  const childStatus = result.status ?? 1;
  if (childStatus !== 0) {
    process.exit(childStatus);
  }

  // Never report an unqualified green standard/all-offline exit 0 while unresolved files remain.
  if (
    invocation.mode === 'group' &&
    (invocation.group === 'canonical' || invocation.group === 'all-offline') &&
    invocation.pendingCount > 0
  ) {
    console.error(
      `[isolated-tests] RECONCILIATION_INCOMPLETE: Requested group '${invocation.group}' passed ` +
      `(${invocation.targets.length} file(s)), but ${invocation.pendingCount} file(s) remain in pendingOwnerReview: ` +
      `${invocation.pendingPaths.join(', ')}. Exiting 3 until owner disposition is approved.`
    );
    process.exit(3);
  }

  process.exit(0);
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (isMain) {
  main();
}
