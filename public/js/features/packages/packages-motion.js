/**
 * MONDO — Phase 05-R8-R7 Cinematic Packages Motion System
 * -----------------------------------------------------------------------------
 * Coordinates two distinct cinematic animation systems for the Homepage Packages section:
 *
 * A. ONE-TIME SCROLL ENTRANCE
 *    Plays ONCE when the user first scrolls into the Packages presentation area
 *    (or on direct anchor navigation / page load at #packages).
 *    - Sculpted MONDO Totem: descends from above (-75px, opacity 0, scale 0.96 -> 0px, 1, 1).
 *    - Left orbital card: enters from lower-left (-100px X, +45px Y, opacity 0).
 *    - Right orbital card: enters from lower-right (+100px X, +45px Y, opacity 0).
 *    - Center featured card: rises from below (+110px Y, opacity 0, scale 0.97).
 *    - Total sequence: ~1120ms (desktop) with smooth deceleration cubic-bezier(0.16, 1, 0.3, 1).
 *    - Uses independent CSS `translate` / `scale` / `opacity` via Web Animations API
 *      with `fill: 'backwards'` so resting CSS 3D `transform` matrices remain 100% untouched
 *      and zero pre-delay flicker occurs.
 *    - Lifecycle-safe: session-flagged so scrolling away/returning or remounting never replays.
 *
 * B. DIRECTIONAL PACKAGE SWITCHING
 *    Smooth physical horizontal sliding exchange between One-off and Monthly packages:
 *    - One-off -> Monthly: outgoing One-off slides LEFT OUT, incoming Monthly enters RIGHT IN
 *      (leading-edge stagger left -> right: 0, 1, 2).
 *    - Monthly -> One-off: outgoing Monthly slides RIGHT OUT, incoming One-off enters LEFT IN
 *      (exact mirror stagger right -> left: 2, 1, 0).
 *    - The Sculpted MONDO Totem remains mounted and completely stationary as the visual anchor.
 *    - Outgoing snapshot layer is strictly inert, aria-hidden, non-focusable, ID-stripped,
 *      aligned dynamically via offsetTop/offsetLeft/width across all breakpoints, and fully
 *      removed on completion or rapid interruption.
 *    - Full reduced-motion, non-3-card fallback, and no-JS safety.
 */

export const PACKAGES_MOTION_CONFIG = Object.freeze({
  entrance: Object.freeze({
    totem: Object.freeze({
      yOffset: -75,
      scale: 0.96,
      duration: 950,
      delay: 0,
      easing: 'cubic-bezier(0.16, 1, 0.3, 1)'
    }),
    sideCards: Object.freeze({
      xOffset: 100,
      yOffset: 45,
      duration: 850,
      delay: 120,
      easing: 'cubic-bezier(0.16, 1, 0.3, 1)'
    }),
    centerCard: Object.freeze({
      yOffset: 110,
      scale: 0.97,
      duration: 900,
      delay: 220,
      easing: 'cubic-bezier(0.16, 1, 0.3, 1)'
    }),
    compactDesktop: Object.freeze({
      totemY: -64,
      totemDuration: 920,
      sideX: 84,
      sideY: 38,
      sideDuration: 820,
      sideDelay: 120,
      centerY: 94,
      centerDuration: 880,
      centerDelay: 210
    }),
    tablet: Object.freeze({
      totemY: -45,
      totemDuration: 820,
      sideX: 28,
      sideY: 32,
      sideDuration: 760,
      sideDelay: 100,
      centerY: 42,
      centerDuration: 780,
      centerDelay: 180
    }),
    mobile: Object.freeze({
      totemY: -36,
      totemDuration: 760,
      sideX: 20,
      sideY: 28,
      sideDuration: 680,
      sideDelay: 90,
      centerY: 36,
      centerDuration: 700,
      centerDelay: 160
    })
  }),
  directionalSwitch: Object.freeze({
    desktopDistance: 175,
    compactDesktopDistance: 135,
    tabletDistance: 84,
    mobileDistance: 56,
    duration: 680,
    outgoingDuration: 540,
    compactDesktopDuration: 660,
    tabletDuration: 580,
    mobileDuration: 520,
    stagger: 32,
    mobileStagger: 24,
    incomingOffset: 75,
    easing: 'cubic-bezier(0.22, 1, 0.36, 1)'
  })
});

