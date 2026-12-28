
import { icons } from '../../shared/icons.js';

export const CONTACT_ANCHOR_ID = 'contact-mondo';
export const CONTACT_HIGHLIGHT_CLASS = 'is-contact-highlighted';
export const CONTACT_HIGHLIGHT_MS = 1200;

let gen = 0, hTimer = null, aTimer = null, aRaf = 0, aCleanup = null, bound = false;

const getY = () => window.scrollY ?? window.pageYOffset ?? document.documentElement?.scrollTop ?? 0;
const findEl = (id, root = document) => root?.getElementById?.(id) || root?.querySelector?.(`#${id}`);
const resolve = (t) => {
  const id = typeof t === 'string' ? t.replace(/^#/, '') : t?.id || '';
  const el = id ? (findEl(id) || document.querySelector?.(`[name="${globalThis.CSS?.escape?.(id) || id}"]`)) : t;
  return { id: id || el?.id || '', el };
};

function stopTimers() {
  if (hTimer !== null) clearTimeout(hTimer), hTimer = null;
  if (aTimer !== null) clearTimeout(aTimer), aTimer = null;
  if (aRaf && globalThis.cancelAnimationFrame) cancelAnimationFrame(aRaf);
  aRaf = 0;
  if (aCleanup) {
    const fn = aCleanup;
    aCleanup = null;
    fn();
  }
}

export function clearContactHighlight(root = globalThis.document) {
  gen++;
  stopTimers();
  (findEl(CONTACT_ANCHOR_ID, root) || findEl(CONTACT_ANCHOR_ID))?.classList?.remove(CONTACT_HIGHLIGHT_CLASS);
}

export function triggerContactHighlight(target, ms = CONTACT_HIGHLIGHT_MS) {
  const el = target?.id === CONTACT_ANCHOR_ID ? target : findEl(CONTACT_ANCHOR_ID);
  if (!el) return false;
  const g = ++gen;
  stopTimers();
  el.classList?.add(CONTACT_HIGHLIGHT_CLASS);
  hTimer = setTimeout(() => {
    if (g !== gen) return;
    hTimer = null;
    el.classList?.remove(CONTACT_HIGHLIGHT_CLASS);
  }, ms >= 0 ? ms : CONTACT_HIGHLIGHT_MS);
  hTimer.unref?.();
  return true;
}

export function getAnchorScrollY(target, { clearance: ov } = {}) {
  if (typeof document === 'undefined' || typeof window === 'undefined') return null;
  const { id, el } = resolve(target);
  if (!el) return null;

  const isMob = window.innerWidth <= 820;
  const clr = Number.isFinite(ov) ? ov : (isMob ? 20 : 28);
  const hH = document.querySelector?.('.site-header')?.offsetHeight || (isMob ? 73 : 87);
  const y = getY();

  if (id === CONTACT_ANCHOR_ID && !Number.isFinite(ov)) {
    const btn = el.querySelector?.('.contact-discord-btn') || el;
    const r = btn.getBoundingClientRect();
    const top = r.top + y;
    const vh = window.innerHeight || document.documentElement?.clientHeight || 900;
    const maxH = Math.max(document.documentElement?.scrollHeight || 0, document.body?.scrollHeight || 0);
    const maxY = maxH > 0 ? Math.max(0, maxH - vh) : Infinity;
    return Math.max(0, Math.round(Math.min(maxY, top - hH - clr, top - (vh - (r.height || btn.offsetHeight || 112)) / 2)));
  }

  const vis = el.querySelector?.('.eyebrow, .section-heading, h1, h2, h3') || el;
  return Math.max(0, Math.round(vis.getBoundingClientRect().top + y - hH - clr));
}

function awaitContact(el, destY, smooth) {
  const focus = () => (el.querySelector?.('.contact-discord-btn') || el).focus?.({ preventScroll: true });
  if (!smooth || Math.abs(getY() - destY) <= 2 || !window.addEventListener) {
    triggerContactHighlight(el);
    focus();
    return null;
  }

  const g = ++gen;
  stopTimers();
  el.classList?.remove(CONTACT_HIGHLIGHT_CLASS);

  const done = () => {
    if (g !== gen) return;
    stopTimers();
    triggerContactHighlight(el);
    focus();
  };
  const abort = () => { if (g === gen) stopTimers(); };
  const onEnd = () => { if (g === gen && Math.abs(getY() - destY) <= 4) done(); };

  window.addEventListener('scrollend', onEnd, { passive: true });
  window.addEventListener('wheel', abort, { passive: true });
  window.addEventListener('touchstart', abort, { passive: true });
  aCleanup = () => {
    window.removeEventListener('scrollend', onEnd);
    window.removeEventListener('wheel', abort);
    window.removeEventListener('touchstart', abort);
  };

  if (globalThis.requestAnimationFrame) {
    const tick = () => {
      if (g !== gen) return;
      if (Math.abs(getY() - destY) <= 2) done();
      else aRaf = requestAnimationFrame(tick);
    };
    aRaf = requestAnimationFrame(tick);
  }

  aTimer = setTimeout(() => {
    if (g !== gen) return;
    aTimer = null;
    if (Math.abs(getY() - destY) <= 24) done();
    else abort();
  }, 1350);
  aTimer.unref?.();

  return () => {
    if (g === gen) {
      if (Math.abs(getY() - destY) <= 8) done();
      else abort();
    }
  };
}

export function scrollToAnchor(target, { smooth = true, updateHistory = false, clearance } = {}) {
  if (typeof document === 'undefined' || typeof window === 'undefined') return false;
  const { id, el } = resolve(target);
  if (!el) return false;

  const destY = getAnchorScrollY(el, { clearance });
  if (destY === null) return false;

  const useSmooth = smooth && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  if (updateHistory && id && window.location.hash !== '#' + id) {
    history?.pushState ? history.pushState(null, '', '#' + id) : (window.location.hash = '#' + id);
  }

  const onComplete = id === CONTACT_ANCHOR_ID ? awaitContact(el, destY, useSmooth) : (clearContactHighlight(), null);
  const lenis = window.__MONDO_LENIS__;
  if (lenis?.scrollTo) {
    try {
      lenis.resize?.();
      lenis.scrollTo(destY, useSmooth ? { duration: 1.0, ...(onComplete ? { onComplete } : {}) } : { immediate: true, force: true });
    } catch {
      window.scrollTo({ top: destY, behavior: useSmooth ? 'smooth' : 'instant' });
    }
    if (!useSmooth && Math.abs(getY() - destY) > 1) window.scrollTo({ top: destY, behavior: 'instant' });
  } else {
    window.scrollTo({ top: destY, behavior: useSmooth ? 'smooth' : 'instant' });
  }
  return true;
}

if (typeof window !== 'undefined') {
  window.__MONDO_SCROLL_TO_ANCHOR__ = scrollToAnchor;
  window.__MONDO_GET_ANCHOR_SCROLL_Y__ = getAnchorScrollY;
  window.__MONDO_CLEAR_CONTACT_HIGHLIGHT__ = clearContactHighlight;
}

export function initNavigation({ root = document } = {}) {
  const toggleBtn = root.querySelector('.menu-toggle');
  const mainNav = root.querySelector('.main-nav');

  if (toggleBtn && mainNav && toggleBtn.dataset.navInitialized !== 'true') {
    toggleBtn.dataset.navInitialized = 'true';
    toggleBtn.addEventListener('click', () => {
      const open = mainNav.classList.toggle('is-open');
      toggleBtn.setAttribute('aria-expanded', String(open));
      toggleBtn.innerHTML = open ? icons.close(22) : icons.menu(22);
    });
    mainNav.querySelectorAll('a').forEach((link) => {
      link.addEventListener('click', (e) => {
        const href = (e.currentTarget.getAttribute('href') || '').trim();
        mainNav.classList.remove('is-open');
        toggleBtn.setAttribute('aria-expanded', 'false');
        toggleBtn.innerHTML = icons.menu(22);
        if ((href.startsWith('#') || href.startsWith('/#')) && (location.pathname === '/' || location.pathname === '/index.html' || !location.pathname)) {
          e.preventDefault();
          scrollToAnchor(href.replace('/#', '#'), { smooth: true, updateHistory: true });
        }
      });
    });
  }

  if (typeof window !== 'undefined' && window.addEventListener && !bound) {
    bound = true;
    const sync = () => (window.location.hash === `#${CONTACT_ANCHOR_ID}` ? scrollToAnchor(`#${CONTACT_ANCHOR_ID}`, { smooth: false }) : clearContactHighlight());
    window.addEventListener('popstate', sync);
    window.addEventListener('hashchange', sync);
    window.addEventListener('pagehide', () => clearContactHighlight());
    window.addEventListener('pageshow', (e) => { if (e?.persisted) clearContactHighlight(); });
  }

  const yearEl = findEl('footer-year', root);
  if (yearEl) yearEl.textContent = String(new Date().getFullYear());

  if (typeof window !== 'undefined' && window.location.hash) {
    const cl = document.documentElement.classList;
    if (!cl.contains('has-intro') && !cl.contains('is-quiet-mark-inbound')) {
      setTimeout(() => scrollToAnchor(window.location.hash, { smooth: false }), 20);
    }
  }
}
