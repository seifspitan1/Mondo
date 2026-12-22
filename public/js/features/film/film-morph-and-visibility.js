/**
 * MONDO — Clean Morph Geometry, Scroll Driver & Rendered-Rect Visibility Adapter
 * Preserves the exact Clean Morph R1 transform math, header elevation handoff,
 * Floating Glyph positioning, Lenis scroll compatibility, and keyboard reveal.
 */

import {
  VIS_MIN_PX,
  VIS_MIN_AREA_RATIO,
  clamp,
  lerp,
  smoothstep,
  easeInOutCubic,
  computeDisplayCeiling
} from './film-profiles.js';

// Must match HERO_LANDING_INTENT_KEY / MAX_AGE_MS in pure-crossfade.js
export const HERO_LANDING_INTENT_KEY = 'mondo_hero_landing_intent';
export const HERO_LANDING_INTENT_MAX_AGE_MS = 15000;

/**
 * Reads and immediately clears the one-shot settled-hero landing intent written
 * by intentional internal homepage-logo clicks. Never overrides explicit hash
 * anchors, browser reload restoration, or Back/Forward history restoration.
 *
 * @param {Window|null} [win]
 * @returns {boolean}
 */
export function consumeHeroLandingIntent(win = (typeof window !== 'undefined' ? window : null)) {
  if (!win) return false;
  let raw = null;
  try {
    raw = win.sessionStorage?.getItem(HERO_LANDING_INTENT_KEY);
    win.sessionStorage?.removeItem(HERO_LANDING_INTENT_KEY);
  } catch {
    return false;
  }
  if (!raw) return false;

  const hash = win.location?.hash || '';
  if (hash && hash !== '#') return false;

  try {
    const entries = win.performance?.getEntriesByType?.('navigation');
    const navType = entries && entries[0] ? (entries[0].type || '') : '';
    if (navType === 'reload' || navType === 'back_forward') {
      return false;
    }
  } catch { /* ignore */ }

  try {
    const data = JSON.parse(raw);
    const age = typeof data?.ts === 'number' && Number.isFinite(data.ts) ? Date.now() - data.ts : -1;
    if (data?.to !== '/' || data?.mode !== 'settled-hero') return false;
    if (age < 0 || age > HERO_LANDING_INTENT_MAX_AGE_MS) return false;
    return true;
  } catch {
    return false;
  }
}

function queryById(root, id) {
  if (!root) return null;
  if (typeof root.getElementById === 'function') return root.getElementById(id);
  if (typeof root.querySelector === 'function') return root.querySelector(`#${id}`);
  return null;
}

/**
 * Resolves the required Clean Morph DOM nodes without creating or mutating DOM.
 * Returns null cleanly when the production Hero markup has not yet integrated Clean Morph.
 *
 * @param {Document|HTMLElement} root
 * @returns {object|null}
 */
