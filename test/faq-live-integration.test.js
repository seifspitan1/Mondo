import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  isValidFaqItem,
  isValidFaqList,
  renderFaqItem,
  renderFaqsHtml,
  areFaqsEquivalent,
  renderFaqs
} from '../public/js/features/faq/faq-list.js';
import { mountHome, unmountHome } from '../public/js/features/home/home-page.js';
import { defaultSettings } from '../public/js/shared/defaults.js';
import { TEST_PROJECTS as defaultProjects } from './fixtures/projects.fixture.js';
import app from '../server.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

// ---------------------------------------------------------------------------
// Minimal DOM mock supporting real <details>/<summary>/<p> structures + innerHTML
// ---------------------------------------------------------------------------
function createNode(tagName, attrs = {}) {
  const listeners = {};
  const dataset = {};
  const classListSet = new Set(String(attrs.class || '').split(/\s+/).filter(Boolean));
  const children = [];
  let _innerHTML = '';
  let _textContent = attrs.textContent || '';

  const node = {
    tagName: tagName.toUpperCase(),
    dataset,
    children,
    parentNode: null,
    style: {},
    id: attrs.id || '',
    get innerHTML() {
      return _innerHTML;
    },
    set innerHTML(val) {
      node._innerHtmlWriteCount += 1;
      _innerHTML = String(val);
      children.length = 0;
      const detailsMatches = _innerHTML.matchAll(/<details>([\s\S]*?)<\/details>/gi);
      for (const m of detailsMatches) {
        const block = m[1];
        const summaryMatch = block.match(/<summary>([\s\S]*?)<\/summary>/i);
        const answerMatch = block.match(/<p>([\s\S]*?)<\/p>/i);
        const detail = createNode('details');
        if (summaryMatch) {
          const rawSummary = summaryMatch[1].replace(/<svg[\s\S]*?<\/svg>/gi, '');
          detail.appendChild(createNode('summary', { textContent: decodeHtml(rawSummary) }));
        }
        if (answerMatch) {
          detail.appendChild(createNode('p', { textContent: decodeHtml(answerMatch[1]) }));
        }
        node.appendChild(detail);
      }
    },
    _innerHtmlWriteCount: 0,
    get textContent() {
      return _textContent;
    },
    set textContent(val) {
      _textContent = String(val);
    },
    getAttribute(name) {
      if (name === 'class') return Array.from(classListSet).join(' ');
      if (name.startsWith('data-')) return dataset[name.slice(5)] ?? null;
      return attrs[name] ?? null;
    },
    setAttribute(name, val) {
      if (name === 'class') {
        classListSet.clear();
        String(val).split(/\s+/).filter(Boolean).forEach((c) => classListSet.add(c));
      } else if (name.startsWith('data-')) {
        dataset[name.slice(5)] = String(val);
      } else {
        attrs[name] = String(val);
      }
    },
    classList: {
      add(...cls) { cls.forEach((c) => classListSet.add(c)); },
      remove(...cls) { cls.forEach((c) => classListSet.delete(c)); },
      contains(c) { return classListSet.has(c); }
    },
    addEventListener(type, fn) {
      if (!listeners[type]) listeners[type] = [];
      listeners[type].push(fn);
    },
    appendChild(child) {
      child.parentNode = node;
      children.push(child);
      return child;
    },
    replaceWith(other) {
      if (!node.parentNode) return;
      const idx = node.parentNode.children.indexOf(node);
      if (idx !== -1) {
        node.parentNode.children[idx] = other;
        other.parentNode = node.parentNode;
        node.parentNode = null;
      }
    },
    cloneNode() {
      return createNode(tagName, { ...attrs, textContent: _textContent });
    },
    querySelector(sel) {
      return node.querySelectorAll(sel)[0] || null;
    },
    querySelectorAll(sel) {
      const results = [];
      const target = sel.trim();
      function match(el) {
        if (target.startsWith('#')) return el.id === target.slice(1);
        if (target.startsWith('.')) return el.classList.contains(target.slice(1));
        return el.tagName.toLowerCase() === target.toLowerCase();
      }
      function walk(curr) {
        for (const child of curr.children) {
          if (match(child)) results.push(child);
          walk(child);
        }
      }
      walk(node);
      return results;
    }
  };
  return node;
}

