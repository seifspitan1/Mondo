
import { escapeHtml } from './shared/dom.js';
import { initNavigation } from './features/navigation/navigation.js';
import { initLenis } from './features/navigation/lenis-scroll.js';
import { renderProjectCard } from './features/work/card.js';
import { icons } from './shared/icons.js';
import { track, loadPublicContent } from './shared/api.js';
import { updateFooterSocials } from './shared/footer-socials.js';
import { initQuietMark } from './features/transitions/quiet-mark.js';
import { initOfflinePreparation } from './shared/offline-preparation.js';
import { initVercelAnalytics } from './shared/vercel-analytics.js';
import { initFrostCursor, FROST_CURSOR_CONFIG } from './features/cursor/frost-cursor.js';
import {
  isHybridPilotEnabled,
  DEFAULT_HYBRID_PILOT_ENABLED,
  isAllowedLocalPilotHost,
  GATE_1_ACTIVATION_LOCK
} from './features/navigation/pilot-gate.js';

export {
  initDirectWheel,
  initSmoothInertia
} from './features/navigation/lenis-scroll.js';

export function initHybridNavigationPilot(options = {}) {
  const win = options.window || (typeof window !== 'undefined' ? window : null);
  if (!isHybridPilotEnabled({ ...options, window: win })) {
    const reason = GATE_1_ACTIVATION_LOCK
      ? 'gate_1_locked'
      : (!isAllowedLocalPilotHost(win) ? 'non_local_host_prohibited' : 'feature_flag_disabled');
    return { active: false, status: 'disabled', reason };
  }
  const hybridSpecifier = typeof window !== 'undefined'
    ? '/js/features/navigation/coordinator-binding.js'
    : './features/navigation/coordinator-binding.js';
  return import(hybridSpecifier)
    .then((mod) => mod.initHybridNavigationPilot(options))
    .catch((err) => {
      console.error('[MONDO] Failed to load Hybrid Navigation runtime:', err);
      return { active: false, status: 'disabled', reason: 'dynamic_import_failed', error: err };
    });
}

export function disableHybridNavigationPilot(options = {}) {
  const win = options.window || (typeof window !== 'undefined' ? window : null);
  if (win) { win.__MONDO_HYBRID_NAV_DISABLED__ = true; }
  if (win && win.__MONDO_HYBRID_PILOT__ && typeof win.__MONDO_HYBRID_PILOT__.disable === 'function') {
    return win.__MONDO_HYBRID_PILOT__.disable(options.reason || 'manual_disable');
  }
  return { active: false, status: 'disabled', teardownStatus: 'finalized', deferred: false, reason: options.reason || 'manual_disable' };
}

export {
  escapeHtml,
  initNavigation,
  renderProjectCard,
  icons,
  track,
  loadPublicContent,
  updateFooterSocials,
  initQuietMark,
  initOfflinePreparation,
  initVercelAnalytics,
  isHybridPilotEnabled,
  DEFAULT_HYBRID_PILOT_ENABLED,
  initLenis,
  initFrostCursor,
  FROST_CURSOR_CONFIG
};

export function hydrateStandaloneFooterSocials({
  root = document,
  fetchContent = loadPublicContent
} = {}) {
  if (!root || typeof root.querySelector !== 'function') return Promise.resolve(false);
  const hasPageContentLoader = Boolean(
    (typeof root.getElementById === 'function' && (
      root.getElementById('selected-work-grid') ||
      root.getElementById('work-grid') ||
      root.getElementById('project-main')
    )) ||
    root.querySelector('#selected-work-grid, #work-grid, #project-main')
  );
  if (hasPageContentLoader) return Promise.resolve(false);
  if (!root.querySelector('.footer-social-links')) return Promise.resolve(false);

  return Promise.resolve()
    .then(() => fetchContent())
    .then((data) => {
      if (data && typeof data === 'object' && !Array.isArray(data) && data.settings && typeof data.settings === 'object' && !Array.isArray(data.settings)) {
        updateFooterSocials(data.settings, root);
        return true;
      }
      return false;
    })
    .catch(() => false);
}

if (typeof document !== 'undefined') {
  const bootstrap = () => {
    initNavigation();
    initLenis();
    initHybridNavigationPilot();
    initQuietMark();
    initOfflinePreparation();
    initFrostCursor();
    hydrateStandaloneFooterSocials({ root: document });
    try {
      initVercelAnalytics();
    } catch {
      // Analytics must never interrupt application initialization.
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap);
  } else {
    bootstrap();
  }
}
