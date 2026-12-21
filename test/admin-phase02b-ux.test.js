import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

import { createAdminStore } from '../public/js/features/admin/state.js';
import { generateDashboardShellHtml } from '../public/js/features/admin/dashboard.js';
import { bindNavigationEvents } from '../public/js/features/admin/navigation.js';
import { generatePackagesTabHtml, renderPackagesTab } from '../public/js/features/admin/packages/packages-tab.js';
import { generateStudioTabHtml } from '../public/js/features/admin/studio/studio-tab.js';
import {
  isSafePreviewImageUrl,
  getCoverPreviewState,
  generateProjectEditorHtml,
  bindProjectEditorEvents
} from '../public/js/features/admin/projects/project-editor.js';
import { renderSaveBarHtml, resolveSaveStateMeta, markDirty } from '../public/js/features/admin/ui/form-state.js';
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

// =============================================================================
// 1. PROJECT EDITOR STRUCTURE & SAFE COVER PREVIEW
// =============================================================================

test('Project editor uses simplified surface without More options or manual Cover Image URL input and preserves essential IDs', () => {
  const editor = { ...defaultProjects[0], category: 'Thumbnails', video: '' };
  const markup = generateProjectEditorHtml(editor, { projects: defaultProjects, uploading: '', busy: false });

  // No decorative A-D fieldsets and no More options panel or manual image URL field
  assert.doesNotMatch(markup, /class="admin-editor-section"/);
  assert.doesNotMatch(markup, /class="editor-section-code"/);
  assert.doesNotMatch(markup, /id="proj-more-options"/);
  assert.doesNotMatch(markup, /id="proj-slug"/);
  assert.doesNotMatch(markup, /id="proj-order"/);
  assert.doesNotMatch(markup, /id="proj-featured"/);
  assert.doesNotMatch(markup, /id="proj-concept"/);
  assert.doesNotMatch(markup, /id="proj-objective"/);
  assert.doesNotMatch(markup, /id="proj-hook"/);
  assert.doesNotMatch(markup, /id="proj-role"/);
  assert.doesNotMatch(markup, /id="proj-image"/);

  // Conditional video hidden when category != Trailers & no video
  assert.match(markup, /id="proj-video-field"[^>]*hidden/);

  // Trailers category or attached video shows Trailer video field
  const trailerMarkup = generateProjectEditorHtml(
    { ...editor, category: 'Trailers', video: '' },
    { projects: defaultProjects, uploading: '', busy: false }
  );
  assert.doesNotMatch(trailerMarkup, /id="proj-video-field"[^>]*hidden/);

  const attachedVideoMarkup = generateProjectEditorHtml(
    { ...editor, category: 'Thumbnails', video: 'https://cdn.example.com/reel.mp4' },
    { projects: defaultProjects, uploading: '', busy: false }
  );
  assert.doesNotMatch(attachedVideoMarkup, /id="proj-video-field"[^>]*hidden/);

  for (const id of [
    'project-editor-panel',
    'close-editor-btn',
    'cancel-editor-btn',
    'project-form',
    'proj-title',
    'proj-category',
    'upload-image-btn',
    'upload-image-input',
    'proj-image-preview',
    'proj-image-status',
    'proj-video-field',
    'proj-video',
    'upload-video-input',
    'proj-desc',
    'proj-published',
    'save-proj-btn'
  ]) {
    assert.ok(markup.includes(`id="${id}"`), `Missing preserved ID: ${id}`);
  }

  const uploadingMarkup = generateProjectEditorHtml(editor, {
    projects: defaultProjects,
    uploading: 'image',
    busy: false
  });
  assert.match(uploadingMarkup, /Uploading cover image…/);
  assert.match(uploadingMarkup, /aria-busy="true"/);
});

