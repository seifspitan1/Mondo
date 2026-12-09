import { icons } from '../../shared/icons.js';
import { renderProjectCard } from './card.js';
import { setupTrailerPreviews, stopActiveTrailerPreview } from './trailer-preview.js';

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
 * Pure generator for the empty-state work grid markup.
 * @param {string} filter - Current category filter name
 * @returns {string} HTML string
 */
export function renderWorkEmptyState(filter) {
  const isTrailers = filter === 'Trailers';
  return `
    <div class="empty-state" style="grid-column: 1 / -1;">
      ${icons.clapperboard(32)}
      <h3>${isTrailers ? 'Something worth pressing play on.' : 'The next creative chapter.'}</h3>
      <p>${isTrailers ? 'Trailer projects will appear here as they’re added to the studio.' : 'New creative projects will appear here as they’re added to the studio.'}</p>
      <a class="text-link" href="/#contact-mondo">Let’s talk about your trailer ${icons.arrowUpRight(17)}</a>
    </div>
  `;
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
 * Renders filtered project cards or empty state into the target grid element.
 * Phase 05-R7: no default limit — every project in the supplied (already
 * published-only) collection that matches the filter is rendered.
 * @param {HTMLElement} grid - Target DOM grid element
 * @param {Array<object>} projects - Projects list
 * @param {string} [filter='All'] - Category filter
 * @param {number|null} [limit=null] - Optional explicit maximum (null = show all)
 */
export function renderFilteredProjectsGrid(grid, projects, filter = 'All', limit = null, options = {}) {
  if (!grid) return;
  stopActiveTrailerPreview();
  const displayList = filterProjects(projects, filter, limit);
  if (displayList.length > 0) {
    const isEagerGrid = isEagerGridFor(grid, options);
    grid.innerHTML = displayList.map((p, i) => renderProjectCard(p, i, { eager: isEagerGrid ? i < 3 : false })).join('');
    setupTrailerPreviews(grid);
  } else {
    grid.innerHTML = renderWorkEmptyState(filter);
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
 * Reads the minimal project records represented by cards already rendered in a grid
 * (e.g. the static server-rendered fallback cards). Used so that category filters
 * work before API hydration and when the API request fails, without exposing any
 * project that is not already present in the markup.
 * @param {HTMLElement|null} grid
 * @returns {Array<{slug: string, title: string, image: string, category: string}>}
 */
export function readRenderedProjectCards(grid) {
  if (!grid || typeof grid.querySelectorAll !== 'function') return [];
  const records = [];
  for (const card of Array.from(grid.querySelectorAll('.project-card'))) {
    const href = card.getAttribute ? (card.getAttribute('href') || card.getAttribute('data-href') || '') : '';
    const slugMatch = href.match(/^\/work\/([^/?#]+)$/);
    if (!slugMatch) continue;
    const titleEl = card.querySelector ? card.querySelector('h3') : null;
    const imgEl = card.querySelector ? card.querySelector('img') : null;
    const labelEl = card.querySelector ? card.querySelector('.project-meta p') : null;
    const category = (card.getAttribute && card.getAttribute('data-category')) ||
      categoryFromLabel(labelEl ? (labelEl.textContent || '').trim() : '');
    let slug = slugMatch[1];
    try { slug = decodeURIComponent(slug); } catch { /* keep raw slug */ }
    records.push({
      slug,
      title: titleEl ? (titleEl.textContent || '').trim() : '',
      image: imgEl && imgEl.getAttribute ? (imgEl.getAttribute('src') || '') : '',
      category
    });
  }
  return records;
}

/**
 * Whether an already-rendered card element represents the given project record.
 * @param {Element} card
 * @param {object} p
 * @returns {boolean}
 */
function cardMatchesProject(card, p) {
  if (!p) return false;
  const href = card.getAttribute ? (card.getAttribute('href') || card.getAttribute('data-href')) : '';
  const titleEl = card.querySelector ? card.querySelector('h3') : null;
  const imgEl = card.querySelector ? card.querySelector('img') : null;
  const labelEl = card.querySelector ? card.querySelector('.project-meta p') : null;
  const cardCategory = (card.getAttribute && card.getAttribute('data-category')) ||
    categoryFromLabel(labelEl ? (labelEl.textContent || '').trim() : '');
  const hasVideoBadge = Boolean(card.querySelector && card.querySelector('.video-label'));
  const cardVideo = card.getAttribute ? (card.getAttribute('data-video-src') || card.getAttribute('data-video') || '') : '';
  return Boolean(
    href === `/work/${p.slug}` &&
    (!titleEl || titleEl.textContent.trim() === p.title) &&
    (!imgEl || imgEl.getAttribute('src') === p.image) &&
    (!cardCategory || cardCategory === p.category) &&
    hasVideoBadge === Boolean(p.video) &&
    (!(p.category === 'Trailers' && p.video) || cardVideo === p.video)
  );
}

/**
 * Whether the grid currently shows the empty-state block.
 * @param {HTMLElement} grid
 * @returns {boolean}
 */
function gridHasEmptyState(grid) {
  if (typeof grid.querySelector === 'function') {
    return Boolean(grid.querySelector('.empty-state'));
  }
  return /class="empty-state"/.test(grid.innerHTML || '');
}

/**
 * Reconciles the grid's current cards with the expected filtered collection.
 * - Exact match: no DOM changes (no image re-creation / layout shift).
 * - Current cards are an in-order prefix of the expected list (e.g. the 3 static
 *   fallback cards followed by additional published projects): only the missing
 *   cards are appended, so already-loaded thumbnails are never recreated.
 * - Anything else (reorder, hidden project removed, empty state, changed data):
 *   full deterministic re-render. Never produces duplicates.
 * @param {HTMLElement} grid
 * @param {Array<object>} projects
 * @param {string} filter
 * @param {number|null} limit
 */
function reconcileProjectsGrid(grid, projects, filter, limit) {
  const expected = filterProjects(projects, filter, limit);
  const cards = Array.from(grid.querySelectorAll('.project-card'));
  const isPrefix = cards.length > 0 &&
    cards.length <= expected.length &&
    !gridHasEmptyState(grid) &&
    cards.every((card, idx) => cardMatchesProject(card, expected[idx]));

  if (!isPrefix) {
    renderFilteredProjectsGrid(grid, projects, filter, limit);
    return;
  }
  if (cards.length === expected.length) return;

  const isEagerGrid = isEagerGridFor(grid);
  const html = expected
    .slice(cards.length)
    .map((p, i) => {
      const index = cards.length + i;
      return renderProjectCard(p, index, { eager: isEagerGrid ? index < 3 : false });
    })
    .join('');
  if (typeof grid.insertAdjacentHTML === 'function') {
    grid.insertAdjacentHTML('beforeend', html);
  } else {
    grid.innerHTML += html;
  }
  setupTrailerPreviews(grid);
}

/** Current filter data per grid, so re-hydration updates already-bound listeners. */
const filterStateByGrid = new WeakMap();

/**
 * Binds category filter buttons (idempotent) and reconciles the homepage grid
 * with the supplied collection. May be called repeatedly on the same grid
 * (e.g. first with static fallback records, then with fresh API data); bound
 * listeners always read the most recently supplied collection.
 * @param {Array<object>} projects - Projects data array (published-only, ordered)
 * @param {object} [options]
 * @param {Document|HTMLElement} [options.root=document]
 * @param {string} [options.selector='.selected-work .filter-list button']
 * @param {string} [options.gridId='selected-work-grid']
 * @param {number|null} [options.limit=null] - Optional explicit maximum (null = show all)
 * @param {Function} [options.onFilterChange]
 */
export function setupWorkFilter(projects, {
  root = document,
  selector = '.selected-work .filter-list button',
  gridId = HOME_WORK_GRID_ID,
  limit = null,
  onFilterChange
} = {}) {
  const filterBtns = root.querySelectorAll(selector);
  const grid = root.getElementById ? root.getElementById(gridId) : root.querySelector(`#${gridId}`);
  if (!grid || !filterBtns.length) return;

  const list = Array.isArray(projects) ? projects : [];
  filterStateByGrid.set(grid, { projects: list, limit, onFilterChange });

  if (grid.id === HOME_WORK_GRID_ID && typeof grid.querySelectorAll === 'function') {
    const activeBtn = Array.from(filterBtns).find((b) => b.classList && b.classList.contains('active'));
    const activeFilter = activeBtn && activeBtn.getAttribute ? (activeBtn.getAttribute('data-filter') || 'All') : 'All';
    reconcileProjectsGrid(grid, list, activeFilter, limit);
    setupTrailerPreviews(grid);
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

      const state = filterStateByGrid.get(grid) || { projects: list, limit, onFilterChange };
      const filter = btn.getAttribute('data-filter') || 'All';
      renderFilteredProjectsGrid(grid, state.projects, filter, state.limit);

      if (typeof state.onFilterChange === 'function') {
        state.onFilterChange(filter);
      }
    });
  });
}
