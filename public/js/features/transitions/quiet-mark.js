/**
 * MONDO — Quiet Mark Transition Retirement & Pure Crossfade Bridge
 *
 * The legacy Quiet Mark black overlay + MONDO logo transition has been replaced
 * by the 340ms Pure Crossfade (./pure-crossfade.js).
 *
 * This module preserves exported compatibility helpers while ensuring
 * initQuietMark() initializes Pure Crossfade with zero blackout veil,
 * zero MONDO logo overlay, and zero loading screen.
 */

import {
  initPureCrossfade,
  isSameDocumentLink,
  isEligibleCrossfadeLink,
  normalizeCrossfadePath
} from './pure-crossfade.js';

export const AQM_STATES = Object.freeze({
  IDLE: 'idle',
  QUIET: 'quiet',
  BREATHING: 'breathing',
  STATUS: 'status',
  REVEALING: 'revealing',
  DISMISSED: 'dismissed'
});

export const AQM_BREATHING_THRESHOLD_MS = 250;
export const AQM_STATUS_THRESHOLD_MS = 2500;
export const AQM_SAFETY_TIMEOUT_MS = 3500;
export const AQM_ONSET_DURATION_MS = 450;
export const AQM_HOLD_SCALE = 1.0042;
export const AQM_STATUS_TEXT = 'LOADING PROJECT DETAILS…';

export { isSameDocumentLink };

export function isEligibleLink(anchor) {
  if (!anchor || !anchor.href) return false;
  if (isSameDocumentLink(anchor)) return false;
  try {
    const url = new URL(anchor.href, typeof location !== 'undefined' ? location.origin : 'http://localhost:3005');
    if (typeof location !== 'undefined' && location.origin && url.origin !== location.origin) return false;
    if (normalizeCrossfadePath(url.pathname).startsWith('/admin')) return false;
  } catch {
    return false;
  }
  if (anchor.hasAttribute?.('download')) return false;
  if (anchor.target === '_blank') return false;
  return isEligibleCrossfadeLink(anchor);
}

/**
 * Pure state machine retained for module compatibility; creates zero visual overlays.
 */
export function createAdaptiveQuietMarkController(options = {}) {
  const {
    now = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now()),
    onStateChange = null,
    autoStart = true
  } = options;

  let state = AQM_STATES.IDLE;
  const transitions = [];

  function recordTransition(from, to, reason) {
    const at = now();
    state = to;
    transitions.push({ from, to, at, reason });
    if (typeof onStateChange === 'function') {
      try { onStateChange({ from, to, at, reason, state: to }); } catch { /* ignore */ }
    }
  }

  function start() {
    if (state !== AQM_STATES.IDLE) return state;
    recordTransition(AQM_STATES.IDLE, AQM_STATES.DISMISSED, 'pure_crossfade_retired');
    return state;
  }

  function dismiss(reason = 'complete') {
    if (state === AQM_STATES.DISMISSED) return false;
    recordTransition(state, AQM_STATES.DISMISSED, reason);
    return true;
  }

  if (autoStart) start();

  return {
    start,
    enterBreathing: () => false,
    enterStatus: () => false,
    reveal: () => false,
    dismiss,
    clearTimers: () => {},
    getState: () => state,
    getSnapshot: () => ({
      state,
      startTime: null,
      breathingAt: null,
      statusAt: null,
      revealedAt: null,
      dismissedAt: null,
      reducedMotion: false,
      isBreathing: false,
      isStatusVisible: false,
      statusText: '',
      transitions: [...transitions]
    })
  };
}

/**
 * Legacy entrypoint now delegating directly to the 340ms Pure Crossfade controller.
 */
export function initQuietMark(options = {}) {
  if (typeof document !== 'undefined') {
    const legacyOverlay = document.getElementById('mondo-quiet-mark');
    if (legacyOverlay && legacyOverlay.parentNode) {
      legacyOverlay.parentNode.removeChild(legacyOverlay);
    }
  }
  initPureCrossfade(options);
}
