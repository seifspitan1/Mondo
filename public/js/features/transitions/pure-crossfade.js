/**
 * MONDO — Pure Crossfade Page Transition (340ms, ease-in-out, opacity-only)
 *
 * Replaces the legacy Quiet Mark black overlay + MONDO logo transition with a
 * genuine, opacity-only 340ms ease-in-out crossfade across supported public routes:
 *   - Homepage:        /
 *   - Work archive:    /work/
 *   - Project details: /work/:slug
 *   - Privacy:         /privacy/
 *
 * Architecture:
 *   - Primary path (Chrome/Edge 126+, Safari 18.2+): native Cross-Document View
 *     Transitions (@view-transition { navigation: auto; }) gated and validated via
 *     pageswap / pagereveal, yielding a true overlapping 340ms opacity crossfade
 *     with zero artificial pre/post delay, zero blackout veil, and native Back/Forward
 *     and scroll restoration.
 *   - Fallback path (browsers lacking cross-document View Transitions): opacity-only
 *     fade against the existing dark charcoal background (no black screen, no logo),
 *     with fail-safe timers and pageshow/Escape cleanup.
 *   - Preserves same-document anchor scrolling and top-of-page scroll behavior.
 */

export const PURE_CROSSFADE_DURATION_MS = 340;
export const PURE_CROSSFADE_EASING = 'ease-in-out';

const LEGACY_SESSION_KEY = 'mondo_quiet_mark_pending';
const FALLBACK_SESSION_KEY = 'mondo_pure_crossfade_pending';
// Must match HERO_LANDING_INTENT_KEY / MAX_AGE_MS in film-morph-and-visibility.js
export const HERO_LANDING_INTENT_KEY = 'mondo_hero_landing_intent';
export const HERO_LANDING_INTENT_MAX_AGE_MS = 15000;
const FALLBACK_FADE_MS = Math.round(PURE_CROSSFADE_DURATION_MS / 2); // 170ms out + 170ms in = 340ms total
const FALLBACK_MAX_AGE_MS = 10000;
const FALLBACK_STALL_MS = 6000;

const RESERVED_WORK_SEGMENTS = new Set([
  'index',
  'index.html',
  'project',
  'project.html',
  'admin',
  'api',
  'start',
  'privacy'
]);

/**
 * Normalizes a pathname into canonical public route form.
 * @param {string} pathname
 * @returns {string}
 */
export function normalizeCrossfadePath(pathname) {
  if (!pathname || typeof pathname !== 'string') return '/';
  let clean = pathname.trim().replace(/\/+$/, '');
  if (clean === '' || clean === '/index' || clean === '/index.html') return '/';
  clean = clean.replace(/\/index\.html$/, '').replace(/\/index$/, '');
  return clean === '' ? '/' : clean;
}

/**
 * Determines whether a normalized or raw pathname is one of the supported
 * public routes eligible for Pure Crossfade.
 * Supported routes:
 *   - /
 *   - /work
 *   - /work/:slug
 *   - /privacy
 * Excludes /admin, /api, /media, /assets, /dist, and static files.
 *
 * @param {string} pathname
 * @returns {boolean}
 */
export function isSupportedCrossfadeRoute(pathname) {
  const norm = normalizeCrossfadePath(pathname);
  if (!norm) return false;
  if (norm.startsWith('/admin') || norm.startsWith('/api') || norm.startsWith('/media') || norm.startsWith('/assets') || norm.startsWith('/dist')) {
    return false;
  }
  if (norm === '/' || norm === '/work' || norm === '/privacy') {
    return true;
  }
  if (norm.startsWith('/work/')) {
    const segments = norm.split('/').filter(Boolean);
    if (segments.length === 2 && segments[0] === 'work') {
      const slug = segments[1];
      return Boolean(slug && !slug.includes('.') && !RESERVED_WORK_SEGMENTS.has(slug.toLowerCase()));
    }
  }
  return false;
}

