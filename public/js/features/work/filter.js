import { icons } from '../../shared/icons.js';
import { escapeHtml } from '../../shared/dom.js';
import { renderProjectCard, buildProjectImageAttrs } from './card.js';
import { setupTrailerPreviews, stopActiveTrailerPreview } from './trailer-preview.js';

export const CATALOG_STATES = Object.freeze({
  LOADING: 'loading',
  LOADED: 'loaded',
  EMPTY: 'empty',
  PARTIAL: 'partial',
  UNAVAILABLE: 'unavailable'
});

/**
 * Pure filter function filtering projects by category and optional limit.
 * @param {Array<object>} projects - All projects
 * @param {string} [category='All'] - Selected category
 * @param {number|null} [limit=null] - Maximum items to return
 * @returns {Array<object>} Filtered projects array
 */
export function filterProjects(projects, category = 'All', limit = null) {
  if (!Array.isArray(projects)) return [];
  const visible = projects.filter((p) => p && p.published !== false);
  const list = category === 'All' ? visible : visible.filter((p) => p.category === category);
  return typeof limit === 'number' && limit > 0 ? list.slice(0, limit) : list;
}

/**
 * Pure generator for the calm empty-state work grid markup.
 * Distinguishes an empty published catalog from a category filter with zero matches.
 * @param {string} [filter='All'] - Current category filter name
 * @param {object} [options]
 * @param {boolean} [options.hasProjects=false] - Whether published projects exist in the catalog
 * @returns {string} HTML string
 */
export function renderWorkEmptyState(filter = 'All', { hasProjects = false } = {}) {
  const isAll = !filter || filter === 'All';
  const isTrailers = filter === 'Trailers';
  const heading = isAll && !hasProjects
    ? 'No projects published yet.'
    : isTrailers
      ? 'Something worth pressing play on.'
      : 'No projects in this category yet.';
  const body = isTrailers
    ? 'Trailer projects will appear here as they’re added to the studio.'
    : 'New creative projects will appear here as they’re added to the studio.';
  const cta = isTrailers ? 'Let’s talk about your trailer' : 'Let’s talk about your project';
  return `
    <div class="empty-state" style="grid-column: 1 / -1;">
      ${icons.clapperboard(32)}
      <h3>${heading}</h3>
      <p>${body}</p>
      <a class="text-link" href="/#contact-mondo">${cta} ${icons.arrowUpRight(17)}</a>
    </div>
  `;
}

/**
 * Renders neutral geometry-reserving loading placeholders into a project grid.
 * Contains no project titles, images, or fake portfolio content.
 * @param {HTMLElement} grid
 */
export function renderWorkLoadingState(grid) {
  if (!grid) return;
  stopActiveTrailerPreview();
  if (grid.id === HOME_WORK_GRID_ID) {
    grid.classList?.remove?.('is-marquee-active');
    if (grid.dataset) delete grid.dataset.marqueeSignature;
  }
  if (grid.dataset) {
    grid.dataset.catalogState = CATALOG_STATES.LOADING;
  }
  if (typeof grid.setAttribute === 'function') {
    grid.setAttribute('aria-busy', 'true');
    grid.setAttribute('aria-label', 'Loading projects');
  }
  grid.innerHTML =
    '<div class="work-skeleton" aria-hidden="true"><div class="work-skeleton__media"></div><div class="work-skeleton__meta"></div></div>' +
    '<div class="work-skeleton" aria-hidden="true"><div class="work-skeleton__media"></div><div class="work-skeleton__meta"></div></div>' +
    '<div class="work-skeleton" aria-hidden="true"><div class="work-skeleton__media"></div><div class="work-skeleton__meta"></div></div>';
}

/**
 * Renders a recoverable unavailable state with an explicit Retry action.
 * Never presents a database/API failure as an empty catalog.
 * @param {HTMLElement} grid
 * @param {object} [options]
 * @param {string} [options.message]
 * @param {Function|null} [options.onRetry]
 */
