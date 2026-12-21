import { icons } from '../../../shared/icons.js';
import { adminIcons } from '../admin-icons.js';
import { escapeHtml } from '../../../shared/dom.js';
import { checkSession as defaultCheckSession } from '../../../shared/api.js';
import { reorderProjects as reorderProjectsApi } from './project-reorder-api.js';
import { confirmCloseEditor, confirmCloseEditorOnTabSwitch, hasUnsavedProjectChanges } from '../ui/dialogs.js';
import { syncNotices } from '../ui/notices.js';
import { generateProjectEditorHtml, bindProjectEditorEvents } from './project-editor.js';

let inFlightReorder = false;

export const MAX_PROJECT_ORDER = 9999;

export function resetReorderLock() {
  inFlightReorder = false;
}

/**
 * Computes the next numeric order value for a newly created project using
 * max(valid existing order) + 1 across both published and unpublished records.
 * Returns 0 for an empty catalog and clamps safely to schema maximum (9999).
 * Never renumbers existing projects.
 * @param {Array<object>} projects
 * @returns {number}
 */
export function computeNextProjectOrder(projects) {
  if (!Array.isArray(projects) || projects.length === 0) {
    return 0;
  }
  let maxOrder = -1;
  for (const project of projects) {
    if (!project || typeof project !== 'object') continue;
    const ord = Number(project.order);
    if (Number.isInteger(ord) && ord >= 0 && ord <= MAX_PROJECT_ORDER) {
      if (ord > maxOrder) maxOrder = ord;
    }
  }
  if (maxOrder < 0) {
    return 0;
  }
  return Math.min(maxOrder + 1, MAX_PROJECT_ORDER);
}

/**
 * Resolves the active project category tab ('Thumbnails' or 'Trailers').
 * Defaults to 'Thumbnails'.
 * @param {Object} state
 * @returns {'Thumbnails'|'Trailers'}
 */
export function resolveProjectCategoryTab(state) {
  return state?.projectCategoryTab === 'Trailers' ? 'Trailers' : 'Thumbnails';
}

/**
 * Filters projects by the active category tab while preserving store order.
 * @param {Array} projects
 * @param {'Thumbnails'|'Trailers'} categoryTab
 * @returns {Array<Object>}
 */
export function getVisibleProjects(projects, categoryTab) {
  if (!Array.isArray(projects)) return [];
  const targetCategory = categoryTab === 'Trailers' ? 'Trailers' : 'Thumbnails';
  return projects.filter((p) => p && p.category === targetCategory);
}

function setActiveProjectCategoryTab(store, nextCategory) {
  const normalized = nextCategory === 'Trailers' ? 'Trailers' : 'Thumbnails';
  if (typeof store.setProjectCategoryTab === 'function') {
    store.setProjectCategoryTab(normalized);
  } else if (typeof store.setState === 'function') {
    store.setState({ projectCategoryTab: normalized });
  } else {
    store.getState().projectCategoryTab = normalized;
  }
}

function focusReorderControl(container, id, preferredDir) {
  if (!container || !id) return;
  const preferred = container.querySelector(`.admin-reorder-btn[data-id="${id}"][data-reorder-dir="${preferredDir}"]`);
  if (preferred && !preferred.disabled && typeof preferred.focus === 'function') {
    try {
      preferred.focus({ preventScroll: true });
    } catch {
      preferred.focus();
    }
    return;
  }
  const fallbackDir = preferredDir === 'up' ? 'down' : 'up';
  const fallback = container.querySelector(`.admin-reorder-btn[data-id="${id}"][data-reorder-dir="${fallbackDir}"]`);
  if (fallback && !fallback.disabled && typeof fallback.focus === 'function') {
    try {
      fallback.focus({ preventScroll: true });
    } catch {
      fallback.focus();
    }
  }
}

/**
 * Immediately positions the viewport on the project editor panel (no smooth scrolling)
 * and moves keyboard focus to the project title input.
 *
 * @param {HTMLElement} container
 */
export function focusProjectEditor(container) {
  if (!container) return;
  const panel = container.querySelector('#project-editor-panel');
  if (!panel) return;

  if (typeof panel.scrollIntoView === 'function') {
    panel.scrollIntoView({ behavior: 'auto', block: 'start' });
  }

  const titleInput = panel.querySelector('#proj-title');
  if (titleInput && typeof titleInput.focus === 'function') {
    try {
      titleInput.focus({ preventScroll: true });
    } catch {
      titleInput.focus();
    }
  }
}