/**
 * Evaluates whether a cross-document transition between two paths is eligible.
 *
 * @param {string} fromPath
 * @param {string} toPath
 * @returns {boolean}
 */
export function isEligibleCrossfadePair(fromPath, toPath) {
  if (!isSupportedCrossfadeRoute(fromPath) || !isSupportedCrossfadeRoute(toPath)) {
    return false;
  }
  return normalizeCrossfadePath(fromPath) !== normalizeCrossfadePath(toPath);
}

/**
 * Checks whether the user prefers reduced motion.
 * @param {Window|null} [win]
 * @returns {boolean}
 */
export function prefersReducedMotion(win = (typeof window !== 'undefined' ? window : null)) {
  try {
    return Boolean(win && typeof win.matchMedia === 'function' && win.matchMedia('(prefers-reduced-motion: reduce)').matches);
  } catch {
    return false;
  }
}

/**
 * Detects support for CSS Cross-Document View Transitions (pageswap + pagereveal).
 * @param {Window|null} [win]
 * @returns {boolean}
 */
export function supportsCrossDocumentViewTransition(win = (typeof window !== 'undefined' ? window : null)) {
  return Boolean(win && 'onpagereveal' in win && 'onpageswap' in win);
}

/**
 * Evaluates whether an anchor link targets the current document
 * (fragment links, same-page section anchors like /#services on /, or current-page root).
 *
 * @param {HTMLAnchorElement|Element} anchor
 * @returns {boolean}
 */
export function isSameDocumentLink(anchor) {
  if (!anchor || typeof anchor.getAttribute !== 'function') return false;

  const rawHref = (anchor.getAttribute('href') || '').trim();
  if (!rawHref) return true;
  if (rawHref.startsWith('#')) return true;
  if (/^(mailto|tel|javascript|blob|data):/i.test(rawHref)) return false;

  try {
    const origin = (typeof location !== 'undefined' && location.origin) ? location.origin : 'http://localhost:3005';
    const targetUrl = new URL(anchor.href || rawHref, origin);

    if (typeof location !== 'undefined' && location.origin && targetUrl.origin !== location.origin) {
      return false;
    }

    const currentCanonical = typeof location !== 'undefined' ? normalizeCrossfadePath(location.pathname) : '/';
    const targetCanonical = normalizeCrossfadePath(targetUrl.pathname);

    if (targetCanonical !== currentCanonical) {
      return false;
    }

    if (targetUrl.hash) return true;

    const currentSearch = (typeof location !== 'undefined' && location.search) ? location.search : '';
    if ((targetUrl.search || '') === currentSearch) return true;

    return false;
  } catch {
    return false;
  }
}

/**
 * Evaluates whether an anchor targets an eligible cross-page public navigation.
 *
 * @param {HTMLAnchorElement|Element} anchor
 * @returns {boolean}
 */
export function isEligibleCrossfadeLink(anchor) {
  if (!anchor || !anchor.href) return false;
  if (isSameDocumentLink(anchor)) return false;

  const targetAttr = (typeof anchor.getAttribute === 'function' ? anchor.getAttribute('target') : anchor.target) || '';
  if (targetAttr && targetAttr.toLowerCase() !== '_self') return false;

  const hasDownload = typeof anchor.hasAttribute === 'function'
    ? anchor.hasAttribute('download')
    : Boolean(anchor.download);
  if (hasDownload) return false;

  const relAttr = (typeof anchor.getAttribute === 'function' ? anchor.getAttribute('rel') : anchor.rel) || '';
  if (/\bexternal\b/i.test(relAttr)) return false;

  try {
    const origin = (typeof location !== 'undefined' && location.origin) ? location.origin : 'http://localhost:3005';
    const url = new URL(anchor.href, origin);
    if (typeof location !== 'undefined' && location.origin && url.origin !== location.origin) {
      return false;
    }
    const currentPath = typeof location !== 'undefined' ? location.pathname : '/';
    return isEligibleCrossfadePair(currentPath, url.pathname);
  } catch {
    return false;
  }
}