export function renderWorkUnavailableState(grid, { message = '', onRetry = null } = {}) {
  if (!grid) return;
  stopActiveTrailerPreview();
  if (grid.id === HOME_WORK_GRID_ID) {
    grid.classList?.remove?.('is-marquee-active');
    if (grid.dataset) delete grid.dataset.marqueeSignature;
  }
  if (grid.dataset) {
    grid.dataset.catalogState = CATALOG_STATES.UNAVAILABLE;
  }
  if (typeof grid.removeAttribute === 'function') {
    grid.removeAttribute('aria-busy');
    grid.removeAttribute('aria-label');
  }
  const safeMessage = escapeHtml(
    message || 'Portfolio projects are temporarily unavailable. Please try again.'
  );
  grid.innerHTML = `
    <div class="empty-state work-unavailable-state" role="alert" style="grid-column: 1 / -1;">
      ${icons.clapperboard(32)}
      <h3>Projects temporarily unavailable.</h3>
      <p>${safeMessage}</p>
      <button type="button" class="button button-outline button-small work-retry-btn">Try again</button>
    </div>
  `;
  const retryBtn = grid.querySelector ? grid.querySelector('.work-retry-btn') : null;
  if (retryBtn && typeof onRetry === 'function' && typeof retryBtn.addEventListener === 'function') {
    retryBtn.addEventListener('click', onRetry);
  }
}

function buildPartialNoticeMarkup(withRetry = false) {
  return `<div class="work-partial-notice" role="status"><p>Some projects could not be loaded right now. Showing available work.</p>${withRetry ? '<button type="button" class="button button-outline button-small work-retry-btn">Try again</button>' : ''}</div>`;
}

/** Homepage Selected Work grid id. */
export const HOME_WORK_GRID_ID = 'selected-work-grid';

/**
 * Whether cards in this grid should use eager loading for the first row.
 * The homepage Selected Work grid sits below the fold and always stays lazy.
 * @param {HTMLElement} grid
 * @param {object} [options]
 * @returns {boolean}
 */
function isEagerGridFor(grid, options = {}) {
  return typeof options.eager === 'boolean' ? options.eager : (grid.id !== HOME_WORK_GRID_ID);
}

/**
 * Renders filtered project cards, partial notice, or empty state into the target grid element.
 * Phase 05-R7: no default limit — every project in the supplied (already
 * published-only) collection that matches the filter is rendered.
 * @param {HTMLElement} grid - Target DOM grid element
 * @param {Array<object>} projects - Projects list
 * @param {string} [filter='All'] - Category filter
 * @param {number|null} [limit=null] - Optional explicit maximum (null = show all)
 * @param {object} [options]
 * @param {string} [options.catalogState='loaded']
 * @param {Function|null} [options.onRetry=null]
 */
export function renderFilteredProjectsGrid(grid, projects, filter = 'All', limit = null, options = {}) {
  if (!grid) return;
  stopActiveTrailerPreview();

  const isPartial = options.catalogState === CATALOG_STATES.PARTIAL;
  const onRetry = typeof options.onRetry === 'function' ? options.onRetry : null;
  const visibleTotal = filterProjects(projects, 'All', null).length;
  const displayList = filterProjects(projects, filter, limit);

  if (typeof options.customRenderer === 'function') {
    const handled = options.customRenderer({
      grid,
      projects,
      displayList,
      filter,
      limit,
      visibleTotal,
      isPartial,
      onRetry,
      partialNoticeHtml: isPartial ? buildPartialNoticeMarkup(Boolean(onRetry)) : ''
    });
    if (handled === true) return;
  }

  if (typeof grid.removeAttribute === 'function') {
    grid.removeAttribute('aria-busy');
    grid.removeAttribute('aria-label');
  }

  if (displayList.length > 0) {
    const isEagerGrid = isEagerGridFor(grid, options);
    const notice = isPartial ? buildPartialNoticeMarkup(Boolean(onRetry)) : '';
    grid.innerHTML = notice + displayList.map((p, i) => renderProjectCard(p, i, {
      eager: isEagerGrid ? i < 3 : false,
      fetchPriority: isEagerGrid && i === 0 ? 'high' : undefined
    })).join('');
    if (grid.dataset) {
      grid.dataset.catalogState = isPartial ? CATALOG_STATES.PARTIAL : CATALOG_STATES.LOADED;
    }
    if (isPartial && onRetry && grid.querySelector) {
      const retryBtn = grid.querySelector('.work-retry-btn');
      if (retryBtn && typeof retryBtn.addEventListener === 'function') {
        retryBtn.addEventListener('click', onRetry);
      }
    }
    setupTrailerPreviews(grid);
  } else if (isPartial) {
    // Active filter has zero matches in an incomplete catalog: keep it recoverable, not definitively empty.
    renderWorkUnavailableState(grid, {
      message: 'Some projects could not be loaded right now, so this category cannot be verified.',
      onRetry
    });
    if (grid.dataset) {
      grid.dataset.catalogState = CATALOG_STATES.PARTIAL;
    }
  } else {
    grid.innerHTML = renderWorkEmptyState(filter, { hasProjects: visibleTotal > 0 });
    if (grid.dataset) {
      grid.dataset.catalogState = CATALOG_STATES.EMPTY;
    }
  }
}

