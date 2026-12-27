import { escapeHtml } from '../../shared/dom.js';
import { buildProjectImageAttrs } from './card.js';

export const MARQUEE_DEFAULT_SPEED_PX_PER_SEC = 30;
export const MARQUEE_SINGLE_ROW_MIN_COUNT = 2;
export const MARQUEE_DUAL_ROW_MIN_COUNT = 4;
export const MARQUEE_MIN_UNIQUE_CYCLE_ITEMS = 4;
export const MARQUEE_MAX_CYCLE_REPEATS = 4;
export const MARQUEE_CARD_SIZES = '(max-width: 639px) 60vw, (max-width: 1023px) 38vw, 404px';

const PAUSE_ICON_SVG =
  '<svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">' +
  '<rect x="6" y="4" width="4" height="16" rx="1"/>' +
  '<rect x="14" y="4" width="4" height="16" rx="1"/>' +
  '</svg>';

const PLAY_ICON_SVG =
  '<svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">' +
  '<polygon points="6,4 20,12 6,20"/>' +
  '</svg>';

// Track active marquee lifecycle resources for deterministic teardown
let activeMarqueeCleanup = null;

/**
 * Splits ordered thumbnail projects according to approved small-collection rules:
 * - 0 thumbnails  : empty state
 * - 1 thumbnail   : static single-card presentation (no clones, no motion)
 * - 2-3 thumbnails: one continuous moving row (left direction)
 * - 4+ thumbnails : two opposite-direction moving rows (even top, odd bottom)
 *
 * @param {Array<object>} projects
 * @returns {{ mode: 'empty'|'static'|'marquee', rows: Array<Array<object>> }}
 */
export function partitionMarqueeRows(projects) {
  const list = Array.isArray(projects)
    ? projects.filter((p) => p && p.published !== false)
    : [];

  if (list.length === 0) {
    return { mode: 'empty', rows: [] };
  }

  if (list.length < MARQUEE_SINGLE_ROW_MIN_COUNT) {
    return { mode: 'static', rows: [list] };
  }

  if (list.length < MARQUEE_DUAL_ROW_MIN_COUNT) {
    return { mode: 'marquee', rows: [list] };
  }

  const top = [];
  const bottom = [];
  list.forEach((project, idx) => {
    if (idx % 2 === 0) top.push(project);
    else bottom.push(project);
  });

  return { mode: 'marquee', rows: [top, bottom] };
}

/**
 * Builds the inert cross-row enrichment tail for a dual-row marquee when a row
 * has fewer than MARQUEE_MIN_UNIQUE_CYCLE_ITEMS unique items.
 * Uses only real sibling projects from the other row (never fabricates items),
 * reducing visible side-by-side repetition and keeping row 0 & row 1 staggered.
 *
 * Primary accessible links remain strictly unique across both rows.
 *
 * @param {Array<Array<object>>} rows
 * @param {number} rowIdx
 * @returns {Array<object>}
 */
export function buildRowEnrichmentItems(rows, rowIdx) {
  if (!Array.isArray(rows) || rows.length !== 2) return [];
  const primary = rows[rowIdx];
  const sibling = rows[rowIdx === 0 ? 1 : 0];
  if (!Array.isArray(primary) || !Array.isArray(sibling) || sibling.length === 0) return [];
  if (primary.length >= MARQUEE_MIN_UNIQUE_CYCLE_ITEMS) return [];

  // Rotate row 1's sibling list so matching projects do not stack vertically in the same column
  if (rowIdx === 1 && sibling.length > 1) {
    const shift = Math.floor(sibling.length / 2) || 1;
    return [...sibling.slice(shift), ...sibling.slice(0, shift)];
  }
  return [...sibling];
}

/**
 * Computes a deterministic signature of rendered marquee project fields so
 * identical re-hydrations skip redundant DOM replacement.
 *
 * @param {Array<object>} projects
 * @returns {string}
 */
export function buildMarqueeSignature(projects) {
  if (!Array.isArray(projects) || projects.length === 0) return '';
  return projects
    .filter((p) => p && p.published !== false)
    .map((p) => [
      p.slug || '',
      p.title || '',
      p.image || '',
      p.imageSmall || '',
      p.imageWidth || '',
      p.imageHeight || '',
      p.imageSmallWidth || '',
      p.category || ''
    ].join('\u001f'))
    .join('\u001e');
}

