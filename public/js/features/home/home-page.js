import { escapeHtml } from '../../shared/dom.js';
import { loadPublicContent } from '../../shared/api.js';
import { defaultSettings } from '../../shared/defaults.js';
import { updateFooterSocials, isValidDiscordStudioUrl } from '../../shared/footer-socials.js';
import { renderPackages, setupPackageToggle } from '../packages/package-toggle.js';
import {
  initPackagesMotion,
  transitionPackageGroups,
  unmountPackagesMotion,
  isPackagesEntranceAnimating,
  whenPackagesEntranceIdle,
  cancelActivePackagesTransition
} from '../packages/packages-motion.js';
import {
  CATALOG_STATES,
  setupWorkFilter,
  renderWorkLoadingState,
  renderWorkUnavailableState
} from '../work/filter.js';
import { cleanupTrailerPreviews } from '../work/trailer-preview.js';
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

function resolveDisplayedPackageCount(gridEl, fallbackPackages, monthly) {
  if (gridEl && typeof gridEl.querySelectorAll === 'function') {
    const nodes = gridEl.querySelectorAll('.package-card');
    if (nodes && typeof nodes.length === 'number') {
      return nodes.length;
    }
  }
  if (gridEl && typeof gridEl.innerHTML === 'string' && gridEl.innerHTML.includes('package-card')) {
    return (gridEl.innerHTML.match(/<article\b[^>]*class="[^"]*\bpackage-card\b/g) || []).length;
  }
  return Array.isArray(fallbackPackages)
    ? fallbackPackages.filter((p) => p.monthly === monthly).length
    : 0;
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
 * @returns {Promise<void>}
 */
export async function mountHome({
  root = document,
  fetchContent = loadPublicContent,
  operationId = null,
  signal = null,
  registerCleanup = null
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

  if (activeCleanMorphRuntime && typeof activeCleanMorphRuntime.destroy === 'function') {
    activeCleanMorphRuntime.destroy();
    activeCleanMorphRuntime = null;
  }
  activeCleanMorphRuntime = createCleanMorphRuntime({ root });
  if (typeof registerCleanup === 'function') {
    registerCleanup(() => {
      if (activeCleanMorphRuntime && typeof activeCleanMorphRuntime.destroy === 'function') {
        activeCleanMorphRuntime.destroy();
        activeCleanMorphRuntime = null;
      }
    });
  }

  let currentPackages = Array.isArray(defaultSettings.packages) ? defaultSettings.packages : [];
  let isMonthly = false;

  const packagesStage = root.getElementById ? root.getElementById('packages-stage') : (root.querySelector ? root.querySelector('#packages-stage') : null);
  const packagesContainer = root.getElementById ? root.getElementById('packages-grid') : root.querySelector('#packages-grid');
  const faqContainer = root.querySelector ? root.querySelector('.faq-list') : null;

  // Keep static centerpiece logo aligned to 3-card orbital layout on initial mount
  syncPackagesBrandMark(packagesStage, resolveDisplayedPackageCount(packagesContainer, currentPackages, isMonthly));

  // Align cross-page hash destinations synchronously before first paint / crossfade capture
  const docElInit = root.documentElement || (typeof document !== 'undefined' ? document.documentElement : null);
  const hasIntroInit = Boolean(docElInit && docElInit.classList && docElInit.classList.contains('has-intro'));
  if (typeof window !== 'undefined' && window.location.hash && !hasIntroInit && typeof window.__MONDO_SCROLL_TO_ANCHOR__ === 'function') {
    window.__MONDO_SCROLL_TO_ANCHOR__(window.location.hash, { smooth: false });
    activeCleanMorphRuntime?.refresh?.();
  }

  // Phase 05-R8-R7: initialize cinematic scroll entrance observer / trigger
  initPackagesMotion({
    root,
    stage: packagesStage,
    grid: packagesContainer
  });

  setupPackageToggle({
    root,
    onToggle: (monthly) => {
      if (monthly === isMonthly) return;
      isMonthly = monthly;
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

  const applyHomeProjects = (projects, catalogState) => {
    if (!workGrid || currentOp !== activeHomeOp || (signal && signal.aborted)) return;
    setupWorkFilter(projects, {
      root,
      catalogState,
      onRetry: () => loadHomeContent({ fresh: true })
    });
  };

  const applyHomeUnavailable = (message) => {
    if (!workGrid || currentOp !== activeHomeOp || (signal && signal.aborted)) return;
    setupWorkFilter([], {
      root,
      catalogState: CATALOG_STATES.UNAVAILABLE,
      onRetry: () => loadHomeContent({ fresh: true })
    });
    renderWorkUnavailableState(workGrid, {
      message: message || 'Portfolio projects are temporarily unavailable. Please try again.',
      onRetry: () => loadHomeContent({ fresh: true })
    });
  };

  const applyHomeSettings = (settings) => {
    if (!settings || currentOp !== activeHomeOp || (signal && signal.aborted)) return;
    if (Array.isArray(settings.packages)) {
      currentPackages = settings.packages;
      const applyHydratedPackages = () => {
        if (currentOp !== activeHomeOp || (signal && signal.aborted)) return;
        cancelActivePackagesTransition();
        renderPackages(packagesContainer, currentPackages, isMonthly);
        const displayedCount = currentPackages.filter((p) => p.monthly === isMonthly).length;
        syncPackagesBrandMark(packagesStage, displayedCount);
      };
      if (isPackagesEntranceAnimating() && !isMonthly) {
        whenPackagesEntranceIdle().then(applyHydratedPackages);
      } else {
        applyHydratedPackages();
      }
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
      setupWorkFilter([], {
        root,
        catalogState: CATALOG_STATES.LOADING,
        onRetry: () => loadHomeContent({ fresh: true })
      });
      renderWorkLoadingState(workGrid);
    }

    try {
      const data = fresh ? await fetchContent({ fresh: true }) : await fetchContent();
      if (seq !== activeHomeFetchSeq || currentOp !== activeHomeOp || (signal && signal.aborted)) {
        return; // Invalidate stale response
      }
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        applyHomeUnavailable('Portfolio projects are temporarily unavailable. Please try again.');
        return;
      }
      const settings =
        data.settings && typeof data.settings === 'object' && !Array.isArray(data.settings)
          ? data.settings
          : null;
      if (settings) {
        applyHomeSettings(settings);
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
  cleanupTrailerPreviews();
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

  // Reset static packages brand mark fallback state cleanly for remount cycles
  const packagesStage = root.getElementById
    ? root.getElementById('packages-stage')
    : (root.querySelector ? root.querySelector('#packages-stage') : null);
  if (packagesStage && packagesStage.classList) {
    packagesStage.classList.remove('is-non-orbital-count');
  }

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
