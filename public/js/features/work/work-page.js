import { loadPublicContent } from '../../shared/api.js';
import { updateFooterSocials } from '../../shared/footer-socials.js';
import {
  CATALOG_STATES,
  renderFilteredProjectsGrid,
  renderWorkLoadingState,
  renderWorkUnavailableState
} from './filter.js';
import { cleanupTrailerPreviews } from './trailer-preview.js';

/**
 * Pure formatter for total portfolio project count.
 * @param {number} count
 * @returns {string} e.g. "05 creative projects"
 */
export function formatProjectCount(count) {
  const num = typeof count === 'number' && !isNaN(count) ? count : 0;
  return `${num.toString().padStart(2, '0')} creative projects`;
}

/**
 * Renders the work page grid.
 * @param {HTMLElement} grid - Grid container (#work-grid)
 * @param {HTMLElement|null} _countEl - Retained for signature compatibility
 * @param {Array<object>} projects - All projects
 * @param {string} [filter='All'] - Active category filter
 */
export function renderWorkGrid(grid, _countEl, projects, filter = 'All') {
  if (!grid) return;
  // In portfolio page, all filtered items are shown (no limit)
  renderFilteredProjectsGrid(grid, projects, filter, null);
}

/**
 * Attaches filter button click handlers for the portfolio collection page.
 * Idempotent: protected against duplicate listener bindings.
 * @param {object} options
 * @param {Document|HTMLElement} [options.root=document]
 * @param {Function} options.onFilterChange - Callback (filter: string) => void
 */
export function setupWorkFilters({ root = document, onFilterChange } = {}) {
  const buttons = root.querySelectorAll('.filter-list button');
  if (!buttons.length) return;

  buttons.forEach((btn) => {
    if (btn.dataset.workFilterBound === 'true') return;
    btn.dataset.workFilterBound = 'true';

    btn.addEventListener('click', () => {
      buttons.forEach((b) => {
        b.classList.remove('active');
        b.setAttribute('aria-pressed', 'false');
      });
      btn.classList.add('active');
      btn.setAttribute('aria-pressed', 'true');
      const filter = btn.getAttribute('data-filter') || 'All';
      if (typeof onFilterChange === 'function') {
        onFilterChange(filter);
      }
    });
  });
}

function getActiveWorkFilter(root) {
  const buttons = root && typeof root.querySelectorAll === 'function'
    ? Array.from(root.querySelectorAll('.filter-list button'))
    : [];
  const activeBtn = buttons.find((b) => b && b.classList && b.classList.contains('active'));
  return (activeBtn && typeof activeBtn.getAttribute === 'function'
    ? activeBtn.getAttribute('data-filter')
    : null) || 'All';
}

// Track active async operations for stale request cancellation
let activeWorkOp = 0;

/**
 * Phase 5C Stage G1: Route Lifecycle Contract — Mount Work Portfolio Page.
 * Mounts category filters, sets up initial grid, and hydrates projects list.
 * Safe, idempotent, and cancellation-aware.
 *
 * @param {object} [context]
 * @param {Document|HTMLElement} [context.root=document]
 * @param {Function} [context.fetchContent=loadPublicContent]
 * @param {number|string} [context.operationId]
 * @param {AbortSignal} [context.signal]
 * @returns {Promise<void>}
 */