/**
 * Maps a rendered card's visible category label back to its canonical category.
 * @param {string} label
 * @returns {string}
 */
function categoryFromLabel(label) {
  if (label === 'Game thumbnail') return 'Thumbnails';
  if (label === 'Game trailer') return 'Trailers';
  return '';
}

/**
 * Whether an already-rendered card element represents the given project record.
 * @param {Element} card
 * @param {object} p
 * @returns {boolean}
 */
function cardMatchesProject(card, p) {
  if (!p) return false;
  const slugAttr = card.getAttribute ? (card.getAttribute('data-slug') || '') : '';
  const href = card.getAttribute ? (card.getAttribute('href') || card.getAttribute('data-href') || '') : '';
  const identityMatches = slugAttr ? slugAttr === p.slug : href === `/work/${p.slug}`;
  const titleEl = card.querySelector ? card.querySelector('h3') : null;
  const imgEl = card.querySelector ? card.querySelector('img') : null;
  const labelEl = card.querySelector ? card.querySelector('.project-meta p') : null;
  const cardCategory = (card.getAttribute && card.getAttribute('data-category')) ||
    categoryFromLabel(labelEl ? (labelEl.textContent || '').trim() : '');
  const hasVideoBadge = Boolean(card.querySelector && card.querySelector('.video-label'));
  const cardVideo = card.getAttribute ? (card.getAttribute('data-video-src') || card.getAttribute('data-video') || '') : '';
  const expectedImg = buildProjectImageAttrs(p, { context: 'card' });
  const srcSetMatches =
    !expectedImg.isDynamicResponsive ||
    !imgEl ||
    typeof imgEl.getAttribute !== 'function' ||
    imgEl.getAttribute('srcset') === expectedImg.srcset;
  return Boolean(
    identityMatches &&
    (!titleEl || titleEl.textContent.trim() === p.title) &&
    (!imgEl || imgEl.getAttribute('src') === p.image) &&
    srcSetMatches &&
    (!cardCategory || cardCategory === p.category) &&
    hasVideoBadge === Boolean(p.video) &&
    (!(p.category === 'Trailers' && p.video) || cardVideo === p.video)
  );
}

/**
 * Reconciles the grid when already showing exact matching cards; otherwise renders deterministically.
 * @param {HTMLElement} grid
 * @param {Array<object>} projects
 * @param {string} filter
 * @param {number|null} limit
 * @param {object} options
 */
function reconcileProjectsGrid(grid, projects, filter, limit, options = {}) {
  const expected = filterProjects(projects, filter, limit);
  const currentState = grid.dataset ? grid.dataset.catalogState : '';
  const desiredState = options.catalogState === CATALOG_STATES.PARTIAL
    ? CATALOG_STATES.PARTIAL
    : (expected.length > 0 ? CATALOG_STATES.LOADED : CATALOG_STATES.EMPTY);

  if (typeof options.customReconciler === 'function') {
    const matched = options.customReconciler({
      grid,
      expected,
      filter,
      currentState,
      desiredState,
      cardMatchesProject
    });
    if (matched === true) return;
    if (matched === false) {
      renderFilteredProjectsGrid(grid, projects, filter, limit, options);
      return;
    }
  }

  const cards = typeof grid.querySelectorAll === 'function'
    ? Array.from(grid.querySelectorAll('.project-card'))
    : [];
  const exactMatch =
    currentState === desiredState &&
    cards.length > 0 &&
    cards.length === expected.length &&
    cards.every((card, idx) => cardMatchesProject(card, expected[idx]));

  if (!exactMatch) {
    renderFilteredProjectsGrid(grid, projects, filter, limit, options);
  }
}