/**
 * Computes bounded repeat count so one cycle spans at least the visible viewport width.
 *
 * @param {number} viewportWidth
 * @param {number} baseGroupWidth
 * @param {number} [maxRepeats=MARQUEE_MAX_CYCLE_REPEATS]
 * @returns {number}
 */
export function computeCycleRepeats(viewportWidth, baseGroupWidth, maxRepeats = MARQUEE_MAX_CYCLE_REPEATS) {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) return 1;
  if (!Number.isFinite(baseGroupWidth) || baseGroupWidth <= 0) return 1;
  const raw = Math.ceil(viewportWidth / baseGroupWidth);
  return Math.min(maxRepeats, Math.max(1, raw));
}

/**
 * Pure HTML template for a single thumbnail marquee card.
 * Duplicate/clone cards remain pointer-clickable to their real project URL while
 * being strictly excluded from keyboard tab order and screen readers.
 *
 * @param {object} project
 * @param {object} [options]
 * @param {boolean} [options.isClone=false]
 * @param {boolean} [options.eager=false]
 * @returns {string}
 */
export function renderMarqueeCard(project, { isClone = false, eager = false } = {}) {
  if (!project) return '';

  const imgAttrs = buildProjectImageAttrs(project, { context: 'card' });
  const sizesAttr = imgAttrs.srcset ? `sizes="${escapeHtml(MARQUEE_CARD_SIZES)}" ` : '';
  const srcSetAttr = imgAttrs.srcset ? `srcset="${escapeHtml(imgAttrs.srcset)}" ` : '';
  const titleText = escapeHtml(project.title || '');
  const slug = escapeHtml(project.slug || '');
  const category = escapeHtml(project.category || 'Thumbnails');
  const alt = isClone ? '' : `${titleText} — game thumbnail`;
  const loading = eager ? 'eager' : 'lazy';

  if (isClone) {
    return (
      `<div class="marquee-card" aria-hidden="true" data-marquee-clone="true">` +
      `<a class="marquee-card__link" href="/work/${slug}" tabindex="-1" aria-hidden="true" data-category="${category}">` +
      `<span class="marquee-card__media">` +
      `<img ${srcSetAttr}${sizesAttr}src="${escapeHtml(imgAttrs.src)}" alt="" width="${imgAttrs.width}" height="${imgAttrs.height}" loading="${loading}" decoding="async" />` +
      `</span>` +
      `<span class="marquee-card__title" aria-hidden="true">${titleText}</span>` +
      `</a></div>`
    );
  }

  return (
    `<li class="marquee-card">` +
    `<a class="marquee-card__link" href="/work/${slug}" data-category="${category}">` +
    `<span class="marquee-card__media">` +
    `<img ${srcSetAttr}${sizesAttr}src="${escapeHtml(imgAttrs.src)}" alt="${alt}" width="${imgAttrs.width}" height="${imgAttrs.height}" loading="${loading}" decoding="async" />` +
    `</span>` +
    `<span class="marquee-card__title">${titleText}</span>` +
    `</a></li>`
  );
}

function buildRowCycleCloneHtml(primaryProjects, enrichmentProjects, repeats, eager) {
  const fullCycleProjects = [...primaryProjects, ...enrichmentProjects];
  const fullCycleHtml = fullCycleProjects
    .map((p) => renderMarqueeCard(p, { isClone: true, eager }))
    .join('');
  const enrichHtml = enrichmentProjects.length > 0
    ? enrichmentProjects.map((p) => renderMarqueeCard(p, { isClone: true, eager })).join('')
    : '';
  const extraFullRepeats = repeats > 1 ? fullCycleHtml.repeat(repeats - 1) : '';
  return {
    fillHtml: (enrichHtml || extraFullRepeats)
      ? `<div class="thumbnail-marquee__group thumbnail-marquee__group--clone" aria-hidden="true">${enrichHtml}${extraFullRepeats}</div>`
      : '',
    mirrorHtml: `<div class="thumbnail-marquee__group thumbnail-marquee__group--clone" data-marquee-mirror="true" aria-hidden="true">${fullCycleHtml.repeat(repeats)}</div>`
  };
}