const ENTRANCE_SESSION_KEY = '__MONDO_PACKAGES_ENTRANCE_DONE__';

// Module-level fallback state for environments without `window` (e.g. Node unit tests)
let memoryEntranceDone = false;

// Active lifecycle handles for clean teardown, interruption, and hydration coordination
let activeObserver = null;
let activeScrollCleanup = null;
let activeVeilObserver = null;
let activeVeilTimer = null;
let activeEntranceState = null;
let activeTransition = null;
let transitionSeq = 0;

/**
 * Checks whether the entrance animation has already played in the current document visit.
 * @returns {boolean}
 */
export function hasPlayedPackagesEntrance() {
  if (typeof window !== 'undefined') {
    return Boolean(window[ENTRANCE_SESSION_KEY]);
  }
  return memoryEntranceDone;
}

/**
 * Marks the entrance animation as completed for the current document visit.
 */
export function markPackagesEntranceDone() {
  memoryEntranceDone = true;
  if (typeof window !== 'undefined') {
    window[ENTRANCE_SESSION_KEY] = true;
  }
}

/**
 * Resets all motion state and session flags. Strictly for automated test suites.
 */
export function resetPackagesEntranceForTesting() {
  unmountPackagesMotion(null);
  memoryEntranceDone = false;
  transitionSeq = 0;
  if (typeof window !== 'undefined') {
    delete window[ENTRANCE_SESSION_KEY];
  }
}

/**
 * Checks whether the user has requested reduced motion.
 * @returns {boolean}
 */
export function isReducedMotionPreferred() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  try {
    return Boolean(window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  } catch {
    return false;
  }
}

/**
 * Returns whether the scroll entrance animation is currently in progress.
 * @returns {boolean}
 */
export function isPackagesEntranceAnimating() {
  return Boolean(activeEntranceState && activeEntranceState.active);
}

/**
 * Resolves once any in-flight entrance animation settles (or immediately if idle).
 * @returns {Promise<void>}
 */
export function whenPackagesEntranceIdle() {
  if (activeEntranceState && activeEntranceState.active && activeEntranceState.promise) {
    return activeEntranceState.promise;
  }
  return Promise.resolve();
}

/**
 * Cancels any in-flight directional tab transition and removes temporary outgoing layers.
 */
export function cancelActivePackagesTransition() {
  if (activeTransition) {
    try {
      activeTransition.cancel();
    } catch { }
    activeTransition = null;
  }
}

/**
 * Safely settles any in-flight entrance animation so elements return immediately
 * to their clean resting CSS state (used e.g. if user switches tabs mid-entrance).
 */
function settleActiveEntrance() {
  if (activeEntranceState) {
    try {
      activeEntranceState.cancel();
    } catch { }
    activeEntranceState = null;
  }
}

function getViewportWidth() {
  if (typeof window !== 'undefined' && typeof window.innerWidth === 'number' && window.innerWidth > 0) {
    return window.innerWidth;
  }
  return 1440;
}