test('Project editor preserves hidden optional values and existing slug when editing title', async () => {
  const existing = {
    ...defaultProjects[0],
    title: 'Rainbow Orchard',
    slug: 'rainbow-orchard',
    category: 'Thumbnails',
    video: '',
    featured: true,
    concept: true,
    order: 4,
    objective: 'Stored objective',
    hook: 'Stored hook',
    role: 'Stored role'
  };
  const store = createAdminStore({
    projects: [existing],
    editor: { ...existing }
  });

  const container = createNode('div');
  const titleInput = createNode('input', { value: existing.title });
  const categorySelect = createNode('select', { value: 'Thumbnails' });
  const videoField = createNode('div', { hidden: '' });
  const form = createNode('form');

  container._queryMap.set('#proj-title', titleInput);
  container._queryMap.set('#proj-category', categorySelect);
  container._queryMap.set('#proj-video-field', videoField);
  container._queryMap.set('#project-form', form);

  let savedPayload = null;
  bindProjectEditorEvents(container, store, () => {}, {
    saveProject: async (proj) => {
      savedPayload = { ...proj };
      return { project: savedPayload };
    }
  });

  // Renaming existing project preserves its stored slug and hidden optional fields
  titleInput.value = 'Rainbow Orchard Renamed';
  await titleInput.trigger('input');
  assert.equal(store.getState().editor.slug, 'rainbow-orchard');

  // Switching category toggles video field visibility without clearing state
  categorySelect.value = 'Trailers';
  await categorySelect.trigger('change');
  assert.equal(videoField.hasAttribute('hidden'), false);
  categorySelect.value = 'Thumbnails';
  await categorySelect.trigger('change');
  assert.equal(videoField.hasAttribute('hidden'), true);

  await form.trigger('submit');
  assert.equal(savedPayload.title, 'Rainbow Orchard Renamed');
  assert.equal(savedPayload.slug, 'rainbow-orchard');
  assert.equal(savedPayload.featured, true);
  assert.equal(savedPayload.concept, true);
  assert.equal(savedPayload.order, 4);
  assert.equal(savedPayload.objective, 'Stored objective');
  assert.equal(savedPayload.hook, 'Stored hook');
  assert.equal(savedPayload.role, 'Stored role');
});

test('bindProjectEditorEvents blocks published Trailers submit without video and surfaces validation notice', async () => {
  const store = createAdminStore({
    projects: [...defaultProjects],
    editor: {
      id: 'proj-trailer-test',
      title: 'Trailer Draft',
      slug: 'trailer-draft',
      category: 'Trailers',
      image: '/assets/orchard-upgrade.webp',
      video: '',
      description: 'Valid description.',
      published: true,
      featured: false,
      concept: false,
      order: 6,
      objective: '',
      hook: '',
      role: ''
    }
  });

  const container = createNode('div');
  const form = createNode('form');
  const videoInput = createNode('input', { value: '' });
  let focusedVideo = false;
  videoInput.focus = () => {
    focusedVideo = true;
  };
  let saveCalled = false;

  container._queryMap.set('#project-form', form);
  container._queryMap.set('#proj-video', videoInput);

  bindProjectEditorEvents(container, store, () => {}, {
    saveProject: async () => {
      saveCalled = true;
      return { project: store.getState().editor };
    }
  });

  await form.trigger('submit');
  assert.equal(saveCalled, false);
  assert.equal(store.getState().error, 'Published trailers need a video.');
  assert.equal(focusedVideo, true);
  assert.notEqual(store.getState().editor, null);
});

test('isSafePreviewImageUrl and getCoverPreviewState accept valid paths/HTTPS URLs and reject unsafe schemes', () => {
  assert.equal(isSafePreviewImageUrl('/assets/1-launch-storm.jpg'), true);
  assert.equal(isSafePreviewImageUrl('/media/thumb_01.webp'), true);
  assert.equal(isSafePreviewImageUrl('https://cdn.example.com/covers/key-art.png'), true);

  assert.equal(isSafePreviewImageUrl(''), false);
  assert.equal(isSafePreviewImageUrl('http://insecure.example.com/cover.jpg'), false);
  assert.equal(isSafePreviewImageUrl('https://user:pass@cdn.example.com/cover.jpg'), false);
  assert.equal(isSafePreviewImageUrl('javascript:alert(1)'), false);
  assert.equal(isSafePreviewImageUrl('data:text/html,<script>alert(1)</script>'), false);

  const emptyState = getCoverPreviewState('');
  assert.equal(emptyState.status, 'empty');

  const invalidState = getCoverPreviewState('javascript:alert(1)');
  assert.equal(invalidState.status, 'invalid');
  assert.equal(invalidState.url, '');

  const validState = getCoverPreviewState('/assets/cover.webp');
  assert.equal(validState.status, 'ready');
  assert.equal(validState.url, '/assets/cover.webp');
});