/** Current filter data per grid, so re-hydration updates already-bound listeners. */
const filterStateByGrid = new WeakMap();

/**
 * Binds category filter buttons (idempotent) and reconciles the homepage grid
 * with the supplied collection and explicit catalog state.
 * During `loading` or `unavailable`, clicking a filter updates the active button
 * and invokes `onFilterChange` without rendering a false empty state.
 * @param {Array<object>} projects - Projects data array (published-only, ordered)
 * @param {object} [options]
 * @param {Document|HTMLElement} [options.root=document]
 * @param {string} [options.selector='.selected-work .filter-list button']
 * @param {string} [options.gridId='selected-work-grid']
 * @param {number|null} [options.limit=null] - Optional explicit maximum (null = show all)
 * @param {string} [options.catalogState='loaded']
 * @param {Function|null} [options.onRetry=null]
 * @param {Function} [options.onFilterChange]
 */
export function setupWorkFilter(projects, {
  root = document,
  selector = '.selected-work .filter-list button',
  gridId = HOME_WORK_GRID_ID,
  limit = null,
  catalogState = CATALOG_STATES.LOADED,
  onRetry = null,
  onFilterChange,
  customRenderer = null,
  customReconciler = null
} = {}) {
  const filterBtns = root.querySelectorAll(selector);
  const grid = root.getElementById ? root.getElementById(gridId) : root.querySelector(`#${gridId}`);
  if (!grid || !filterBtns.length) return;

  const list = Array.isArray(projects) ? projects : [];
  filterStateByGrid.set(grid, { projects: list, limit, catalogState, onRetry, onFilterChange, customRenderer, customReconciler });

  const isPendingOrDown =
    catalogState === CATALOG_STATES.LOADING || catalogState === CATALOG_STATES.UNAVAILABLE;

  if (!isPendingOrDown && grid.id === HOME_WORK_GRID_ID && typeof grid.querySelectorAll === 'function') {
    const activeBtn = Array.from(filterBtns).find((b) => b.classList && b.classList.contains('active'));
    const activeFilter = activeBtn && activeBtn.getAttribute ? (activeBtn.getAttribute('data-filter') || 'Thumbnails') : 'Thumbnails';
    reconcileProjectsGrid(grid, list, activeFilter, limit, { catalogState, onRetry, customRenderer, customReconciler });
    if (activeFilter === 'Trailers' && filterProjects(list, activeFilter, limit).length > 0) {
      setupTrailerPreviews(grid);
    }
  }

  filterBtns.forEach((btn) => {
    if (btn.dataset.filterBound === 'true') return;
    btn.dataset.filterBound = 'true';

    btn.addEventListener('click', () => {
      filterBtns.forEach((b) => {
        b.classList.remove('active');
        b.setAttribute('aria-pressed', 'false');
      });
      btn.classList.add('active');
      btn.setAttribute('aria-pressed', 'true');

      const state = filterStateByGrid.get(grid) || { projects: list, limit, catalogState, onRetry, onFilterChange, customRenderer, customReconciler };
      const filter = btn.getAttribute('data-filter') || (grid.id === HOME_WORK_GRID_ID ? 'Thumbnails' : 'All');
      if (state.catalogState !== CATALOG_STATES.LOADING && state.catalogState !== CATALOG_STATES.UNAVAILABLE) {
        renderFilteredProjectsGrid(grid, state.projects, filter, state.limit, {
          catalogState: state.catalogState,
          onRetry: state.onRetry,
          customRenderer: state.customRenderer,
          customReconciler: state.customReconciler
        });
      }

      if (typeof state.onFilterChange === 'function') {
        state.onFilterChange(filter);
      }
    });
  });
}