/**
 * Generates full accessible marquee HTML markup.
 * Unique projects are emitted once inside semantic <ul> lists; loop clones and
 * optional cross-row inert enrichment sit in sibling aria-hidden containers.
 *
 * @param {Array<object>} projects
 * @param {object} [options]
 * @param {number} [options.cycleRepeats=1]
 * @param {boolean} [options.eager=false]
 * @returns {string}
 */
export function renderThumbnailMarqueeHtml(projects, { cycleRepeats = 1, eager = false } = {}) {
  const { mode, rows } = partitionMarqueeRows(projects);
  if (mode === 'empty') return '';

  const isStatic = mode === 'static';
  const clampedRepeats = isStatic ? 1 : Math.min(MARQUEE_MAX_CYCLE_REPEATS, Math.max(1, cycleRepeats));

  const rowsHtml = rows.map((rowProjects, rowIdx) => {
    const direction = rowIdx === 0 ? 'left' : 'right';
    const rowLabel = (isStatic || rows.length === 1)
      ? 'Thumbnail projects'
      : `Thumbnail projects row ${rowIdx + 1}`;
    const primaryItems = rowProjects.map((p) => renderMarqueeCard(p, { isClone: false, eager })).join('');

    if (isStatic) {
      return (
        `<div class="thumbnail-marquee__row" data-row-index="${rowIdx}" data-direction="none">` +
        `<div class="thumbnail-marquee__track">` +
        `<ul class="thumbnail-marquee__group" aria-label="${rowLabel}" ` +
        `style="--marquee-static-cols:${rowProjects.length};--marquee-static-mobile-cols:1;">` +
        `${primaryItems}</ul></div></div>`
      );
    }

    const enrichment = buildRowEnrichmentItems(rows, rowIdx);
    const { fillHtml, mirrorHtml } = buildRowCycleCloneHtml(rowProjects, enrichment, clampedRepeats, eager);

    return (
      `<div class="thumbnail-marquee__row" data-row-index="${rowIdx}" data-direction="${direction}">` +
      `<div class="thumbnail-marquee__track" data-marquee-repeats="${clampedRepeats}">` +
      `<ul class="thumbnail-marquee__group" data-marquee-primary="true" aria-label="${rowLabel}">${primaryItems}</ul>` +
      `${fillHtml}${mirrorHtml}` +
      `</div></div>`
    );
  }).join('');

  const controlsHtml = isStatic
    ? ''
    : (
      `<div class="thumbnail-marquee__controls">` +
      `<button type="button" class="thumbnail-marquee__toggle" aria-pressed="false" aria-label="Pause thumbnail marquee">` +
      `<span class="thumbnail-marquee__toggle-icon">${PAUSE_ICON_SVG}</span>` +
      `<span class="thumbnail-marquee__toggle-label">Pause</span>` +
      `</button></div>`
    );

  const initialState = isStatic ? 'data-ready="true"' : 'data-ready="false"';
  return (
    `<div class="thumbnail-marquee" data-marquee-mode="${mode}" data-row-count="${rows.length}" data-paused="false" data-in-view="false" data-doc-hidden="false" ${initialState}>` +
    `<div class="thumbnail-marquee__rows">${rowsHtml}</div>` +
    `${controlsHtml}` +
    `</div>`
  );
}

function readMarqueeSpeed(marqueeEl) {
  if (typeof window === 'undefined' || typeof window.getComputedStyle !== 'function' || !marqueeEl) {
    return MARQUEE_DEFAULT_SPEED_PX_PER_SEC;
  }
  const raw = window.getComputedStyle(marqueeEl).getPropertyValue('--marquee-speed').trim();
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) && parsed >= 5 && parsed <= 240
    ? parsed
    : MARQUEE_DEFAULT_SPEED_PX_PER_SEC;
}

function readGapPx(el) {
  if (typeof window === 'undefined' || typeof window.getComputedStyle !== 'function' || !el) {
    return 20;
  }
  const raw = window.getComputedStyle(el).columnGap || window.getComputedStyle(el).gap || '20px';
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 20;
}