export function resolveCleanMorphElements(root = typeof document !== 'undefined' ? document : null) {
  if (!root || typeof window === 'undefined' || typeof document === 'undefined') {
    return null;
  }

  const sceneEl = queryById(root, 'top');
  const stickyEl = queryById(root, 'lcm-sticky');
  const heroStageEl = queryById(root, 'lcm-hero-stage');
  const heroCopyEl = queryById(root, 'lcm-hero-copy');
  const bgMarkEl = queryById(root, 'lcm-bg-mark');
  const slotEl = queryById(root, 'lcm-film-slot');
  const discWrap = queryById(root, 'lcm-disc-wrap');
  const clipEl = queryById(root, 'lcm-film-clip');
  const videoEl = queryById(root, 'mondo-film-video');

  if (
    !sceneEl ||
    !sceneEl.classList?.contains('lcm-scene') ||
    !stickyEl ||
    !heroStageEl ||
    !heroCopyEl ||
    !bgMarkEl ||
    !slotEl ||
    !discWrap ||
    !clipEl ||
    !videoEl
  ) {
    return null;
  }

  const headerEl =
    (typeof root.querySelector === 'function' ? root.querySelector('.site-header') : null) ||
    queryById(root, 'site-header');

  const revEls = Array.from(heroStageEl.querySelectorAll('[data-rev]')).map((el) => ({
    el,
    range: (el.getAttribute('data-rev') || '0,1').split(',').map(Number)
  }));

  const lineEls = Array.from(heroStageEl.querySelectorAll('[data-line]')).map((el) => ({
    el,
    range: (el.getAttribute('data-line') || '0,1').split(',').map(Number)
  }));

  return {
    headerEl,
    sceneEl,
    stickyEl,
    heroStageEl,
    heroCopyEl,
    bgMarkEl,
    slotEl,
    discWrap,
    clipEl,
    frameEl: queryById(root, 'lcm-film-frame'),
    posterUnderlayEl: queryById(root, 'lcm-poster-underlay'),
    videoEl,
    switchBridgeCanvas: queryById(root, 'lcm-switch-bridge'),
    soundBtn: queryById(root, 'lcm-sound-btn'),
    scrollCueBtn: queryById(root, 'lcm-scroll-cue'),
    fallbackWrap: queryById(root, 'film-autoplay-fallback'),
    fallbackBtn: queryById(root, 'film-autoplay-btn'),
    resilienceWrap: queryById(root, 'lcm-resilience-wrap'),
    resilienceBtn: queryById(root, 'lcm-resilience-btn'),
    resilienceLabel: queryById(root, 'lcm-resilience-label'),
    manualControlsWrap: queryById(root, 'lcm-manual-controls'),
    manualPlayBtn: queryById(root, 'lcm-manual-play-btn'),
    manualPlayIcon: queryById(root, 'lcm-manual-play-icon'),
    manualPlayLabel: queryById(root, 'lcm-manual-play-label'),
    manualStatusEl: queryById(root, 'lcm-manual-status'),
    revEls,
    lineEls
  };
}

/**
 * Mounts morph geometry, scroll driver, rendered-rectangle visibility detection,
 * Lenis compatibility, and keyboard focus navigation helpers.
 *
 * @param {object} config
 * @returns {object}
 */
