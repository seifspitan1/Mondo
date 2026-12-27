import { escapeHtml } from '../../shared/dom.js';
import { buildProjectImageAttrs } from './card.js';

export const MARQUEE_DEFAULT_SPEED_PX_PER_SEC = 30;
export const MARQUEE_DUAL_ROW_MIN_COUNT = 4;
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
 * Splits ordered thumbnail projects across top/bottom rows while preserving
 * existing Admin ordering (even indices top, odd indices bottom).
 * Below MARQUEE_DUAL_ROW_MIN_COUNT, returns a single static row with no empty track.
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

  if (list.length < MARQUEE_DUAL_ROW_MIN_COUNT) {
    return { mode: 'static', rows: [list] };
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
 * Duplicate/clone cards are strictly excluded from keyboard tab order and screen readers.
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

/**
 * Generates full accessible marquee HTML markup.
 * Unique projects are emitted once inside semantic <ul> lists; loop clones are
 * placed in sibling aria-hidden containers and capped cleanly.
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
    const rowLabel = isStatic ? 'Thumbnail projects' : `Thumbnail projects row ${rowIdx + 1}`;
    const primaryItems = rowProjects.map((p) => renderMarqueeCard(p, { isClone: false, eager })).join('');

    if (isStatic) {
      const mobileCols = rowProjects.length >= 2 ? 2 : 1;
      return (
        `<div class="thumbnail-marquee__row" data-row-index="${rowIdx}" data-direction="none">` +
        `<div class="thumbnail-marquee__track">` +
        `<ul class="thumbnail-marquee__group" aria-label="${rowLabel}" ` +
        `style="--marquee-static-cols:${rowProjects.length};--marquee-static-mobile-cols:${mobileCols};">` +
        `${primaryItems}</ul></div></div>`
      );
    }

    const cloneSet = rowProjects.map((p) => renderMarqueeCard(p, { isClone: true, eager })).join('');
    // Half A: primary unique list + (clampedRepeats - 1) inert fill sets
    const fillHtml = clampedRepeats > 1
      ? `<div class="thumbnail-marquee__group thumbnail-marquee__group--clone" aria-hidden="true">${cloneSet.repeat(clampedRepeats - 1)}</div>`
      : '';
    // Half B: exact inert duplicate of Half A so translate3d(-cyclePx) wraps seamlessly
    const mirrorHtml = `<div class="thumbnail-marquee__group thumbnail-marquee__group--clone" data-marquee-mirror="true" aria-hidden="true">${cloneSet.repeat(clampedRepeats)}</div>`;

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
    `<div class="thumbnail-marquee" data-marquee-mode="${mode}" data-paused="false" data-in-view="false" data-doc-hidden="false" ${initialState}>` +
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
 * keyboard focus visibility safety, and progressive image warm-up to a mounted
 * .thumbnail-marquee element inside #selected-work-grid.
 *
 * @param {HTMLElement|null} container - Grid container holding .thumbnail-marquee
 * @param {Array<object>} [projects=[]] - Published thumbnail projects for rebuilds on wide resize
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

  // Keyboard focus visibility: ensure tabbed primary card sits cleanly inside clip viewport
  const onFocusIn = (e) => {
    if (reducedMotionMq?.matches) return;
    const link = e.target && typeof e.target.closest === 'function'
      ? e.target.closest('.marquee-card__link')
      : null;
    if (!link || !marqueeEl.contains(link)) return;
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
    // primaryGroup starts at 0 and mirror starts at cyclePx, so clamping shift to [0, cyclePx]
    // guarantees every primary card sits cleanly inside [0, viewportWidth] with zero gap.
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

      const gapPx = readGapPx(trackEl);
      const baseSpan = primaryGroup.getBoundingClientRect().width + gapPx;
      if (baseSpan <= 0) return;

      const neededRepeats = computeCycleRepeats(vpWidth, baseSpan);
      const currentRepeats = Number.parseInt(trackEl.getAttribute('data-marquee-repeats') || '1', 10);

      // Rebuild only inert clone groups when breakpoint/ultrawide resize requires more/fewer repeats
      const rowProjects = rowsData[rowIdx];
      if (rowProjects && neededRepeats !== currentRepeats) {
        const cloneSet = rowProjects.map((p) => renderMarqueeCard(p, { isClone: true, eager: warmDone })).join('');
        trackEl.querySelectorAll('.thumbnail-marquee__group--clone').forEach((n) => n.remove());
        if (neededRepeats > 1) {
          const fill = document.createElement('div');
          fill.className = 'thumbnail-marquee__group thumbnail-marquee__group--clone';
          fill.setAttribute('aria-hidden', 'true');
          fill.innerHTML = cloneSet.repeat(neededRepeats - 1);
          trackEl.appendChild(fill);
        }
        const mirror = document.createElement('div');
        mirror.className = 'thumbnail-marquee__group thumbnail-marquee__group--clone';
        mirror.setAttribute('data-marquee-mirror', 'true');
        mirror.setAttribute('aria-hidden', 'true');
        mirror.innerHTML = cloneSet.repeat(neededRepeats);
        trackEl.appendChild(mirror);
        trackEl.setAttribute('data-marquee-repeats', String(neededRepeats));
      }

      const mirrorEl = trackEl.querySelector('[data-marquee-mirror="true"]');
      const measuredCycle = mirrorEl
        ? mirrorEl.offsetLeft - primaryGroup.offsetLeft
        : Math.round(baseSpan * neededRepeats);

      if (measuredCycle > 0) {
        const durationSec = measuredCycle / speed;
        trackEl.style.setProperty('--marquee-cycle', `${measuredCycle}px`);
        trackEl.style.setProperty('--marquee-duration', `${durationSec.toFixed(3)}s`);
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
