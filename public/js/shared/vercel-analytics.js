/**
 * MONDO — Vercel Web Analytics integration (official plain HTML script path).
 *
 * Keeps analytics strictly independent of app initialization and compatible
 * with the exact enforced Content-Security-Policy (zero inline scripts, zero
 * external allowlists, zero npm dependencies).
 *
 * Official paths:
 * - Script: /_vercel/insights/script.js
 * - Collection endpoint (page views): /_vercel/insights/view
 */

export const VERCEL_ANALYTICS_SCRIPT_PATH = '/_vercel/insights/script.js';
export const VERCEL_ANALYTICS_COLLECTION_ENDPOINT = '/_vercel/insights/view';
const SCRIPT_ATTR = 'data-mondo-vercel-analytics';
const JS_CONTENT_TYPE_RE = /(?:application|text)\/(?:x-)?javascript|text\/ecmascript/i;

let analyticsInitialized = false;
let analyticsScheduled = false;
let lastTrackedPageKey = null;

export function isExcludedAnalyticsPath(rawPath) {
  if (typeof rawPath !== 'string') return false;
  let normalized = rawPath;
  try {
    normalized = decodeURIComponent(rawPath);
  } catch {
    normalized = rawPath;
  }
  const lower = normalized.toLowerCase();
  return lower === '/admin' || lower.startsWith('/admin/');
}

export function isLocalAnalyticsHost(locationLike) {
  if (!locationLike) return true;
  const protocol = String(locationLike.protocol || '').toLowerCase();
  if (protocol && protocol !== 'http:' && protocol !== 'https:') return true;

  const rawHost = String(locationLike.hostname || '').trim().toLowerCase();
  if (!rawHost) return true;

  return (
    rawHost === 'localhost' ||
    rawHost.endsWith('.localhost') ||
    rawHost === '127.0.0.1' ||
    /^127(?:\.\d{1,3}){3}$/.test(rawHost) ||
    rawHost === '0.0.0.0' ||
    rawHost === '::1' ||
    rawHost === '[::1]' ||
    rawHost.endsWith('.local')
  );
}

export function normalizePageKey(rawUrl, fallbackOrigin) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl, fallbackOrigin || undefined);
    if (isLocalAnalyticsHost(parsed) || isExcludedAnalyticsPath(parsed.pathname)) {
      return null;
    }
    return `${parsed.origin}${parsed.pathname}${parsed.search}`;
  } catch {
    return null;
  }
}

export function createAnalyticsBeforeSend({
  window: win = (typeof window !== 'undefined' ? window : null)
} = {}) {
  return (event) => {
    try {
      if (!event || typeof event !== 'object') return null;
      if (event.type && event.type !== 'pageview') return null;

      const loc = win?.location;
      if (isLocalAnalyticsHost(loc) || isExcludedAnalyticsPath(loc?.pathname)) {
        return null;
      }

      const key = normalizePageKey(event.url, loc?.origin);
      if (!key) return null;

      if (lastTrackedPageKey === key) {
        return null;
      }
      lastTrackedPageKey = key;
      return event;
    } catch {
      return null;
    }
  };
}

function hasExistingAnalyticsScript(doc) {
  if (!doc || typeof doc.querySelector !== 'function') return false;
  return Boolean(
    doc.querySelector(`script[src="${VERCEL_ANALYTICS_SCRIPT_PATH}"]`) ||
    doc.querySelector(`script[${SCRIPT_ATTR}="true"]`)
  );
}

function scheduleIdle(win, task) {
  if (win && typeof win.requestIdleCallback === 'function') {
    win.requestIdleCallback(task, { timeout: 3000 });
    return;
  }
  const setTimer = win && typeof win.setTimeout === 'function' ? win.setTimeout.bind(win) : setTimeout;
  setTimer(task, 0);
}

