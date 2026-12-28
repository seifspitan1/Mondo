import test from 'node:test';
import assert from 'node:assert/strict';

import { TEST_PROJECTS as defaultProjects } from './fixtures/projects.fixture.js';
import { reorderProjects } from '../src/services/project.service.js';
import { createAdminStore } from '../public/js/features/admin/state.js';
import {
  generateProjectsTabHtml,
  renderProjectsTab,
  resetReorderLock
} from '../public/js/features/admin/projects/projects-tab.js';
import {
  generateProjectEditorHtml,
  bindProjectEditorEvents,
  generateUniqueProjectSlug
} from '../public/js/features/admin/projects/project-editor.js';
import {
  uploadProjectMedia,
  validateSelectedMediaFile
} from '../public/js/features/admin/projects/project-upload.js';
import { hasUnsavedProjectChanges } from '../public/js/features/admin/ui/dialogs.js';
import { renderProject } from '../public/js/features/project/project-page.js';
import { renderProjectCard } from '../public/js/features/work/card.js';

function createNode(tag = 'div', attrs = {}) {
  const listeners = new Map();
  const attributes = new Map(Object.entries(attrs).map(([k, v]) => [k, String(v)]));
  const queryMap = new Map();
  const queryAllMap = new Map();
  const children = [];

  const node = {
    tagName: tag.toUpperCase(),
    value: attrs.value ?? '',
    checked: Boolean(attrs.checked),
    disabled: Boolean(attrs.disabled),
    files: attrs.files || [],
    innerHTML: '',
    textContent: '',
    dataset: {},
    children,
    _focused: false,
    _queryMap: queryMap,
    _queryAllMap: queryAllMap,
    focus() {
      this._focused = true;
    },
    scrollIntoView() { },
    getAttribute(name) {
      return attributes.has(name) ? attributes.get(name) : null;
    },
    setAttribute(name, val) {
      attributes.set(name, String(val));
      if (name === 'disabled') this.disabled = true;
    },
    removeAttribute(name) {
      attributes.delete(name);
      if (name === 'disabled') this.disabled = false;
    },
    hasAttribute(name) {
      return attributes.has(name);
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    async trigger(type, eventInit = {}) {
      const fns = [...(listeners.get(type) || [])];
      const ev = {
        target: node,
        currentTarget: node,
        preventDefault() {
          this.defaultPrevented = true;
        },
        stopPropagation() {
          this.propagationStopped = true;
        },
        ...eventInit
      };
      for (const fn of fns) {
        await fn(ev);
      }
      return ev;
    },
    querySelector(sel) {
      return queryMap.get(sel) || null;
    },
    querySelectorAll(sel) {
      return queryAllMap.get(sel) || [];
    }
  };

  return node;
}

function buildReorderTestDom(store) {
  const container = createNode('div');
  const projects = store.getState().projects;
  const isReorderDisabled = Boolean(store.getState().reordering || store.getState().busy);

  const cardButtons = [];
  const reorderButtons = [];

  projects.forEach((p, idx) => {
    const cardBtn = createNode('button', { 'data-id': p.id });
    cardButtons.push(cardBtn);
    container._queryMap.set(`.admin-project[data-id="${p.id}"]`, cardBtn);

    const upBtn = createNode('button', {
      'data-id': p.id,
      'data-reorder-dir': 'up'
    });
    Object.defineProperty(upBtn, 'disabled', {
      get() {
        const s = store.getState();
        const idxNow = s.projects.findIndex((x) => x.id === p.id);
        return Boolean(idxNow === 0 || s.reordering || s.busy);
      }
    });

    const downBtn = createNode('button', {
      'data-id': p.id,
      'data-reorder-dir': 'down'
    });
    Object.defineProperty(downBtn, 'disabled', {
      get() {
        const s = store.getState();
        const idxNow = s.projects.findIndex((x) => x.id === p.id);
        return Boolean(idxNow === s.projects.length - 1 || s.reordering || s.busy);
      }
    });

    reorderButtons.push(upBtn, downBtn);
    container._queryMap.set(`.admin-reorder-btn[data-id="${p.id}"][data-reorder-dir="up"]`, upBtn);
    container._queryMap.set(`.admin-reorder-btn[data-id="${p.id}"][data-reorder-dir="down"]`, downBtn);
  });

  container._queryAllMap.set('.admin-project', cardButtons);
  container._queryAllMap.set('.admin-reorder-btn', reorderButtons);

  return { container, cardButtons, reorderButtons };
}

// =============================================================================
// TEST 1, 2, 3: SLUG GENERATION/PRESERVATION & LEGACY FIELD COMPATIBILITY
// =============================================================================

test('1. Existing project edits preserve its slug even when title changes', async () => {
  const existing = { ...defaultProjects[0], slug: 'rainbow-orchard', title: 'Rainbow Orchard' };
  const store = createAdminStore({
    projects: [existing],
    editor: { ...existing }
  });

  const container = createNode('div');
  const titleInput = createNode('input', { value: existing.title });
  const form = createNode('form');
  container._queryMap.set('#proj-title', titleInput);
  container._queryMap.set('#project-form', form);

  let savedProject = null;
  bindProjectEditorEvents(container, store, () => { }, {
    saveProject: async (payload) => {
      savedProject = { ...payload };
      return { project: savedProject };
    }
  });

  titleInput.value = 'Completely Different Project Name';
  await titleInput.trigger('input');
  assert.equal(store.getState().editor.slug, 'rainbow-orchard');

  await form.trigger('submit');
  assert.ok(savedProject);
  assert.equal(savedProject.title, 'Completely Different Project Name');
  assert.equal(savedProject.slug, 'rainbow-orchard');
});

test('2. New project receives a valid unique slug automatically', async () => {
  assert.equal(generateUniqueProjectSlug('Solar Odyssey', defaultProjects), 'solar-odyssey');
  // Colliding with existing 'rainbow-orchard' produces 'rainbow-orchard-2'
  assert.equal(generateUniqueProjectSlug('Rainbow Orchard', defaultProjects), 'rainbow-orchard-2');
  // Fallback when title has only symbols
  assert.equal(generateUniqueProjectSlug('!!!', defaultProjects), 'project');

  const store = createAdminStore({
    projects: [...defaultProjects],
    editor: {
      id: 'new-project-id',
      slug: '',
      title: '',
      category: 'Thumbnails',
      image: '/assets/orchard-upgrade.webp',
      video: '',
      description: 'New description',
      objective: '',
      hook: '',
      role: 'Creative direction · GFX',
      published: false,
      featured: false,
      concept: false,
      order: 5
    }
  });

  const container = createNode('div');
  const titleInput = createNode('input', { value: '' });
  const form = createNode('form');
  container._queryMap.set('#proj-title', titleInput);
  container._queryMap.set('#project-form', form);

  let savedProject = null;
  bindProjectEditorEvents(container, store, () => { }, {
    saveProject: async (payload) => {
      savedProject = { ...payload };
      return { project: savedProject };
    }
  });

  titleInput.value = 'Rainbow Orchard';
  await titleInput.trigger('input');
  assert.equal(store.getState().editor.slug, 'rainbow-orchard-2');

  await form.trigger('submit');
  assert.ok(savedProject);
  assert.equal(savedProject.slug, 'rainbow-orchard-2');
  assert.match(savedProject.slug, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
});

test('3. Removing obsolete fields from UI does not destroy legacy project data on save', async () => {
  const legacyRecord = {
    ...defaultProjects[0],
    featured: true,
    concept: true,
    order: 2,
    objective: 'Legacy objective preserved',
    hook: 'Legacy hook preserved',
    role: 'Legacy role preserved'
  };
  const store = createAdminStore({
    projects: [legacyRecord],
    editor: { ...legacyRecord }
  });

  const container = createNode('div');
  const descInput = createNode('textarea', { value: legacyRecord.description });
  const form = createNode('form');
  container._queryMap.set('#proj-desc', descInput);
  container._queryMap.set('#project-form', form);

  let savedPayload = null;
  bindProjectEditorEvents(container, store, () => { }, {
    saveProject: async (payload) => {
      savedPayload = { ...payload };
      return { project: savedPayload };
    }
  });

  descInput.value = 'Updated main description only.';
  await descInput.trigger('input');
  await form.trigger('submit');

  assert.ok(savedPayload);
  assert.equal(savedPayload.description, 'Updated main description only.');
  assert.equal(savedPayload.featured, true);
  assert.equal(savedPayload.concept, true);
  assert.equal(savedPayload.order, 2);
  assert.equal(savedPayload.objective, 'Legacy objective preserved');
  assert.equal(savedPayload.hook, 'Legacy hook preserved');
  assert.equal(savedPayload.role, 'Legacy role preserved');
});

// =============================================================================
// TEST 4 & 5: PUBLIC PROJECT PAGE SIMPLIFICATION & FUNCTIONAL PRESERVATION
// =============================================================================

test('4 & 5. Public project page removes obsolete fact/concept sections while keeping title, cover, description, CTA, and related links functional', () => {
  const elements = {
    'project-intro-wrap': { innerHTML: '' },
    'project-media': {
      innerHTML: '',
      firstElementChild: null,
      querySelector: () => null
    },
    'project-story': { innerHTML: '' },
    'explore-grid': { innerHTML: '' }
  };
  const mockRoot = {
    title: '',
    getElementById: (id) => elements[id] || null,
    querySelector: (sel) => (sel.startsWith('#') ? elements[sel.slice(1)] || null : null)
  };

  const target = {
    ...defaultProjects[0],
    concept: true,
    objective: 'Should not appear on public page',
    hook: 'Should not appear on public page',
    role: 'Should not appear on public page'
  };

  renderProject(target, defaultProjects, { root: mockRoot, trackEvent: () => { } });

  const introHtml = elements['project-intro-wrap'].innerHTML;
  const mediaHtml = elements['project-media'].innerHTML;
  const storyHtml = elements['project-story'].innerHTML;
  const exploreHtml = elements['explore-grid'].innerHTML;

  // Removed obsolete public presentations
  assert.doesNotMatch(introHtml, /CONCEPT PROJECT/);
  assert.doesNotMatch(introHtml, /outline-tag/);
  assert.doesNotMatch(storyHtml, /The objective/);
  assert.doesNotMatch(storyHtml, /The hook/);
  assert.doesNotMatch(storyHtml, /Creative scope/);
  assert.doesNotMatch(storyHtml, /Should not appear on public page/);
  assert.doesNotMatch(storyHtml, /concept-note/);
  assert.doesNotMatch(storyHtml, /project-facts/);
  assert.doesNotMatch(exploreHtml, /concept-label/);

  // Preserved functional elements (header contact button intentionally removed from project detail intro)
  assert.match(introHtml, /Rainbow Orchard/);
  assert.match(introHtml, /THUMBNAILS/);
  assert.match(introHtml, /href="\/#work"/);
  assert.doesNotMatch(introHtml, /href="\/start/);
  assert.doesNotMatch(introHtml, /href="\/#contact-mondo"/);
  assert.match(mediaHtml, /src="\/assets\/rainbow-orchard\.webp"/);
  assert.match(storyHtml, /THE IDEA/);
  assert.ok(storyHtml.includes(target.description));
  assert.match(exploreHtml, /data-slug="cat-battle"/);

  // Portfolio card also omits concept badge and retired project links (FIX-03)
  const cardHtml = renderProjectCard(target, 0);
  assert.doesNotMatch(cardHtml, /concept-label/);
  assert.match(cardHtml, /<article class="project-card" data-slug="rainbow-orchard"/);
  assert.doesNotMatch(cardHtml, /href="\/work\//);
});

// =============================================================================
// TEST 6 - 13: PROJECT CARD REORDERING & ATOMIC PERSISTENCE
// =============================================================================

test('6, 7, 8, 9. Project card arrow-up swap, arrow-down swap, boundary disabled states, and keyboard focus retention', async () => {
  resetReorderLock();
  const initial = defaultProjects.slice(0, 3).map((p, idx) => ({ ...p, order: idx }));
  const store = createAdminStore({ projects: initial });

  // Boundary disabled states in generated markup
  const initialHtml = generateProjectsTabHtml(store.getState());
  assert.match(
    initialHtml,
    new RegExp(`data-reorder-dir="up"[^>]*?data-id="${initial[0].id}"[^>]*?disabled`)
  );
  assert.doesNotMatch(
    initialHtml,
    new RegExp(`data-reorder-dir="down"[^>]*?data-id="${initial[0].id}"[^>]*?disabled`)
  );
  assert.match(
    initialHtml,
    new RegExp(`data-reorder-dir="down"[^>]*?data-id="${initial[2].id}"[^>]*?disabled`)
  );
  // Accessible labels
  assert.match(initialHtml, /aria-label="Move Rainbow Orchard down"/);
  assert.match(initialHtml, /aria-label="Move Cat Battles up"/);

  // Ensure buttons are not nested inside <button class="admin-project">
  const buttonMatches = initialHtml.match(/<button\b[\s\S]*?<\/button>/g) || [];
  for (const btnBlock of buttonMatches) {
    const innerButtons = btnBlock.slice(7).match(/<button\b/g);
    assert.equal(innerButtons, null, 'Buttons must never be nested inside another <button>');
  }

  let persistedOrderIds = null;
  let activeDom = buildReorderTestDom(store);

  const context = {
    reorderProjects: async (orderedIds) => {
      persistedOrderIds = orderedIds;
      return {
        ok: true,
        projects: orderedIds.map((id, idx) => ({
          ...store.getState().projects.find((p) => p.id === id),
          order: idx
        }))
      };
    }
  };

  renderProjectsTab(activeDom.container, store, context);

  // 7. Arrow-down swap on first project (index 0 -> index 1)
  const moveDownFirst = activeDom.container.querySelector(
    `.admin-reorder-btn[data-id="${initial[0].id}"][data-reorder-dir="down"]`
  );
  await moveDownFirst.trigger('click');

  assert.deepEqual(persistedOrderIds, [initial[1].id, initial[0].id, initial[2].id]);
  assert.equal(store.getState().projects[0].id, initial[1].id);
  assert.equal(store.getState().projects[1].id, initial[0].id);
  assert.equal(store.getState().projects[0].order, 0);
  assert.equal(store.getState().projects[1].order, 1);
  assert.equal(store.getState().message, 'Order saved.');
  assert.equal(store.getState().editor, null, 'Clicking reorder arrow must not open the project editor');

  // 6 & 9. Keyboard-activated arrow-up swap (index 1 -> index 0) and focus restoration
  activeDom = buildReorderTestDom(store);
  renderProjectsTab(activeDom.container, store, context);
  const moveUpSecond = activeDom.container.querySelector(
    `.admin-reorder-btn[data-id="${initial[0].id}"][data-reorder-dir="up"]`
  );
  await moveUpSecond.trigger('click');

  assert.deepEqual(persistedOrderIds, [initial[0].id, initial[1].id, initial[2].id]);
  assert.equal(store.getState().projects[0].id, initial[0].id);
  // Since initial[0] is now at index 0 where 'up' is disabled, focus falls back to its enabled 'down' button
  const downBtnAfterBoundary = activeDom.container.querySelector(
    `.admin-reorder-btn[data-id="${initial[0].id}"][data-reorder-dir="down"]`
  );
  assert.equal(downBtnAfterBoundary._focused, true);
});

test('10 & 12. Server reorderProjects validates complete project set, includes hidden projects, and updates changed rows with expectedUpdatedAt', async () => {
  const allAdminProjects = [
    { ...defaultProjects[0], id: 'p-1', published: true, order: 0 },
    { ...defaultProjects[1], id: 'p-2', published: false, order: 1 }, // hidden draft
    { ...defaultProjects[2], id: 'p-3', published: true, order: 2 }
  ];
  const makeDiag = () => ({
    complete: true,
    invalidRecords: [],
    projects: new Map(allAdminProjects.map((p) => [p.id, p])),
    rowTimestamps: new Map(allAdminProjects.map((p) => [p.id, `2026-12-20T00:00:0${p.order}.000Z`]))
  });

  const updatedRows = [];
  const result = await reorderProjects(['p-3', 'p-2', 'p-1'], {
    isConfigured: () => true,
    loadProjectsWithDiagnostics: async () => makeDiag(),
    updateOrderRow: async (project, opts) => {
      updatedRows.push({ id: project.id, order: project.order, published: project.published, expectedUpdatedAt: opts?.expectedUpdatedAt });
      return {
        updated: true,
        count: 1,
        id: project.id,
        error: null
      };
    }
  });

  assert.equal(result.ok, true);
  assert.equal(updatedRows.length, 2, 'Only rows whose order changed should be updated (p-2 stays at order 1)');
  assert.deepEqual(
    updatedRows.map((p) => ({ id: p.id, order: p.order, published: p.published })),
    [
      { id: 'p-3', order: 0, published: true },
      { id: 'p-1', order: 2, published: true }
    ]
  );
  assert.ok(updatedRows.every((r) => typeof r.expectedUpdatedAt === 'string' && r.expectedUpdatedAt.length > 0));

  // Rejects incomplete or duplicate IDs
  await assert.rejects(
    () =>
      reorderProjects(['p-3', 'p-1'], {
        isConfigured: () => true,
        loadProjectsWithDiagnostics: async () => makeDiag(),
        updateOrderRow: async () => ({ data: null, error: null })
      }),
    /Project order list must include every existing project/
  );

  await assert.rejects(
    () =>
      reorderProjects(['p-3', 'p-3', 'p-1'], {
        isConfigured: () => true,
        loadProjectsWithDiagnostics: async () => makeDiag(),
        updateOrderRow: async () => ({ data: null, error: null })
      }),
    /Duplicate project IDs are not allowed/
  );
});

test('11 & 13. Reorder failure rolls back to confirmed order, and concurrent reorder clicks are blocked while Saving order… is active', async () => {
  resetReorderLock();
  const initial = defaultProjects.slice(0, 3).map((p, idx) => ({ ...p, order: idx }));
  const store = createAdminStore({ projects: initial });
  const dom = buildReorderTestDom(store);

  let reorderCallCount = 0;
  let rejectPendingReorder;

  const context = {
    reorderProjects: () => {
      reorderCallCount += 1;
      return new Promise((_, reject) => {
        rejectPendingReorder = reject;
      });
    }
  };

  renderProjectsTab(dom.container, store, context);

  const downBtn0 = dom.container.querySelector(
    `.admin-reorder-btn[data-id="${initial[0].id}"][data-reorder-dir="down"]`
  );
  const upBtn2 = dom.container.querySelector(
    `.admin-reorder-btn[data-id="${initial[2].id}"][data-reorder-dir="up"]`
  );

  // Trigger first reorder (does not resolve yet)
  const firstPromise = downBtn0.trigger('click');

  // While in-flight, state shows Saving order… and blocks a simultaneous second reorder click
  assert.equal(store.getState().reordering, true);
  assert.equal(store.getState().message, 'Saving order…');
  await upBtn2.trigger('click');
  assert.equal(reorderCallCount, 1, 'Second concurrent reorder attempt must be ignored');

  // Now fail the in-flight request and verify rollback
  rejectPendingReorder(new Error('Database connection lost during reorder.'));
  await firstPromise;

  assert.equal(store.getState().reordering, false);
  assert.equal(store.getState().error, 'Database connection lost during reorder.');
  assert.deepEqual(
    store.getState().projects.map((p) => ({ id: p.id, order: p.order })),
    initial.map((p) => ({ id: p.id, order: p.order })),
    'Failed reorder must restore the previously confirmed order'
  );
});

// =============================================================================
// TEST 14 - 20: DIRECT COVER UPLOAD, TRAILER UPLOAD & UNSAVED SAFEGUARDS
// =============================================================================

test('14, 15, 16, 17, 18. Direct cover image upload updates preview, preserves previous image on failure, does not overwrite saved project on cancel, and associates on Save project', async () => {
  const originalProject = { ...defaultProjects[0], image: '/assets/rainbow-orchard.webp' };
  const store = createAdminStore({
    projects: [originalProject],
    editor: { ...originalProject }
  });

  // 18. No manual image URL field remains; Replace image label shown when image exists
  const htmlWithImage = generateProjectEditorHtml(store.getState().editor, store.getState());
  assert.doesNotMatch(htmlWithImage, /id="proj-image"/);
  assert.match(htmlWithImage, /Replace image/);

  const htmlWithoutImage = generateProjectEditorHtml({ ...originalProject, image: '' }, store.getState());
  assert.match(htmlWithoutImage, /Upload image/);

  // 15. Client-side validation failure & upload failure preserve previous image
  assert.match(
    validateSelectedMediaFile({ name: 'bad.gif', type: 'image/gif', size: 1024 }, 'image') || '',
    /Unsupported image format/
  );
  assert.match(
    validateSelectedMediaFile({ name: 'huge.webp', type: 'image/webp', size: 13 * 1024 * 1024 }, 'image') || '',
    /12 MB/
  );

  await uploadProjectMedia(
    { name: 'fail.webp', type: 'image/webp', size: 2048 },
    'image',
    store,
    () => { },
    {
      uploadMedia: async () => {
        throw new Error('Storage upload failed.');
      }
    }
  );
  assert.equal(store.getState().editor.image, '/assets/rainbow-orchard.webp', 'Previous image must be preserved on upload failure');
  assert.equal(store.getState().error, 'Storage upload failed.');
  assert.equal(hasUnsavedProjectChanges(store.getState()), false);

  // 14. Successful image upload updates editor image and preview and marks unsaved changes
  await uploadProjectMedia(
    { name: 'new-cover.webp', type: 'image/webp', size: 4096 },
    'image',
    store,
    () => { },
    {
      uploadMedia: async () => ({ url: '/assets/orchard-upgrade.webp' })
    }
  );
  assert.equal(store.getState().editor.image, '/assets/orchard-upgrade.webp');
  assert.equal(store.getState().projects[0].image, '/assets/rainbow-orchard.webp', 'Saved project record must not be overwritten before Save project');
  assert.equal(hasUnsavedProjectChanges(store.getState()), true);

  const updatedPreviewHtml = generateProjectEditorHtml(store.getState().editor, store.getState());
  assert.match(updatedPreviewHtml, /src="\/assets\/orchard-upgrade\.webp"/);
  assert.match(updatedPreviewHtml, /Uploaded image ready\. Click Save project to save this cover\./);

  // 16 & 20. Cancelling after upload prompts unsaved-changes confirmation and leaves saved project untouched
  const prevWindow = global.window;
  let confirmCount = 0;
  global.window = {
    confirm: () => {
      confirmCount += 1;
      return true;
    }
  };
  try {
    const cancelDom = createNode('div');
    const cancelBtn = createNode('button');
    cancelDom._queryMap.set('#cancel-editor-btn', cancelBtn);
    bindProjectEditorEvents(cancelDom, store, () => { });
    await cancelBtn.trigger('click');
    assert.equal(confirmCount, 1, 'Cancel after upload must trigger unsaved-changes confirmation');
    assert.equal(store.getState().editor, null);
    assert.equal(store.getState().projects[0].image, '/assets/rainbow-orchard.webp', 'Saved project image remains unchanged after cancel');
  } finally {
    global.window = prevWindow;
  }

  // 17. Re-open, upload image, and Save project persists the newly uploaded cover image
  store.setEditor({ ...originalProject });
  await uploadProjectMedia(
    { name: 'saved-cover.webp', type: 'image/webp', size: 4096 },
    'image',
    store,
    () => { },
    {
      uploadMedia: async () => ({ url: '/assets/dragon-escape.webp' })
    }
  );

  const saveDom = createNode('div');
  const form = createNode('form');
  saveDom._queryMap.set('#project-form', form);
  bindProjectEditorEvents(saveDom, store, () => { }, {
    saveProject: async (payload) => ({ project: { ...payload } })
  });
  await form.trigger('submit');

  assert.equal(store.getState().editor, null);
  assert.equal(store.getState().projects[0].image, '/assets/dragon-escape.webp');
});

test('19. Existing conditional trailer video upload behavior remains intact', async () => {
  const trailerProject = {
    ...defaultProjects[0],
    category: 'Trailers',
    video: ''
  };
  const store = createAdminStore({
    projects: [trailerProject],
    editor: { ...trailerProject }
  });

  await uploadProjectMedia(
    { name: 'trailer.mp4', type: 'video/mp4', size: 1024 * 1024 },
    'video',
    store,
    () => { },
    {
      uploadMedia: async () => ({ url: '/media/trailer_01.mp4' })
    }
  );

  assert.equal(store.getState().editor.video, '/media/trailer_01.mp4');
  assert.equal(store.getState().message, 'File uploaded. Save the project to persist.');
});