export function createMorphAndVisibilityController({
  elements,
  reducedMotion = false,
  onDisplayCeilingChange = null,
  onVisibilityChange = null
}) {
  const {
    headerEl,
    sceneEl,
    stickyEl,
    heroStageEl,
    heroCopyEl,
    bgMarkEl,
    slotEl,
    discWrap,
    clipEl,
    frameEl: providedFrameEl,
    soundBtn,
    scrollCueBtn = null,
    resilienceWrap,
    manualControlsWrap = null,
    revEls,
    lineEls
  } = elements;

  let isReduced = Boolean(reducedMotion);
  let manualSoundVisible = false;
  let manualCornerDocked = false;
  let G = null;
  let lastLocalRect = { x: 0, y: 0, w: 1440, h: 900 };
  let staticHeroMode = isReduced;
  let coveringHeaderState = !isReduced;
  let lastVisibilityMetrics = {
    rect: null,
    visW: 0,
    visH: 0,
    visibleAreaRatio: 0,
    onScreen: false
  };

  let raf = 0;
  let lastSeenP = -1;
  let resizeTimer = 0;
  let io = null;
  let destroyed = false;

  function detectStaticHero() {
    if (isReduced) return true;
    const vw =
      (stickyEl && typeof stickyEl.getBoundingClientRect === 'function' && stickyEl.getBoundingClientRect().width) ||
      window.innerWidth ||
      document.documentElement?.clientWidth ||
      1440;
    if (vw <= 1023) return true;
    if (typeof window.matchMedia === 'function') {
      try {
        if (window.matchMedia('(max-width: 1180px) and (hover: none) and (pointer: coarse)').matches) {
          return true;
        }
      } catch { /* ignore */ }
    }
    return false;
  }

  function progress() {
    if (isReduced || staticHeroMode) return 1;
    const range = sceneEl.offsetHeight - stickyEl.offsetHeight;
    if (range <= 1) return 1;
    const top = sceneEl.getBoundingClientRect().top;
    return clamp(-top / range, 0, 1);
  }

  function measure() {
    if (destroyed) return;
    const hdrH = headerEl ? headerEl.getBoundingClientRect().height || 87 : 87;
    document.documentElement.style.setProperty('--hdr', `${hdrH}px`);

    staticHeroMode = detectStaticHero();
    sceneEl.classList.toggle('is-static-hero', staticHeroMode);

    const disc = discWrap.offsetHeight || 76;
    heroStageEl.style.setProperty('--lcm-disc-h', `${disc}px`);

    const st = stickyEl.getBoundingClientRect();
    const Sw = st.width;
    const Sh = st.height;
    const mobile = Sw < 821;
    const mobile639 = Sw <= 639;
    const W = Sw;
    const H = (W * 9) / 16;

    clipEl.style.width = `${W}px`;
    clipEl.style.height = `${H}px`;

    const slot = slotEl.getBoundingClientRect();
    const T = {
      x: slot.left - st.left,
      y: slot.top - st.top,
      w: slot.width,
      h: (slot.width * 9) / 16
    };

    const s0 = Math.max(1, Sh / Math.max(1, H));
    const fw = W * s0;
    const fh = H * s0;
    const tx0 = (Sw - fw) / 2;
    const ty0 = (Sh - fh) / 2;

    const stageH = Math.max(1, Sh - (staticHeroMode ? 0 : hdrH));
    const markH = Math.min(stageH * 1.05, T.h * 2.25);
    const markW = (markH * 633) / 861;
    bgMarkEl.style.width = `${markW}px`;

    const btnW = soundBtn ? (soundBtn.offsetWidth || (mobile639 ? 46 : 48)) : 48;
    const btnH = soundBtn ? (soundBtn.offsetHeight || (mobile639 ? 46 : 48)) : 48;

    G = {
      hdrH,
      Sw,
      Sh,
      W,
      H,
      mobile,
      mobile639,
      T,
      s0,
      tx0,
      ty0,
      s1: W > 0 ? T.w / W : 1,
      markW,
      markH,
      btnW,
      btnH,
      padTop0: mobile639 ? 14 : 20,
      padRight0: mobile639 ? 14 : 24,
      padTop1: mobile639 ? 6 : 10,
      padRight1: mobile639 ? 8 : 12
    };

    const disp = computeDisplayCeiling();
    if (typeof onDisplayCeilingChange === 'function') {
      onDisplayCeilingChange(disp);
    }
  }

  function computeRenderedViewportMetrics() {
    if (!G || !stickyEl) {
      return { rect: null, visW: 0, visH: 0, visibleAreaRatio: 0, onScreen: false };
    }
    const st = stickyEl.getBoundingClientRect();
    const C = lastLocalRect;
    const rect = {
      left: st.left + C.x,
      top: st.top + C.y,
      right: st.left + C.x + C.w,
      bottom: st.top + C.y + C.h,
      width: C.w,
      height: C.h
    };
    const vw = window.innerWidth || document.documentElement.clientWidth || 1440;
    const vh = window.innerHeight || document.documentElement.clientHeight || 900;
    const visW = Math.max(0, Math.min(rect.right, vw) - Math.max(rect.left, 0));
    const visH = Math.max(0, Math.min(rect.bottom, vh) - Math.max(rect.top, 0));
    const visibleAreaRatio = (visW * visH) / Math.max(1, rect.width * rect.height);
    const onScreen = !isReduced && !document.hidden &&
      visW >= VIS_MIN_PX && visH >= VIS_MIN_PX && visibleAreaRatio >= VIS_MIN_AREA_RATIO;
    const rawOnScreen = !document.hidden &&
      visW >= VIS_MIN_PX && visH >= VIS_MIN_PX && visibleAreaRatio >= VIS_MIN_AREA_RATIO;
    return { rect, visW, visH, visibleAreaRatio, onScreen, rawOnScreen };
  }

  function syncVisibility() {
    if (destroyed) return lastVisibilityMetrics;
    lastVisibilityMetrics = computeRenderedViewportMetrics();
    if (typeof onVisibilityChange === 'function') {
      onVisibilityChange(lastVisibilityMetrics);
    }
    return lastVisibilityMetrics;
  }

  function updateMorphGeometry(p) {
    if (destroyed || !G) return;
    const { T, Sw, Sh, W, H } = G;

    const effectiveP = staticHeroMode ? 1 : p;
    const e = staticHeroMode ? 1 : easeInOutCubic(smoothstep(0.0, 0.62, effectiveP));

    const s = lerp(G.s0, G.s1, e);
    const tx = lerp(G.tx0, T.x, e);
    const ty = lerp(G.ty0, T.y, e);
    const C = {
      x: lerp(0, T.x, e),
      y: lerp(0, T.y, e),
      w: lerp(Sw, T.w, e),
      h: lerp(Sh, T.h, e)
    };
    lastLocalRect = C;

    clipEl.style.transform = `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0) scale(${s.toFixed(5)})`;

    const dockedRadius = Sw <= 380 ? 14 : (Sw <= 639 ? 16 : 20);
    const radiusBlend = staticHeroMode ? 1 : smoothstep(0.25, 1.0, e);
    const currentRadius = dockedRadius * radiusBlend;

    const safeScale = Math.max(0.0001, s);
    const lx = Math.max(0, (C.x - tx) / safeScale);
    const ly = Math.max(0, (C.y - ty) / safeScale);
    const rx = Math.max(0, (tx + W * s - (C.x + C.w)) / safeScale);
    const by = Math.max(0, (ty + H * s - (C.y + C.h)) / safeScale);
    const localRadius = currentRadius / safeScale;

    if (lx < 0.05 && ly < 0.05 && rx < 0.05 && by < 0.05 && currentRadius < 0.05) {
      clipEl.style.clipPath = 'none';
    } else if (localRadius >= 0.05) {
      clipEl.style.clipPath = `inset(${ly.toFixed(2)}px ${rx.toFixed(2)}px ${by.toFixed(2)}px ${lx.toFixed(2)}px round ${localRadius.toFixed(2)}px)`;
    } else {
      clipEl.style.clipPath = `inset(${ly.toFixed(2)}px ${rx.toFixed(2)}px ${by.toFixed(2)}px ${lx.toFixed(2)}px)`;
    }

    const activeFrameEl = providedFrameEl || (clipEl.parentElement && typeof clipEl.parentElement.querySelector === 'function' ? clipEl.parentElement.querySelector('#lcm-film-frame') : null);
    if (activeFrameEl) {
      const frameOpacity = staticHeroMode ? 1 : smoothstep(0.60, 1.0, e);
      activeFrameEl.style.opacity = frameOpacity.toFixed(3);
      if (frameOpacity > 0.002) {
        activeFrameEl.style.width = `${C.w.toFixed(2)}px`;
        activeFrameEl.style.height = `${C.h.toFixed(2)}px`;
        activeFrameEl.style.borderRadius = `${currentRadius.toFixed(2)}px`;
        activeFrameEl.style.transform = `translate3d(${C.x.toFixed(2)}px, ${C.y.toFixed(2)}px, 0)`;
      }
    }

    const shouldCoverHeader = !staticHeroMode && C.y < G.hdrH - 0.5;
    if (
      coveringHeaderState !== shouldCoverHeader ||
      (sceneEl.classList && typeof sceneEl.classList.contains === 'function' && sceneEl.classList.contains('is-covering-header') !== shouldCoverHeader)
    ) {
      coveringHeaderState = shouldCoverHeader;
      sceneEl.classList.toggle('is-covering-header', shouldCoverHeader);
      clipEl.style.pointerEvents = shouldCoverHeader ? 'auto' : 'none';
    }

    const stageTopOffset = staticHeroMode ? 0 : G.hdrH;
    const tRelY = T.y - stageTopOffset;
    const m = staticHeroMode ? 1 : smoothstep(0.5, 0.88, effectiveP);
    const mx = T.x + T.w / 2 - G.markW / 2 + (G.mobile ? 0 : T.w * 0.18);
    const my = tRelY + T.h / 2 - G.markH / 2;
    bgMarkEl.style.opacity = (m * (G.mobile ? 0.05 : 0.075)).toFixed(3);
    bgMarkEl.style.transform = `translate3d(${mx.toFixed(1)}px, ${(my + (1 - m) * 40).toFixed(1)}px, 0) scale(${lerp(1.08, 1, m).toFixed(4)})`;

    let anyCopyVisible = staticHeroMode;
    for (const { el, range } of revEls) {
      const t = staticHeroMode ? 1 : easeInOutCubic(smoothstep(range[0], range[1], effectiveP));
      el.style.opacity = t.toFixed(3);
      el.style.transform = `translate3d(0, ${((1 - t) * 22).toFixed(2)}px, 0)`;
      if (t >= 0.12) anyCopyVisible = true;
    }
    heroCopyEl.classList.toggle('is-interactive', anyCopyVisible);

    for (const { el, range } of lineEls) {
      const t = staticHeroMode ? 1 : easeInOutCubic(smoothstep(range[0], range[1], effectiveP));
      el.style.transform = `translate3d(0, ${((1 - t) * 108).toFixed(2)}%, 0)`;
    }

    const d = staticHeroMode ? 1 : easeInOutCubic(smoothstep(0.64, 0.84, effectiveP));
    discWrap.style.opacity = d.toFixed(3);
    discWrap.style.clipPath = `inset(0 ${((1 - d) * 100).toFixed(2)}% 0 0)`;
    discWrap.style.transform = 'none';

    if (soundBtn) {
      const padTop = lerp(G.padTop0, G.padTop1, e);
      const padRight = lerp(G.padRight0, G.padRight1, e);
      const sx = Math.max(C.x + 4, C.x + C.w - G.btnW - padRight);
      const sy = Math.max(C.y + 4, C.y + padTop);
      soundBtn.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0)`;

      const hideSound = isReduced && !manualSoundVisible;
      soundBtn.classList.toggle('is-hidden', hideSound);
      soundBtn.classList.toggle('is-manual-visible', isReduced && manualSoundVisible);
      soundBtn.tabIndex = hideSound ? -1 : 0;
      soundBtn.setAttribute('aria-hidden', hideSound ? 'true' : 'false');
    }

    if (scrollCueBtn) {
      const cueAlpha = staticHeroMode ? 0 : (1 - smoothstep(0.015, 0.16, effectiveP));
      const cueHidden = staticHeroMode || cueAlpha <= 0.01;
      scrollCueBtn.style.opacity = cueAlpha.toFixed(3);
      scrollCueBtn.style.transform = `translate3d(-50%, ${((1 - cueAlpha) * 10).toFixed(2)}px, 0)`;
      scrollCueBtn.classList.toggle('is-hidden', cueHidden);
      scrollCueBtn.tabIndex = cueHidden ? -1 : 0;
      scrollCueBtn.setAttribute('aria-hidden', cueHidden ? 'true' : 'false');
    }

    if (resilienceWrap) {
      const rxCenter = C.x + C.w / 2;
      const ryBottom = C.y + C.h - (G.mobile639 ? 12 : 16);
      resilienceWrap.style.transform = `translate3d(${rxCenter.toFixed(1)}px, ${ryBottom.toFixed(1)}px, 0)`;
    }

    if (manualControlsWrap) {
      const bottomPad = G.mobile639 ? 12 : 16;
      if (manualCornerDocked) {
        const leftPad = G.mobile639 ? 12 : 16;
        manualControlsWrap.classList.add('is-corner-docked');
        manualControlsWrap.style.transform = `translate3d(${(C.x + leftPad).toFixed(1)}px, ${(C.y + C.h - bottomPad).toFixed(1)}px, 0) translateY(-100%)`;
      } else {
        const centerX = C.x + C.w / 2;
        manualControlsWrap.classList.remove('is-corner-docked');
        manualControlsWrap.style.transform = `translate3d(${centerX.toFixed(1)}px, ${(C.y + C.h - bottomPad).toFixed(1)}px, 0) translate(-50%, -100%)`;
      }
    }

    syncVisibility();
  }

  function tick() {
    raf = 0;
    if (destroyed) return;
    const p = progress();
    if (Math.abs(p - lastSeenP) > 0.00005) {
      lastSeenP = p;
      updateMorphGeometry(p);
    } else {
      syncVisibility();
    }
  }

  function onScroll() {
    if (!raf && !destroyed) {
      raf = requestAnimationFrame(tick);
    }
  }

  /**
   * Computes the settled hero scroll offset directly from live morph geometry.
   * Returns 0 when the desktop scroll-driven morph is disabled (tablet/mobile/reduced).
   */
  function getSettledHeroScrollY() {
    if (destroyed || staticHeroMode || !sceneEl || !stickyEl) return 0;
    const range = Math.max(0, sceneEl.offsetHeight - stickyEl.offsetHeight);
    const topDoc = sceneEl.getBoundingClientRect().top + (window.scrollY || window.pageYOffset || 0);
    return Math.max(0, Math.floor(topDoc + range));
  }

  /**
   * Synchronizes instant jump with Lenis inertia when active on desktop,
   * falling back safely to native instant scroll otherwise.
   */
  function scrollToProgress(targetProgress, { smooth = false } = {}) {
    if (destroyed) return;
    const p = clamp(targetProgress, 0, 1);
    const range = Math.max(0, sceneEl.offsetHeight - stickyEl.offsetHeight);
    const topDoc = sceneEl.getBoundingClientRect().top + (window.scrollY || window.pageYOffset || 0);
    const rawY = topDoc + p * range;
    const y = Math.max(0, p >= 1 ? Math.floor(rawY) : Math.round(rawY));

    if (typeof window.__MONDO_STOP_INERTIA__ === 'function') {
      try { window.__MONDO_STOP_INERTIA__(); } catch { /* ignore */ }
    }
    if (window.__MONDO_LENIS__ && typeof window.__MONDO_LENIS__.scrollTo === 'function') {
      try {
        if (typeof window.__MONDO_LENIS__.resize === 'function') {
          window.__MONDO_LENIS__.resize();
        }
        window.__MONDO_LENIS__.scrollTo(y, smooth ? { duration: 1.05 } : { immediate: true, force: true });
      } catch {
        window.scrollTo({ top: y, behavior: smooth ? 'smooth' : 'instant' });
      }
      if (!smooth && Math.abs((window.scrollY || window.pageYOffset || 0) - y) > 1) {
        window.scrollTo({ top: y, behavior: 'instant' });
      }
    } else {
      window.scrollTo({ top: y, behavior: smooth ? 'smooth' : 'instant' });
    }
    if (!smooth) {
      lastSeenP = -1;
      updateMorphGeometry(progress());
    }
  }

  /**
   * Navigates within the active homepage document to the settled hero (desktop)
   * or top (tablet/mobile/reduced motion) without reloading or restarting video.
   */
  function scrollToSettledHero({ smooth = true } = {}) {
    if (destroyed) return false;
    if (staticHeroMode || isReduced) {
      if ((window.scrollY || window.pageYOffset || 0) > 1) {
        window.scrollTo({ top: 0, behavior: isReduced ? 'instant' : (smooth ? 'smooth' : 'instant') });
      }
      return true;
    }
    const targetY = getSettledHeroScrollY();
    const curY = window.scrollY || window.pageYOffset || 0;
    if (Math.abs(curY - targetY) <= 2) {
      lastSeenP = -1;
      updateMorphGeometry(progress());
      return true;
    }
    scrollToProgress(1, { smooth });
    return true;
  }

  function refresh() {
    if (destroyed) return;
    lastSeenP = -1;
    measure();
    updateMorphGeometry(progress());
  }

  function onScrollCueClick() {
    if (!staticHeroMode) {
      scrollToProgress(0.92, { smooth: true });
    }
  }

  function onHeroFocusIn() {
    if (!staticHeroMode && progress() < 0.75) {
      scrollToProgress(0.85);
    }
  }

  function onHeaderFocusIn() {
    if (!staticHeroMode && coveringHeaderState && progress() < 0.75) {
      scrollToProgress(0.75);
    }
  }

  function onResize() {
    refresh();
    clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(refresh, 80);
  }

  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('load', refresh);
  window.addEventListener('resize', onResize, { passive: true });
  heroCopyEl.addEventListener('focusin', onHeroFocusIn);
  headerEl?.addEventListener('focusin', onHeaderFocusIn);
  scrollCueBtn?.addEventListener('click', onScrollCueClick);

  if (typeof IntersectionObserver === 'function') {
    io = new IntersectionObserver(
      () => syncVisibility(),
      { threshold: [0, 0.01, 0.1] }
    );
    io.observe(clipEl);
  }

  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => {
      if (!destroyed) refresh();
    });
  }

  const shouldLandAtSettledHero = consumeHeroLandingIntent(window);
  window.__MONDO_SCROLL_TO_SETTLED_HERO__ = scrollToSettledHero;

  // Apply settled-hero landing synchronously before the first painted frame on desktop morph viewports
  measure();
  if (shouldLandAtSettledHero && !staticHeroMode && !destroyed) {
    scrollToProgress(1, { smooth: false });
  } else {
    lastSeenP = -1;
    updateMorphGeometry(progress());
  }

  return {
    refresh,
    relayout: refresh,
    progress,
    getSettledHeroScrollY,
    scrollToProgress,
    scrollToSettledHero,
    syncVisibility,
    setReducedMotion(nextReducedMotion) {
      isReduced = Boolean(nextReducedMotion);
      if (!isReduced) {
        manualSoundVisible = false;
        manualCornerDocked = false;
      }
      refresh();
    },
    setManualControlLayout({ soundVisible = false, cornerDocked = false } = {}) {
      manualSoundVisible = Boolean(soundVisible);
      manualCornerDocked = Boolean(cornerDocked);
      if (!destroyed && G) updateMorphGeometry(progress());
    },
    getVisibilityMetrics: () => lastVisibilityMetrics,
    getDisplayCeiling: () => computeDisplayCeiling().displayCeiling,
    isCoveringHeader: () => coveringHeaderState,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
      if (resizeTimer) {
        clearTimeout(resizeTimer);
        resizeTimer = 0;
      }
      if (io) {
        io.disconnect();
        io = null;
      }
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('load', refresh);
      window.removeEventListener('resize', onResize);
      heroCopyEl.removeEventListener('focusin', onHeroFocusIn);
      headerEl?.removeEventListener('focusin', onHeaderFocusIn);
      scrollCueBtn?.removeEventListener('click', onScrollCueClick);
      if (window.__MONDO_SCROLL_TO_SETTLED_HERO__ === scrollToSettledHero) {
        delete window.__MONDO_SCROLL_TO_SETTLED_HERO__;
      }
    }
  };
}