test('bindProjectEditorEvents auto-generates unique slug for new project and handles broken image error cleanly', async () => {
  const store = createAdminStore({
    projects: [...defaultProjects],
    editor: {
      id: 'new-proj-1',
      title: '',
      slug: '',
      category: 'Thumbnails',
      image: '/assets/existing.jpg',
      video: '',
      description: '',
      published: false,
      featured: false,
      concept: false,
      order: 5,
      objective: '',
      hook: '',
      role: ''
    }
  });

  const container = createNode('div');
  const titleInput = createNode('input', { value: '' });
  const previewBox = createNode('div', { 'data-preview-status': 'ready' });
  const previewImg = createNode('img', { src: '/assets/existing.jpg' });
  const previewFallback = createNode('div', { hidden: '' });
  const previewMsg = createNode('span');

  container._queryMap.set('#proj-title', titleInput);
  container._queryMap.set('#proj-image-preview-box', previewBox);
  container._queryMap.set('#proj-image-preview', previewImg);
  container._queryMap.set('#proj-image-preview-fallback', previewFallback);
  container._queryMap.set('#proj-image-preview-msg', previewMsg);

  bindProjectEditorEvents(container, store, () => {});

  // Typing new project title colliding with existing "Rainbow Orchard" produces unique slug "rainbow-orchard-2"
  titleInput.value = 'Rainbow Orchard';
  await titleInput.trigger('input');
  assert.equal(store.getState().editor.slug, 'rainbow-orchard-2');

  // Broken image event falls back gracefully
  await previewImg.trigger('error');
  assert.equal(previewBox.getAttribute('data-preview-status'), 'error');
  assert.equal(previewImg.hasAttribute('hidden'), true);
  assert.equal(previewFallback.hasAttribute('hidden'), false);
  assert.match(previewMsg.textContent, /Could not load cover preview/);
});

// =============================================================================
// 2. SAVE BAR STATES, NON-OVERLAPPING PLACEMENT & RAPID MID-SAVE EDITS
// =============================================================================

test('resolveSaveStateMeta and renderSaveBarHtml cover all five explicit static save states', () => {
  const cleanMeta = resolveSaveStateMeta({ dirty: false, busy: false, saveStatus: 'clean' });
  assert.equal(cleanMeta.key, 'clean');
  assert.equal(cleanMeta.badge, 'All changes saved');

  const dirtyMeta = resolveSaveStateMeta({ dirty: true, busy: false, saveStatus: 'dirty' });
  assert.equal(dirtyMeta.key, 'dirty');
  assert.equal(dirtyMeta.badge, 'Unsaved changes');

  const savingMeta = resolveSaveStateMeta({ dirty: true, busy: true, saveStatus: 'dirty' });
  assert.equal(savingMeta.key, 'saving');
  assert.equal(savingMeta.badge, 'Saving');

  const savedMeta = resolveSaveStateMeta({ dirty: false, busy: false, saveStatus: 'saved' });
  assert.equal(savedMeta.key, 'saved');
  assert.equal(savedMeta.badge, 'Saved successfully');

  const errorMeta = resolveSaveStateMeta({ dirty: true, busy: false, saveStatus: 'error' });
  assert.equal(errorMeta.key, 'error');
  assert.equal(errorMeta.badge, 'Save failed');

  const errorHtml = renderSaveBarHtml({ tab: 'Studio', dirty: true, busy: false, saveStatus: 'error' });
  assert.match(errorHtml, /data-save-state="error"/);
  assert.match(errorHtml, /Save failed/);

  const savedHtml = renderSaveBarHtml({ tab: 'Packages', dirty: false, busy: false, saveStatus: 'saved' });
  assert.match(savedHtml, /data-save-state="saved"/);
  assert.match(savedHtml, /Saved successfully/);
});

