import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

import { createAdminStore } from '../public/js/features/admin/state.js';
import { createAdminApp } from '../public/js/features/admin/admin-app.js';
import { generateDashboardShellHtml, renderDashboard } from '../public/js/features/admin/dashboard.js';
import { bindNavigationEvents } from '../public/js/features/admin/navigation.js';
import {
  generatePackagesTabHtml,
  renderPackagesTab,
  resolvePackageTab,
  getVisiblePackageEntries
} from '../public/js/features/admin/packages/packages-tab.js';
import { generateStudioTabHtml, renderStudioTab } from '../public/js/features/admin/studio/studio-tab.js';
import { renderPackagesHtml, renderPackageCard } from '../public/js/features/packages/package-toggle.js';
import { settingsSchema } from '../src/schemas/settings.schema.js';
import { defaultSettings } from '../src/config/defaults.js';
import { TEST_PROJECTS as defaultProjects } from './fixtures/projects.fixture.js';
import { defaultSettings as clientDefaultSettings } from '../public/js/shared/defaults.js';

function createNode(tag = 'div', attrs = {}) {
  const listeners = new Map();
  const children = [];
  const attrMap = new Map(Object.entries(attrs).map(([k, v]) => [k, String(v)]));

  const node = {
    tagName: tag.toUpperCase(),
    value: attrs.value ?? '',
    checked: Boolean(attrs.checked),
    disabled: Boolean(attrs.disabled),
    className: attrs.class || '',
    textContent: attrs.textContent || '',
    _innerHTML: '',
    _queryMap: new Map(),
    _queryAllMap: new Map(),
    _focused: false,
    _listeners: listeners,
    children,
    classList: {
      _set: new Set(String(attrs.class || '').split(/\s+/).filter(Boolean)),
      toggle(name, force) {
        if (force === undefined) {
          if (this._set.has(name)) this._set.delete(name);
          else this._set.add(name);
        } else if (force) {
          this._set.add(name);
        } else {
          this._set.delete(name);
        }
        node.className = Array.from(this._set).join(' ');
      },
      contains(name) {
        return this._set.has(name);
      }
    },
    get innerHTML() {
      return this._innerHTML;
    },
    set innerHTML(val) {
      this._innerHTML = String(val);
      if (typeof this._onInnerHtml === 'function') {
        this._onInnerHtml(this._innerHTML);
      }
    },
    getAttribute(name) {
      return attrMap.has(name) ? attrMap.get(name) : null;
    },
    setAttribute(name, val) {
      attrMap.set(name, String(val));
      if (name === 'disabled') this.disabled = true;
    },
    removeAttribute(name) {
      attrMap.delete(name);
      if (name === 'disabled') this.disabled = false;
    },
    hasAttribute(name) {
      return attrMap.has(name);
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    async trigger(type, extra = {}) {
      const list = [...(listeners.get(type) || [])];
      let last;
      for (const fn of list) {
        last = await fn({
          preventDefault() {},
          stopPropagation() {},
          target: node,
          currentTarget: node,
          ...extra
        });
      }
      return last;
    },
    appendChild(child) {
      children.push(child);
      return child;
    },
    focus() {
      this._focused = true;
    },
    setSelectionRange() {},
    querySelector(sel) {
      if (this._queryMap.has(sel)) return this._queryMap.get(sel);
      if (sel === '.admin-unsaved-tag') {
        return children.find((c) => c.className === 'admin-unsaved-tag') || null;
      }
      return null;
    },
    querySelectorAll(sel) {
      return this._queryAllMap.get(sel) || [];
    }
  };
  return node;
}

function unescapeTestHtml(str) {
  return String(str || '')
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function parseAttr(attrText, name) {
  const m = attrText.match(new RegExp(`${name}="([^"]*)"`, 'i'));
  return m ? unescapeTestHtml(m[1]) : null;
}

/**
 * Hydrates a lightweight container mock from generated Packages HTML so
 * real tab clicks, keydown navigation, and card input events execute end-to-end.
 */
function createInteractivePackagesContainer() {
  const container = createNode('div');
  container._onInnerHtml = (html) => {
    container._queryMap = new Map();
    container._queryAllMap = new Map();

    const tabButtons = [];
    const tabMatches = html.matchAll(/<button([^>]*data-package-tab="(one-off|monthly)"[^>]*)>([\s\S]*?)<\/button>/g);
    for (const m of tabMatches) {
      const attrsText = m[1];
      const tabKey = m[2];
      const btn = createNode('button', {
        role: 'tab',
        id: parseAttr(attrsText, 'id') || '',
        'data-package-tab': tabKey,
        'aria-selected': parseAttr(attrsText, 'aria-selected') || 'false',
        tabindex: parseAttr(attrsText, 'tabindex') || '-1'
      });
      btn.textContent = m[3].trim();
      tabButtons.push(btn);
      container._queryMap.set(`[data-package-tab="${tabKey}"]`, btn);
    }
    container._queryAllMap.set('[role="tab"][data-package-tab]', tabButtons);

    const cardNodes = [];
    const articleParts = html.split('<article class="package-editor').slice(1);
    for (const part of articleParts) {
      const block = part.split('</article>')[0];
      const idx = parseAttr(block, 'data-idx');
      const pkgId = parseAttr(block, 'data-package-id');
      const isHighlighted = block.startsWith(' is-highlighted');
      const art = createNode('article', {
        class: `package-editor${isHighlighted ? ' is-highlighted' : ''}`,
        'data-idx': idx,
        'data-package-id': pkgId || ''
      });

      const headingEl = createNode('h3', { class: 'pkg-heading' });
      const headingMatch = block.match(/<h3 class="pkg-heading">([\s\S]*?)<\/h3>/);
      headingEl.textContent = headingMatch ? unescapeTestHtml(headingMatch[1]) : '';

      const highlightedBadge = createNode('span', { class: 'tag tag-featured pkg-badge-highlighted' });
      if (block.includes('pkg-badge-highlighted" hidden')) {
        highlightedBadge.setAttribute('hidden', '');
      }

      const nameVal = (block.match(/<input class="pkg-name" value="([^"]*)"/) || [])[1] || '';
      const subVal = (block.match(/<input class="pkg-subtitle" value="([^"]*)"/) || [])[1] || '';
      const priceVal = (block.match(/<input class="pkg-price" value="([^"]*)"/) || [])[1] || '';
      const cadenceVal = (block.match(/<input class="pkg-cadence" value="([^"]*)"/) || [])[1] || '';
      const featuresVal = (block.match(/<textarea class="pkg-features"[^>]*>([\s\S]*?)<\/textarea>/) || [])[1] || '';
      const highlightedChecked = /<input type="checkbox" class="pkg-highlighted"[^>]*checked/.test(block);

      const nameInput = createNode('input', { value: unescapeTestHtml(nameVal) });
      const subInput = createNode('input', { value: unescapeTestHtml(subVal) });
      const priceInput = createNode('input', { value: unescapeTestHtml(priceVal) });
      const cadenceInput = createNode('input', { value: unescapeTestHtml(cadenceVal) });
      const featuresTextarea = createNode('textarea', { value: unescapeTestHtml(featuresVal) });
      const highlightedCheckbox = createNode('input', { checked: highlightedChecked });

      art._queryMap.set('.pkg-heading', headingEl);
      art._queryMap.set('.pkg-badge-highlighted', highlightedBadge);
      art._queryMap.set('.pkg-name', nameInput);
      art._queryMap.set('.pkg-subtitle', subInput);
      art._queryMap.set('.pkg-price', priceInput);
      art._queryMap.set('.pkg-cadence', cadenceInput);
      art._queryMap.set('.pkg-features', featuresTextarea);
      art._queryMap.set('.pkg-highlighted', highlightedCheckbox);
      cardNodes.push(art);
    }
    container._queryAllMap.set('.package-editor', cardNodes);
  };
  return container;
}

/**
 * Hydrates a lightweight container mock from generated Studio HTML so
 * contact edits, FAQ edits, Add FAQ, and Remove FAQ execute end-to-end.
 */
function createInteractiveStudioContainer() {
  const container = createNode('div');
  container._onInnerHtml = (html) => {
    container._queryMap = new Map();
    container._queryAllMap = new Map();

    const emailVal = (html.match(/id="studio-email"[^>]*value="([^"]*)"/) || [])[1] || '';
    const discordVal = (html.match(/id="studio-discord"[^>]*value="([^"]*)"/) || [])[1] || '';
    const xVal = (html.match(/id="studio-x"[^>]*value="([^"]*)"/) || [])[1] || '';

    const emailInput = createNode('input', { id: 'studio-email', value: unescapeTestHtml(emailVal) });
    const discordInput = createNode('input', { id: 'studio-discord', value: unescapeTestHtml(discordVal) });
    const xInput = createNode('input', { id: 'studio-x', value: unescapeTestHtml(xVal) });
    const addFaqBtn = createNode('button', { id: 'add-faq-btn' });
    if (/id="add-faq-btn"[^>]*disabled/.test(html)) {
      addFaqBtn.setAttribute('disabled', '');
    }

    container._queryMap.set('#studio-email', emailInput);
    container._queryMap.set('#studio-discord', discordInput);
    container._queryMap.set('#studio-x', xInput);
    container._queryMap.set('#add-faq-btn', addFaqBtn);

    const faqRows = [];
    const removeBtns = [];
    const faqQuestions = [];
    const rowParts = html.split('<div class="editor-row" data-faq-idx="').slice(1);
    for (const part of rowParts) {
      const idx = part.split('"')[0];
      const row = createNode('div', { 'data-faq-idx': idx });
      const qVal = (part.match(/<input class="faq-q" value="([^"]*)"/) || [])[1] || '';
      const aVal = (part.match(/<textarea class="faq-a"[^>]*>([\s\S]*?)<\/textarea>/) || [])[1] || '';
      const qInput = createNode('input', { class: 'faq-q', value: unescapeTestHtml(qVal) });
      const aInput = createNode('textarea', { class: 'faq-a', value: unescapeTestHtml(aVal) });
      const removeBtn = createNode('button', { class: 'icon-button remove-faq-btn', 'data-faq-idx': idx });

      row._queryMap.set('.faq-q', qInput);
      row._queryMap.set('.faq-a', aInput);
      faqRows.push(row);
      removeBtns.push(removeBtn);
      faqQuestions.push(qInput);
    }

    container._queryAllMap.set('[data-faq-idx]', faqRows);
    container._queryAllMap.set('.remove-faq-btn', removeBtns);
    container._queryAllMap.set('.faq-q', faqQuestions);
  };
  return container;
}

function withMockGlobals({ doc = null, confirmResult = true }, fn) {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  globalThis.window = {
    confirm: () => confirmResult
  };
  if (doc) {
    globalThis.document = doc;
  }
  return Promise.resolve()
    .then(() => fn())
    .finally(() => {
      if (prevDoc === undefined) delete globalThis.document;
      else globalThis.document = prevDoc;
      if (prevWin === undefined) delete globalThis.window;
      else globalThis.window = prevWin;
    });
}

// =============================================================================
// 1-4. PACKAGES INTERNAL TABS, FILTERING, IDENTITIES & NO TYPE UI IN CARDS
// =============================================================================

test('1 & 2. Packages defaults to One-off (monthly === false) and Monthly filters monthly === true', () => {
  const store = createAdminStore({ tab: 'Packages', settings: structuredClone(defaultSettings) });
  assert.equal(resolvePackageTab(store.getState()), 'one-off');

  const oneOffHtml = generatePackagesTabHtml(store.getState());
  assert.match(oneOffHtml, /id="package-tab-one-off"[^>]*aria-selected="true"/);
  assert.match(oneOffHtml, /id="package-tab-monthly"[^>]*aria-selected="false"/);
  assert.match(oneOffHtml, /role="tabpanel"[^>]*aria-labelledby="package-tab-one-off"/);

  // One-off displays only monthly === false packages
  assert.match(oneOffHtml, /data-package-id="lab"/);
  assert.match(oneOffHtml, /data-package-id="launch"/);
  assert.match(oneOffHtml, /data-package-id="custom"/);
  assert.doesNotMatch(oneOffHtml, /data-package-id="loop"/);
  assert.doesNotMatch(oneOffHtml, /data-package-id="plus"/);
  assert.doesNotMatch(oneOffHtml, /data-package-id="studio"/);

  // Switch to Monthly
  store.setPackageTab('monthly');
  const monthlyHtml = generatePackagesTabHtml(store.getState());
  assert.match(monthlyHtml, /id="package-tab-one-off"[^>]*aria-selected="false"/);
  assert.match(monthlyHtml, /id="package-tab-monthly"[^>]*aria-selected="true"/);
  assert.match(monthlyHtml, /role="tabpanel"[^>]*aria-labelledby="package-tab-monthly"/);

  // Monthly displays only monthly === true packages
  assert.match(monthlyHtml, /data-package-id="loop"/);
  assert.match(monthlyHtml, /data-package-id="plus"/);
  assert.match(monthlyHtml, /data-package-id="studio"/);
  assert.doesNotMatch(monthlyHtml, /data-package-id="lab"/);
  assert.doesNotMatch(monthlyHtml, /data-package-id="launch"/);
  assert.doesNotMatch(monthlyHtml, /data-package-id="custom"/);
});

test('3. All six default packages retain their identities and filtering strictly uses stored monthly boolean', () => {
  const oneOffEntries = getVisiblePackageEntries(defaultSettings.packages, 'one-off');
  const monthlyEntries = getVisiblePackageEntries(defaultSettings.packages, 'monthly');

  assert.deepEqual(
    oneOffEntries.map(({ pkg, idx }) => ({ id: pkg.id, idx })),
    [
      { id: 'lab', idx: 0 },
      { id: 'launch', idx: 1 },
      { id: 'custom', idx: 2 }
    ]
  );
  assert.deepEqual(
    monthlyEntries.map(({ pkg, idx }) => ({ id: pkg.id, idx })),
    [
      { id: 'loop', idx: 3 },
      { id: 'plus', idx: 4 },
      { id: 'studio', idx: 5 }
    ]
  );

  // Interleaved array + misleading names: membership must strictly follow real stored monthly boolean
  const interleaved = [
    { ...defaultSettings.packages[3], id: 'weird-0', name: 'One-off Misnamed Plan', monthly: true },
    { ...defaultSettings.packages[0], id: 'weird-1', name: 'Monthly Misnamed Plan', monthly: false }
  ];
  assert.deepEqual(
    getVisiblePackageEntries(interleaved, 'one-off').map((e) => ({ id: e.pkg.id, idx: e.idx })),
    [{ id: 'weird-1', idx: 1 }]
  );
  assert.deepEqual(
    getVisiblePackageEntries(interleaved, 'monthly').map((e) => ({ id: e.pkg.id, idx: e.idx })),
    [{ id: 'weird-0', idx: 0 }]
  );
});

test('4. No package-type selector, monthly checkbox, or repeated type badge remains inside editor cards', () => {
  for (const packageTab of ['one-off', 'monthly']) {
    const html = generatePackagesTabHtml({ settings: defaultSettings, packageTab });
    assert.doesNotMatch(html, /Show under monthly plans/);
    assert.doesNotMatch(html, /pkg-monthly/);
    assert.doesNotMatch(html, /pkg-badge-monthly/);
    assert.doesNotMatch(html, /<select/i);

    // Content fields + Highlight this package + Price period are preserved
    assert.match(html, /class="pkg-name"/);
    assert.match(html, /class="pkg-subtitle"/);
    assert.match(html, /class="pkg-price"/);
    assert.match(html, /class="pkg-cadence"/);
    assert.match(html, /Price period/);
    assert.match(html, /class="pkg-features"/);
    assert.match(html, /class="pkg-highlighted"/);
    assert.match(html, /Highlight this package/);
  }
});

// =============================================================================
// 5 & 6. PACKAGE TAB SWITCHING, VALUE PRESERVATION & SAVES
// =============================================================================

test('5 & 13. Switching One-off <-> Monthly via click and keyboard does not mark dirty and preserves all edits across tabs', async () => {
  const settings = structuredClone(defaultSettings);
  const store = createAdminStore({ tab: 'Packages', settings });
  const container = createInteractivePackagesContainer();

  await withMockGlobals({ doc: { getElementById: () => null, querySelector: () => null, createElement: (t) => createNode(t) } }, async () => {
    renderPackagesTab(container, store);

    // Clean tab switch via ArrowRight must NOT mark settings dirty
    const oneOffBtn = container.querySelector('[data-package-tab="one-off"]');
    await oneOffBtn.trigger('keydown', { key: 'ArrowRight' });
    assert.equal(store.getState().packageTab, 'monthly');
    assert.equal(store.getState().dirty, false);
    assert.equal(store.getState().saveStatus, 'clean');
    assert.equal(container.querySelector('[data-package-tab="monthly"]')._focused, true);

    // ArrowLeft returns cleanly to One-off
    await container.querySelector('[data-package-tab="monthly"]').trigger('keydown', { key: 'ArrowLeft' });
    assert.equal(store.getState().packageTab, 'one-off');
    assert.equal(store.getState().dirty, false);

    // Edit One-off package (MONDO LAB, idx 0)
    const cardsOneOff = container.querySelectorAll('.package-editor');
    assert.equal(cardsOneOff.length, 3);
    const labName = cardsOneOff[0].querySelector('.pkg-name');
    const labPrice = cardsOneOff[0].querySelector('.pkg-price');
    const labCadence = cardsOneOff[0].querySelector('.pkg-cadence');
    await labName.trigger('input', { target: { value: 'MONDO LAB PRO' } });
    await labPrice.trigger('input', { target: { value: '$1,500' } });
    await labCadence.trigger('input', { target: { value: 'per sprint' } });

    assert.equal(store.getState().dirty, true);
    assert.equal(store.getState().dirtySections.Packages, true);

    // Switch to Monthly and edit MONDO LOOP (idx 3)
    await container.querySelector('[data-package-tab="monthly"]').trigger('click');
    assert.equal(store.getState().packageTab, 'monthly');

    const cardsMonthly = container.querySelectorAll('.package-editor');
    assert.equal(cardsMonthly.length, 3);
    assert.equal(cardsMonthly[0].getAttribute('data-package-id'), 'loop');
    const loopPrice = cardsMonthly[0].querySelector('.pkg-price');
    const loopHighlight = cardsMonthly[0].querySelector('.pkg-highlighted');
    await loopPrice.trigger('input', { target: { value: '$3,200' } });
    await loopHighlight.trigger('change', { target: { checked: true } });

    // Switch back to One-off and verify edited values appear in DOM
    await container.querySelector('[data-package-tab="one-off"]').trigger('click');
    const refreshedOneOffCards = container.querySelectorAll('.package-editor');
    assert.equal(refreshedOneOffCards[0].querySelector('.pkg-name').value, 'MONDO LAB PRO');
    assert.equal(refreshedOneOffCards[0].querySelector('.pkg-price').value, '$1,500');
    assert.equal(refreshedOneOffCards[0].querySelector('.pkg-cadence').value, 'per sprint');

    // Switch back to Monthly and verify Monthly edits survived too
    await container.querySelector('[data-package-tab="monthly"]').trigger('click');
    const refreshedMonthlyCards = container.querySelectorAll('.package-editor');
    assert.equal(refreshedMonthlyCards[0].querySelector('.pkg-price').value, '$3,200');
    assert.equal(refreshedMonthlyCards[0].querySelector('.pkg-highlighted').checked, true);
  });
});

test('6. Saving edits from both package tabs preserves package IDs, array positions, monthly booleans, highlighted flags, and active sub-tab', async () => {
  const settings = structuredClone(defaultSettings);
  const store = createAdminStore({ tab: 'Packages', packageTab: 'monthly', settings });
  const container = createInteractivePackagesContainer();

  await withMockGlobals({ doc: { getElementById: () => null, querySelector: () => null, createElement: (t) => createNode(t) } }, async () => {
    renderPackagesTab(container, store);

    // Edit Monthly package (MONDO STUDIO, index 5)
    const monthlyCards = container.querySelectorAll('.package-editor');
    await monthlyCards[2].querySelector('.pkg-price').trigger('input', { target: { value: '$6,000' } });
    await monthlyCards[2].querySelector('.pkg-highlighted').trigger('change', { target: { checked: true } });

    // Switch to One-off and edit MONDO LAUNCH (index 1)
    await container.querySelector('[data-package-tab="one-off"]').trigger('click');
    const oneOffCards = container.querySelectorAll('.package-editor');
    await oneOffCards[1].querySelector('.pkg-cadence').trigger('input', { target: { value: 'fixed launch scope' } });
    await oneOffCards[1].querySelector('.pkg-highlighted').trigger('change', { target: { checked: false } });

    // Switch back to Monthly before saving to ensure active tab stays 'monthly' after save render
    await container.querySelector('[data-package-tab="monthly"]').trigger('click');

    let savedPayload = null;
    const navRoot = createNode('div');
    const saveBtn = createNode('button');
    navRoot._queryAllMap.set('.admin-nav button', []);
    navRoot._queryMap.set('#save-settings-btn', saveBtn);

    let rerenderCount = 0;
    bindNavigationEvents(navRoot, store, {
      saveSettings: async (payload) => {
        savedPayload = payload;
        return { ok: true };
      },
      renderDashboard() {
        rerenderCount += 1;
      }
    });

    await saveBtn.trigger('click');

    assert.ok(savedPayload, 'saveSettings must receive snapshot payload');
    assert.equal(rerenderCount, 2);
    assert.equal(store.getState().packageTab, 'monthly', 'Active package tab must survive save re-renders');
    assert.equal(store.getState().dirty, false);
    assert.equal(store.getState().saveStatus, 'saved');

    // Schema validation succeeds for complete Settings payload
    assert.equal(settingsSchema.safeParse(savedPayload).success, true);

    // Original IDs, order, and monthly booleans preserved across all 6 packages
    assert.deepEqual(
      savedPayload.packages.map((p) => ({ id: p.id, monthly: p.monthly })),
      [
        { id: 'lab', monthly: false },
        { id: 'launch', monthly: false },
        { id: 'custom', monthly: false },
        { id: 'loop', monthly: true },
        { id: 'plus', monthly: true },
        { id: 'studio', monthly: true }
      ]
    );
    assert.equal(savedPayload.packages[1].cadence, 'fixed launch scope');
    assert.equal(savedPayload.packages[1].highlighted, false);
    assert.equal(savedPayload.packages[5].price, '$6,000');
    assert.equal(savedPayload.packages[5].highlighted, true);
  });
});

// =============================================================================
// 7-12. STUDIO TAB SIMPLIFICATION, HIDDEN FIELDS PRESERVATION & EDITING
// =============================================================================

test('7, 8 & 9. Studio tab renames Studio details to Contact & Social Links and removes tagline and Services editor completely', () => {
  const html = generateStudioTabHtml({ settings: defaultSettings });

  assert.match(html, /<h3>Contact &amp; Social Links<\/h3>/);
  assert.match(html, /<h3>Frequently Asked Questions<\/h3>/);
  assert.doesNotMatch(html, /id="studio-email"/);
  assert.match(html, /id="studio-discord"/);
  assert.match(html, /id="studio-x"/);
  assert.match(html, /id="add-faq-btn"/);

  assert.doesNotMatch(html, /Studio details/);
  assert.doesNotMatch(html, /Home introduction/);
  assert.doesNotMatch(html, /studio-tagline/);
  assert.doesNotMatch(html, /Services/);
  assert.doesNotMatch(html, /SERVICE 01/);
  assert.doesNotMatch(html, /Service name/);
  assert.doesNotMatch(html, /Short introduction/);
  assert.doesNotMatch(html, /Service description/);
  assert.doesNotMatch(html, /srv-title|srv-desc|srv-detail|data-srv-idx/);
});

test('10, 11 & 12. Contact & Social Links and FAQ editing work and preserve custom services and tagline on save', async () => {
  const customSettings = structuredClone(defaultSettings);
  customSettings.tagline = 'Persisted non-editable homepage tagline from DB.';
  customSettings.services = [
    {
      title: 'Custom Persisted Service 1',
      description: 'Custom persisted description 1',
      detail: 'Custom persisted detail 1'
    },
    {
      title: 'Custom Persisted Service 2',
      description: 'Custom persisted description 2',
      detail: 'Custom persisted detail 2'
    }
  ];

  const store = createAdminStore({ tab: 'Studio', settings: customSettings });
  const container = createInteractiveStudioContainer();

  await withMockGlobals({ doc: { getElementById: () => null, querySelector: () => null, createElement: (t) => createNode(t) } }, async () => {
    renderStudioTab(container, store);

    // 11. Contact & Social Links editing (studio-email intentionally retired from UI)
    await container.querySelector('#studio-discord').trigger('input', { target: { value: 'https://discord.gg/mondo-studio' } });
    await container.querySelector('#studio-x').trigger('input', { target: { value: 'https://x.com/mondocreative' } });

    assert.equal(store.getState().dirty, true);
    assert.equal(store.getState().dirtySections.Studio, true);
    assert.equal(store.getState().settings.discordUrl, 'https://discord.gg/mondo-studio');
    assert.equal(store.getState().settings.xUrl, 'https://x.com/mondocreative');

    // 12. FAQ editing, Add FAQ, Remove FAQ, and 16-item cap
    const faqRows = container.querySelectorAll('[data-faq-idx]');
    await faqRows[0].querySelector('.faq-q').trigger('input', { target: { value: 'Updated first question?' } });
    await faqRows[0].querySelector('.faq-a').trigger('input', { target: { value: 'Updated first answer.' } });

    await container.querySelector('#add-faq-btn').trigger('click');
    assert.equal(store.getState().settings.faqs.length, 7);
    assert.equal(container.querySelectorAll('.faq-q')[6]._focused, true);

    await container.querySelectorAll('.remove-faq-btn')[6].trigger('click');
    assert.equal(store.getState().settings.faqs.length, 6);

    // Fill up to 16 FAQs and verify cap disables #add-faq-btn and blocks 17th item
    while (store.getState().settings.faqs.length < 16) {
      await container.querySelector('#add-faq-btn').trigger('click');
    }
    assert.equal(store.getState().settings.faqs.length, 16);
    assert.equal(container.querySelector('#add-faq-btn').disabled, true);
    await container.querySelector('#add-faq-btn').trigger('click');
    assert.equal(store.getState().settings.faqs.length, 16);

    // 10. Save preserves custom services and tagline untouched
    let savedPayload = null;
    const navRoot = createNode('div');
    const saveBtn = createNode('button');
    navRoot._queryAllMap.set('.admin-nav button', []);
    navRoot._queryMap.set('#save-settings-btn', saveBtn);

    bindNavigationEvents(navRoot, store, {
      saveSettings: async (payload) => {
        savedPayload = payload;
        return { ok: true };
      },
      renderDashboard() {}
    });

    await saveBtn.trigger('click');

    assert.equal(settingsSchema.safeParse(savedPayload).success, true);
    assert.equal(savedPayload.tagline, 'Persisted non-editable homepage tagline from DB.');
    assert.deepEqual(savedPayload.services, customSettings.services);
    assert.equal(savedPayload.email, customSettings.email);
    assert.equal(savedPayload.discordUrl, 'https://discord.gg/mondo-studio');
    assert.equal(savedPayload.xUrl, 'https://x.com/mondocreative');
    assert.equal(savedPayload.faqs[0].question, 'Updated first question?');
    assert.equal(savedPayload.faqs[0].answer, 'Updated first answer.');
    assert.equal(savedPayload.faqs.length, 16);
  });
});

// =============================================================================
// 13-15. SAVE SAFETY, RAPID CLICKS, IN-FLIGHT EDITS & SESSION RETRY
// =============================================================================

test('13, 14 & 15. Failed save retains edits, rapid clicks do not double-submit, in-flight edit stays dirty, and Session Retry preserves dirty state + packageTab', async () => {
  const settings = structuredClone(defaultSettings);
  const store = createAdminStore({
    tab: 'Packages',
    packageTab: 'monthly',
    projects: defaultProjects,
    settings
  });

  // Switch Packages -> Studio while dirty and confirm Packages edits survive
  store.getState().settings.packages[4].price = '$4,200';
  store.markSectionDirty('Packages');

  const navRoot = createNode('div');
  const pkgNavBtn = createNode('button', { 'data-tab': 'Packages' });
  const studioNavBtn = createNode('button', { 'data-tab': 'Studio' });
  const saveBtn = createNode('button');
  navRoot._queryAllMap.set('.admin-nav button', [pkgNavBtn, studioNavBtn]);
  navRoot._queryMap.set('#save-settings-btn', saveBtn);

  let saveCalls = 0;
  let resolveSlowSave;

  // 14. Failed save preserves edits and enters error state
  bindNavigationEvents(navRoot, store, {
    saveSettings: async () => {
      throw new Error('Upstream write failure');
    },
    renderDashboard() {}
  });
  await saveBtn.trigger('click');
  assert.equal(store.getState().dirty, true);
  assert.equal(store.getState().saveStatus, 'error');
  assert.equal(store.getState().settings.packages[4].price, '$4,200');
  assert.equal(store.getState().error, 'Upstream write failure');

  // Switch to Studio while dirty, edit contact email
  await studioNavBtn.trigger('click');
  assert.equal(store.getState().tab, 'Studio');
  assert.equal(store.getState().packageTab, 'monthly');
  store.getState().settings.email = 'ops@mondo.studio';
  store.markSectionDirty('Studio');

  // 15. Rapid repeated Save clicks while busy only trigger one save call, and mid-flight edit keeps dirty true
  const navRoot2 = createNode('div');
  const saveBtn2 = createNode('button');
  navRoot2._queryAllMap.set('.admin-nav button', []);
  navRoot2._queryMap.set('#save-settings-btn', saveBtn2);

  bindNavigationEvents(navRoot2, store, {
    saveSettings: () => {
      saveCalls += 1;
      return new Promise((resolve) => {
        resolveSlowSave = resolve;
      });
    },
    renderDashboard() {}
  });

  const firstClick = saveBtn2.trigger('click');
  const secondClick = saveBtn2.trigger('click'); // Rapid repeated click while busy
  assert.equal(saveCalls, 1, 'Rapid repeated Save click must be ignored while save is in flight');
  assert.equal(store.getState().busy, true);

  // Mid-flight edit occurs before save resolves
  store.getState().settings.packages[0].name = 'MONDO LAB MIDFLIGHT';
  store.markSectionDirty('Packages');

  resolveSlowSave({ ok: true });
  await firstClick;
  await secondClick;

  assert.equal(store.getState().busy, false);
  assert.equal(store.getState().dirty, true);
  assert.equal(store.getState().saveStatus, 'dirty');
  assert.match(store.getState().message, /newer edits remain unsaved/);

  // 13. Session Retry preserves dirty edits, dirtySections, and active packageTab
  store.setTab('Packages');
  let sessionCall = 0;
  const mockRoot = createNode('div');
  const retryBtn = createNode('button', { id: 'admin-retry-btn' });
  mockRoot._queryMap.set('#admin-retry-btn', retryBtn);
  mockRoot._queryMap.set('.admin-shell', null);
  mockRoot._queryMap.set('#admin-notices', createNode('div'));
  mockRoot._queryMap.set('#tab-content', createNode('div'));
  mockRoot._queryAllMap.set('.admin-nav button', []);

  const app = createAdminApp({
    store,
    getRoot: () => mockRoot,
    apiClient: {
      async checkSession() {
        sessionCall += 1;
        if (sessionCall === 1) {
          const err = new Error('Temporary disconnect');
          err.status = 503;
          throw err;
        }
        return {
          authenticated: true,
          user: { username: 'admin' },
          projects: defaultProjects,
          settings: structuredClone(defaultSettings)
        };
      }
    }
  });

  await app.init();
  await retryBtn.trigger('click');
  assert.equal(store.getState().dirty, true);
  assert.equal(store.getState().packageTab, 'monthly');
  assert.equal(store.getState().settings.packages[0].name, 'MONDO LAB MIDFLIGHT');
  assert.equal(store.getState().settings.packages[4].price, '$4,200');
  assert.equal(store.getState().settings.email, 'ops@mondo.studio');
});

// =============================================================================
// 16. PUBLIC SERVICES & PACKAGES PARITY + CSS ISOLATION
// =============================================================================

test('16. Public Services and Packages sections and defaults remain unchanged', async () => {
  const indexPath = path.resolve(process.cwd(), 'public/index.html');
  const html = await fs.readFile(indexPath, 'utf8');

  // Public Services section intact
  assert.match(html, /<section id="services" class="section services-section">/);
  assert.match(html, /Game Thumbnails/);
  assert.match(html, /We find the best moment in your game and put it in one picture\./);
  assert.match(html, /Game Trailers/);
  assert.match(html, /30 seconds that show what your game is actually like to play\./);
  assert.match(html, /Thumbnail Testing/);
  assert.match(html, /Run 3 ideas at once and keep the ones players click\./);

  // Public Packages section intact
  assert.match(html, /<section id="packages" class="section packages-section">/);
  assert.match(html, /One-off projects/);
  assert.match(html, /Monthly plans/);
  assert.match(html, /id="packages-grid"/);

  // Defaults parity & public package toggle helpers intact
  assert.deepEqual(clientDefaultSettings, defaultSettings);
  const publicOneOff = renderPackagesHtml(defaultSettings.packages, false);
  const publicMonthly = renderPackagesHtml(defaultSettings.packages, true);
  assert.match(publicOneOff, /MONDO LAB/);
  assert.match(publicOneOff, /MONDO LAUNCH/);
  assert.match(publicOneOff, /YOUR NEXT MOVE/);
  assert.doesNotMatch(publicOneOff, /MONDO LOOP/);
  assert.match(publicMonthly, /MONDO LOOP/);
  assert.match(publicMonthly, /MONDO PLUS/);
  assert.match(publicMonthly, /MONDO STUDIO/);
  assert.doesNotMatch(publicMonthly, /MONDO LAB/);
  assert.match(renderPackageCard(defaultSettings.packages[1], 1, false), /READY TO LAUNCH/);
});