/**
 * Generates the complete HTML for the Projects tab with Thumbnails and Trailers category tabs.
 * @param {Object} state
 * @returns {string}
 */
export function generateProjectsTabHtml(state) {
  const editorHtml = state.editor ? generateProjectEditorHtml(state.editor, state) : '';
  const selectedId = state.editor?.id || '';
  const activeCategory = resolveProjectCategoryTab(state);
  const isTrailersTab = activeCategory === 'Trailers';
  const projectList = Array.isArray(state.projects) ? state.projects : [];
  const visibleProjects = getVisibleProjects(projectList, activeCategory);
  const visibleCount = visibleProjects.length;
  const isReorderDisabled = Boolean(state.reordering || state.busy || state.deleting || state.uploading);

  return `
    <div class="admin-toolbar admin-projects-toolbar">
      <div class="admin-projects-toolbar-left">
        <div class="admin-segmented" role="tablist" aria-label="Project categories">
          <button
            type="button"
            role="tab"
            id="project-tab-thumbnails"
            class="admin-segmented-tab ${!isTrailersTab ? 'is-active' : ''}"
            data-project-tab="Thumbnails"
            aria-selected="${!isTrailersTab ? 'true' : 'false'}"
            aria-controls="projects-tabpanel"
            tabindex="${!isTrailersTab ? '0' : '-1'}"
          >Thumbnails</button>
          <button
            type="button"
            role="tab"
            id="project-tab-trailers"
            class="admin-segmented-tab ${isTrailersTab ? 'is-active' : ''}"
            data-project-tab="Trailers"
            aria-selected="${isTrailersTab ? 'true' : 'false'}"
            aria-controls="projects-tabpanel"
            tabindex="${isTrailersTab ? '0' : '-1'}"
          >Trailers</button>
        </div>
        <span class="admin-toolbar-count">${visibleCount} ${isTrailersTab ? (visibleCount === 1 ? 'trailer' : 'trailers') : (visibleCount === 1 ? 'thumbnail' : 'thumbnails')}</span>
      </div>
      <button type="button" class="button button-small" id="add-project-btn">
        ${icons.plus(14)} Add project
      </button>
    </div>

    ${editorHtml}

    <div
      class="projects-tabpanel"
      id="projects-tabpanel"
      role="tabpanel"
      aria-labelledby="project-tab-${isTrailersTab ? 'trailers' : 'thumbnails'}"
    >
      ${
        visibleCount > 0
          ? `<div class="admin-project-list">
              ${visibleProjects
                .map((p, index) => {
                  const isSelected = Boolean(selectedId && selectedId === p.id);
                  const isPublished = Boolean(p.published);
                  const displayTitle = p.title || 'Untitled project';
                  const disableUp = index === 0 || isReorderDisabled;
                  const disableDown = index === visibleCount - 1 || isReorderDisabled;
                  return `
                  <article
                    class="admin-project-item${isSelected ? ' is-selected' : ''}"
                    data-published="${isPublished ? 'true' : 'false'}"
                  >
                    <button
                      type="button"
                      class="admin-project${isSelected ? ' is-selected' : ''}"
                      data-id="${escapeHtml(p.id)}"
                      data-published="${isPublished ? 'true' : 'false'}"
                      aria-pressed="${isSelected ? 'true' : 'false'}"
                    >
                      <div class="admin-project-media">
                        ${
                          p.image
                            ? `<img src="${escapeHtml(p.image)}" alt="${escapeHtml(p.title)}" width="800" height="450" loading="eager" decoding="async" />`
                            : `<div class="admin-project-placeholder">No cover image</div>`
                        }
                      </div>
                      <div class="admin-project-body">
                        <div class="project-flags">
                          <span class="tag ${isPublished ? 'tag-green tag-published' : 'tag-hidden'}">${isPublished ? 'Published' : 'Hidden'}</span>
                        </div>
                        <h3>${escapeHtml(displayTitle)}</h3>
                        <div class="admin-project-footer">
                          <div class="admin-project-footer-meta">
                            <span class="admin-project-category">${escapeHtml(p.category)}</span>
                            <span class="admin-project-sep" aria-hidden="true">·</span>
                            <span class="admin-project-action">${isSelected ? 'Editing' : 'Edit'}</span>
                          </div>
                        </div>
                      </div>
                    </button>
                    <div class="admin-project-reorder" role="group" aria-label="Reorder ${escapeHtml(displayTitle)}">
                      <button
                        type="button"
                        class="admin-reorder-btn"
                        data-reorder-dir="up"
                        data-id="${escapeHtml(p.id)}"
                        aria-label="Move ${escapeHtml(displayTitle)} up"
                        title="Move ${escapeHtml(displayTitle)} up"
                        ${disableUp ? 'disabled' : ''}
                      >${adminIcons.arrowUp(14)}</button>
                      <button
                        type="button"
                        class="admin-reorder-btn"
                        data-reorder-dir="down"
                        data-id="${escapeHtml(p.id)}"
                        aria-label="Move ${escapeHtml(displayTitle)} down"
                        title="Move ${escapeHtml(displayTitle)} down"
                        ${disableDown ? 'disabled' : ''}
                      >${adminIcons.arrowDown(14)}</button>
                    </div>
                  </article>
                `;
                })
                .join('')}
            </div>`
          : `<div class="admin-empty">
              <h3>No ${isTrailersTab ? 'trailer' : 'thumbnail'} projects yet.</h3>
              <p>Click Add project to create a new ${isTrailersTab ? 'trailer' : 'thumbnail'} entry.</p>
            </div>`
      }
    </div>
  `;
}