function ensureToggleUi(btn, paused) {
  if (!btn) return;
  btn.setAttribute('aria-pressed', String(paused));
  btn.setAttribute('aria-label', paused ? 'Resume thumbnail marquee' : 'Pause thumbnail marquee');
  const iconEl = btn.querySelector('.thumbnail-marquee__toggle-icon');
  const labelEl = btn.querySelector('.thumbnail-marquee__toggle-label');
  if (iconEl) iconEl.innerHTML = paused ? PLAY_ICON_SVG : PAUSE_ICON_SVG;
  if (labelEl) labelEl.textContent = paused ? 'Resume' : 'Pause';
}

function warmMarqueeImages(marqueeEl) {
  if (!marqueeEl || typeof marqueeEl.querySelectorAll !== 'function') return;
  const imgs = marqueeEl.querySelectorAll('img[loading="lazy"]');
  imgs.forEach((img) => {
    img.loading = 'eager';
    img.setAttribute('loading', 'eager');
  });
}

function isKeyboardFocusVisible(el) {
  if (!el || typeof el.matches !== 'function') return true;
  try {
    return el.matches(':focus-visible');
  } catch {
    return true;
  }
}

/**
 * Releases observers, listeners, and timers associated with the active marquee.
 */
export function cleanupThumbnailMarquee() {
  if (typeof activeMarqueeCleanup === 'function') {
    activeMarqueeCleanup();
    activeMarqueeCleanup = null;
  }
}

/**
 * Binds layout sizing, viewport/visibility auto-pause, pause/resume toggle,
 * keyboard-only focus centering (never interfering with pointer/touch clicks),
 * and progressive image warm-up to a mounted .thumbnail-marquee element.
 *
 * @param {HTMLElement|null} container - Grid container holding .thumbnail-marquee
 * @param {Array<object>} [projects=[]] - Published thumbnail projects for resize rebuilds
 */
