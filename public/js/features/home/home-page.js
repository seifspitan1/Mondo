import { escapeHtml } from '../../shared/dom.js';
import { loadPublicContent } from '../../shared/api.js';
import { defaultSettings } from '../../shared/defaults.js';
import { updateFooterSocials, isValidDiscordStudioUrl } from '../../shared/footer-socials.js';
import { renderPackages, setupPackageToggle } from '../packages/package-toggle.js';
import {
  initPackagesMotion,
  transitionPackageGroups,
  unmountPackagesMotion,
  cancelActivePackagesTransition
} from '../packages/packages-motion.js';
import {
  CATALOG_STATES,
  setupWorkFilter,
  renderWorkLoadingState,
  renderWorkUnavailableState
} from '../work/filter.js';
import { cleanupTrailerPreviews, setupTrailerPreviews } from '../work/trailer-preview.js';
import { renderProjectCard } from '../work/card.js';
import {
  buildMarqueeSignature,
  cleanupThumbnailMarquee,
  renderThumbnailMarqueeHtml,
  setupThumbnailMarquee
} from '../work/thumbnail-marquee.js';
import { isValidFaqList, renderFaqs } from '../faq/faq-list.js';
import { createCleanMorphRuntime } from '../film/film-playback-engine.js';

export { renderFaqs, updateFooterSocials };

const DISCORD_CTA_INNER = `
  <span class="contact-discord-btn__primary">Contact Ozai</span>
  <span class="contact-discord-btn__secondary">
    <span>via Discord</span>
    <svg class="contact-discord-btn__icon" width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028 14.09 14.09 0 0 0 1.226-1.994.076.076 0 0 0-.041-.106 13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.028ZM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418Zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418Z" />
    </svg>
  </span>
`.trim();

/**
 * Validates whether a configured Studio discordUrl is a safe HTTPS Discord link.
 * @param {string} url
 * @returns {boolean}
 */
export function isValidDiscordContactUrl(url) {
  return isValidDiscordStudioUrl(url);
}

const DEFAULT_DISCORD_CONTACT_URL = 'https://discord.com/users/1156746551968923648';

/**
 * Updates the central Discord contact CTA beneath homepage packages.
 * Uses owner-configured settings.discordUrl when valid; otherwise falls back to
 * the Owner-approved Discord profile URL.
 * @param {object} settings - Studio settings object
 * @param {Document|HTMLElement} [root=document]
 */
export function updateCentralDiscordCta(settings, root = document) {
  const container = root.getElementById
    ? root.getElementById('contact-mondo')
    : (root.querySelector ? root.querySelector('#contact-mondo') : null);
  if (!container) return;

  const existing = container.querySelector ? container.querySelector('.contact-discord-btn') : null;
  const hadFocus = typeof document !== 'undefined' && existing && document.activeElement === existing;
  const inner = (existing && existing.innerHTML) ? existing.innerHTML : DISCORD_CTA_INNER;
  const rawUrl = settings && typeof settings.discordUrl === 'string' ? settings.discordUrl.trim() : '';
  const targetUrl = isValidDiscordContactUrl(rawUrl) ? rawUrl : DEFAULT_DISCORD_CONTACT_URL;

  container.innerHTML = `<a class="contact-discord-btn" href="${escapeHtml(targetUrl)}" target="_blank" rel="noopener noreferrer" data-contact-destination="discord">${inner}</a>`;

  if (hadFocus && container.querySelector) {
    const nextBtn = container.querySelector('.contact-discord-btn');
    if (nextBtn && typeof nextBtn.focus === 'function') {
      nextBtn.focus({ preventScroll: true });
    }
  }
}

/**
 * Updates the hero section description text if provided.
 * Hero tagline permanently removed from homepage per design specs.
 * @param {string} [_tagline]
 * @param {Document|HTMLElement} [_root=document]
 */
export function updateHeroTagline(_tagline, _root = document) {
  // Hero tagline permanently removed from homepage
}

export const PACKAGES_STATES = Object.freeze({
  LOADING: 'loading',
  LOADED: 'loaded',
  FALLBACK: 'fallback'
});

export const PACKAGES_FALLBACK_TIMEOUT_MS = 10_000;

const PACKAGES_FALLBACK_NOTICE_TEXT =
  'Standard studio packages shown — live pricing could not be loaded right now.';