export async function mountWork({
  root = document,
  fetchContent = loadPublicContent,
  operationId = null,
  signal = null
} = {}) {
  const scopeEl = root.body || (root.getElementById ? root.getElementById('work-grid') : null);
  if (scopeEl && scopeEl.dataset && scopeEl.dataset.workMounted === 'true') {
    return;
  }
  if (scopeEl && scopeEl.dataset) {
    scopeEl.dataset.workMounted = 'true';
    scopeEl.dataset.workInitialized = 'true';
  }

  const currentOp = operationId || ++activeWorkOp;

  const grid = root.getElementById ? root.getElementById('work-grid') : root.querySelector('#work-grid');
  let allProjects = [];
  let catalogState = CATALOG_STATES.LOADING;
  let activeWorkFetchSeq = 0;

  const loadWorkContent = async ({ fresh = false } = {}) => {
    if (currentOp !== activeWorkOp || (signal && signal.aborted)) return;
    const seq = ++activeWorkFetchSeq;
    catalogState = CATALOG_STATES.LOADING;
    renderWorkLoadingState(grid);

    try {
      const data = fresh ? await fetchContent({ fresh: true }) : await fetchContent();
      if (seq !== activeWorkFetchSeq || currentOp !== activeWorkOp || (signal && signal.aborted)) {
        return; // Invalidate stale response
      }
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        allProjects = [];
        catalogState = CATALOG_STATES.UNAVAILABLE;
        renderWorkUnavailableState(grid, {
          message: 'Portfolio projects are temporarily unavailable. Please try again.',
          onRetry: () => loadWorkContent({ fresh: true })
        });
        return;
      }
      if (data.settings && typeof data.settings === 'object' && !Array.isArray(data.settings)) {
        updateFooterSocials(data.settings, root);
      }
      if (!Array.isArray(data.projects)) {
        allProjects = [];
        catalogState = CATALOG_STATES.UNAVAILABLE;
        renderWorkUnavailableState(grid, {
          message: 'Portfolio projects are temporarily unavailable. Please try again.',
          onRetry: () => loadWorkContent({ fresh: true })
        });
        return;
      }
      allProjects = data.projects;
      catalogState = data.projectsStatus === 'partial' ? CATALOG_STATES.PARTIAL : CATALOG_STATES.LOADED;
      renderFilteredProjectsGrid(grid, allProjects, getActiveWorkFilter(root), null, {
        catalogState,
        onRetry: () => loadWorkContent({ fresh: true })
      });
    } catch (err) {
      if (seq !== activeWorkFetchSeq || currentOp !== activeWorkOp || (signal && signal.aborted)) {
        return;
      }
      allProjects = [];
      catalogState = CATALOG_STATES.UNAVAILABLE;
      console.warn('Work projects unavailable:', err?.message || err);
      renderWorkUnavailableState(grid, {
        message: err?.message || 'Portfolio projects are temporarily unavailable. Please try again.',
        onRetry: () => loadWorkContent({ fresh: true })
      });
    }
  };

  setupWorkFilters({
    root,
    onFilterChange: (filter) => {
      if (catalogState === CATALOG_STATES.LOADING || catalogState === CATALOG_STATES.UNAVAILABLE) {
        return; // Remember active filter without rendering a false empty state
      }
      renderFilteredProjectsGrid(grid, allProjects, filter, null, {
        catalogState,
        onRetry: () => loadWorkContent({ fresh: true })
      });
    }
  });

  if (signal && signal.aborted) return;
  await loadWorkContent({ fresh: false });
}

/**
 * Phase 5C Stage G1: Route Lifecycle Contract — Unmount Work Portfolio Page.
 * Releases filter button listeners, invalidates in-flight requests, and clears idempotency flags.
 *
 * @param {object} [context]
 * @param {Document|HTMLElement} [context.root=document]
 */
export function unmountWork({ root = document } = {}) {
  // Invalidate in-flight async operations
  activeWorkOp++;
  cleanupTrailerPreviews();

  const scopeEl = root.body || (root.getElementById ? root.getElementById('work-grid') : null);
  if (scopeEl && scopeEl.dataset) {
    delete scopeEl.dataset.workMounted;
    delete scopeEl.dataset.workInitialized;
  }

  // Release filter button listeners
  const filterBtns = root.querySelectorAll('.filter-list button');
  filterBtns.forEach((btn) => {
    delete btn.dataset.workFilterBound;
    if (btn.parentNode) {
      btn.replaceWith(btn.cloneNode(true));
    }
  });
}

// Canonical lifecycle aliases for Global Coordinator
export { mountWork as mount, unmountWork as unmount };

/**
 * Orchestrator initializing the work portfolio collection page:
 * Preserved for backward compatibility with direct document loads.
 *
 * @param {object} [options]
 * @param {Document|HTMLElement} [options.root=document]
 * @param {Function} [options.fetchContent=loadPublicContent]
 * @returns {Promise<void>}
 */
export async function initWorkPage({ root = document, fetchContent = loadPublicContent } = {}) {
  return mountWork({ root, fetchContent });
}