test('generateDashboardShellHtml places admin-save-bar before tab-content to avoid overlaying inputs', () => {
  const shellHtml = generateDashboardShellHtml({
    tab: 'Packages',
    projects: defaultProjects,
    settings: defaultSettings,
    dirty: false,
    dirtySections: { Packages: false, Studio: false },
    busy: false
  });

  const saveBarIdx = shellHtml.indexOf('class="admin-save-bar"');
  const tabContentIdx = shellHtml.indexOf('id="tab-content"');
  assert.ok(saveBarIdx !== -1 && tabContentIdx !== -1);
  assert.ok(saveBarIdx < tabContentIdx, 'Save bar should render cleanly above #tab-content in document flow');
  assert.ok(shellHtml.includes('id="save-settings-secondary-btn"'));
});

test('In-flight save snapshots settings and preserves dirty state when user edits before save resolves', async () => {
  const settings = structuredClone(defaultSettings);
  const store = createAdminStore({
    tab: 'Studio',
    projects: defaultProjects,
    settings
  });

  let resolveSave;
  let capturedPayload = null;
  const root = createNode('div');
  const saveBtn = createNode('button');
  root._queryMap.set('#save-settings-btn', saveBtn);

  bindNavigationEvents(root, store, {
    saveSettings(payload) {
      capturedPayload = payload;
      return new Promise((resolve) => {
        resolveSave = resolve;
      });
    },
    renderDashboard() {}
  });

  // 1st edit marks Studio dirty
  store.getState().settings.tagline = 'Initial updated tagline';
  markDirty(store, 'Studio');
  assert.equal(store.getState().settingsVersion, 1);

  // Trigger save while in flight
  const savePromise = saveBtn.trigger('click');
  assert.equal(store.getState().busy, true);
  assert.equal(capturedPayload.tagline, 'Initial updated tagline');

  // Rapid edit occurs while save is in flight
  store.getState().settings.tagline = 'Second rapid tagline edit';
  markDirty(store, 'Packages');
  assert.equal(store.getState().settingsVersion, 2);

  resolveSave({ ok: true });
  await savePromise;

  assert.equal(store.getState().busy, false);
  assert.equal(store.getState().dirty, true, 'Dirty flag must remain true when edits happened during flight');
  assert.equal(store.getState().saveStatus, 'dirty');
  assert.equal(store.getState().dirtySections.Packages, true);
  assert.match(store.getState().message, /newer edits remain unsaved/);
});

test('Failed settings save preserves dirty edits and switches saveStatus to error', async () => {
  const settings = structuredClone(defaultSettings);
  const store = createAdminStore({
    tab: 'Packages',
    projects: defaultProjects,
    settings
  });

  const root = createNode('div');
  const saveBtn = createNode('button');
  root._queryMap.set('#save-settings-btn', saveBtn);

  bindNavigationEvents(root, store, {
    async saveSettings() {
      throw new Error('Gateway timeout');
    },
    renderDashboard() {}
  });

  store.getState().settings.packages[0].price = '$1,999';
  markDirty(store, 'Packages');

  await saveBtn.trigger('click');

  assert.equal(store.getState().busy, false);
  assert.equal(store.getState().dirty, true);
  assert.equal(store.getState().dirtySections.Packages, true);
  assert.equal(store.getState().saveStatus, 'error');
  assert.equal(store.getState().settings.packages[0].price, '$1,999');
  assert.equal(store.getState().error, 'Gateway timeout');
});

// =============================================================================
// 3. PACKAGES & STUDIO ACCESSIBILITY / STRUCTURE REFINEMENTS
// =============================================================================

