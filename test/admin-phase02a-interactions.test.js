import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createAdminStore, createInitialState } from '../public/js/features/admin/state.js';
import { createAdminApp } from '../public/js/features/admin/admin-app.js';
import { generateDashboardShellHtml } from '../public/js/features/admin/dashboard.js';
import { bindNavigationEvents } from '../public/js/features/admin/navigation.js';
import { renderPackagesTab } from '../public/js/features/admin/packages/packages-tab.js';
import { renderStudioTab } from '../public/js/features/admin/studio/studio-tab.js';
import { renderProjectsTab } from '../public/js/features/admin/projects/projects-tab.js';
import { hasUnsavedProjectChanges } from '../public/js/features/admin/ui/dialogs.js';
import { markDirty, renderSaveBarHtml } from '../public/js/features/admin/ui/form-state.js';
import { defaultSettings } from '../lib/defaults.js';
import { TEST_PROJECTS as defaultProjects } from './fixtures/projects.fixture.js';

function createNode(tag = 'div', attrs = {}) {
  const listeners = new Map();
  const children = [];
  const attrMap = new Map(Object.entries(attrs).map(([k, v]) => [k, String(v)]));

  const node = {
    tagName: tag.toUpperCase(),
    value: attrs.value || '',
    checked: Boolean(attrs.checked),
    disabled: Boolean(attrs.disabled),
    className: attrs.class || '',
    textContent: '',
    _innerHTML: '',
    _queryMap: new Map(),
    _queryAllMap: new Map(),
    _focused: false,
    _listeners: listeners,
    children,

    get innerHTML() {
      return this._innerHTML;
    },
    set innerHTML(val) {
      this._innerHTML = String(val);
      // Match real DOM innerHTML replacement: reset stale child element listeners inside container
      for (const child of this._queryMap.values()) {
        if (child && child._listeners) child._listeners.clear();
      }
      for (const list of this._queryAllMap.values()) {
        for (const child of list) {
          if (child && child._listeners) child._listeners.clear();
        }
      }
    },

    getAttribute(name) {
      return attrMap.has(name) ? attrMap.get(name) : null;
    },
    setAttribute(name, val) {
      attrMap.set(name, String(val));
    },
    removeAttribute(name) {
      attrMap.delete(name);
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    async trigger(type, extra = {}) {
      const list = [...(listeners.get(type) || [])];
      let last;
      for (const fn of list) {
        last = await fn({ preventDefault() {}, target: node, ...extra });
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
    scrollIntoView() {},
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

function withMockGlobals({ confirmResult = true, doc = null }, fn) {
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const confirmCalls = [];

  globalThis.window = {
    confirm(msg) {
      confirmCalls.push(msg);
      return typeof confirmResult === 'function' ? confirmResult(msg) : confirmResult;
    }
  };
  if (doc) {
    globalThis.document = doc;
  }

  return Promise.resolve()
    .then(() => fn(confirmCalls))
    .finally(() => {
      if (prevWindow === undefined) delete globalThis.window;
      else globalThis.window = prevWindow;

      if (prevDocument === undefined) delete globalThis.document;
      else globalThis.document = prevDocument;
    });
}

// =============================================================================
// 1-4. SETTINGS DIRTY-STATE TRACKING (PACKAGES & STUDIO)
// =============================================================================

test('Phase 02A: Packages edit marks only Packages dirty while preserving aggregate dirty state', async () => {
  const settings = structuredClone(defaultSettings);
  const store = createAdminStore({ tab: 'Packages', settings });

  const pkgCard = createNode('article', { 'data-idx': '0' });
  const pkgName = createNode('input');
  pkgCard._queryMap.set('.pkg-name', pkgName);

  const pkgContainer = createNode('div');
  pkgContainer._queryAllMap.set('.package-editor', [pkgCard]);

  const packagesNavBtn = createNode('button', { 'data-tab': 'Packages' });
  const studioNavBtn = createNode('button', { 'data-tab': 'Studio' });
  const saveBar = createNode('div');
  const saveBtn = createNode('button');
  const saveLabel = createNode('span');

  const mockDoc = {
    getElementById: (id) => (id === 'save-settings-btn' ? saveBtn : id === 'save-bar-label' ? saveLabel : null),
    querySelector: (sel) => {
      if (sel === '.admin-save-bar') return saveBar;
      if (sel === '.admin-nav button[data-tab="Packages"]') return packagesNavBtn;
      if (sel === '.admin-nav button[data-tab="Studio"]') return studioNavBtn;
      return null;
    },
    createElement: (tag) => createNode(tag)
  };

  await withMockGlobals({ doc: mockDoc }, async () => {
    renderPackagesTab(pkgContainer, store);
    await pkgName.trigger('input', { target: { value: 'MONDO LAB REVISED' } });

    const s = store.getState();
    assert.equal(s.dirty, true);
    assert.equal(s.dirtySections.Packages, true);
    assert.equal(s.dirtySections.Studio, false);
    assert.equal(s.settings.packages[0].name, 'MONDO LAB REVISED');
    assert.ok(packagesNavBtn.querySelector('.admin-unsaved-tag'));
    assert.equal(studioNavBtn.querySelector('.admin-unsaved-tag'), null);

    const shellHtml = generateDashboardShellHtml(s);
    const pkgIdx = shellHtml.indexOf('data-tab="Packages"');
    const studioIdx = shellHtml.indexOf('data-tab="Studio"');
    const endNavIdx = shellHtml.indexOf('</nav>');
    assert.match(shellHtml.slice(pkgIdx, studioIdx), /admin-unsaved-tag/);
    assert.doesNotMatch(shellHtml.slice(studioIdx, endNavIdx), /admin-unsaved-tag/);
  });
});

test('Phase 02A: Studio edit marks only Studio dirty and save bar tracks section metadata', async () => {
  const settings = structuredClone(defaultSettings);
  const store = createAdminStore({ tab: 'Studio', settings });

  const discordInput = createNode('input');
  const studioContainer = createNode('div');
  studioContainer._queryMap.set('#studio-discord', discordInput);
  studioContainer._queryAllMap.set('[data-faq-idx]', []);
  studioContainer._queryAllMap.set('.remove-faq-btn', []);

  await withMockGlobals({ doc: { getElementById: () => null, querySelector: () => null, createElement: (t) => createNode(t) } }, async () => {
    renderStudioTab(studioContainer, store);
    await discordInput.trigger('input', { target: { value: 'https://discord.gg/mondo-dirty-test' } });

    const s = store.getState();
    assert.equal(s.dirty, true);
    assert.equal(s.dirtySections.Studio, true);
    assert.equal(s.dirtySections.Packages, false);
    assert.equal(s.settings.discordUrl, 'https://discord.gg/mondo-dirty-test');
    assert.equal(s.settings.tagline, defaultSettings.tagline);
    assert.deepEqual(s.settings.services, defaultSettings.services);

    const saveBarHtml = renderSaveBarHtml(s);
    assert.match(saveBarHtml, /data-dirty="true"/);
    assert.match(saveBarHtml, /data-dirty-sections="Studio"/);

    const shellHtml = generateDashboardShellHtml(s);
    const pkgIdx = shellHtml.indexOf('data-tab="Packages"');
    const studioIdx = shellHtml.indexOf('data-tab="Studio"');
    const endNavIdx = shellHtml.indexOf('</nav>');
    assert.doesNotMatch(shellHtml.slice(pkgIdx, studioIdx), /admin-unsaved-tag/);
    assert.match(shellHtml.slice(studioIdx, endNavIdx), /admin-unsaved-tag/);
  });
});

test('Phase 02A: switching tabs preserves unsaved settings, save success clears all dirty indicators, and save failure preserves edits & dirty state', async () => {
  const settings = structuredClone(defaultSettings);
  const store = createAdminStore({ tab: 'Packages', settings });

  // Build navigation DOM mock
  const buildNavRoot = () => {
    const root = createNode('div');
    const pkgBtn = createNode('button', { 'data-tab': 'Packages' });
    const studioBtn = createNode('button', { 'data-tab': 'Studio' });
    const projectsBtn = createNode('button', { 'data-tab': 'Projects' });
    const saveSettingsBtn = createNode('button');
    root._queryAllMap.set('.admin-nav button', [projectsBtn, pkgBtn, studioBtn]);
    root._queryMap.set('#save-settings-btn', saveSettingsBtn);
    return { root, pkgBtn, studioBtn, projectsBtn, saveSettingsBtn };
  };

  await withMockGlobals({ confirmResult: true }, async () => {
    // 1. Dirty Packages, switch to Studio, dirty Studio -> both edits & sections preserved
    store.getState().settings.packages[0].price = '$999';
    markDirty(store, 'Packages');

    let nav = buildNavRoot();
    bindNavigationEvents(nav.root, store, { renderDashboard() {} });
    await nav.studioBtn.trigger('click');

    assert.equal(store.getState().tab, 'Studio');
    assert.equal(store.getState().settings.packages[0].price, '$999');
    assert.equal(store.getState().dirty, true);
    assert.equal(store.getState().dirtySections.Packages, true);
    assert.equal(store.getState().dirtySections.Studio, false);

    store.getState().settings.email = 'studio@mondo.test';
    markDirty(store, 'Studio');
    assert.equal(store.getState().dirtySections.Packages, true);
    assert.equal(store.getState().dirtySections.Studio, true);

    // 2. Failed save preserves edits + dirty flags
    nav = buildNavRoot();
    bindNavigationEvents(nav.root, store, {
      saveSettings: async () => {
        throw new Error('Save network error');
      },
      renderDashboard() {}
    });
    await nav.saveSettingsBtn.trigger('click');

    assert.equal(store.getState().dirty, true);
    assert.equal(store.getState().dirtySections.Packages, true);
    assert.equal(store.getState().dirtySections.Studio, true);
    assert.equal(store.getState().settings.packages[0].price, '$999');
    assert.equal(store.getState().settings.email, 'studio@mondo.test');
    assert.equal(store.getState().error, 'Save network error');

    // 3. Successful save persists full settings payload and clears all section dirty indicators
    let savedPayload = null;
    nav = buildNavRoot();
    bindNavigationEvents(nav.root, store, {
      saveSettings: async (payload) => {
        savedPayload = payload;
        return { success: true };
      },
      renderDashboard() {}
    });
    await nav.saveSettingsBtn.trigger('click');

    assert.equal(savedPayload.packages[0].price, '$999');
    assert.equal(savedPayload.email, 'studio@mondo.test');
    assert.equal(savedPayload.tagline, defaultSettings.tagline);
    assert.deepEqual(savedPayload.services, defaultSettings.services);
    assert.equal(store.getState().dirty, false);
    assert.deepEqual(store.getState().dirtySections, { Packages: false, Studio: false });
    assert.equal(store.getState().error, '');
    assert.match(store.getState().message, /Studio content saved/);
  });
});

// =============================================================================
// 10-12. PROJECT EDITOR GUARDS, SIGN-OUT PROTECTION & RECOVERY
// =============================================================================

test('Phase 02A: Project editor protects unsaved edits on switch, Add Project, close, tab switch, and save failure/success', async () => {
  const projects = structuredClone(defaultProjects);
  const store = createAdminStore({
    tab: 'Projects',
    projects,
    editor: { ...projects[0] }
  });

  function buildProjectsContainer() {
    const container = createNode('div');
    const addBtn = createNode('button', { id: 'add-project-btn' });
    const card0 = createNode('button', { 'data-id': projects[0].id });
    const card1 = createNode('button', { 'data-id': projects[1].id });
    const closeBtn = createNode('button', { id: 'close-editor-btn' });
    const form = createNode('form', { id: 'project-form' });
    const titleInput = createNode('input', { id: 'proj-title' });
    const panel = createNode('section', { id: 'project-editor-panel' });
    panel._queryMap.set('#proj-title', titleInput);

    container._queryMap.set('#add-project-btn', addBtn);
    container._queryMap.set('#close-editor-btn', closeBtn);
    container._queryMap.set('#project-form', form);
    container._queryMap.set('#proj-title', titleInput);
    container._queryMap.set('#project-editor-panel', panel);
    container._queryMap.set(`.admin-project[data-id="${projects[0].id}"]`, card0);
    container._queryAllMap.set('.admin-project', [card0, card1]);

    return { container, addBtn, card0, card1, closeBtn, form, titleInput };
  }

  // Clean close skips confirmation and restores focus
  await withMockGlobals({ confirmResult: false }, async (confirmCalls) => {
    const ui = buildProjectsContainer();
    renderProjectsTab(ui.container, store, {});
    await ui.closeBtn.trigger('click');
    assert.equal(confirmCalls.length, 0, 'Closing clean editor must not prompt confirmation');
    assert.equal(store.getState().editor, null);
    assert.equal(ui.card0._focused, true);
  });

  // Reopen project 0 and make unsaved edits
  store.setEditor({ ...projects[0], title: 'Unsaved Modified Title' });
  assert.equal(hasUnsavedProjectChanges(store.getState()), true);

  await withMockGlobals({ confirmResult: false }, async (confirmCalls) => {
    const ui = buildProjectsContainer();
    renderProjectsTab(ui.container, store, {});

    // 1. Switch project rejected
    await ui.card1.trigger('click');
    assert.equal(store.getState().editor.id, projects[0].id);
    assert.equal(store.getState().editor.title, 'Unsaved Modified Title');

    // 2. Add Project rejected
    await ui.addBtn.trigger('click');
    assert.equal(store.getState().editor.id, projects[0].id);
    assert.equal(store.getState().editor.title, 'Unsaved Modified Title');

    // 3. Close editor rejected
    await ui.closeBtn.trigger('click');
    assert.equal(store.getState().editor.id, projects[0].id);
    assert.equal(store.getState().editor.title, 'Unsaved Modified Title');
    assert.equal(confirmCalls.length, 3);
  });

  // 4. Tab switch while dirty rejected when confirm returns false
  await withMockGlobals({ confirmResult: false }, async (confirmCalls) => {
    const navRoot = createNode('div');
    const packagesBtn = createNode('button', { 'data-tab': 'Packages' });
    navRoot._queryAllMap.set('.admin-nav button', [packagesBtn]);
    bindNavigationEvents(navRoot, store, {});

    await packagesBtn.trigger('click');
    assert.equal(confirmCalls.length, 1);
    assert.equal(store.getState().tab, 'Projects');
    assert.equal(store.getState().editor.title, 'Unsaved Modified Title');
  });

  // 5. Save failure keeps editor & unsaved changes intact and renders error notice
  const noticesEl = createNode('div', { id: 'admin-notices' });
  const mockDoc = {
    getElementById: (id) => (id === 'admin-notices' ? noticesEl : null),
    querySelector: () => null,
    createElement: (t) => createNode(t)
  };
  await withMockGlobals({ doc: mockDoc }, async () => {
    const ui = buildProjectsContainer();
    renderProjectsTab(ui.container, store, {
      saveProject: async () => {
        throw new Error('Project validation failure');
      }
    });

    await ui.form.trigger('submit');
    assert.equal(store.getState().busy, false);
    assert.ok(store.getState().editor, 'Editor must stay open on save failure');
    assert.equal(store.getState().editor.title, 'Unsaved Modified Title');
    assert.equal(store.getState().error, 'Project validation failure');
    assert.match(noticesEl.innerHTML, /Project validation failure/);
  });

  // 6. Save success closes editor, updates project list, and sets confirmation notice
  await withMockGlobals({ doc: mockDoc }, async () => {
    const ui = buildProjectsContainer();
    renderProjectsTab(ui.container, store, {
      saveProject: async (proj) => ({ project: { ...proj } })
    });

    await ui.form.trigger('submit');
    assert.equal(store.getState().busy, false);
    assert.equal(store.getState().editor, null);
    assert.equal(store.getState().projects.find((p) => p.id === projects[0].id).title, 'Unsaved Modified Title');
    assert.match(store.getState().message, /Project saved/);
  });
});

test('Phase 02A: desktop and mobile sign-out buttons block logout when declined with unsaved changes', async () => {
  const buildLogoutRoot = () => {
    const root = createNode('div');
    const desktopOut = createNode('button', { id: 'sign-out-btn' });
    const mobileOut = createNode('button', { id: 'mobile-sign-out-btn' });
    root._queryAllMap.set('.admin-nav button', []);
    root._queryMap.set('#sign-out-btn', desktopOut);
    root._queryMap.set('#mobile-sign-out-btn', mobileOut);
    return { root, desktopOut, mobileOut };
  };

  // Dirty settings block both desktop and mobile sign-out when declined
  const settingsStore = createAdminStore({
    tab: 'Packages',
    settings: structuredClone(defaultSettings)
  });
  markDirty(settingsStore, 'Packages');

  let logoutCalled = 0;
  await withMockGlobals({ confirmResult: false }, async (confirmCalls) => {
    const { root, desktopOut, mobileOut } = buildLogoutRoot();
    bindNavigationEvents(root, settingsStore, {
      adminLogout: async () => {
        logoutCalled++;
      }
    });

    await desktopOut.trigger('click');
    await mobileOut.trigger('click');
    assert.equal(confirmCalls.length, 2);
    assert.equal(logoutCalled, 0);
  });

  // Dirty project editor triggers confirmation and logs out once confirmed
  const projectStore = createAdminStore({
    tab: 'Projects',
    projects: structuredClone(defaultProjects),
    editor: { ...defaultProjects[0], title: 'Unsaved Change' }
  });
  await withMockGlobals({ confirmResult: true }, async (confirmCalls) => {
    const { root, mobileOut } = buildLogoutRoot();
    bindNavigationEvents(root, projectStore, {
      adminLogout: async () => {
        logoutCalled++;
      }
    });

    await mobileOut.trigger('click');
    assert.equal(confirmCalls.length, 1);
    assert.equal(logoutCalled, 1);
  });
});

test('Phase 02A: Admin session recovery preserves unsaved settings across Retry and refreshSession', async () => {
  const customSettings = structuredClone(defaultSettings);
  customSettings.tagline = 'Unsaved Custom Tagline';
  const store = createAdminStore({
    settings: customSettings,
    dirty: true,
    dirtySections: { Packages: false, Studio: true }
  });

  let call = 0;
  const mockApi = {
    async checkSession() {
      call++;
      if (call === 1) {
        const err = new Error('Database timeout');
        err.status = 503;
        throw err;
      }
      return {
        authenticated: true,
        user: { username: 'admin' },
        projects: defaultProjects,
        settings: defaultSettings
      };
    }
  };

  const retryBtn = createNode('button', { id: 'admin-retry-btn' });
  const signoutBtn = createNode('button', { id: 'admin-error-signout-btn' });
  const root = createNode('div');
  root._queryMap.set('#admin-retry-btn', retryBtn);
  root._queryMap.set('#admin-error-signout-btn', signoutBtn);
  root._queryMap.set('.admin-shell', null);
  root._queryMap.set('#admin-notices', createNode('div'));
  root._queryMap.set('#tab-content', createNode('div'));
  root._queryAllMap.set('.admin-nav button', []);

  const app = createAdminApp({
    store,
    apiClient: mockApi,
    getRoot: () => root
  });

  await app.init();
  assert.match(root.innerHTML, /admin-retry-btn/);

  // Retry succeeds and recovers session without discarding dirty Studio edits
  await retryBtn.trigger('click');
  assert.equal(call, 2);
  assert.equal(store.getState().dirty, true);
  assert.equal(store.getState().dirtySections.Studio, true);
  assert.equal(store.getState().settings.tagline, 'Unsaved Custom Tagline');
});