function getEntranceProfile() {
  const w = getViewportWidth();
  const e = PACKAGES_MOTION_CONFIG.entrance;
  if (w <= 640) {
    return {
      totemY: e.mobile.totemY,
      totemScale: e.totem.scale,
      totemDuration: e.mobile.totemDuration,
      totemDelay: e.totem.delay,
      sideX: e.mobile.sideX,
      sideY: e.mobile.sideY,
      sideDuration: e.mobile.sideDuration,
      sideDelay: e.mobile.sideDelay,
      centerY: e.mobile.centerY,
      centerScale: e.centerCard.scale,
      centerDuration: e.mobile.centerDuration,
      centerDelay: e.mobile.centerDelay,
      easing: e.totem.easing
    };
  }
  if (w <= 1023) {
    return {
      totemY: e.tablet.totemY,
      totemScale: e.totem.scale,
      totemDuration: e.tablet.totemDuration,
      totemDelay: e.totem.delay,
      sideX: e.tablet.sideX,
      sideY: e.tablet.sideY,
      sideDuration: e.tablet.sideDuration,
      sideDelay: e.tablet.sideDelay,
      centerY: e.tablet.centerY,
      centerScale: e.centerCard.scale,
      centerDuration: e.tablet.centerDuration,
      centerDelay: e.tablet.centerDelay,
      easing: e.totem.easing
    };
  }
  if (w <= 1180) {
    return {
      totemY: e.compactDesktop.totemY,
      totemScale: e.totem.scale,
      totemDuration: e.compactDesktop.totemDuration,
      totemDelay: e.totem.delay,
      sideX: e.compactDesktop.sideX,
      sideY: e.compactDesktop.sideY,
      sideDuration: e.compactDesktop.sideDuration,
      sideDelay: e.compactDesktop.sideDelay,
      centerY: e.compactDesktop.centerY,
      centerScale: e.centerCard.scale,
      centerDuration: e.compactDesktop.centerDuration,
      centerDelay: e.compactDesktop.centerDelay,
      easing: e.totem.easing
    };
  }
  return {
    totemY: e.totem.yOffset,
    totemScale: e.totem.scale,
    totemDuration: e.totem.duration,
    totemDelay: e.totem.delay,
    sideX: e.sideCards.xOffset,
    sideY: e.sideCards.yOffset,
    sideDuration: e.sideCards.duration,
    sideDelay: e.sideCards.delay,
    centerY: e.centerCard.yOffset,
    centerScale: e.centerCard.scale,
    centerDuration: e.centerCard.duration,
    centerDelay: e.centerCard.delay,
    easing: e.totem.easing
  };
}

function getSwitchProfile() {
  const w = getViewportWidth();
  const s = PACKAGES_MOTION_CONFIG.directionalSwitch;
  if (w <= 640) {
    return {
      distance: s.mobileDistance,
      duration: s.mobileDuration,
      outgoingDuration: Math.round(s.mobileDuration * 0.8),
      stagger: s.mobileStagger,
      incomingOffset: Math.round(s.incomingOffset * 0.8),
      easing: s.easing
    };
  }
  if (w <= 1023) {
    return {
      distance: s.tabletDistance,
      duration: s.tabletDuration,
      outgoingDuration: Math.round(s.tabletDuration * 0.8),
      stagger: s.stagger,
      incomingOffset: Math.round(s.incomingOffset * 0.88),
      easing: s.easing
    };
  }
  if (w <= 1180) {
    return {
      distance: s.compactDesktopDistance,
      duration: s.compactDesktopDuration,
      outgoingDuration: Math.round(s.compactDesktopDuration * 0.8),
      stagger: s.stagger,
      incomingOffset: s.incomingOffset,
      easing: s.easing
    };
  }
  return {
    distance: s.desktopDistance,
    duration: s.duration,
    outgoingDuration: s.outgoingDuration,
    stagger: s.stagger,
    incomingOffset: s.incomingOffset,
    easing: s.easing
  };
}

function setWillChange(elements, value) {
  for (const el of elements) {
    if (el && el.style) {
      el.style.willChange = value;
    }
  }
}

function clearObserverAndListeners() {
  if (activeObserver) {
    try {
      activeObserver.disconnect();
    } catch { }
    activeObserver = null;
  }
  if (activeScrollCleanup) {
    try {
      activeScrollCleanup();
    } catch { }
    activeScrollCleanup = null;
  }
  if (activeVeilObserver) {
    try {
      activeVeilObserver.disconnect();
    } catch { }
    activeVeilObserver = null;
  }
  if (activeVeilTimer) {
    clearTimeout(activeVeilTimer);
    activeVeilTimer = null;
  }
}

function isStageSufficientlyVisible(stage) {
  if (typeof window === 'undefined' || !stage || typeof stage.getBoundingClientRect !== 'function') {
    return false;
  }
  const rect = stage.getBoundingClientRect();
  const winH = window.innerHeight || 800;
  // Require at least ~140px (or 22% of viewport on shorter screens) of the cards/totem
  // presentation stage to have entered the viewport, never merely the section heading.
  const entryBuffer = Math.min(140, Math.round(winH * 0.22));
  return rect.top <= (winH - entryBuffer) && rect.bottom > 60;
}

function isIntroOrVeilActive(root) {
  const docEl =
    (root && root.documentElement) ||
    (typeof document !== 'undefined' ? document.documentElement : null);
  return Boolean(
    docEl &&
    docEl.classList &&
    (docEl.classList.contains('has-intro') || docEl.classList.contains('is-quiet-mark-inbound'))
  );
}