export function setupThumbnailMarquee(container, projects = []) {
  cleanupThumbnailMarquee();
  if (!container || typeof container.querySelector !== 'function' || typeof window === 'undefined' || typeof document === 'undefined') {
    return;
  }

  const marqueeEl = container.querySelector('.thumbnail-marquee');
  if (!marqueeEl) return;

  const isMarquee = marqueeEl.getAttribute('data-marquee-mode') === 'marquee';
  const rowsData = partitionMarqueeRows(projects).rows;

  const cleanups = [];
  let userPaused = false;
  let warmDone = false;
  let lastInputWasPointer = false;

  const reducedMotionMq = typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : null;

  const syncDocVisibility = () => {
    marqueeEl.setAttribute('data-doc-hidden', String(Boolean(document.hidden)));
  };
  syncDocVisibility();
  document.addEventListener('visibilitychange', syncDocVisibility);
  cleanups.push(() => document.removeEventListener('visibilitychange', syncDocVisibility));

  // Pre-warm lazy images only when approaching viewport so hero load stays lean
  const warmOnce = () => {
    if (warmDone) return;
    warmDone = true;
    warmMarqueeImages(marqueeEl);
  };

  if (typeof IntersectionObserver === 'function') {
    const warmObserver = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          warmOnce();
          warmObserver.disconnect();
        }
      },
      { rootMargin: '420px 0px' }
    );
    warmObserver.observe(marqueeEl);
    cleanups.push(() => warmObserver.disconnect());
  } else {
    warmOnce();
  }

  if (!isMarquee) {
    activeMarqueeCleanup = () => {
      cleanups.forEach((fn) => fn());
    };
    return;
  }

  // Pause motion when section leaves the viewport
  if (typeof IntersectionObserver === 'function') {
    const viewObserver = new IntersectionObserver(
      (entries) => {
        const visible = entries.some((e) => e.isIntersecting);
        marqueeEl.setAttribute('data-in-view', String(visible));
      },
      { threshold: 0.01 }
    );
    viewObserver.observe(marqueeEl);
    cleanups.push(() => viewObserver.disconnect());
  } else {
    marqueeEl.setAttribute('data-in-view', 'true');
  }

  // Track pointer vs keyboard intent so mouse/touch focusin never repositions the track
  const onPointerDown = () => {
    lastInputWasPointer = true;
  };
  const onKeyDown = (e) => {
    if (e && (e.key === 'Tab' || e.key.startsWith('Arrow') || e.key === 'Home' || e.key === 'End')) {
      lastInputWasPointer = false;
    }
  };
  marqueeEl.addEventListener('pointerdown', onPointerDown, true);
  marqueeEl.addEventListener('mousedown', onPointerDown, true);
  marqueeEl.addEventListener('touchstart', onPointerDown, { capture: true, passive: true });
  document.addEventListener('keydown', onKeyDown, true);
  cleanups.push(() => {
    marqueeEl.removeEventListener('pointerdown', onPointerDown, true);
    marqueeEl.removeEventListener('mousedown', onPointerDown, true);
    marqueeEl.removeEventListener('touchstart', onPointerDown, true);
    document.removeEventListener('keydown', onKeyDown, true);
  });

  // Pause/resume button
  const toggleBtn = marqueeEl.querySelector('.thumbnail-marquee__toggle');
  if (toggleBtn) {
    const onToggle = () => {
      userPaused = !userPaused;
      marqueeEl.setAttribute('data-paused', String(userPaused));
      ensureToggleUi(toggleBtn, userPaused);
    };
    toggleBtn.addEventListener('click', onToggle);
    cleanups.push(() => toggleBtn.removeEventListener('click', onToggle));
  }

  // Keyboard-only focus centering: never run on cloned links or pointer/touch focus
  const onFocusIn = (e) => {
    if (reducedMotionMq?.matches || lastInputWasPointer) return;
    const link = e.target && typeof e.target.closest === 'function'
      ? e.target.closest('.marquee-card__link')
      : null;
    if (!link || !marqueeEl.contains(link)) return;
    if (link.closest('[data-marquee-clone="true"]')) return;
    if (!isKeyboardFocusVisible(link)) return;

    const rowEl = link.closest('.thumbnail-marquee__row');
    const trackEl = rowEl?.querySelector('.thumbnail-marquee__track');
    if (!rowEl || !trackEl) return;

    const cyclePx = Number.parseFloat(trackEl.style.getPropertyValue('--marquee-cycle'));
    const durationSec = Number.parseFloat(trackEl.style.getPropertyValue('--marquee-duration'));
    if (!Number.isFinite(cyclePx) || cyclePx <= 0 || !Number.isFinite(durationSec) || durationSec <= 0) return;

    const rowRect = rowEl.getBoundingClientRect();
    const linkRect = link.getBoundingClientRect();
    const margin = 32;
    if (linkRect.left >= rowRect.left + margin && linkRect.right <= rowRect.right - margin) {
      return;
    }

    const direction = rowEl.getAttribute('data-direction');
    const cardEl = link.closest('.marquee-card');
    const desiredLeft = Math.max(margin, (rowRect.width - linkRect.width) / 2);
    const naturalOffset = cardEl ? cardEl.offsetLeft : 0;
    const targetShift = Math.max(0, Math.min(cyclePx, naturalOffset - desiredLeft));
    const progress = direction === 'right'
      ? (cyclePx - targetShift) / cyclePx
      : targetShift / cyclePx;
    const offsetSec = (progress * durationSec).toFixed(3);
    trackEl.style.animationName = 'none';
    void trackEl.offsetWidth;
    trackEl.style.animationDelay = `-${offsetSec}s`;
    trackEl.style.animationName = '';
  };
  marqueeEl.addEventListener('focusin', onFocusIn);
  cleanups.push(() => marqueeEl.removeEventListener('focusin', onFocusIn));

  const syncClonesAndMetrics = () => {
    const vpWidth = Math.max(1, document.documentElement?.clientWidth || window.innerWidth || 1280);
    marqueeEl.style.setProperty('--marquee-vp-width', `${vpWidth}px`);

    const speed = readMarqueeSpeed(marqueeEl);
    const rowEls = Array.from(marqueeEl.querySelectorAll('.thumbnail-marquee__row'));

    rowEls.forEach((rowEl, rowIdx) => {
      const trackEl = rowEl.querySelector('.thumbnail-marquee__track');
      const primaryGroup = rowEl.querySelector('[data-marquee-primary="true"]');
      if (!trackEl || !primaryGroup) return;

      if (reducedMotionMq?.matches) {
        trackEl.style.removeProperty('--marquee-cycle');
        trackEl.style.removeProperty('--marquee-duration');
        trackEl.style.removeProperty('animation-delay');
        return;
      }

      const rowProjects = rowsData[rowIdx];
      if (!rowProjects) return;

      const enrichment = buildRowEnrichmentItems(rowsData, rowIdx);
      const gapPx = readGapPx(trackEl);
      const primaryCard = primaryGroup.querySelector('.marquee-card');
      const cardWidth = primaryCard ? primaryCard.getBoundingClientRect().width : 0;
      const primarySpan = primaryGroup.getBoundingClientRect().width + gapPx;
      const cardStep = cardWidth > 0 ? cardWidth + gapPx : 0;
      const singleCycleSpan = primarySpan + (enrichment.length * cardStep);
      if (singleCycleSpan <= 0) return;

      const neededRepeats = computeCycleRepeats(vpWidth, singleCycleSpan);
      const currentRepeats = Number.parseInt(trackEl.getAttribute('data-marquee-repeats') || '1', 10);

      if (neededRepeats !== currentRepeats) {
        const { fillHtml, mirrorHtml } = buildRowCycleCloneHtml(rowProjects, enrichment, neededRepeats, warmDone);
        trackEl.querySelectorAll('.thumbnail-marquee__group--clone').forEach((n) => n.remove());
        if (fillHtml) {
          trackEl.insertAdjacentHTML('beforeend', fillHtml);
        }
        trackEl.insertAdjacentHTML('beforeend', mirrorHtml);
        trackEl.setAttribute('data-marquee-repeats', String(neededRepeats));
      }

      const mirrorEl = trackEl.querySelector('[data-marquee-mirror="true"]');
      const measuredCycle = mirrorEl
        ? mirrorEl.offsetLeft - primaryGroup.offsetLeft
        : Math.round(singleCycleSpan * neededRepeats);

      if (measuredCycle > 0) {
        const durationSec = measuredCycle / speed;
        trackEl.style.setProperty('--marquee-cycle', `${measuredCycle}px`);
        trackEl.style.setProperty('--marquee-duration', `${durationSec.toFixed(3)}s`);

        // Apply one-time half-card visual stagger on row 1 so columns never lock into a rigid grid
        if (rowIdx === 1 && trackEl.dataset && !trackEl.dataset.phaseSeeded && cardStep > 0) {
          trackEl.dataset.phaseSeeded = 'true';
          const staggerOffset = ((cardStep * 0.45) % measuredCycle) / speed;
          trackEl.style.animationDelay = `-${staggerOffset.toFixed(3)}s`;
        }
      }
    });

    marqueeEl.setAttribute('data-ready', 'true');
  };

  syncClonesAndMetrics();

  let resizeRaf = 0;
  const scheduleSync = () => {
    if (resizeRaf) return;
    resizeRaf = window.requestAnimationFrame(() => {
      resizeRaf = 0;
      syncClonesAndMetrics();
    });
  };

  if (typeof ResizeObserver === 'function') {
    const ro = new ResizeObserver(scheduleSync);
    ro.observe(document.documentElement || marqueeEl);
    cleanups.push(() => ro.disconnect());
  } else {
    window.addEventListener('resize', scheduleSync, { passive: true });
    cleanups.push(() => window.removeEventListener('resize', scheduleSync));
  }

  if (reducedMotionMq && typeof reducedMotionMq.addEventListener === 'function') {
    reducedMotionMq.addEventListener('change', scheduleSync);
    cleanups.push(() => reducedMotionMq.removeEventListener('change', scheduleSync));
  }

  cleanups.push(() => {
    if (resizeRaf) {
      window.cancelAnimationFrame(resizeRaf);
      resizeRaf = 0;
    }
  });

  activeMarqueeCleanup = () => {
    cleanups.forEach((fn) => fn());
  };
}