let initialized = false;
let isFallbackNavigating = false;
let fallbackStallTimer = null;
let fallbackAnimTimer = null;

function clearLegacyArtifacts(doc, win) {
  try {
    win?.sessionStorage?.removeItem(LEGACY_SESSION_KEY);
  } catch { /* ignore */ }

  if (!doc) return;
  const docEl = doc.documentElement;
  if (docEl) {
    const bg = docEl.style?.background;
    if (bg === 'rgb(0, 0, 0)' || bg === '#000' || bg === '#000000') {
      docEl.style.background = '';
    }
    docEl.classList?.remove(
      'is-quiet-mark-inbound',
      'is-qm-breathing',
      'is-qm-status',
      'is-project-pilot-guard',
      'is-project-pilot-active',
      'is-project-pilot-status',
      'is-project-css-pending'
    );
  }
}

/**
 * Evaluates whether an anchor targets an intentional internal homepage-hero
 * navigation (same-origin root `/` with no hash, no query string, no target
 * override, no download, and no rel="external").
 *
 * @param {HTMLAnchorElement|Element} anchor
 * @param {Window|null} [win]
 * @returns {boolean}
 */
export function isHomepageHeroLink(anchor, win = (typeof window !== 'undefined' ? window : null)) {
  if (!anchor || typeof anchor.getAttribute !== 'function') return false;
  const rawHref = (anchor.getAttribute('href') || '').trim();
  if (!rawHref || rawHref.startsWith('#')) return false;
  if (/^(mailto|tel|javascript|blob|data):/i.test(rawHref)) return false;

  const targetAttr = (anchor.getAttribute('target') || anchor.target || '').trim();
  if (targetAttr && targetAttr.toLowerCase() !== '_self') return false;

  const hasDownload = typeof anchor.hasAttribute === 'function'
    ? anchor.hasAttribute('download')
    : Boolean(anchor.download);
  if (hasDownload) return false;

  const relAttr = (anchor.getAttribute('rel') || anchor.rel || '');
  if (/\bexternal\b/i.test(relAttr)) return false;

  try {
    const origin = win?.location?.origin || (typeof location !== 'undefined' ? location.origin : 'http://localhost:3005');
    const url = new URL(anchor.href || rawHref, origin);
    if (origin && url.origin !== origin) return false;
    if (normalizeCrossfadePath(url.pathname) !== '/') return false;
    if (url.hash) return false;
    if (url.search) return false;
    return true;
  } catch {
    return false;
  }
}

export function setHeroLandingIntent(win = (typeof window !== 'undefined' ? window : null)) {
  try {
    win?.sessionStorage?.setItem(HERO_LANDING_INTENT_KEY, JSON.stringify({
      to: '/',
      mode: 'settled-hero',
      ts: Date.now()
    }));
  } catch { /* ignore */ }
}

export function clearHeroLandingIntent(win = (typeof window !== 'undefined' ? window : null)) {
  try {
    win?.sessionStorage?.removeItem(HERO_LANDING_INTENT_KEY);
  } catch { /* ignore */ }
}

function getNavigationEntryType(win) {
  try {
    const entries = win?.performance?.getEntriesByType?.('navigation');
    return entries && entries[0] ? (entries[0].type || '') : '';
  } catch {
    return '';
  }
}

function resetFallbackBodyOpacity(doc, win, { clearHeroIntent = false } = {}) {
  if (fallbackStallTimer) {
    clearTimeout(fallbackStallTimer);
    fallbackStallTimer = null;
  }
  if (fallbackAnimTimer) {
    clearTimeout(fallbackAnimTimer);
    fallbackAnimTimer = null;
  }
  isFallbackNavigating = false;

  try {
    win?.sessionStorage?.removeItem(FALLBACK_SESSION_KEY);
  } catch { /* ignore */ }
  if (clearHeroIntent) {
    clearHeroLandingIntent(win);
  }

  const body = doc?.body;
  if (body && body.style) {
    body.style.transition = '';
    body.style.opacity = '';
    body.style.pointerEvents = '';
  }
}