const PACKAGES_SKELETON_CARD_HTML = (featured = false) => `
  <div class="package-skeleton${featured ? ' package-skeleton--featured' : ''}" aria-hidden="true">
    <div class="package-skeleton__topline"></div>
    <div class="package-skeleton__title"></div>
    <div class="package-skeleton__subtitle"></div>
    <div class="package-skeleton__price"></div>
    <div class="package-skeleton__features">
      <div class="package-skeleton__line"></div>
      <div class="package-skeleton__line"></div>
      <div class="package-skeleton__line"></div>
    </div>
    <div class="package-skeleton__cta"></div>
  </div>`;

/**
 * Validates a single package record against the existing packageSchema contract.
 * @param {*} item
 * @returns {boolean}
 */
export function isValidPackageItem(item) {
  return Boolean(
    item &&
    typeof item === 'object' &&
    !Array.isArray(item) &&
    typeof item.id === 'string' &&
    item.id.trim().length > 0 &&
    item.id.length <= 80 &&
    typeof item.name === 'string' &&
    item.name.trim().length > 0 &&
    item.name.length <= 80 &&
    typeof item.subtitle === 'string' &&
    item.subtitle.length <= 180 &&
    typeof item.price === 'string' &&
    item.price.trim().length > 0 &&
    item.price.length <= 100 &&
    typeof item.cadence === 'string' &&
    item.cadence.length <= 80 &&
    Array.isArray(item.features) &&
    item.features.length >= 1 &&
    item.features.length <= 8 &&
    item.features.every((f) => typeof f === 'string' && f.trim().length > 0 && f.length <= 200) &&
    typeof item.monthly === 'boolean' &&
    typeof item.highlighted === 'boolean'
  );
}

/**
 * Validates a packages array (empty [] is valid per packageSchema; max 12 items).
 * @param {*} packages
 * @returns {boolean}
 */
export function isValidPackageList(packages) {
  return Array.isArray(packages) && packages.length <= 12 && packages.every(isValidPackageItem);
}

/**
 * Renders neutral dimension-reserving loading placeholders into #packages-grid.
 * @param {HTMLElement|null} container
 */
export function renderPackagesLoadingState(container) {
  if (!container) return;
  if (container.dataset) {
    container.dataset.packagesState = PACKAGES_STATES.LOADING;
    delete container.dataset.packagesFallback;
  }
  if (typeof container.setAttribute === 'function') {
    container.setAttribute('aria-busy', 'true');
    container.setAttribute('aria-label', 'Loading packages');
  }
  container.innerHTML =
    PACKAGES_SKELETON_CARD_HTML(false) +
    PACKAGES_SKELETON_CARD_HTML(true) +
    PACKAGES_SKELETON_CARD_HTML(false);
}

function clearPackagesFallbackNotice(stageEl) {
  if (!stageEl || typeof stageEl.querySelector !== 'function') return;
  const existing = stageEl.querySelector('.packages-fallback-notice');
  if (!existing) return;
  if (typeof existing.remove === 'function') existing.remove();
  else if (existing.parentNode && typeof existing.parentNode.removeChild === 'function') {
    existing.parentNode.removeChild(existing);
  }
}

function syncPackagesFallbackNotice(stageEl, gridEl, visible) {
  if (!stageEl) return;
  if (!visible) {
    clearPackagesFallbackNotice(stageEl);
    return;
  }
  if (typeof stageEl.querySelector === 'function' && stageEl.querySelector('.packages-fallback-notice')) {
    return;
  }
  const ownerDoc =
    stageEl.ownerDocument ||
    gridEl?.ownerDocument ||
    (typeof document !== 'undefined' ? document : null);
  if (!ownerDoc || typeof ownerDoc.createElement !== 'function') return;

  const notice = ownerDoc.createElement('p');
  notice.className = 'packages-fallback-notice';
  if (typeof notice.setAttribute === 'function') {
    notice.setAttribute('role', 'status');
  }
  notice.textContent = PACKAGES_FALLBACK_NOTICE_TEXT;

  if (gridEl && typeof stageEl.insertBefore === 'function' && gridEl.nextSibling) {
    stageEl.insertBefore(notice, gridEl.nextSibling);
  } else if (typeof stageEl.appendChild === 'function') {
    stageEl.appendChild(notice);
  }
}

function syncPackagesBrandMark(stageEl, cardCount) {
  if (!stageEl || !stageEl.classList) return;
  if (cardCount !== 3) {
    stageEl.classList.add('is-non-orbital-count');
  } else {
    stageEl.classList.remove('is-non-orbital-count');
  }
}