/**
 * Renders the Projects workspace tab and attaches event listeners.
 *
 * @param {HTMLElement|string} target
 * @param {Object} store
 * @param {Object} context
 */
export function renderProjectsTab(target, store, context = {}) {
  const container = typeof target === 'string' ? document.getElementById(target) : target;
  if (!container) return;

  const state = store.getState();
  container.innerHTML = generateProjectsTabHtml(state);

  // Category tab bar (Thumbnails / Trailers)
  const tabButtons = Array.from(container.querySelectorAll('[role="tab"][data-project-tab]') || []);
  const switchCategoryTab = (nextCategory, { focusTab = false } = {}) => {
    const normalized = nextCategory === 'Trailers' ? 'Trailers' : 'Thumbnails';
    const currentState = store.getState();
    const currentCategory = resolveProjectCategoryTab(currentState);
    if (normalized === currentCategory) return;

    if (currentState.deleting) {
      store.notice('Wait until the project deletion completes before switching categories.', true);
      syncNotices(store);
      return;
    }

    if (currentState.uploading) {
      store.notice('Wait until the active upload completes before switching categories.', true);
      syncNotices(store);
      return;
    }

    if (hasUnsavedProjectChanges(currentState) && !confirmCloseEditorOnTabSwitch()) {
      return;
    }

    store.setEditor(null);
    setActiveProjectCategoryTab(store, normalized);
    store.notice('');
    syncNotices(store);
    renderProjectsTab(container, store, context);

    if (focusTab) {
      const activeBtn = container.querySelector(`[data-project-tab="${normalized}"]`);
      if (activeBtn && typeof activeBtn.focus === 'function') {
        try {
          activeBtn.focus({ preventScroll: true });
        } catch {
          activeBtn.focus();
        }
      }
    }
  };

  tabButtons.forEach((btn, tabIdx) => {
    btn.addEventListener('click', () => {
      switchCategoryTab(btn.getAttribute('data-project-tab'), { focusTab: true });
    });

    btn.addEventListener('keydown', (e) => {
      if (!tabButtons.length) return;
      let nextIdx = -1;
      if (e.key === 'ArrowRight') {
        nextIdx = (tabIdx + 1) % tabButtons.length;
      } else if (e.key === 'ArrowLeft') {
        nextIdx = (tabIdx - 1 + tabButtons.length) % tabButtons.length;
      } else if (e.key === 'Home') {
        nextIdx = 0;
      } else if (e.key === 'End') {
        nextIdx = tabButtons.length - 1;
      }
      if (nextIdx !== -1) {
        if (typeof e.preventDefault === 'function') e.preventDefault();
        const targetTab = tabButtons[nextIdx]?.getAttribute('data-project-tab');
        if (targetTab) {
          switchCategoryTab(targetTab, { focusTab: true });
        }
      }
    });
  });

  // Add project button
  container.querySelector('#add-project-btn')?.addEventListener('click', () => {
    const currentState = store.getState();
    if (currentState.deleting) {
      store.notice('Wait until the project deletion completes before creating a new project.', true);
      syncNotices(store);
      return;
    }
    if (currentState.uploading) {
      store.notice('Wait until the active upload completes before creating a new project.', true);
      syncNotices(store);
      return;
    }
    if (hasUnsavedProjectChanges(currentState) && !confirmCloseEditor()) {
      return;
    }

    const activeCategory = resolveProjectCategoryTab(currentState);
    const newProject = {
      id: crypto.randomUUID(),
      slug: '',
      title: '',
      category: activeCategory,
      image: '',
      imageSmall: '',
      video: '',
      description: '',
      objective: '',
      hook: '',
      role: 'Creative direction · GFX',
      published: false,
      featured: false,
      concept: false,
      order: computeNextProjectOrder(currentState.projects)
    };

    store.setEditor(newProject, { mode: 'create' });
    store.notice('');
    syncNotices(store);
    renderProjectsTab(container, store, context);
    focusProjectEditor(container);
  });

  // Project cards selection
  container.querySelectorAll('.admin-project').forEach((card) => {
    card.addEventListener('click', () => {
      const id = card.getAttribute('data-id');
      const currentState = store.getState();

      if (currentState.editor?.id === id) {
        focusProjectEditor(container);
        return;
      }

      if (currentState.deleting) {
        store.notice('Wait until the project deletion completes before switching projects.', true);
        syncNotices(store);
        return;
      }

      if (currentState.uploading) {
        store.notice('Wait until the active upload completes before switching projects.', true);
        syncNotices(store);
        return;
      }

      if (hasUnsavedProjectChanges(currentState) && !confirmCloseEditor()) {
        return;
      }

      const p = currentState.projects.find((x) => x.id === id);
      if (p) {
        store.setEditor({ ...p }, { mode: 'update' });
        store.notice('');
        syncNotices(store);
        renderProjectsTab(container, store, context);
        focusProjectEditor(container);
      }
    });
  });

  // Project card up/down reordering within the active category while preserving full order array
  container.querySelectorAll('.admin-reorder-btn').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      if (e && typeof e.stopPropagation === 'function') {
        e.stopPropagation();
      }
      const currentState = store.getState();
      if (inFlightReorder || currentState.reordering || currentState.busy || currentState.deleting || currentState.uploading) {
        return;
      }

      const id = btn.getAttribute('data-id');
      const dir = btn.getAttribute('data-reorder-dir');
      const activeCategory = resolveProjectCategoryTab(currentState);
      const currentProjects = Array.isArray(currentState.projects) ? currentState.projects : [];
      const visibleProjects = getVisibleProjects(currentProjects, activeCategory);
      const fromVisibleIndex = visibleProjects.findIndex((p) => p.id === id);
      if (fromVisibleIndex === -1) return;

      const toVisibleIndex = dir === 'up' ? fromVisibleIndex - 1 : fromVisibleIndex + 1;
      if (toVisibleIndex < 0 || toVisibleIndex >= visibleProjects.length) return;

      const sourceId = visibleProjects[fromVisibleIndex].id;
      const targetId = visibleProjects[toVisibleIndex].id;
      const fromIndex = currentProjects.findIndex((p) => p.id === sourceId);
      const toIndex = currentProjects.findIndex((p) => p.id === targetId);
      if (fromIndex === -1 || toIndex === -1) return;

      const previousProjects = currentProjects.map((p) => ({ ...p }));
      const previousEditorOrder = currentState.editor ? currentState.editor.order : null;

      const swapped = currentProjects.map((p) => ({ ...p }));
      const temp = swapped[fromIndex];
      swapped[fromIndex] = swapped[toIndex];
      swapped[toIndex] = temp;
      const nextProjects = swapped.map((p, idx) => ({ ...p, order: idx }));

      const capturedUser = currentState.user;
      const capturedResetSeq = currentState.sessionResetSeq || 0;
      const isSameSession = (st) => {
        if ((st?.sessionResetSeq || 0) !== capturedResetSeq) return false;
        if (capturedUser) {
          return Boolean(st?.user && String(st.user.username || '') === String(capturedUser.username || ''));
        }
        return true;
      };
      inFlightReorder = true;
      store.setReordering(true);
      store.setProjects(nextProjects);
      if (currentState.editor) {
        const updatedEditorTarget = nextProjects.find((p) => p.id === currentState.editor.id);
        if (updatedEditorTarget) {
          store.updateEditor({ order: updatedEditorTarget.order });
        }
      }
      store.notice('Saving order…');
      syncNotices(store);
      renderProjectsTab(container, store, context);

      const reorderFn = context.reorderProjects || reorderProjectsApi;

      try {
        const orderedIds = nextProjects.map((p) => p.id);
        const res = await reorderFn(orderedIds);
        const postState = store.getState();
        if (!isSameSession(postState)) {
          return;
        }
        const confirmedProjects = Array.isArray(res?.projects) ? res.projects : nextProjects;
        const deletedIds = Array.isArray(postState.deletedProjectIds) ? postState.deletedProjectIds : [];
        const safeConfirmed = deletedIds.length > 0
          ? confirmedProjects.filter((p) => p && !deletedIds.includes(p.id))
          : confirmedProjects;
        store.setProjects(safeConfirmed);
        if (postState.editor) {
          const confirmedEditorTarget = safeConfirmed.find((p) => p.id === postState.editor.id);
          if (confirmedEditorTarget) {
            store.updateEditor({ order: confirmedEditorTarget.order });
          }
        }
        store.notice(res?.message || 'Order saved.');
      } catch (err) {
        const reconcileFn = context.checkSession || defaultCheckSession;
        const code = String(err?.code || '').trim();
        const isPreWriteDefinitive =
          code === 'UNCONFIGURED' ||
          code === 'INVALID_PROJECT_RECORD' ||
          code === 'INCOMPLETE_SCAN';
        const isAmbiguous = Boolean(
          !isPreWriteDefinitive && (
            err?.isAmbiguous ||
            err?.isNetworkError ||
            err?.status >= 500 ||
            code === 'MUTATION_OUTCOME_UNKNOWN' ||
            code === 'UNEXPECTED_UPDATE_RESULT' ||
            code === 'REORDER_PARTIAL_FAILURE' ||
            (typeof err?.partialCount === 'number' && err.partialCount > 0)
          )
        );
        const isConflict = err?.status === 409 || err?.status === 404 || code === 'REORDER_CONFLICT';
        let reconciled = false;
        if ((isConflict || isAmbiguous) && typeof reconcileFn === 'function') {
          try {
            const session = await reconcileFn();
            const latestState = store.getState();
            if (!isSameSession(latestState)) {
              return;
            }
            if (session && session.authenticated && Array.isArray(session.projects)) {
              const latestDelIds = Array.isArray(latestState.deletedProjectIds)
                ? latestState.deletedProjectIds
                : [];
              const authoritative = latestDelIds.length > 0
                ? session.projects.filter((p) => p && !latestDelIds.includes(p.id))
                : session.projects;
              store.setProjects(authoritative);
              const postErrState = store.getState();
              if (postErrState.editor) {
                const match = authoritative.find((p) => p.id === postErrState.editor.id);
                if (match) {
                  store.updateEditor({ order: match.order });
                }
              }
              reconciled = true;
            }
          } catch {
            reconciled = false;
          }
        }
        const errState = store.getState();
        if (!isSameSession(errState)) {
          return;
        }
        if (reconciled) {
          if (isAmbiguous) {
            store.notice(
              typeof err?.partialCount === 'number' && err.partialCount > 0
                ? 'Order update stopped partway through. Displayed order reflects the latest saved workspace state.'
                : 'Could not confirm whether all order changes were saved. Displayed order reflects the latest saved workspace state.',
              true
            );
          } else {
            store.notice(err.message || 'Project list changed while reordering. Refresh to see the latest order.', true);
          }
        } else {
          const deletedIds = Array.isArray(errState.deletedProjectIds) ? errState.deletedProjectIds : [];
          const safePrev = deletedIds.length > 0
            ? previousProjects.filter((p) => p && !deletedIds.includes(p.id))
            : previousProjects;
          store.setProjects(safePrev);
          if (errState.editor && previousEditorOrder !== null && !deletedIds.includes(errState.editor.id)) {
            store.updateEditor({ order: previousEditorOrder });
          }
          store.notice(
            isAmbiguous
              ? 'Could not confirm the final project order due to a connection issue. Displayed order may be outdated — refresh the workspace before reordering again.'
              : (err.message || 'Could not save project order.'),
            true
          );
        }
      } finally {
        inFlightReorder = false;
        store.setReordering(false);
        if (isSameSession(store.getState())) {
          syncNotices(store);
          renderProjectsTab(container, store, context);
          focusReorderControl(container, id, dir);
        }
      }
    });
  });

  // Project editor events (if editor is active)
  if (state.editor) {
    bindProjectEditorEvents(container, store, () => renderProjectsTab(container, store, context), context);
  }
}
