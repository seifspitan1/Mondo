/**
 * Maintained local production bundle regression budgets (Owner Decision A2-D07).
 *
 * Uses built-in node:zlib gzip level 9. Limits are inclusive (<=).
 * NOTE: Locally compressed byte counts are NOT measured Vercel CDN transfer
 * sizes and do NOT prove deployed Core Web Vitals (Phase 09).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const MANIFEST_PATH = path.join(PUBLIC_DIR, 'dist', 'manifest.json');

export const APPROVED_BUDGETS = Object.freeze({
  siteJsRawMaxBytes: 60_000,
  siteJsGzip9MaxBytes: 20_000,
  styleCssGzip9MaxBytes: 28_000
});

function readManifest() {
  assert.ok(fs.existsSync(MANIFEST_PATH), `Production asset manifest must exist: ${MANIFEST_PATH}`);
  return JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
}

function resolveDeployedBundlePath(manifestEntry, label) {
  assert.ok(manifestEntry && typeof manifestEntry === 'object', `Manifest entry missing for ${label}`);
  assert.ok(typeof manifestEntry.canonical === 'string' && manifestEntry.canonical.startsWith('/dist/'), `${label} canonical path must point into /dist/, got '${manifestEntry?.canonical}'`);
  assert.ok(typeof manifestEntry.hashed === 'string' && manifestEntry.hashed.startsWith('/dist/'), `${label} hashed path must point into /dist/, got '${manifestEntry?.hashed}'`);
  const canonicalAbs = path.join(PUBLIC_DIR, manifestEntry.canonical.replace(/^\//, ''));
  const hashedAbs = path.join(PUBLIC_DIR, manifestEntry.hashed.replace(/^\//, ''));
  assert.ok(fs.existsSync(canonicalAbs), `Canonical deployed bundle missing: ${canonicalAbs}`);
  assert.ok(fs.existsSync(hashedAbs), `Hashed deployed bundle missing: ${hashedAbs}`);
  return { canonicalAbs, hashedAbs };
}

describe('MONDO Approved Local Bundle Budgets (A2-D07)', () => {
  it('verifies manifest entries exist with exact canonical-to-hashed byte and SHA-256 prefix parity', () => {
    const manifest = readManifest();
    const entries = Object.entries(manifest.bundles || {});
    assert.equal(entries.length, 7, `Expected 7 manifest bundle entries, found ${entries.length}`);

    for (const [key, info] of entries) {
      const { canonicalAbs, hashedAbs } = resolveDeployedBundlePath(info, key);
      const canonicalBuf = fs.readFileSync(canonicalAbs);
      const hashedBuf = fs.readFileSync(hashedAbs);
      assert.equal(
        canonicalBuf.length,
        info.size,
        `${key} canonical byte size (${canonicalBuf.length}) != manifest size (${info.size})`
      );
      assert.equal(
        hashedBuf.length,
        info.size,
        `${key} hashed byte size (${hashedBuf.length}) != manifest size (${info.size})`
      );
      assert.equal(canonicalBuf.equals(hashedBuf), true, `${key} canonical and hashed bundle bytes differ`);
      const actualPrefix = crypto.createHash('sha256').update(canonicalBuf).digest('hex').slice(0, 8);
      assert.equal(
        actualPrefix,
        String(info.hash || '').toLowerCase(),
        `${key} SHA-256 prefix (${actualPrefix}) != manifest hash (${info.hash})`
      );
    }
  });

  it('enforces site.bundle.js raw <= 60,000 B and gzip-9 <= 20,000 B', () => {
    const manifest = readManifest();
    const { canonicalAbs } = resolveDeployedBundlePath(manifest.bundles['js/site.js'], 'js/site.js');
    const buf = fs.readFileSync(canonicalAbs);
    const rawBytes = buf.length;
    const gz9Bytes = zlib.gzipSync(buf, { level: 9 }).length;

    assert.ok(
      rawBytes <= APPROVED_BUDGETS.siteJsRawMaxBytes,
      `site.bundle.js raw size ${rawBytes} B exceeds approved limit ${APPROVED_BUDGETS.siteJsRawMaxBytes} B`
    );
    assert.ok(
      gz9Bytes <= APPROVED_BUDGETS.siteJsGzip9MaxBytes,
      `site.bundle.js gzip-9 size ${gz9Bytes} B exceeds approved limit ${APPROVED_BUDGETS.siteJsGzip9MaxBytes} B`
    );
  });

  it('enforces deployed style.bundle.css (manifest-resolved, not source aggregator) gzip-9 <= 28,000 B', () => {
    const manifest = readManifest();
    const { canonicalAbs } = resolveDeployedBundlePath(manifest.bundles['css/style.css'], 'css/style.css');
    assert.ok(
      canonicalAbs.endsWith(path.join('dist', 'css', 'style.bundle.css')),
      `Expected deployed style.bundle.css, resolved ${canonicalAbs}`
    );
    const buf = fs.readFileSync(canonicalAbs);
    const gz9Bytes = zlib.gzipSync(buf, { level: 9 }).length;

    assert.ok(
      gz9Bytes <= APPROVED_BUDGETS.styleCssGzip9MaxBytes,
      `style.bundle.css gzip-9 size ${gz9Bytes} B exceeds approved limit ${APPROVED_BUDGETS.styleCssGzip9MaxBytes} B`
    );
  });
});