/**
 * Plays the one-time scroll entrance animation across the Sculpted MONDO Totem
 * and the three orbital package cards.
 *
 * @param {object} [options]
 * @param {HTMLElement} options.stage - Packages stage container (#packages-stage)
 * @param {HTMLElement} options.grid - Packages card container (#packages-grid)
 * @returns {Promise<void>} Resolves when the entrance animation completes
 */
export function playPackagesEntrance({ stage, grid } = {}) {
  if (!stage || !grid) return Promise.resolve();

  clearObserverAndListeners();

  // Idempotency: if already completed, ensure visible and never replay
  if (hasPlayedPackagesEntrance()) {
    if (stage.classList) {
      stage.classList.remove('is-awaiting-entrance');
    }
    return Promise.resolve();
  }

  markPackagesEntranceDone();

  // Reduced motion bypass
  if (isReducedMotionPreferred()) {
    if (stage.classList) {
      stage.classList.remove('is-awaiting-entrance');
    }
    return Promise.resolve();
  }

  const cards = typeof grid.querySelectorAll === 'function'
    ? Array.from(grid.querySelectorAll('.package-card'))
    : [];

  // Entrance is tailored specifically to the 3-card orbital presentation
  if (cards.length !== 3 || typeof cards[0]?.animate !== 'function') {
    if (stage.classList) {
      stage.classList.remove('is-awaiting-entrance');
    }
    return Promise.resolve();
  }

  const totemRig = typeof stage.querySelector === 'function'
    ? stage.querySelector('.packages-totem-rig')
    : null;

  const profile = getEntranceProfile();
  const animatedEls = totemRig ? [totemRig, ...cards] : [...cards];
  const anims = [];

  setWillChange(animatedEls, 'transform, opacity');

  // Attach all animations with `fill: 'backwards'` BEFORE removing `.is-awaiting-entrance`
  // so delayed side/center cards hold opacity: 0 during their stagger delay without flickering.
  if (totemRig && typeof totemRig.animate === 'function') {
    try {
      const totemAnim = totemRig.animate(
        [
          { translate: `0px ${profile.totemY}px 0`, opacity: 0, scale: String(profile.totemScale) },
          { translate: '0px 0px 0', opacity: 1, scale: '1' }
        ],
        {
          duration: profile.totemDuration,
          delay: profile.totemDelay,
          easing: profile.easing,
          fill: 'backwards'
        }
      );
      anims.push(totemAnim);
    } catch { }
  }

  // Left card (Card 1): enters from lower-left
  try {
    const leftAnim = cards[0].animate(
      [
        { translate: `-${profile.sideX}px ${profile.sideY}px 0`, opacity: 0 },
        { translate: '0px 0px 0', opacity: 1 }
      ],
      {
        duration: profile.sideDuration,
        delay: profile.sideDelay,
        easing: profile.easing,
        fill: 'backwards'
      }
    );
    anims.push(leftAnim);
  } catch { }

  // Right card (Card 3): enters symmetrically from lower-right
  try {
    const rightAnim = cards[2].animate(
      [
        { translate: `${profile.sideX}px ${profile.sideY}px 0`, opacity: 0 },
        { translate: '0px 0px 0', opacity: 1 }
      ],
      {
        duration: profile.sideDuration,
        delay: profile.sideDelay,
        easing: profile.easing,
        fill: 'backwards'
      }
    );
    anims.push(rightAnim);
  } catch { }

  // Center featured card (Card 2): rises smoothly from below
  try {
    const centerAnim = cards[1].animate(
      [
        { translate: `0px ${profile.centerY}px 0`, opacity: 0, scale: String(profile.centerScale) },
        { translate: '0px 0px 0', opacity: 1, scale: '1' }
      ],
      {
        duration: profile.centerDuration,
        delay: profile.centerDelay,
        easing: profile.easing,
        fill: 'backwards'
      }
    );
    anims.push(centerAnim);
  } catch { }

  // Reveal elements under WAAPI ownership
  if (stage.classList) {
    stage.classList.remove('is-awaiting-entrance');
  }

  if (!anims.length) {
    setWillChange(animatedEls, '');
    return Promise.resolve();
  }

  let finished = false;
  const cleanup = () => {
    if (finished) return;
    finished = true;
    setWillChange(animatedEls, '');
    if (activeEntranceState && activeEntranceState.anims === anims) {
      activeEntranceState.active = false;
      activeEntranceState = null;
    }
  };

  const promise = Promise.all(
    anims.map((a) => (a && a.finished ? a.finished.catch(() => { }) : Promise.resolve()))
  ).then(() => {
    cleanup();
  });

  activeEntranceState = {
    active: true,
    anims,
    promise,
    cancel() {
      for (const a of anims) {
        try { a.cancel(); } catch { }
      }
      cleanup();
    }
  };

  return promise;
}

