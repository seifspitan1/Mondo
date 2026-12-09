export const DEFAULT_HYBRID_PILOT_ENABLED = false;
export const GATE_1_ACTIVATION_LOCK = false;
export const ALLOWED_LOCAL_PILOT_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

export function isAllowedLocalPilotHost(win) {
  if (!win?.location) return false;
  let host = typeof win.location.hostname === 'string' ? win.location.hostname.trim().toLowerCase() : '';
  if (!host) {
    const url = win.location.origin || win.location.href || '';
    if (url) {
      try {
        host = new URL(url).hostname.toLowerCase();
      } catch {
        return false;
      }
    }
  }
  return ALLOWED_LOCAL_PILOT_HOSTS.has(host);
}

export function isHybridPilotEnabled(options = {}) {
  if (options.forceDisable === true) return false;
  const win = options.window || (typeof window < 'u' ? window : null);
  if (win?.__MONDO_HYBRID_NAV_DISABLED__ === true) return false;

  let flag = null;
  try {
    if (typeof win?.location?.search === 'string') {
      flag = new URLSearchParams(win.location.search).get('hybrid');
      if (flag === '0' || flag === 'false') return false;
    }
  } catch {}

  try {
    if (win?.sessionStorage?.getItem('mondo_hybrid_nav_disabled') === '1') return false;
  } catch {}

  if (GATE_1_ACTIVATION_LOCK || !isAllowedLocalPilotHost(win)) return false;
  if (options.forceEnable === true || win?.__MONDO_ENABLE_HYBRID_NAV__ === true || flag === '1' || flag === 'true') return true;

  try {
    if (win?.sessionStorage?.getItem('mondo_hybrid_nav_pilot') === '1') return true;
  } catch {}

  return DEFAULT_HYBRID_PILOT_ENABLED;
}