test('Packages and Studio markup preserve core headings, limits, and section structure', () => {
  const pkgsHtml = generatePackagesTabHtml({ settings: defaultSettings });
  assert.match(pkgsHtml, /One-off/);
  assert.match(pkgsHtml, /Monthly/);
  assert.match(pkgsHtml, /Package 1/);
  assert.doesNotMatch(pkgsHtml, /Show under monthly plans/);
  assert.match(pkgsHtml, /Highlight this package/);

  const studioHtml = generateStudioTabHtml({ settings: defaultSettings });
  assert.match(studioHtml, /Contact &amp; Social Links/);
  assert.doesNotMatch(studioHtml, /Studio details/);
  assert.doesNotMatch(studioHtml, /Home introduction/);
  assert.doesNotMatch(studioHtml, /studio-tagline/);
  assert.doesNotMatch(studioHtml, /<h3>Services<\/h3>/);
  assert.doesNotMatch(studioHtml, /SERVICE 01/);
  assert.match(studioHtml, /Frequently Asked Questions/);
  assert.match(studioHtml, /6 \/ 16/);
  assert.match(studioHtml, /QUESTION 01/);

  const pkgContainer = createNode('div');
  const pkgStore = createAdminStore({ tab: 'Packages', settings: structuredClone(defaultSettings) });
  renderPackagesTab(pkgContainer, pkgStore);
  assert.ok(pkgContainer.innerHTML.includes('package-admin-grid'));
});

test('Admin CSS maintains zero-motion contract, non-sticky save bar, Visual Calm R1 palette, Inter-only typography, and strict .admin-page isolation', async () => {
  const cssPath = path.resolve(process.cwd(), 'public/css/pages/admin.css');
  const css = await fs.readFile(cssPath, 'utf8');

  // Save bar must not revert to floating sticky positioning over inputs
  const saveBarMatch = css.match(/\.admin-save-bar\s*\{[^}]*\}/);
  assert.ok(saveBarMatch, '.admin-save-bar rule must exist');
  assert.doesNotMatch(saveBarMatch[0], /position:\s*sticky/i);
  assert.match(saveBarMatch[0], /position:\s*static/i);

  // Visual Calm / Charcoal Surface neutral palette tokens
  assert.match(css, /#0B0D0F/i);
  assert.match(css, /#121416/i);
  assert.match(css, /#0D0F11/i);
  assert.match(css, /#F5F7FA/i);
  assert.match(css, /#A4ABB4/i);
  assert.match(css, /#16181A/i);
  assert.match(css, /#1A1D21/i);

  // Inter-only typography without metrics or inbox selectors
  assert.doesNotMatch(css, /Orbitron/i);
  assert.doesNotMatch(css, /\.admin-metrics/);
  assert.doesNotMatch(css, /\.inbox-toolbar|\.enquiry-summary|\.enquiry-detail/);

  // Strict .admin-page selector scoping across admin.css (including inside @media blocks, skipping @keyframes stops)
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const collectSelectors = (input) => {
    const selectors = [];
    let i = 0;
    while (i < input.length) {
      const openIdx = input.indexOf('{', i);
      if (openIdx === -1) break;
      const prelude = input.slice(i, openIdx).trim();
      let depth = 1;
      let j = openIdx + 1;
      while (j < input.length && depth > 0) {
        if (input[j] === '{') depth++;
        else if (input[j] === '}') depth--;
        j++;
      }
      const body = input.slice(openIdx + 1, j - 1);
      if (prelude.startsWith('@keyframes')) {
        // Keyframe stop blocks (0%, 100%) are scoped by the keyframe name itself
      } else if (prelude.startsWith('@media') || prelude.startsWith('@supports')) {
        selectors.push(...collectSelectors(body));
      } else if (prelude) {
        selectors.push(...prelude.split(',').map((s) => s.trim()).filter(Boolean));
      }
      i = j;
    }
    return selectors;
  };
  for (const sel of collectSelectors(stripped)) {
    assert.ok(
      sel.includes('.admin-page'),
      `Selector in admin.css must be strictly scoped to .admin-page: "${sel}"`
    );
  }
});