// Track active async operations for stale request cancellation
let activeHomeOp = 0;
let activeCleanMorphRuntime = null;
let activePackagesTimeoutCleanup = null;

/**
 * Phase 5C Stage G1: Route Lifecycle Contract — Mount Landing Page.
 * Mounts interactive features (package toggle, work filter, API hydration).
 * Safe, idempotent, and cancellation-aware.
 *
 * @param {object} [context]
 * @param {Document|HTMLElement} [context.root=document]
 * @param {Function} [context.fetchContent=loadPublicContent]
 * @param {number|string} [context.operationId]
 * @param {AbortSignal} [context.signal]
 * @param {Function} [context.registerCleanup]
 * @param {number} [context.packagesTimeoutMs=PACKAGES_FALLBACK_TIMEOUT_MS]
 * @returns {Promise<void>}
 */
export async function mountHome({
  root = document,
  fetchContent = loadPublicContent,
  operationId = null,
  signal = null,
  registerCleanup = null,
  packagesTimeoutMs = PACKAGES_FALLBACK_TIMEOUT_MS
} = {}) {
  const scopeEl =
    root.body ||
    (root.getElementById ? root.getElementById('packages-grid') : null) ||
    (root.querySelector ? root.querySelector('.faq-list') : null);
  if (scopeEl && scopeEl.dataset && scopeEl.dataset.homeMounted === 'true') {
    return;
  }
  if (scopeEl && scopeEl.dataset) {
    scopeEl.dataset.homeMounted = 'true';
    scopeEl.dataset.homeInitialized = 'true';
  }

  const currentOp = operationId || ++activeHomeOp;

  if (typeof activePackagesTimeoutCleanup === 'function') {
    activePackagesTimeoutCleanup();
    activePackagesTimeoutCleanup = null;
  }

  if (activeCleanMorphRuntime && typeof activeCleanMorphRuntime.destroy === 'function') {
    activeCleanMorphRuntime.destroy();
    activeCleanMorphRuntime = null;
  }
  activeCleanMorphRuntime = createCleanMorphRuntime({ root });
  if (typeof registerCleanup === 'function') {
    registerCleanup(() => {
      if (typeof activePackagesTimeoutCleanup === 'function') {
        activePackagesTimeoutCleanup();
        activePackagesTimeoutCleanup = null;
      }
      if (activeCleanMorphRuntime && typeof activeCleanMorphRuntime.destroy === 'function') {
        activeCleanMorphRuntime.destroy();
        activeCleanMorphRuntime = null;
      }
    });
  }

  // P09-FIX-D: Single-pass authoritative Packages hydration (LOADING -> LOADED | FALLBACK).
  // Never seed or render defaultSettings.packages during the pending-data state.
  let currentPackages = null;
  let packagesState = PACKAGES_STATES.LOADING;
  let isMonthly = false;
  let packagesMotionInitialized = false;
  let packagesTimeoutId = null;

  const packagesStage = root.getElementById ? root.getElementById('packages-stage') : (root.querySelector ? root.querySelector('#packages-stage') : null);
  const packagesContainer = root.getElementById ? root.getElementById('packages-grid') : root.querySelector('#packages-grid');
  const faqContainer = root.querySelector ? root.querySelector('.faq-list') : null;

  const hasInitialSkeletons = Boolean(
    packagesContainer &&
    packagesContainer.dataset?.packagesState === PACKAGES_STATES.LOADING &&
    typeof packagesContainer.innerHTML === 'string' &&
    packagesContainer.innerHTML.includes('package-skeleton')
  );
  if (packagesContainer && !hasInitialSkeletons) {
    renderPackagesLoadingState(packagesContainer);
  }
  syncPackagesFallbackNotice(packagesStage, packagesContainer, false);

  // Keep static centerpiece logo aligned to the 3 neutral orbital placeholders during loading
  syncPackagesBrandMark(packagesStage, 3);

  const clearPackagesTimeout = () => {
    if (packagesTimeoutId !== null) {
      clearTimeout(packagesTimeoutId);
      packagesTimeoutId = null;
    }
    if (signal && typeof signal.removeEventListener === 'function') {
      signal.removeEventListener('abort', clearPackagesTimeout);
    }
    if (activePackagesTimeoutCleanup === clearPackagesTimeout) {
      activePackagesTimeoutCleanup = null;
    }
  };
  activePackagesTimeoutCleanup = clearPackagesTimeout;
  if (signal && typeof signal.addEventListener === 'function') {
    signal.addEventListener('abort', clearPackagesTimeout, { once: true });
  }

  const ensurePackagesMotion = () => {
    if (packagesMotionInitialized || !packagesStage || !packagesContainer) return;
    packagesMotionInitialized = true;
    initPackagesMotion({
      root,
      stage: packagesStage,
      grid: packagesContainer
    });
  };

  const applyResolvedPackages = (packages, state) => {
    if (currentOp !== activeHomeOp || (signal && signal.aborted)) return;
    clearPackagesTimeout();
    currentPackages = packages;
    packagesState = state;

    if (packagesContainer) {
      if (packagesContainer.dataset) {
        packagesContainer.dataset.packagesState = state;
        if (state === PACKAGES_STATES.FALLBACK) {
          packagesContainer.dataset.packagesFallback = 'true';
        } else {
          delete packagesContainer.dataset.packagesFallback;
        }
      }
      if (typeof packagesContainer.removeAttribute === 'function') {
        packagesContainer.removeAttribute('aria-busy');
        if (
          typeof packagesContainer.getAttribute !== 'function' ||
          packagesContainer.getAttribute('aria-label') === 'Loading packages'
        ) {
          packagesContainer.removeAttribute('aria-label');
        }
      }
      cancelActivePackagesTransition();
      renderPackages(packagesContainer, currentPackages, isMonthly);
    }

    const displayedCount = Array.isArray(currentPackages)
      ? currentPackages.filter((p) => p.monthly === isMonthly).length
      : 0;
    syncPackagesBrandMark(packagesStage, displayedCount);
    syncPackagesFallbackNotice(packagesStage, packagesContainer, state === PACKAGES_STATES.FALLBACK);
    ensurePackagesMotion();
  };

  const applyPackagesFallback = () => {
    if (packagesState !== PACKAGES_STATES.LOADING) return;
    const fallbackPackages = Array.isArray(defaultSettings.packages) ? defaultSettings.packages : [];
    applyResolvedPackages(fallbackPackages, PACKAGES_STATES.FALLBACK);
  };

  // Align cross-page hash destinations synchronously before first paint / crossfade capture
  const docElInit = root.documentElement || (typeof document !== 'undefined' ? document.documentElement : null);
  const hasIntroInit = Boolean(docElInit && docElInit.classList && docElInit.classList.contains('has-intro'));
  if (typeof window !== 'undefined' && window.location.hash && !hasIntroInit && typeof window.__MONDO_SCROLL_TO_ANCHOR__ === 'function') {
    window.__MONDO_SCROLL_TO_ANCHOR__(window.location.hash, { smooth: false });
    activeCleanMorphRuntime?.refresh?.();
  }

  setupPackageToggle({
    root,
    onToggle: (monthly) => {
      if (monthly === isMonthly) return;
      isMonthly = monthly;
      // Preserve neutral placeholders while settings are pending; never render defaults early
      if (packagesState === PACKAGES_STATES.LOADING || !Array.isArray(currentPackages)) {
        return;
      }
      transitionPackageGroups({
        stage: packagesStage,
        grid: packagesContainer,
        toMonthly: isMonthly,
        renderNext: () => {
          renderPackages(packagesContainer, currentPackages, isMonthly);
          const displayedCount = Array.isArray(currentPackages)
            ? currentPackages.filter((p) => p.monthly === isMonthly).length
            : 0;
          syncPackagesBrandMark(packagesStage, displayedCount);
        }
      });
    }
  });

  // Phase 06-FIX-C: Database-only Selected Work lifecycle (LOADING -> LOADED/EMPTY/PARTIAL/UNAVAILABLE).
  // Bind category filter buttons immediately so clicks during loading are remembered without
  // rendering a false empty state or seeding from hardcoded DOM cards.
  const workGrid = root.getElementById
    ? root.getElementById('selected-work-grid')
    : (root.querySelector ? root.querySelector('#selected-work-grid') : null);
  let activeHomeFetchSeq = 0;

  const renderHomeWork = ({ grid, displayList, filter, isPartial, onRetry, partialNoticeHtml }) => {
    if (displayList.length === 0) {
      cleanupThumbnailMarquee();
      grid.classList?.remove?.('is-marquee-active');
      if (grid.dataset) delete grid.dataset.marqueeSignature;
      return false;
    }

    const usesMarqueeFilter = filter === 'All' || filter === 'Thumbnails';
    const thumbnails = usesMarqueeFilter ? displayList.filter((p) => p.category === 'Thumbnails') : [];
    const nonThumbnails = usesMarqueeFilter ? displayList.filter((p) => p.category !== 'Thumbnails') : displayList;

    if (thumbnails.length === 0) {
      cleanupThumbnailMarquee();
      grid.classList?.remove?.('is-marquee-active');
      if (grid.dataset) delete grid.dataset.marqueeSignature;
      return false;
    }

    if (typeof grid.removeAttribute === 'function') {
      grid.removeAttribute('aria-busy');
      grid.removeAttribute('aria-label');
    }
    grid.classList?.add?.('is-marquee-active');
    const marqueeHtml = renderThumbnailMarqueeHtml(thumbnails, { cycleRepeats: 1, eager: false });
    let trailingHtml = '';
    if (nonThumbnails.length > 0) {
      const hasTrailers = nonThumbnails.some((p) => p.category === 'Trailers');
      const subhead = hasTrailers
        ? '<h3 class="selected-work-trailers__heading">Trailers</h3>'
        : '';
      const cardsHtml = nonThumbnails.map((p, i) => renderProjectCard(p, i, { eager: false })).join('');
      trailingHtml = `<div class="selected-work-trailers">${subhead}<div class="work-grid selected-work-trailers-grid">${cardsHtml}</div></div>`;
    }
    grid.innerHTML = partialNoticeHtml + marqueeHtml + trailingHtml;
    if (grid.dataset) {
      grid.dataset.catalogState = isPartial ? CATALOG_STATES.PARTIAL : CATALOG_STATES.LOADED;
      grid.dataset.marqueeSignature = buildMarqueeSignature(thumbnails);
    }
    if (isPartial && onRetry && grid.querySelector) {
      const retryBtn = grid.querySelector('.work-retry-btn');
      if (retryBtn && typeof retryBtn.addEventListener === 'function') {
        retryBtn.addEventListener('click', onRetry);
      }
    }
    setupThumbnailMarquee(grid, thumbnails);
    if (nonThumbnails.length > 0) {
      setupTrailerPreviews(grid);
    }
    return true;
  };

  const reconcileHomeWork = ({ grid, expected, filter, currentState, desiredState, cardMatchesProject }) => {
    const usesMarqueeFilter = filter === 'All' || filter === 'Thumbnails';
    const expectedThumbnails = usesMarqueeFilter ? expected.filter((p) => p.category === 'Thumbnails') : [];
    const expectedOthers = usesMarqueeFilter ? expected.filter((p) => p.category !== 'Thumbnails') : expected;

    if (expectedThumbnails.length === 0) {
      return grid.dataset?.marqueeSignature ? false : undefined;
    }
    const expectedSig = buildMarqueeSignature(expectedThumbnails);
    const hasMarquee = Boolean(grid.querySelector && grid.querySelector('.thumbnail-marquee'));
    const cards = typeof grid.querySelectorAll === 'function'
      ? Array.from(grid.querySelectorAll('.project-card'))
      : [];
    return Boolean(
      currentState === desiredState &&
      hasMarquee &&
      grid.dataset?.marqueeSignature === expectedSig &&
      cards.length === expectedOthers.length &&
      cards.every((card, idx) => cardMatchesProject(card, expectedOthers[idx]))
    );
  };

  const applyHomeProjects = (projects, catalogState) => {
    if (!workGrid || currentOp !== activeHomeOp || (signal && signal.aborted)) return;
    setupWorkFilter(projects, {
      root,
      catalogState,
      onRetry: () => loadHomeContent({ fresh: true }),
      customRenderer: renderHomeWork,
      customReconciler: reconcileHomeWork
    });
  };

  const applyHomeUnavailable = (message) => {
    if (!workGrid || currentOp !== activeHomeOp || (signal && signal.aborted)) return;
    cleanupThumbnailMarquee();
    setupWorkFilter([], {
      root,
      catalogState: CATALOG_STATES.UNAVAILABLE,
      onRetry: () => loadHomeContent({ fresh: true }),
      customRenderer: renderHomeWork,
      customReconciler: reconcileHomeWork
    });
    renderWorkUnavailableState(workGrid, {
      message: message || 'Portfolio projects are temporarily unavailable. Please try again.',
      onRetry: () => loadHomeContent({ fresh: true })
    });
  };

  const applyHomeSettings = (settings) => {
    if (!settings || currentOp !== activeHomeOp || (signal && signal.aborted)) return;
    if (isValidPackageList(settings.packages)) {
      applyResolvedPackages(settings.packages, PACKAGES_STATES.LOADED);
    } else {
      applyPackagesFallback();
    }
    if (isValidFaqList(settings.faqs)) {
      renderFaqs(faqContainer, settings.faqs);
    }
    // Tagline hydration remains disabled; footer socials restored per P03-FIX-A (LOGIC-002)
    updateFooterSocials(settings, root);
    updateCentralDiscordCta(settings, root);
  };

  const loadHomeContent = async ({ fresh = false } = {}) => {
    if (currentOp !== activeHomeOp || (signal && signal.aborted)) return;
    const seq = ++activeHomeFetchSeq;
    if (workGrid) {
      cleanupThumbnailMarquee();
      setupWorkFilter([], {
        root,
        catalogState: CATALOG_STATES.LOADING,
        onRetry: () => loadHomeContent({ fresh: true }),
        customRenderer: renderHomeWork,
        customReconciler: reconcileHomeWork
      });
      renderWorkLoadingState(workGrid);
    }

    if (
      packagesState === PACKAGES_STATES.LOADING &&
      packagesTimeoutId === null &&
      typeof setTimeout === 'function' &&
      Number.isFinite(packagesTimeoutMs) &&
      packagesTimeoutMs > 0
    ) {
      packagesTimeoutId = setTimeout(() => {
        packagesTimeoutId = null;
        if (seq !== activeHomeFetchSeq || currentOp !== activeHomeOp || (signal && signal.aborted)) {
          return;
        }
        if (packagesState === PACKAGES_STATES.LOADING) {
          console.warn('Studio packages request timed out; showing standard fallback packages.');
          applyPackagesFallback();
        }
      }, packagesTimeoutMs);
      if (packagesTimeoutId && typeof packagesTimeoutId.unref === 'function') {
        packagesTimeoutId.unref();
      }
    }

    try {
      const data = fresh ? await fetchContent({ fresh: true }) : await fetchContent();
      if (seq !== activeHomeFetchSeq || currentOp !== activeHomeOp || (signal && signal.aborted)) {
        return; // Invalidate stale response
      }
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        applyPackagesFallback();
        applyHomeUnavailable('Portfolio projects are temporarily unavailable. Please try again.');
        return;
      }
      const settings =
        data.settings && typeof data.settings === 'object' && !Array.isArray(data.settings)
          ? data.settings
          : null;
      if (settings) {
        applyHomeSettings(settings);
      } else {
        applyPackagesFallback();
      }
      if (!Array.isArray(data.projects)) {
        applyHomeUnavailable('Portfolio projects are temporarily unavailable. Please try again.');
        return;
      }
      const catalogState =
        data.projectsStatus === 'partial' ? CATALOG_STATES.PARTIAL : CATALOG_STATES.LOADED;
      applyHomeProjects(data.projects, catalogState);
    } catch (err) {
      if (seq !== activeHomeFetchSeq || currentOp !== activeHomeOp || (signal && signal.aborted)) {
        return;
      }
      console.warn('Home projects unavailable:', err?.message || err);
      applyPackagesFallback();
      applyHomeUnavailable(err?.message);
    }
  };

  if (signal && signal.aborted) return;
  await loadHomeContent({ fresh: false });

  // Content readiness: ensure anchor target lands accurately after dynamic content renders
  const docEl = root.documentElement || (typeof document !== 'undefined' ? document.documentElement : null);
  const introOrVeilActive = Boolean(
    docEl &&
    docEl.classList &&
    (docEl.classList.contains('has-intro') || docEl.classList.contains('is-quiet-mark-inbound'))
  );
  if (typeof window !== 'undefined' && window.location.hash && !introOrVeilActive) {
    const targetId = decodeURIComponent(window.location.hash.slice(1));
    const targetEl = root.getElementById ? root.getElementById(targetId) : (root.querySelector ? root.querySelector(`#${CSS.escape(targetId)}`) : null);
    if (targetEl && typeof window.__MONDO_SCROLL_TO_ANCHOR__ === 'function') {
      const currentY = window.scrollY ?? window.pageYOffset ?? 0;
      const expectedY = typeof window.__MONDO_GET_ANCHOR_SCROLL_Y__ === 'function'
        ? window.__MONDO_GET_ANCHOR_SCROLL_Y__(targetEl)
        : null;
      if (typeof expectedY === 'number') {
        if (Math.abs(currentY - expectedY) > 2) {
          window.__MONDO_SCROLL_TO_ANCHOR__(window.location.hash, { smooth: false });
        }
      } else {
        const header = root.querySelector ? root.querySelector('.site-header') : null;
        const headerHeight = header ? (header.offsetHeight || header.getBoundingClientRect().height) : (window.innerWidth <= 820 ? 73 : 87);
        const isMobile = window.innerWidth <= 820;
        const expectedClearance = isMobile ? 20 : 28;
        const visibleEl = (targetEl.querySelector && targetEl.querySelector('.eyebrow, .section-heading, h1, h2, h3')) || targetEl;
        const expectedTop = headerHeight + expectedClearance;
        const actualTop = visibleEl.getBoundingClientRect().top;
        if (Math.abs(actualTop - expectedTop) > 2) {
          window.__MONDO_SCROLL_TO_ANCHOR__(window.location.hash, { smooth: false });
        }
      }
    }
  }

  activeCleanMorphRuntime?.refresh?.();
}

