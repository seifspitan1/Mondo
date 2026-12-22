/**
 * Permanent CSP Inline Script Hash & Event-Handler Compatibility Suite (P08-FIX-C).
 *
 * Enforces exact LF-normalized SHA-256 synchronization across all public HTML
 * pages, src/utils/security-headers.js (Express), and vercel.json (Vercel Edge),
 * while guarding against inline HTML event-handler attributes and unsafe script-src tokens.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ENFORCED_CSP,
  BASELINE_SECURITY_HEADERS,
  ADMIN_FRAMING_HEADERS
} from '../src/utils/security-headers.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

const NON_EXECUTABLE_SCRIPT_TYPES = new Set([
  'application/ld+json',
  'application/json',
  'importmap',
  'speculationrules',
  'text/plain',
  'text/template'
]);

const INLINE_EVENT_ATTR_RE = /\s(on(?:abort|animationend|animationiteration|animationstart|auxclick|beforeinput|beforeunload|blur|cancel|canplay|canplaythrough|change|click|close|contextmenu|copy|cut|dblclick|drag|dragend|dragenter|dragleave|dragover|dragstart|drop|durationchange|emptied|ended|error|focus|focusin|focusout|formdata|gotpointercapture|hashchange|input|invalid|keydown|keypress|keyup|load|loadeddata|loadedmetadata|loadstart|lostpointercapture|message|mousedown|mouseenter|mouseleave|mousemove|mouseout|mouseover|mouseup|mousewheel|offline|online|pagehide|pageshow|paste|pause|play|playing|pointercancel|pointerdown|pointerenter|pointerleave|pointermove|pointerout|pointerover|pointerup|popstate|progress|ratechange|reset|resize|scroll|search|seeked|seeking|select|selectionchange|selectstart|slotchange|stalled|storage|submit|suspend|timeupdate|toggle|touchcancel|touchend|touchmove|touchstart|transitioncancel|transitionend|transitionrun|transitionstart|unload|volumechange|waiting|wheel))\s*=/gi;

function discoverHtmlFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...discoverHtmlFiles(full));
    else if (entry.name.endsWith('.html')) out.push(path.relative(ROOT_DIR, full).replace(/\\/g, '/'));
  }
  return out.sort();
}

function stripHtmlComments(html) {
  return html.replace(/<!--[\s\S]*?-->/g, (m) => ' '.repeat(m.length));
}

function extractExecutableInlineScripts(html) {
  const cleaned = stripHtmlComments(html);
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  const scripts = [];
  let match;
  while ((match = re.exec(cleaned)) !== null) {
    const attrs = match[1];
    const rawBody = match[2];
    if (/\bsrc\s*=/i.test(attrs)) continue;
    const typeMatch = attrs.match(/\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const type = (typeMatch?.[1] || typeMatch?.[2] || typeMatch?.[3] || '').trim().toLowerCase();
    if (type && NON_EXECUTABLE_SCRIPT_TYPES.has(type)) continue;
    if (type && type !== 'module' && type !== 'text/javascript' && type !== 'application/javascript') continue;
    const lfBody = rawBody.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const digest = crypto.createHash('sha256').update(lfBody, 'utf8').digest('base64');
    scripts.push({ type: type || 'classic', hash: `sha256-${digest}`, lfBytes: Buffer.byteLength(lfBody, 'utf8') });
  }
  return scripts;
}

function parseCspDirectives(policy) {
  const map = new Map();
  for (const part of policy.split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const tokens = trimmed.split(/\s+/);
    map.set(tokens[0].toLowerCase(), tokens.slice(1));
  }
  return map;
}

function findInlineEventHandlersInMarkup(html) {
  const withoutComments = stripHtmlComments(html);
  // Remove script/style bodies so JS identifiers or text cannot cause false positives; keep opening tags intact.
  const tagsOnlySource = withoutComments
    .replace(/(<script\b[^>]*>)[\s\S]*?(<\/script>)/gi, '$1$2')
    .replace(/(<style\b[^>]*>)[\s\S]*?(<\/style>)/gi, '$1$2');
  const hits = [];
  const openTagRe = /<[a-zA-Z][a-zA-Z0-9-]*(?:\s+(?:"[^"]*"|'[^']*'|[^'">])*)?>/g;
  let tagMatch;
  while ((tagMatch = openTagRe.exec(tagsOnlySource)) !== null) {
    const tag = tagMatch[0];
    INLINE_EVENT_ATTR_RE.lastIndex = 0;
    let attrMatch;
    while ((attrMatch = INLINE_EVENT_ATTR_RE.exec(tag)) !== null) {
      hits.push({ attr: attrMatch[1].toLowerCase(), tag: tag.slice(0, 120) });
    }
  }
  return hits;
}

function findGeneratedInlineEventHandlersInScripts(html) {
  const withoutComments = stripHtmlComments(html);
  const scriptRe = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
  const hits = [];
  let match;
  while ((match = scriptRe.exec(withoutComments)) !== null) {
    const body = match[1];
    // Inspect string literals inside inline scripts that build HTML fragments (<tag ... onX=...>)
    const literalRe = /(['"`])((?:\\.|(?!\1)[\s\S])*)\1/g;
    let lm;
    while ((lm = literalRe.exec(body)) !== null) {
      const lit = lm[2];
      if (!lit.includes('<') && !lit.includes('project-retry-btn') && !/\bonclick\s*=/i.test(lit) && !/\bonerror\s*=/i.test(lit)) continue;
      INLINE_EVENT_ATTR_RE.lastIndex = 0;
      let hm;
      while ((hm = INLINE_EVENT_ATTR_RE.exec(lit)) !== null) {
        hits.push({ attr: hm[1].toLowerCase(), fragment: lit.slice(0, 120) });
      }
    }
  }
  return hits;
}

describe('P08-FIX-C — CSP Inline Script Hash Synchronization & Handler Compatibility', () => {
  it('discovers all five public HTML pages and synchronizes exact LF-normalized SHA-256 hashes in Express and Vercel', () => {
    const htmlFiles = discoverHtmlFiles(PUBLIC_DIR);
    assert.deepEqual(htmlFiles, [
      'public/admin/index.html',
      'public/index.html',
      'public/privacy/index.html',
      'public/work/index.html',
      'public/work/project.html'
    ]);

    const expectedHashes = [];
    for (const rel of htmlFiles) {
      const html = fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8');
      for (const s of extractExecutableInlineScripts(html)) {
        expectedHashes.push({ file: rel, hash: s.hash, lfBytes: s.lfBytes });
      }
    }
    assert.equal(expectedHashes.length, 3, 'Expected exactly 3 executable inline scripts across the 5 public HTML pages');

    const expectedHashSet = new Set(expectedHashes.map((e) => e.hash));
    const expressDirectives = parseCspDirectives(ENFORCED_CSP);
    const expressScriptSrc = expressDirectives.get('script-src') || [];
    const expressHashes = expressScriptSrc
      .filter((t) => /^'sha256-[A-Za-z0-9+/=]+'$/.test(t))
      .map((t) => t.slice(1, -1));

    assert.equal(new Set(expressHashes).size, expressHashes.length, 'Express script-src must not duplicate hashes');
    assert.deepEqual(new Set(expressHashes), expectedHashSet, 'Express CSP hashes must match exact LF-normalized inline scripts with zero stale hashes');

    const vc = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'vercel.json'), 'utf8'));
    const globalHeaders = vc.headers.find((h) => h.source === '/(.*)')?.headers || [];
    const vcCsp = globalHeaders.find((h) => h.key === 'Content-Security-Policy')?.value;
    assert.equal(vcCsp, ENFORCED_CSP, 'vercel.json enforced CSP must match Express ENFORCED_CSP exactly');

    const vcDirectives = parseCspDirectives(vcCsp);
    const vcHashes = (vcDirectives.get('script-src') || [])
      .filter((t) => /^'sha256-[A-Za-z0-9+/=]+'$/.test(t))
      .map((t) => t.slice(1, -1));
    assert.deepEqual(new Set(vcHashes), expectedHashSet, 'Vercel CSP hashes must match exact LF-normalized inline scripts');

    // Superseded pre-P08-FIX-C hash must be absent
    assert.equal(expressHashes.includes('sha256-fVvewLxS0maxT25BIr+Yc9k+0e94uhhJ+IwnEJxB4ck='), false);
    assert.equal(vcHashes.includes('sha256-fVvewLxS0maxT25BIr+Yc9k+0e94uhhJ+IwnEJxB4ck='), false);
  });

  it('distinguishes external scripts and non-executable JSON/data scripts from hashed inline scripts', () => {
    const sample = [
      '<!-- <script>ignored()</script> -->',
      '<script type="module" src="/js/site.js"></script>',
      '<script type="application/ld+json">{"@type":"WebSite"}</script>',
      '<script>console.log("exec");</script>'
    ].join('\r\n');
    const extracted = extractExecutableInlineScripts(sample);
    assert.equal(extracted.length, 1);
    const expected = crypto.createHash('sha256').update('console.log("exec");', 'utf8').digest('base64');
    assert.equal(extracted[0].hash, `sha256-${expected}`);
  });

  it('eliminates inline HTML event-handler attributes and generated inline retry handlers across all five public HTML pages', () => {
    for (const rel of discoverHtmlFiles(PUBLIC_DIR)) {
      const html = fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8');
      assert.deepEqual(findInlineEventHandlersInMarkup(html), [], `${rel} must have zero inline HTML event-handler attributes`);
      assert.deepEqual(findGeneratedInlineEventHandlersInScripts(html), [], `${rel} must have zero generated inline event-handler strings`);
    }

    // Sanity check detector catches actual inline attributes without false positives on ordinary JS text
    assert.equal(findInlineEventHandlersInMarkup('<button type="button" onclick="x()">Hi</button>').length, 1);
    assert.equal(findInlineEventHandlersInMarkup('<script>const s = "button onclick=foo";</script>').length, 0);
    assert.equal(findGeneratedInlineEventHandlersInScripts('<script>el.innerHTML = \'<button onclick="go()">Retry</button>\';</script>').length, 1);
    assert.equal(findGeneratedInlineEventHandlersInScripts('<script>btn.addEventListener("click", go);</script>').length, 0);

    // Ensure project.html keeps early capture-phase listener ahead of module script tags
    const projectHtml = fs.readFileSync(path.join(PUBLIC_DIR, 'work/project.html'), 'utf8');
    const errListenerIdx = projectHtml.indexOf("window.addEventListener('error'");
    const siteTagIdx = projectHtml.indexOf('id="mondo-site-script"');
    const projTagIdx = projectHtml.indexOf('id="mondo-project-script"');
    assert.ok(errListenerIdx > 0 && errListenerIdx < siteTagIdx && siteTagIdx < projTagIdx);
  });

  it('promotes CSP to enforced mode, keeps zero unsafe script-src tokens, and preserves full enforced Admin CSP without override loss', () => {
    const baselineKeys = BASELINE_SECURITY_HEADERS.map((h) => h.key);
    assert.equal(baselineKeys.includes('Content-Security-Policy'), true, 'Public baseline CSP must be enforced');
    assert.equal(baselineKeys.includes('Content-Security-Policy-Report-Only'), false, 'Report-Only CSP must not remain duplicated alongside enforced policy');

    const scriptSrc = parseCspDirectives(ENFORCED_CSP).get('script-src') || [];
    for (const forbidden of ["'unsafe-inline'", "'unsafe-hashes'", "'unsafe-eval'"]) {
      assert.equal(scriptSrc.includes(forbidden), false, `script-src must not include ${forbidden}`);
    }

    const vc = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'vercel.json'), 'utf8'));
    const globalKeys = (vc.headers.find((h) => h.source === '/(.*)')?.headers || []).map((h) => h.key);
    assert.equal(globalKeys.includes('Content-Security-Policy'), true, 'Global Vercel CSP must be enforced');
    assert.equal(globalKeys.includes('Content-Security-Policy-Report-Only'), false, 'Global Vercel CSP must not remain Report-Only');

    for (const src of ['/admin', '/admin/(.*)']) {
      const aHeaders = vc.headers.find((h) => h.source === src)?.headers || [];
      const aMap = Object.fromEntries(aHeaders.map((h) => [h.key, h.value]));
      for (const expected of ADMIN_FRAMING_HEADERS) {
        assert.equal(aMap[expected.key], expected.value);
      }
      assert.equal(aMap['Content-Security-Policy'], ENFORCED_CSP, `${src} must carry the complete enforced CSP, not frame-ancestors alone`);
      const adminDirectives = parseCspDirectives(aMap['Content-Security-Policy']);
      assert.ok((adminDirectives.get('script-src') || []).includes("'self'"), `${src} must retain script-src`);
      assert.deepEqual(adminDirectives.get('frame-ancestors'), ["'none'"], `${src} must retain frame-ancestors 'none'`);
    }
  });
});