function handleSameDocumentNavigation(e, anchor, win, doc = null) {
  const rawHref = (anchor.getAttribute('href') || '').trim();
  let hash = '';
  try {
    const origin = win?.location?.origin || 'http://localhost:3005';
    const parsed = new URL(anchor.href || rawHref, origin);
    hash = parsed.hash || '';
  } catch {
    if (rawHref.startsWith('#')) hash = rawHref;
  }

  const isReduced = prefersReducedMotion(win);

  // Case A: Same-document link without hash (e.g. brand logo on /)
  // On the homepage, land cleanly at the settled hero (without reload or video restart).
  // On other pages, preserve existing scroll-to-top behavior.
  if (!hash) {
    e.preventDefault();
    clearHeroLandingIntent(win);
    closeOpenMobileDrawer(doc);
    if (win?.location?.hash && win.history?.pushState) {
      win.history.pushState(null, '', win.location.pathname + win.location.search);
    }
    if (typeof win?.__MONDO_CLEAR_CONTACT_HIGHLIGHT__ === 'function') {
      win.__MONDO_CLEAR_CONTACT_HIGHLIGHT__();
    }
    if (typeof win?.__MONDO_SCROLL_TO_SETTLED_HERO__ === 'function') {
      win.__MONDO_SCROLL_TO_SETTLED_HERO__({ smooth: true });
      return;
    }
    if (win && win.scrollY > 0) {
      if (typeof win.__MONDO_STOP_INERTIA__ === 'function') {
        win.__MONDO_STOP_INERTIA__();
      }
      win.scrollTo({ top: 0, behavior: isReduced ? 'auto' : 'smooth' });
    }
    return;
  }

  // Case B: Section anchor link with hash (e.g. /#services, #packages, #contact-mondo)
  clearHeroLandingIntent(win);
  if (typeof win?.__MONDO_SCROLL_TO_ANCHOR__ === 'function') {
    if (win.__MONDO_SCROLL_TO_ANCHOR__(hash, { smooth: true, updateHistory: true })) {
      e.preventDefault();
    }
  }
}

function closeOpenMobileDrawer(doc) {
  const mainNav = doc?.querySelector?.('.main-nav.is-open');
  if (!mainNav) return;
  mainNav.classList.remove('is-open');
  const toggleBtn = doc.querySelector?.('.menu-toggle');
  if (toggleBtn) {
    toggleBtn.setAttribute?.('aria-expanded', 'false');
  }
}

function handleFallbackClick(e, anchor, doc, win) {
  if (prefersReducedMotion(win)) return;
  if (!isEligibleCrossfadeLink(anchor)) return;

  const href = anchor.href;
  let targetUrl;
  try {
    targetUrl = new URL(href, win.location.origin);
  } catch {
    return;
  }
  const targetPath = normalizeCrossfadePath(targetUrl.pathname);

  if (isFallbackNavigating) {
    e.preventDefault();
    return;
  }

  const body = doc?.body;
  if (!body || !body.style) return;

  isFallbackNavigating = true;
  e.preventDefault();

  if (fallbackStallTimer) clearTimeout(fallbackStallTimer);
  fallbackStallTimer = setTimeout(() => {
    resetFallbackBodyOpacity(doc, win, { clearHeroIntent: true });
  }, FALLBACK_STALL_MS);

  try {
    win.sessionStorage?.setItem(FALLBACK_SESSION_KEY, JSON.stringify({
      to: targetPath,
      ts: Date.now()
    }));
  } catch { /* ignore */ }

  body.style.pointerEvents = 'none';
  body.style.transition = `opacity ${FALLBACK_FADE_MS}ms ${PURE_CROSSFADE_EASING}`;
  body.style.opacity = '0';

  fallbackAnimTimer = setTimeout(() => {
    fallbackAnimTimer = null;
    if (!isFallbackNavigating) return;
    win.location.href = href;
  }, FALLBACK_FADE_MS);
}