function decodeHtml(str) {
  return String(str || '')
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function createHomeDomWithStaticFaqs(faqs = defaultSettings.faqs) {
  const html = createNode('html');
  const body = createNode('body');
  html.appendChild(body);

  const packagesGrid = createNode('div', { id: 'packages-grid' });
  const faqList = createNode('div', { class: 'faq-list' });
  const footerLinks = createNode('div', { class: 'footer-social-links' });

  for (const faq of faqs) {
    const details = createNode('details');
    // Simulate static index.html indentation & whitespace around text + svg
    const summary = createNode('summary', { textContent: `${faq.question} \n            ` });
    const p = createNode('p', {
      textContent: faq.answer.replace(' ', ' \n            ')
    });
    details.appendChild(summary);
    details.appendChild(p);
    faqList.appendChild(details);
  }

  body.appendChild(packagesGrid);
  body.appendChild(faqList);
  body.appendChild(footerLinks);

  const doc = {
    documentElement: html,
    body,
    getElementById(id) {
      return body.querySelector(`#${id}`);
    },
    querySelector(sel) {
      return body.querySelector(sel);
    },
    querySelectorAll(sel) {
      return body.querySelectorAll(sel);
    }
  };
  return { doc, faqList, packagesGrid };
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

// ---------------------------------------------------------------------------
// 1. Unit & Safety Tests for FAQ Renderer
// ---------------------------------------------------------------------------
describe('MONDO Phase 03-R1: Public FAQ Renderer & Safe Hydration', () => {
  it('renders native <details>/<summary> markup with existing plus icon and preserves order', () => {
    const faqs = [
      { question: 'First question?', answer: 'First answer.' },
      { question: 'Second question?', answer: 'Second answer.' },
      { question: 'Third question?', answer: 'Third answer.' }
    ];

    const html = renderFaqsHtml(faqs);
    assert.match(html, /^<details><summary>First question\? <svg[^>]*class=""/);
    assert.match(html, /<path d="M5 12h14"\/>/);
    assert.match(html, /<path d="M12 5v14"\/>/);

    const firstPos = html.indexOf('First question?');
    const secondPos = html.indexOf('Second question?');
    const thirdPos = html.indexOf('Third question?');
    assert.ok(firstPos < secondPos && secondPos < thirdPos, 'FAQ items must render in exact saved order');
  });

  it('escapes HTML and blocks XSS payloads in both question and answer fields', () => {
    const xssFaq = {
      question: '<script>alert("q-xss")</script> & \'quotes\' > <',
      answer: '<img src=x onerror="alert(1)"> "double" & \'single\' <tag>'
    };

    const html = renderFaqItem(xssFaq);
    assert.equal(html.includes('<script>'), false, 'Raw <script> tag must never appear');
    assert.equal(html.includes('<img'), false, 'Raw <img> tag must never appear');
    assert.equal(html.includes('onerror='), true);
    assert.match(html, /&lt;script&gt;alert\(&quot;q-xss&quot;\)&lt;\/script&gt; &amp; &#039;quotes&#039; &gt; &lt;/);
    assert.match(html, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt; &quot;double&quot; &amp; &#039;single&#039; &lt;tag&gt;/);
  });

  it('distinguishes valid arrays (including empty []) from malformed FAQ payloads', () => {
    assert.equal(isValidFaqItem({ question: 'Valid?', answer: 'Yes.' }), true);
    assert.equal(isValidFaqList([]), true);
    assert.equal(isValidFaqList([{ question: 'Q', answer: 'A' }]), true);

    assert.equal(isValidFaqList(null), false);
    assert.equal(isValidFaqList(undefined), false);
    assert.equal(isValidFaqList('not-an-array'), false);
    assert.equal(isValidFaqList({}), false);
    assert.equal(isValidFaqList([null]), false);
    assert.equal(isValidFaqList(['string-item']), false);
    assert.equal(isValidFaqList([{ question: 'Only question' }]), false);
    assert.equal(isValidFaqList([{ question: 123, answer: 'Bad type' }]), false);
    assert.equal(isValidFaqList([{ question: '', answer: 'Empty Q' }]), false);
    assert.equal(isValidFaqList([{ question: 'Q', answer: '   ' }]), false);
    assert.equal(isValidFaqList([{ question: 'Valid', answer: 'Valid' }, { broken: true }]), false);
  });

  it('avoids unnecessary DOM replacements when static or hydrated FAQ content is unchanged', () => {
    const { faqList } = createHomeDomWithStaticFaqs(defaultSettings.faqs);
    assert.equal(faqList._innerHtmlWriteCount, 0);

    // Static fallback matches defaultSettings.faqs -> should skip DOM replacement
    const updatedStatic = renderFaqs(faqList, defaultSettings.faqs);
    assert.equal(updatedStatic, false);
    assert.equal(faqList._innerHtmlWriteCount, 0);
    assert.equal(faqList.querySelectorAll('details').length, 6);

    // Edited FAQ triggers replacement
    const customFaqs = [
      { question: 'Custom Q1', answer: 'Custom A1' },
      { question: 'Custom Q2', answer: 'Custom A2' }
    ];
    const updatedCustom = renderFaqs(faqList, customFaqs);
    assert.equal(updatedCustom, true);
    assert.equal(faqList._innerHtmlWriteCount, 1);

    // Re-rendering identical custom FAQs skips replacement
    const updatedRepeat = renderFaqs(faqList, structuredClone(customFaqs));
    assert.equal(updatedRepeat, false);
    assert.equal(faqList._innerHtmlWriteCount, 1);
  });

  it('public/index.html preserves original .faq-list fallback markup and native controls', () => {
    const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
    assert.match(indexHtml, /<div class="faq-list">/);
    const matches = indexHtml.match(/<div class="faq-list">([\s\S]*?)<\/div>/);
    assert.ok(matches);
    const detailsCount = (matches[1].match(/<details>/g) || []).length;
    assert.equal(detailsCount, 6);
  });
});

// ---------------------------------------------------------------------------
// 2. Homepage Hydration Lifecycle, Mutations, Failure & Idempotency Tests
// ---------------------------------------------------------------------------
describe('MONDO Phase 03-R1: Homepage mountHome FAQ Integration & Lifecycle', () => {
  it('hydrates edited, added, reordered, and removed FAQs from /api/v1/load', async () => {
    const { doc, faqList } = createHomeDomWithStaticFaqs(defaultSettings.faqs);

    // Edited + Added + Reordered + Removed (3 items instead of 6)
    const editedFaqs = [
      { question: 'Edited Question 01?', answer: 'Edited Answer 01.' },
      { question: 'How do the monthly plans work?', answer: 'Each plan pairs weekly thumbnails with monthly trailers.' },
      { question: 'Brand New Added Question?', answer: 'Brand new added answer.' }
    ];

    await mountHome({
      root: doc,
      fetchContent: async () => ({
        ok: true,
        projects: defaultProjects,
        settings: { ...defaultSettings, faqs: editedFaqs }
      })
    });

    const details = faqList.querySelectorAll('details');
    assert.equal(details.length, 3);
    assert.deepEqual(
      details.map((d) => d.querySelector('summary').textContent.trim()),
      ['Edited Question 01?', 'How do the monthly plans work?', 'Brand New Added Question?']
    );
    assert.deepEqual(
      details.map((d) => d.querySelector('p').textContent.trim()),
      ['Edited Answer 01.', 'Each plan pairs weekly thumbnails with monthly trailers.', 'Brand new added answer.']
    );

    unmountHome({ root: doc });
  });

  it('respects valid empty FAQ arrays instead of resurrecting static defaults', async () => {
    const { doc, faqList } = createHomeDomWithStaticFaqs(defaultSettings.faqs);
    assert.equal(faqList.querySelectorAll('details').length, 6);

    await mountHome({
      root: doc,
      fetchContent: async () => ({
        ok: true,
        projects: defaultProjects,
        settings: { ...defaultSettings, faqs: [] }
      })
    });

    assert.equal(faqList.querySelectorAll('details').length, 0);
    assert.equal(faqList.innerHTML, '');

    // Remounting with empty array stays empty without extra DOM writes
    unmountHome({ root: doc });
    const writesBefore = faqList._innerHtmlWriteCount;
    await mountHome({
      root: doc,
      fetchContent: async () => ({
        ok: true,
        projects: defaultProjects,
        settings: { ...defaultSettings, faqs: [] }
      })
    });
    assert.equal(faqList._innerHtmlWriteCount, writesBefore);
    assert.equal(faqList.querySelectorAll('details').length, 0);

    unmountHome({ root: doc });
  });

  it('preserves static fallback FAQ content on API failure and malformed payloads', async () => {
    // A. Network / HTTP failure
    const failCase = createHomeDomWithStaticFaqs(defaultSettings.faqs);
    await mountHome({
      root: failCase.doc,
      fetchContent: async () => {
        throw new Error('HTTP 500 Internal Server Error');
      }
    });
    assert.equal(failCase.faqList.querySelectorAll('details').length, 6);
    assert.equal(
      failCase.faqList.querySelectorAll('summary')[0].textContent.trim(),
      defaultSettings.faqs[0].question
    );
    unmountHome({ root: failCase.doc });

    // B. Malformed payloads
    const malformedPayloads = [
      null,
      'corrupt-string',
      {},
      { settings: null },
      { settings: {} },
      { settings: { faqs: null } },
      { settings: { faqs: 'broken' } },
      { settings: { faqs: { question: 'not-array' } } },
      { settings: { faqs: [{ question: 'Missing answer' }] } },
      { settings: { faqs: [{ question: 'Valid', answer: 'Valid' }, null] } }
    ];

    for (const payload of malformedPayloads) {
      const malCase = createHomeDomWithStaticFaqs(defaultSettings.faqs);
      await mountHome({
        root: malCase.doc,
        fetchContent: async () => payload
      });
      assert.equal(malCase.faqList.querySelectorAll('details').length, 6, 'Malformed payload must preserve existing 6 FAQs');
      assert.equal(malCase.faqList._innerHtmlWriteCount, 0, 'Malformed payload must not overwrite .faq-list');
      unmountHome({ root: malCase.doc });
    }
  });

  it('enforces idempotency, unmount/remount cleanup, and stale async request cancellation', async () => {
    const { doc, faqList } = createHomeDomWithStaticFaqs(defaultSettings.faqs);

    let fetchCalls = 0;
    const customV1 = [{ question: 'V1 Question', answer: 'V1 Answer' }];
    await mountHome({
      root: doc,
      fetchContent: async () => {
        fetchCalls += 1;
        return { settings: { ...defaultSettings, faqs: customV1 } };
      }
    });
    // Duplicate mount without unmount is a no-op
    await mountHome({
      root: doc,
      fetchContent: async () => {
        fetchCalls += 1;
        return { settings: { ...defaultSettings, faqs: [{ question: 'Should not load', answer: 'No' }] } };
      }
    });
    assert.equal(fetchCalls, 1);
    assert.equal(faqList.querySelectorAll('details').length, 1);
    assert.equal(faqList.querySelector('summary').textContent.trim(), 'V1 Question');

    // Unmount and start a slow mount that gets superseded by unmount
    unmountHome({ root: doc });
    let resolveSlow;
    const slowPromise = new Promise((res) => { resolveSlow = res; });
    const pendingMount = mountHome({
      root: doc,
      fetchContent: () => slowPromise
    });
    unmountHome({ root: doc });
    resolveSlow({ settings: { ...defaultSettings, faqs: [{ question: 'Stale Late FAQ', answer: 'Stale' }] } });
    await pendingMount;
    assert.equal(faqList.querySelector('summary').textContent.trim(), 'V1 Question');

    // Remount with fresh V2 FAQs after navigation back
    const customV2 = [
      { question: 'V2 First', answer: 'Answer 1' },
      { question: 'V2 Second', answer: 'Answer 2' }
    ];
    await mountHome({
      root: doc,
      fetchContent: async () => ({ settings: { ...defaultSettings, faqs: customV2 } })
    });
    assert.equal(faqList.querySelectorAll('details').length, 2);
    assert.deepEqual(
      faqList.querySelectorAll('summary').map((s) => s.textContent.trim()),
      ['V2 First', 'V2 Second']
    );
    unmountHome({ root: doc });
  });
});

// ---------------------------------------------------------------------------
// 3. End-to-End Local Demo Persistence, Save Failure & Server Isolation Tests
// ---------------------------------------------------------------------------
describe('MONDO Phase 03-R1: Local Demo Harness Shared FAQ Persistence & Isolation', () => {
  it('shares demo FAQ edits, additions, removals, save failures, and resets while isolating normal server', async (t) => {
    const previewPort = await getFreePort();
    const previewBase = `http://127.0.0.1:${previewPort}`;

    const normalServer = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => normalServer.once('listening', resolve));
    const normalPort = normalServer.address().port;
    const normalBase = `http://127.0.0.1:${normalPort}`;

    const previewProc = spawn(process.execPath, [path.join(ROOT_DIR, 'scripts', 'local-admin-preview.mjs')], {
      env: { ...process.env, PREVIEW_PORT: String(previewPort) },
      stdio: 'ignore'
    });

    t.after(async () => {
      try { previewProc.kill('SIGKILL'); } catch {}
      await new Promise((resolve) => normalServer.close(resolve));
    });

    // Wait for preview server readiness
    const deadline = Date.now() + 10000;
    let ready = false;
    while (Date.now() < deadline) {
      try {
        const res = await fetch(`${previewBase}/api/v1/load`);
        if (res.ok) {
          ready = true;
          break;
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(ready, true, 'Isolated preview server must boot cleanly');

    // 1. Initial Admin session & Public /api/v1/load share default 6 FAQs
    const initSession = await (await fetch(`${previewBase}/api/v1/session`)).json();
    const initLoadRes = await fetch(`${previewBase}/api/v1/load`);
    assert.equal(initLoadRes.headers.get('cache-control'), 'private, no-cache, no-store, must-revalidate');
    const initLoad = await initLoadRes.json();
    assert.equal(initLoad.ok, true);
    assert.deepEqual(initLoad.settings.faqs, initSession.settings.faqs);
    assert.equal(initLoad.settings.faqs.length, 6);

    // 2. Edit + Add + Remove FAQs and Save via Admin endpoint
    const mutatedSettings = structuredClone(initSession.settings);
    mutatedSettings.faqs[0] = {
      question: 'Demo Edited Question 1?',
      answer: 'Demo Edited Answer 1 & <verified>.'
    };
    mutatedSettings.faqs.splice(5, 1); // remove 6th
    mutatedSettings.faqs.push({
      question: 'Demo Added Question?',
      answer: 'Demo Added Answer.'
    });

    const saveRes = await fetch(`${previewBase}/api/v1/save`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'settings', data: mutatedSettings })
    });
    assert.equal(saveRes.status, 200);

    // 3. Reload public content and verify persistence + rendering
    const afterSaveLoad = await (await fetch(`${previewBase}/api/v1/load`)).json();
    assert.deepEqual(afterSaveLoad.settings.faqs, mutatedSettings.faqs);

    const { doc, faqList } = createHomeDomWithStaticFaqs(defaultSettings.faqs);
    await mountHome({
      root: doc,
      fetchContent: async () => afterSaveLoad
    });
    const renderedQuestions = faqList.querySelectorAll('summary').map((s) => s.textContent.trim());
    assert.equal(renderedQuestions[0], 'Demo Edited Question 1?');
    assert.equal(renderedQuestions[renderedQuestions.length - 1], 'Demo Added Question?');
    assert.equal(renderedQuestions.includes('Can you guarantee performance?'), false);
    unmountHome({ root: doc });

    // 4. Simulate failed save (HTTP 500) -> public FAQs must NOT change
    await fetch(`${previewBase}/preview-api/state`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ simulateFailure: true })
    });

    const failedSettings = structuredClone(mutatedSettings);
    failedSettings.faqs = [{ question: 'Should Never Persist', answer: 'Nope' }];
    const failSaveRes = await fetch(`${previewBase}/api/v1/save`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'settings', data: failedSettings })
    });
    assert.equal(failSaveRes.status, 500);

    const afterFailLoad = await (await fetch(`${previewBase}/api/v1/load`)).json();
    assert.deepEqual(afterFailLoad.settings.faqs, mutatedSettings.faqs);

    // 5. Normal unconfigured local website server remains isolated and fails closed (P06-FIX-A/C)
    const normalLoadRes = await fetch(`${normalBase}/api/v1/load`);
    assert.equal(normalLoadRes.status, 503);
    assert.equal(normalLoadRes.headers.get('cache-control'), 'no-store');
    const normalLoad = await normalLoadRes.json();
    assert.equal(normalLoad.ok, false);
    assert.equal(normalLoad.code, 'PROJECTS_UNAVAILABLE');
    assert.equal(normalLoad.settings, undefined);
    assert.equal(normalLoad.projects, undefined);

    // 6. Reset demo data -> restores default 6 FAQs
    await fetch(`${previewBase}/preview-api/reset`, { method: 'POST' });
    const resetLoad = await (await fetch(`${previewBase}/api/v1/load`)).json();
    assert.deepEqual(resetLoad.settings.faqs, defaultSettings.faqs);
  });
});