/**
 * Initializes the one-time scroll entrance trigger for the Packages stage.
 * Uses IntersectionObserver + passive scroll/hashchange safety check when below
 * viewport; executes immediately if already visible or targeted by #packages hash
 * (waiting cleanly if the fullscreen intro or quiet-mark veil is active).
 *
 * @param {object} [options]
 * @param {Document|HTMLElement|null} [options.root]
 * @param {HTMLElement} options.stage
 * @param {HTMLElement} options.grid
 */
export function initPackagesMotion({
  root = typeof document !== 'undefined' ? document : null,
  stage,
  grid
} = {}) {
  if (!stage || !grid) return;

  // Release any prior observers/listeners cleanly
  clearObserverAndListeners();

  // If entrance already completed in this visit, ensure visibility and exit
  if (hasPlayedPackagesEntrance()) {
    if (stage.classList) {
      stage.classList.remove('is-awaiting-entrance');
    }
    return;
  }

  // Reduced motion: mark done immediately with zero hiding or motion
  if (isReducedMotionPreferred()) {
    markPackagesEntranceDone();
    if (stage.classList) {
      stage.classList.remove('is-awaiting-entrance');
    }
    return;
  }

  const cards = typeof grid.querySelectorAll === 'function'
    ? Array.from(grid.querySelectorAll('.package-card'))
    : [];

  // Safety guard: never hide cards unless 3-card orbital presentation and WAAPI are ready
  if (cards.length !== 3 || typeof cards[0]?.animate !== 'function') {
    markPackagesEntranceDone();
    if (stage.classList) {
      stage.classList.remove('is-awaiting-entrance');
    }
    return;
  }

  const attachVisibilityTrigger = () => {
    if (hasPlayedPackagesEntrance()) {
      if (stage.classList) stage.classList.remove('is-awaiting-entrance');
      return;
    }

    const hash =
      typeof window !== 'undefined' && window.location && window.location.hash
        ? window.location.hash
        : '';
    const isDirectHashTarget = hash === '#packages';

    if (isDirectHashTarget || isStageSufficientlyVisible(stage)) {
      playPackagesEntrance({ stage, grid });
      return;
    }

    // Stage is below the viewport: hide until the user scrolls into Packages
    if (stage.classList) {
      stage.classList.add('is-awaiting-entrance');
    }

    const triggerIfReady = () => {
      if (hasPlayedPackagesEntrance()) {
        clearObserverAndListeners();
        return;
      }
      const curHash =
        typeof window !== 'undefined' && window.location && window.location.hash
          ? window.location.hash
          : '';
      if (curHash === '#packages' || isStageSufficientlyVisible(stage)) {
        playPackagesEntrance({ stage, grid });
      }
    };

    // Primary trigger: IntersectionObserver on #packages-stage (below the section heading)
    const hasIO = typeof window !== 'undefined' && typeof window.IntersectionObserver === 'function';
    if (hasIO) {
      try {
        const winH = window.innerHeight || 800;
        const entryBuffer = Math.min(140, Math.round(winH * 0.22));
        activeObserver = new window.IntersectionObserver(
          (entries) => {
            const entry = entries[0];
            if (entry && entry.isIntersecting) {
              playPackagesEntrance({ stage, grid });
            }
          },
          {
            threshold: 0.01,
            rootMargin: `0px 0px -${entryBuffer}px 0px`
          }
        );
        activeObserver.observe(stage);
      } catch {
        playPackagesEntrance({ stage, grid });
        return;
      }
    }

    // Secondary passive fallback: ensures programmatic scroll / Lenis / hashchange
    // never leave cards stuck hidden if IntersectionObserver lags.
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('scroll', triggerIfReady, { passive: true });
      window.addEventListener('hashchange', triggerIfReady, { passive: true });
      activeScrollCleanup = () => {
        window.removeEventListener('scroll', triggerIfReady);
        window.removeEventListener('hashchange', triggerIfReady);
      };
    } else if (!hasIO) {
      // Neither IntersectionObserver nor window scroll events exist (e.g. non-browser mock):
      // Keep `.is-awaiting-entrance` ONLY if stage reports below-viewport rect; tests can
      // invoke playPackagesEntrance() explicitly.
    }
  };

  // If the fullscreen loading intro or navigation veil is currently active, hold
  // awaiting state until it clears so a direct /#packages load plays visibly after reveal.
  if (isIntroOrVeilActive(root)) {
    if (stage.classList) {
      stage.classList.add('is-awaiting-entrance');
    }
    const docEl =
      (root && root.documentElement) ||
      (typeof document !== 'undefined' ? document.documentElement : null);

    if (docEl && typeof window !== 'undefined' && typeof window.MutationObserver === 'function') {
      activeVeilObserver = new window.MutationObserver(() => {
        if (!isIntroOrVeilActive(root)) {
          clearObserverAndListeners();
          attachVisibilityTrigger();
        }
      });
      activeVeilObserver.observe(docEl, { attributes: true, attributeFilter: ['class'] });
    }

    // Fail-safe ceiling matching intro MAX_WAIT_MS so content can never stay hidden
    if (typeof setTimeout === 'function') {
      activeVeilTimer = setTimeout(() => {
        activeVeilTimer = null;
        if (!hasPlayedPackagesEntrance()) {
          clearObserverAndListeners();
          attachVisibilityTrigger();
        }
      }, 5500);
    }
    return;
  }

  attachVisibilityTrigger();
}