function playFallbackInboundIfPending(doc, win) {
  let raw = null;
  try {
    raw = win?.sessionStorage?.getItem(FALLBACK_SESSION_KEY);
    win?.sessionStorage?.removeItem(FALLBACK_SESSION_KEY);
  } catch {
    return;
  }
  if (!raw) return;

  if (prefersReducedMotion(win)) return;

  let data = null;
  try {
    data = JSON.parse(raw);
  } catch {
    return;
  }

  const currentPath = normalizeCrossfadePath(win?.location?.pathname || '/');
  const targetPath = data && typeof data.to === 'string' ? normalizeCrossfadePath(data.to) : '';
  const age = typeof data?.ts === 'number' && isFinite(data.ts) ? Date.now() - data.ts : -1;

  if (!targetPath || targetPath !== currentPath || age < 0 || age > FALLBACK_MAX_AGE_MS) {
    return;
  }

  const body = doc?.body;
  if (!body || !body.style) return;

  body.style.transition = 'none';
  body.style.opacity = '0';
  // Force style flush before starting incoming fade
  void body.offsetHeight;

  const finishFadeIn = () => {
    if (body && body.style) {
      body.style.transition = '';
      body.style.opacity = '';
      body.style.pointerEvents = '';
    }
  };

  body.style.transition = `opacity ${FALLBACK_FADE_MS}ms ${PURE_CROSSFADE_EASING}`;
  body.style.opacity = '1';

  fallbackAnimTimer = setTimeout(() => {
    fallbackAnimTimer = null;
    finishFadeIn();
  }, FALLBACK_FADE_MS + 30);
}

/**
 * Initializes the MONDO 340ms Pure Crossfade navigation controller.
 * Idempotent and safe across public pages; never activates on /admin.
 *
 * @param {object} [options={}]
 * @param {Document} [options.document]
 * @param {Window} [options.window]
 */