export function initVercelAnalytics({
  window: win = (typeof window !== 'undefined' ? window : null),
  document: doc = (typeof document !== 'undefined' ? document : null),
  fetch: fetchFn = (typeof fetch === 'function' ? fetch : null),
  schedule = scheduleIdle
} = {}) {
  try {
    if (!win || !doc || !win.location) {
      return { active: false, reason: 'non_browser' };
    }
    if (isLocalAnalyticsHost(win.location)) {
      return { active: false, reason: 'local_host_excluded' };
    }
    if (isExcludedAnalyticsPath(win.location.pathname)) {
      return { active: false, reason: 'admin_path_excluded' };
    }
    if (analyticsInitialized || analyticsScheduled || win.__MONDO_VERCEL_ANALYTICS_INITIALIZED__) {
      return { active: false, reason: 'already_initialized' };
    }
    if (hasExistingAnalyticsScript(doc)) {
      analyticsInitialized = true;
      win.__MONDO_VERCEL_ANALYTICS_INITIALIZED__ = true;
      return { active: false, reason: 'script_already_present' };
    }
    if (typeof fetchFn !== 'function') {
      return { active: false, reason: 'fetch_unavailable' };
    }

    analyticsScheduled = true;
    win.__MONDO_VERCEL_ANALYTICS_INITIALIZED__ = true;

    // Official plain-HTML queue stub + beforeSend guard prior to script load.
    if (typeof win.va !== 'function') {
      win.va = function () {
        (win.vaq = win.vaq || []).push(arguments);
      };
    }
    win.va('beforeSend', createAnalyticsBeforeSend({ window: win }));

    const loadScript = async () => {
      try {
        if (isLocalAnalyticsHost(win.location) || isExcludedAnalyticsPath(win.location.pathname)) {
          return false;
        }
        if (hasExistingAnalyticsScript(doc)) {
          analyticsInitialized = true;
          return false;
        }

        // Same-origin preflight keeps blocked/missing analytics endpoints from
        // triggering project.html's capture-phase <script> error listener.
        const res = await fetchFn(VERCEL_ANALYTICS_SCRIPT_PATH, {
          method: 'GET',
          mode: 'no-cors',
          credentials: 'same-origin'
        });
        if (!res || !res.ok) return false;

        const contentType = res.headers && typeof res.headers.get === 'function'
          ? String(res.headers.get('content-type') || '')
          : '';
        if (!JS_CONTENT_TYPE_RE.test(contentType)) return false;

        if (typeof res.text === 'function') {
          await res.text();
        }

        if (hasExistingAnalyticsScript(doc) || isExcludedAnalyticsPath(win.location.pathname)) {
          analyticsInitialized = true;
          return false;
        }

        const parent = doc.head || doc.documentElement;
        if (!parent || typeof doc.createElement !== 'function' || typeof parent.appendChild !== 'function') {
          return false;
        }

        const script = doc.createElement('script');
        script.defer = true;
        script.async = true;
        script.src = VERCEL_ANALYTICS_SCRIPT_PATH;
        if (typeof script.setAttribute === 'function') {
          script.setAttribute(SCRIPT_ATTR, 'true');
        }
        if (typeof script.addEventListener === 'function') {
          script.addEventListener('error', () => { });
        }
        parent.appendChild(script);
        analyticsInitialized = true;
        return true;
      } catch {
        return false;
      }
    };

    schedule(win, () => {
      void loadScript();
    });

    return { active: true, status: 'scheduled', scriptPath: VERCEL_ANALYTICS_SCRIPT_PATH };
  } catch {
    return { active: false, reason: 'init_error' };
  }
}

export function resetVercelAnalyticsState() {
  analyticsInitialized = false;
  analyticsScheduled = false;
  lastTrackedPageKey = null;
  if (typeof window !== 'undefined' && window.__MONDO_VERCEL_ANALYTICS_INITIALIZED__) {
    delete window.__MONDO_VERCEL_ANALYTICS_INITIALIZED__;
  }
}