/**
 * Performs a directional sliding transition between One-off and Monthly package groups.
 *
 * Directional rules:
 * - One-off -> Monthly (toMonthly = true):
 *     outgoing One-off slides LEFT OUT (0 -> -dist), incoming Monthly enters RIGHT IN (+dist -> 0)
 *     with leading-edge stagger left -> right (card 0, 1, 2).
 * - Monthly -> One-off (toMonthly = false):
 *     outgoing Monthly slides RIGHT OUT (0 -> +dist), incoming One-off enters LEFT IN (-dist -> 0)
 *     with exact mirror stagger right -> left (card 2, 1, 0).
 * - Sculpted MONDO Totem remains mounted and completely stationary throughout.
 *
 * @param {object} [options]
 * @param {HTMLElement} options.stage - Packages stage container (#packages-stage)
 * @param {HTMLElement} options.grid - Live packages grid container (#packages-grid)
 * @param {boolean} options.toMonthly - Target cadence (true = monthly, false = one-off)
 * @param {Function} options.renderNext - Callback that renders target packages into `grid`
 * @param {Function} [options.onComplete] - Callback invoked when transition finishes
 */
export function transitionPackageGroups({ stage, grid, toMonthly, renderNext, onComplete } = {}) {
  if (!grid || typeof renderNext !== 'function') {
    if (typeof renderNext === 'function') renderNext();
    if (typeof onComplete === 'function') onComplete();
    return;
  }

  // If user switches tabs before or during the scroll entrance, settle entrance cleanly first
  if (stage && stage.classList && stage.classList.contains('is-awaiting-entrance')) {
    stage.classList.remove('is-awaiting-entrance');
    clearObserverAndListeners();
    markPackagesEntranceDone();
  }
  if (isPackagesEntranceAnimating()) {
    settleActiveEntrance();
  }

  // Rapid switching: cancel any in-flight transition immediately and clean up prior clone
  cancelActivePackagesTransition();

  const myToken = ++transitionSeq;

  // Reduced motion or non-DOM environment: immediate swap without sliding
  if (isReducedMotionPreferred() || typeof grid.querySelectorAll !== 'function') {
    renderNext();
    if (typeof onComplete === 'function') onComplete();
    return;
  }

  const existingCards = Array.from(grid.querySelectorAll('.package-card'));

  // Non-3-card count fallback or missing stage/WAAPI: immediate swap
  if (
    existingCards.length !== 3 ||
    !stage ||
    typeof stage.insertBefore !== 'function' ||
    typeof existingCards[0]?.animate !== 'function'
  ) {
    renderNext();
    if (typeof onComplete === 'function') onComplete();
    return;
  }

  // Snapshot outgoing cards into a strictly inert overlay container aligned to `grid`
  let outgoingClone = null;
  try {
    const ownerDoc =
      grid.ownerDocument ||
      stage.ownerDocument ||
      (typeof document !== 'undefined' ? document : null);

    if (ownerDoc && typeof ownerDoc.createElement === 'function') {
      outgoingClone = ownerDoc.createElement('div');
      outgoingClone.className = 'packages-grid packages-3d-preview packages-grid-outgoing';
      outgoingClone.setAttribute('aria-hidden', 'true');
      outgoingClone.setAttribute('inert', '');
      outgoingClone.setAttribute('data-transition-layer', 'outgoing');

      // Align pixel-perfect over #packages-grid across desktop, tablet, and mobile
      // (crucial on <= 1023px where freestanding totem sits above #packages-grid)
      if (outgoingClone.style) {
        if (typeof grid.offsetTop === 'number') {
          outgoingClone.style.top = `${grid.offsetTop}px`;
        }
        if (typeof grid.offsetLeft === 'number') {
          outgoingClone.style.left = `${grid.offsetLeft}px`;
        }
        if (typeof grid.offsetWidth === 'number' && grid.offsetWidth > 0) {
          outgoingClone.style.width = `${grid.offsetWidth}px`;
          outgoingClone.style.right = 'auto';
        }
      }

      if (typeof grid.innerHTML === 'string' && grid.innerHTML.trim()) {
        outgoingClone.innerHTML = grid.innerHTML;
      } else if (typeof grid.cloneNode === 'function') {
        const cloned = grid.cloneNode(true);
        while (cloned.firstChild) {
          outgoingClone.appendChild(cloned.firstChild);
        }
      } else {
        // Fallback for lightweight mock DOM nodes in Node unit tests
        for (const card of existingCards) {
          outgoingClone.appendChild(card);
        }
      }

      // Strip all duplicate IDs and remove all interactive elements from focus/tab order
      if (typeof outgoingClone.querySelectorAll === 'function') {
        outgoingClone.querySelectorAll('[id]').forEach((el) => el.removeAttribute('id'));
        outgoingClone
          .querySelectorAll('a, button, input, select, textarea')
          .forEach((el) => {
            el.setAttribute('tabindex', '-1');
            el.setAttribute('aria-hidden', 'true');
            if (el.tagName === 'A') {
              el.removeAttribute('href');
            }
          });
      }

      stage.insertBefore(outgoingClone, grid);
    } else {
      // No document.createElement available (mock harness without document)
      renderNext();
      if (typeof onComplete === 'function') onComplete();
      return;
    }
  } catch {
    if (outgoingClone && outgoingClone.parentNode) {
      outgoingClone.remove();
    }
    renderNext();
    if (typeof onComplete === 'function') onComplete();
    return;
  }

  // Render target incoming packages into the live grid
  renderNext();

  const incomingCards = Array.from(grid.querySelectorAll('.package-card'));
  const outgoingCards = outgoingClone && typeof outgoingClone.querySelectorAll === 'function'
    ? Array.from(outgoingClone.querySelectorAll('.package-card'))
    : [];

  // Non-3-card target fallback: immediately drop clone and settle without orbital slide
  if (incomingCards.length !== 3 || outgoingCards.length !== 3) {
    if (outgoingClone && outgoingClone.parentNode) {
      outgoingClone.remove();
    }
    if (typeof onComplete === 'function') onComplete();
    return;
  }

  const profile = getSwitchProfile();
  const outX = toMonthly ? -profile.distance : profile.distance;
  const inX = toMonthly ? profile.distance : -profile.distance;

  const outgoingAnims = [];
  const incomingAnims = [];
  const allCards = [...outgoingCards, ...incomingCards];

  setWillChange(allCards, 'transform, opacity');

  // Outgoing group slides away with leading-edge stagger and smooth fade
  // Moving LEFT (toMonthly=true): card 0 leads (0, 1, 2)
  // Moving RIGHT (toMonthly=false): card 2 leads (2, 1, 0) — exact physical reverse
  const outMidX = Math.round(outX * 0.65);
  outgoingCards.forEach((card, index) => {
    const orderIdx = toMonthly ? index : (outgoingCards.length - 1 - index);
    try {
      const anim = card.animate(
        [
          { translate: '0px 0px 0', opacity: 1 },
          { translate: `${outMidX}px 0px 0`, opacity: 0.28, offset: 0.52 },
          { translate: `${outX}px 0px 0`, opacity: 0 }
        ],
        {
          duration: profile.outgoingDuration,
          delay: orderIdx * profile.stagger,
          easing: profile.easing,
          fill: 'forwards'
        }
      );
      outgoingAnims.push(anim);
    } catch { }
  });

  // Incoming group enters from opposite side with crisp solid-surface arrival
  // `fill: 'backwards'` prevents any pre-stagger flash at final position and releases
  // all inline/WAAPI styles upon completion so resting 3D CSS resumes cleanly.
  const inMidX = Math.round(inX * 0.28);
  incomingCards.forEach((card, index) => {
    const orderIdx = toMonthly ? index : (incomingCards.length - 1 - index);
    try {
      const anim = card.animate(
        [
          { translate: `${inX}px 0px 0`, opacity: 0 },
          { translate: `${inMidX}px 0px 0`, opacity: 0.94, offset: 0.42 },
          { translate: '0px 0px 0', opacity: 1 }
        ],
        {
          duration: profile.duration,
          delay: profile.incomingOffset + orderIdx * profile.stagger,
          easing: profile.easing,
          fill: 'backwards'
        }
      );
      incomingAnims.push(anim);
    } catch { }
  });

  let fallbackTimer = null;
  let cleanedUp = false;

  const cleanup = (wasCancelled = false) => {
    if (cleanedUp) return;
    cleanedUp = true;

    if (fallbackTimer) {
      clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }

    setWillChange(allCards, '');

    if (outgoingClone && outgoingClone.parentNode) {
      outgoingClone.remove();
    }
    outgoingClone = null;

    if (activeTransition && activeTransition.token === myToken) {
      activeTransition = null;
    }

    if (!wasCancelled && typeof onComplete === 'function') {
      onComplete();
    }
  };

  activeTransition = {
    token: myToken,
    cancel() {
      for (const a of outgoingAnims) {
        try { a.cancel(); } catch { }
      }
      for (const a of incomingAnims) {
        try { a.cancel(); } catch { }
      }
      cleanup(true);
    }
  };

  // Safe fallback cleanup ceiling in case a backgrounded tab pauses WAAPI finish callbacks
  const maxAnimMs = profile.duration + profile.incomingOffset + 2 * profile.stagger + 300;
  if (typeof setTimeout === 'function') {
    fallbackTimer = setTimeout(() => {
      if (!cleanedUp && myToken === transitionSeq) {
        cleanup(false);
      }
    }, maxAnimMs);
    if (fallbackTimer && typeof fallbackTimer.unref === 'function') {
      fallbackTimer.unref();
    }
  }

  Promise.all([
    ...outgoingAnims.map((a) => (a && a.finished ? a.finished.catch(() => { }) : Promise.resolve())),
    ...incomingAnims.map((a) => (a && a.finished ? a.finished.catch(() => { }) : Promise.resolve()))
  ]).then(() => {
    if (myToken === transitionSeq) {
      cleanup(false);
    }
  });
}

/**
 * Releases active motion observers, veil watchers, scroll listeners, entrance animations,
 * and in-flight transitions on Homepage unmount.
 *
 * @param {Document|HTMLElement|null} [_root]
 */
export function unmountPackagesMotion(_root = typeof document !== 'undefined' ? document : null) {
  clearObserverAndListeners();
  settleActiveEntrance();
  cancelActivePackagesTransition();

  // Safety sweep: remove any orphaned outgoing transition layer if root is provided
  if (_root && typeof _root.querySelectorAll === 'function') {
    try {
      const orphans = _root.querySelectorAll('.packages-grid-outgoing');
      orphans.forEach((node) => {
        if (typeof node.remove === 'function') node.remove();
        else if (node.parentNode) node.parentNode.removeChild(node);
      });
    } catch { }
  }
}