export function initPureCrossfade(options = {}) {
  const doc = options.document || (typeof document !== 'undefined' ? document : null);
  const win = options.window || (typeof window !== 'undefined' ? window : null);

  if (!doc || !win) return;

  const currentPath = normalizeCrossfadePath(win.location?.pathname || '/');
  if (currentPath.startsWith('/admin') || doc.documentElement?.classList?.contains('admin-page')) {
    return;
  }

  clearLegacyArtifacts(doc, win);

  // Clear stale settled-hero intent on non-homepage routes or on reload/history restoration
  const initNavType = getNavigationEntryType(win);
  if (currentPath !== '/' || initNavType === 'reload' || initNavType === 'back_forward') {
    clearHeroLandingIntent(win);
  }

  if (initialized) return;
  initialized = true;

  const hasNativeCrossDocVT = supportsCrossDocumentViewTransition(win);

  // 1. Document click listener: preserve same-document scroll, record one-shot hero intent,
  //    and handle non-VT fallback
  doc.addEventListener('click', (e) => {
    if (e.defaultPrevented) return;
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (typeof e.button === 'number' && e.button !== 0) return;
    if (doc.documentElement?.classList?.contains('has-intro')) return;

    const anchor = e.target && typeof e.target.closest === 'function' ? e.target.closest('a') : null;
    if (!anchor) return;

    if (isSameDocumentLink(anchor)) {
      resetFallbackBodyOpacity(doc, win);
      handleSameDocumentNavigation(e, anchor, win, doc);
      return;
    }

    // Record one-shot settled-hero intent only on intentional internal homepage-hero links;
    // clear any prior intent when navigating elsewhere (including explicit section anchors).
    if (isHomepageHeroLink(anchor, win)) {
      setHeroLandingIntent(win);
    } else {
      clearHeroLandingIntent(win);
    }

    // When native Cross-Document View Transitions are supported, do not intercept or delay navigation
    if (!hasNativeCrossDocVT) {
      handleFallbackClick(e, anchor, doc, win);
    }
  }, { passive: false });

  // 2. Native Cross-Document View Transitions lifecycle gating (pageswap / pagereveal)
  if (hasNativeCrossDocVT) {
    win.addEventListener('pageswap', (event) => {
      if (!event || !event.viewTransition) return;

      const navType = event.activation?.navigationType || '';
      if (
        navType === 'reload' ||
        prefersReducedMotion(win) ||
        doc.documentElement?.classList?.contains('has-intro')
      ) {
        event.viewTransition.skipTransition();
        return;
      }

      const fromUrlRaw = event.activation?.from?.url || win.location?.href || '/';
      const toUrlRaw = event.activation?.entry?.url || '';
      if (!toUrlRaw) return;

      try {
        const origin = win.location?.origin || 'http://localhost:3005';
        const fromUrl = new URL(fromUrlRaw, origin);
        const toUrl = new URL(toUrlRaw, origin);
        if (fromUrl.origin !== origin || toUrl.origin !== origin) {
          event.viewTransition.skipTransition();
          return;
        }
        if (!isEligibleCrossfadePair(fromUrl.pathname, toUrl.pathname)) {
          event.viewTransition.skipTransition();
          return;
        }
        closeOpenMobileDrawer(doc);
      } catch {
        event.viewTransition.skipTransition();
      }
    });

    win.addEventListener('pagereveal', (event) => {
      resetFallbackBodyOpacity(doc, win);
      clearLegacyArtifacts(doc, win);

      if (!event || !event.viewTransition) return;

      const navType = event.activation?.navigationType || '';
      const toPath = win.location?.pathname || '/';

      if (
        navType === 'reload' ||
        prefersReducedMotion(win) ||
        doc.documentElement?.classList?.contains('has-intro') ||
        !isSupportedCrossfadeRoute(toPath)
      ) {
        event.viewTransition.skipTransition();
        return;
      }

      const fromUrlRaw = event.activation?.from?.url || '';
      if (fromUrlRaw) {
        try {
          const origin = win.location?.origin || 'http://localhost:3005';
          const fromUrl = new URL(fromUrlRaw, origin);
          if (fromUrl.origin !== origin || !isEligibleCrossfadePair(fromUrl.pathname, toPath)) {
            event.viewTransition.skipTransition();
            return;
          }
        } catch {
          event.viewTransition.skipTransition();
          return;
        }
      }

      closeOpenMobileDrawer(doc);
    });
  } else {
    // Non-VT fallback: play incoming opacity fade if arriving from eligible link click
    if (!doc.documentElement?.classList?.contains('has-intro')) {
      playFallbackInboundIfPending(doc, win);
    } else {
      resetFallbackBodyOpacity(doc, win);
    }
  }

  // 3. Fail-safe lifecycle listeners: never trap user behind invisible body or stale state
  win.addEventListener('pageshow', (event) => {
    if (event?.persisted) {
      resetFallbackBodyOpacity(doc, win, { clearHeroIntent: true });
      clearLegacyArtifacts(doc, win);
    }
  });

  win.addEventListener('pagehide', () => {
    if (fallbackStallTimer) {
      clearTimeout(fallbackStallTimer);
      fallbackStallTimer = null;
    }
    if (fallbackAnimTimer) {
      clearTimeout(fallbackAnimTimer);
      fallbackAnimTimer = null;
    }
  });

  doc.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isFallbackNavigating) {
      try { win.stop?.(); } catch { /* ignore */ }
      resetFallbackBodyOpacity(doc, win, { clearHeroIntent: true });
    }
  });
}