/**
 * Phase 5C Stage G1: Route Lifecycle Contract — Unmount Landing Page.
 * Releases event listeners, invalidates in-flight async operations, and clears idempotency flags.
 *
 * @param {object} [context]
 * @param {Document|HTMLElement} [context.root=document]
 */
export function unmountHome({ root = document } = {}) {
  // Invalidate in-flight async operations
  activeHomeOp++;
  if (typeof activePackagesTimeoutCleanup === 'function') {
    activePackagesTimeoutCleanup();
    activePackagesTimeoutCleanup = null;
  }
  cleanupTrailerPreviews();
  cleanupThumbnailMarquee();
  if (activeCleanMorphRuntime && typeof activeCleanMorphRuntime.destroy === 'function') {
    activeCleanMorphRuntime.destroy();
    activeCleanMorphRuntime = null;
  }
  if (typeof window !== 'undefined' && typeof window.__MONDO_CLEAR_CONTACT_HIGHLIGHT__ === 'function') {
    window.__MONDO_CLEAR_CONTACT_HIGHLIGHT__(root);
  }

  const scopeEl =
    root.body ||
    (root.getElementById ? root.getElementById('packages-grid') : null) ||
    (root.querySelector ? root.querySelector('.faq-list') : null);
  if (scopeEl && scopeEl.dataset) {
    delete scopeEl.dataset.homeMounted;
    delete scopeEl.dataset.homeInitialized;
  }

  // Reset static packages brand mark fallback state and fallback notice cleanly for remount cycles
  const packagesStage = root.getElementById
    ? root.getElementById('packages-stage')
    : (root.querySelector ? root.querySelector('#packages-stage') : null);
  if (packagesStage && packagesStage.classList) {
    packagesStage.classList.remove('is-non-orbital-count');
  }
  clearPackagesFallbackNotice(packagesStage);

  // Release cinematic packages motion observers, watchdogs, and active transitions
  unmountPackagesMotion(root);

  // Release package toggle listeners
  const toggleButtons = root.querySelectorAll('.segmented button');
  toggleButtons.forEach((btn) => {
    delete btn.dataset.toggleBound;
    if (btn.parentNode) {
      btn.replaceWith(btn.cloneNode(true));
    }
  });

  // Release work filter listeners
  const filterBtns = root.querySelectorAll('.selected-work .filter-list button');
  filterBtns.forEach((btn) => {
    delete btn.dataset.filterBound;
    if (btn.parentNode) {
      btn.replaceWith(btn.cloneNode(true));
    }
  });
}

// Canonical lifecycle aliases for Global Coordinator
export { mountHome as mount, unmountHome as unmount };

/**
 * Orchestrator initializing homepage features:
 * Preserved for backward compatibility with direct document loads.
 *
 * @param {object} [options]
 * @param {Document|HTMLElement} [options.root=document]
 * @param {Function} [options.fetchContent=loadPublicContent]
 * @returns {Promise<void>}
 */
export async function initHome({ root = document, fetchContent = loadPublicContent } = {}) {
  return mountHome({ root, fetchContent });
}
