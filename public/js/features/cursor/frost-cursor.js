/**
 * MONDO — Custom Cursor: Concept 17 (Frost Fragments)
 * Exact implementation from MONDO_Cursor_Concept_Lab_V4.html (mode: "frostdust")
 * Fixed V4 defaults: 360ms trail duration, 75% silver intensity (0.75 multiplier).
 */

export const FROST_CURSOR_CONFIG = Object.freeze({
  concept: 17,
  name: 'Frost Fragments',
  mode: 'frostdust',
  trailDurationMs: 360,
  silverIntensityPct: 75,
  traceStrength: 0.75,
  minSampleDistancePx: 1.4,
  maxTrailPoints: 120,
  fragmentStep: 3,
  minSegmentLengthPx: 0.7,
  maxSegmentLengthPx: 150,
  particleColor: '#e9f6ff',
  particleAlphaScale: 0.78,
  baseSizePx: 1.1,
  opacitySizeScalePx: 2.3,
  aspectRatioHeight: 0.65,
  seedMultiplier: 13.37,
  offsetAmplitudePx: 5,
  rotationMod: 3,
  rotationStepRad: 0.6,
  maxDpr: 2
});

const CANVAS_ID = 'mondo-frost-canvas';
const HEAD_ID = 'mondo-frost-head';
const READY_CLASS = 'mondo-cursor-ready';
const NO_POINTER_CLASS = 'no-pointer';
const HOVER_TARGET_SELECTOR = 'a, button, summary, [role="button"], .project-card';

let activeController = null;

function isAdminContext(win, doc) {
  const path = win?.location?.pathname || '';
  if (typeof path === 'string' && path.startsWith('/admin')) return true;
  if (doc?.documentElement?.classList?.contains('admin-page')) return true;
  if (doc?.body?.classList?.contains('admin-page')) return true;
  return false;
}

function resolveHoverTarget(el) {
  if (!el) return null;
  const element = el.nodeType === 1 ? el : el.parentElement;
  if (!element || typeof element.closest !== 'function') return null;
  return element.closest(HOVER_TARGET_SELECTOR);
}

function fade(v) {
  return Math.max(0, Math.min(1, v));
}

function positionHead(el, x, y, scale = 1, rotate = 0) {
  el.style.transform = `translate3d(${x.toFixed(2)}px,${y.toFixed(2)}px,0) translate(-50%,-50%) rotate(${rotate.toFixed(2)}deg) scale(${scale.toFixed(3)})`;
}

function showEl(el, yes, alpha = 1) {
  el.style.opacity = yes ? String(alpha) : '0';
}

function bindMediaChange(mql, handler) {
  if (!mql) return () => {};
  if (typeof mql.addEventListener === 'function') {
    mql.addEventListener('change', handler);
    return () => mql.removeEventListener('change', handler);
  }
  if (typeof mql.addListener === 'function') {
    mql.addListener(handler);
    return () => mql.removeListener(handler);
  }
  return () => {};
}

export function initFrostCursor(options = {}) {
  const win = options.window || (typeof window !== 'undefined' ? window : null);
  const doc = options.document || (typeof document !== 'undefined' ? document : null);

  if (!win || !doc || !doc.body || isAdminContext(win, doc)) {
    return null;
  }

  if (
    activeController &&
    activeController.win === win &&
    activeController.doc === doc &&
    activeController.isMounted()
  ) {
    return activeController;
  }

  if (activeController && typeof activeController.destroy === 'function') {
    activeController.destroy();
    activeController = null;
  }

  if (
    win.__MONDO_FROST_CURSOR__ &&
    typeof win.__MONDO_FROST_CURSOR__.destroy === 'function' &&
    win.__MONDO_FROST_CURSOR__.isMounted?.()
  ) {
    return win.__MONDO_FROST_CURSOR__;
  }

  // Clean up any orphaned elements if a prior script left them behind
  const staleCanvas = doc.getElementById ? doc.getElementById(CANVAS_ID) : null;
  const staleHead = doc.getElementById ? doc.getElementById(HEAD_ID) : null;
  if (staleCanvas && staleCanvas.parentNode) staleCanvas.parentNode.removeChild(staleCanvas);
  if (staleHead && staleHead.parentNode) staleHead.parentNode.removeChild(staleHead);

  const traceCanvas = doc.createElement('canvas');
  traceCanvas.id = CANVAS_ID;
  traceCanvas.setAttribute('aria-hidden', 'true');

  const traceHead = doc.createElement('div');
  traceHead.id = HEAD_ID;
  traceHead.setAttribute('aria-hidden', 'true');

  const tc = typeof traceCanvas.getContext === 'function'
    ? traceCanvas.getContext('2d', { alpha: true })
    : null;

  if (!tc) {
    // Do not hide native cursor if 2D canvas context could not initialize
    return null;
  }

  doc.body.appendChild(traceCanvas);
  doc.body.appendChild(traceHead);

  const fine = typeof win.matchMedia === 'function'
    ? win.matchMedia('(hover: hover) and (pointer: fine)')
    : { matches: true };
  const reduced = typeof win.matchMedia === 'function'
    ? win.matchMedia('(prefers-reduced-motion: reduce)')
    : { matches: false };

  const traceDuration = FROST_CURSOR_CONFIG.trailDurationMs;
  const traceStrength = FROST_CURSOR_CONFIG.traceStrength;

  let trailPts = [];
  let traceDpr = 1;
  let canvasW = 1;
  let canvasH = 1;
  let lastSample = null;
  let mx = (win.innerWidth || 1280) / 2;
  let my = (win.innerHeight || 720) / 2;
  let visible = false;
  let raf = 0;
  let over = null;
  let mouseDown = false;
  let destroyed = false;

  function enabled() {
    return Boolean(!destroyed && fine.matches && !reduced.matches && !isAdminContext(win, doc));
  }

  function isStylesheetReady() {
    if (doc.documentElement?.classList?.contains('is-project-css-pending')) {
      return false;
    }
    if (typeof win.getComputedStyle === 'function') {
      try {
        return win.getComputedStyle(traceHead).position === 'fixed';
      } catch {
        return false;
      }
    }
    return true;
  }

  function fitCanvas() {
    if (!tc || destroyed) return false;
    try {
      traceDpr = Math.min(win.devicePixelRatio || 1, FROST_CURSOR_CONFIG.maxDpr);
      const docEl = doc.documentElement;
      const w = Math.max(1, (docEl && docEl.clientWidth) || win.innerWidth || 1);
      const h = Math.max(1, (docEl && docEl.clientHeight) || win.innerHeight || 1);
      canvasW = w;
      canvasH = h;
      const targetW = Math.round(w * traceDpr);
      const targetH = Math.round(h * traceDpr);
      if (traceCanvas.width !== targetW || traceCanvas.height !== targetH) {
        traceCanvas.width = targetW;
        traceCanvas.height = targetH;
      }
      tc.setTransform(traceDpr, 0, 0, traceDpr, 0, 0);
      return true;
    } catch {
      return false;
    }
  }

  function stopLoop() {
    if (raf && typeof win.cancelAnimationFrame === 'function') {
      win.cancelAnimationFrame(raf);
    }
    raf = 0;
  }

  function clearTrace() {
    trailPts = [];
    lastSample = null;
    traceCanvas.style.opacity = '0';
    if (tc) tc.clearRect(0, 0, canvasW, canvasH);
    showEl(traceHead, false);
    traceHead.classList.remove('is-hover');
  }

  function resetPieces() {
    clearTrace();
    stopLoop();
  }

  function updateHead() {
    if (!enabled() || !visible || doc.hidden) {
      showEl(traceHead, false);
      traceHead.classList.remove('is-hover');
      return;
    }
    if (over && over.isConnected === false) {
      over = null;
    }
    positionHead(traceHead, mx, my, mouseDown ? 0.86 : 1, 0);
    showEl(traceHead, true, 1);
    traceHead.classList.toggle('is-hover', Boolean(over));
  }

  function drawTrail(now) {
    if (!tc) return;
    fitCanvas();
    tc.clearRect(0, 0, canvasW, canvasH);
    trailPts = trailPts.filter((pt) => now - pt.t < traceDuration);
    if (trailPts.length < 2) {
      traceCanvas.style.opacity = '0';
      return;
    }
    traceCanvas.style.opacity = '1';
    const pts = trailPts;
    tc.save();
    tc.shadowBlur = 0;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1];
      const b = pts[i];
      const age = (now - b.t) / traceDuration;
      const opacity = fade(1 - age);
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy);
      if (len < FROST_CURSOR_CONFIG.minSegmentLengthPx || len > FROST_CURSOR_CONFIG.maxSegmentLengthPx) {
        continue;
      }
      const nx = -dy / len;
      const ny = dx / len;
      if (i % FROST_CURSOR_CONFIG.fragmentStep === 0) {
        const seed = i * FROST_CURSOR_CONFIG.seedMultiplier;
        const off = (Math.sin(seed) * FROST_CURSOR_CONFIG.offsetAmplitudePx) * opacity;
        const x = b.x + nx * off;
        const y = b.y + ny * off;
        tc.globalAlpha = opacity * FROST_CURSOR_CONFIG.particleAlphaScale * traceStrength;
        tc.fillStyle = FROST_CURSOR_CONFIG.particleColor;
        const size = FROST_CURSOR_CONFIG.baseSizePx + opacity * FROST_CURSOR_CONFIG.opacitySizeScalePx;
        tc.save();
        tc.translate(x, y);
        tc.rotate((seed % FROST_CURSOR_CONFIG.rotationMod) * FROST_CURSOR_CONFIG.rotationStepRad);
        tc.fillRect(-size / 2, -size / 2, size, size * FROST_CURSOR_CONFIG.aspectRatioHeight);
        tc.restore();
      }
    }
    tc.restore();
  }

  function frame(now) {
    raf = 0;
    if (destroyed || !enabled() || !visible || doc.hidden) {
      clearTrace();
      return;
    }
    drawTrail(now);
    updateHead();
    if (trailPts.length > 0 && typeof win.requestAnimationFrame === 'function') {
      raf = win.requestAnimationFrame(frame);
    }
  }

  function ensureLoop() {
    if (!raf && enabled() && visible && !doc.hidden && typeof win.requestAnimationFrame === 'function') {
      raf = win.requestAnimationFrame(frame);
    }
  }

  function updateAvailability() {
    if (destroyed) return;
    const isPointerReady = enabled();
    const cssReady = isPointerReady ? isStylesheetReady() : false;
    const ready = Boolean(isPointerReady && cssReady && fitCanvas());

    doc.body.classList.toggle(NO_POINTER_CLASS, !isPointerReady);
    doc.body.classList.toggle(READY_CLASS, ready);

    if (!ready) {
      visible = false;
      mouseDown = false;
      over = null;
      resetPieces();
    }
  }

  function onPointerMove(e) {
    if (e.pointerType !== 'mouse') {
      if (visible) {
        visible = false;
        mouseDown = false;
        over = null;
        resetPieces();
      }
      return;
    }
    if (!enabled() || doc.hidden) return;
    if (!doc.body.classList.contains(READY_CLASS)) {
      updateAvailability();
      if (!doc.body.classList.contains(READY_CLASS)) return;
    }
    mx = e.clientX;
    my = e.clientY;
    visible = true;
    over = resolveHoverTarget(e.target);

    const now = win.performance && typeof win.performance.now === 'function'
      ? win.performance.now()
      : Date.now();
    const pt = { x: mx, y: my, t: now };
    if (!lastSample || Math.hypot(pt.x - lastSample.x, pt.y - lastSample.y) > FROST_CURSOR_CONFIG.minSampleDistancePx) {
      trailPts.push(pt);
      if (trailPts.length > FROST_CURSOR_CONFIG.maxTrailPoints) {
        trailPts.splice(0, trailPts.length - FROST_CURSOR_CONFIG.maxTrailPoints);
      }
      lastSample = pt;
    }

    updateHead();
    ensureLoop();
  }

  function onPointerOver(e) {
    if (e.pointerType && e.pointerType !== 'mouse') return;
    over = resolveHoverTarget(e.target);
    if (visible && enabled()) updateHead();
  }

  function onPointerOut(e) {
    if (e.pointerType && e.pointerType !== 'mouse') return;
    if (!e.relatedTarget) {
      visible = false;
      over = null;
      mouseDown = false;
      resetPieces();
    }
  }

  function onMouseLeave() {
    visible = false;
    over = null;
    mouseDown = false;
    resetPieces();
  }

  function onBlur() {
    visible = false;
    over = null;
    mouseDown = false;
    resetPieces();
  }

  function onVisibilityChange() {
    if (doc.hidden) {
      visible = false;
      over = null;
      mouseDown = false;
      resetPieces();
    }
  }

  function onPageHide() {
    visible = false;
    over = null;
    mouseDown = false;
    resetPieces();
  }

  function onPageShow(e) {
    if (e && e.persisted) {
      visible = false;
      over = null;
      mouseDown = false;
      resetPieces();
      updateAvailability();
    }
  }

  function onPointerDown(e) {
    if (e.pointerType && e.pointerType !== 'mouse') {
      visible = false;
      over = null;
      mouseDown = false;
      resetPieces();
      return;
    }
    mouseDown = true;
    if (visible && enabled()) updateHead();
  }

  function onPointerUp(e) {
    if (e.pointerType && e.pointerType !== 'mouse') return;
    mouseDown = false;
    if (visible && enabled()) updateHead();
  }

  function onResize() {
    if (enabled()) {
      fitCanvas();
    }
  }

  function onCssReady() {
    updateAvailability();
  }

  doc.addEventListener('pointermove', onPointerMove, { passive: true });
  doc.addEventListener('pointerover', onPointerOver, { passive: true });
  doc.addEventListener('pointerout', onPointerOut, { passive: true });
  doc.documentElement?.addEventListener('mouseleave', onMouseLeave, { passive: true });
  doc.addEventListener('visibilitychange', onVisibilityChange);
  win.addEventListener('blur', onBlur);
  win.addEventListener('pagehide', onPageHide);
  win.addEventListener('pageshow', onPageShow);
  win.addEventListener('resize', onResize, { passive: true });
  win.addEventListener('pointerdown', onPointerDown, { passive: true });
  win.addEventListener('pointerup', onPointerUp, { passive: true });
  win.addEventListener('pointercancel', onPointerUp, { passive: true });
  win.addEventListener('mondo:css-ready', onCssReady);
  win.addEventListener('load', onCssReady, { once: true });

  const unbindFine = bindMediaChange(fine, updateAvailability);
  const unbindReduced = bindMediaChange(reduced, updateAvailability);

  updateAvailability();

  const controller = {
    win,
    doc,
    config: FROST_CURSOR_CONFIG,
    isMounted: () => Boolean(!destroyed && traceCanvas.isConnected && traceHead.isConnected),
    isActive: () => Boolean(!destroyed && doc.body.classList.contains(READY_CLASS)),
    getState: () => ({
      destroyed,
      enabled: enabled(),
      ready: doc.body.classList.contains(READY_CLASS),
      visible,
      mouseDown,
      hovering: Boolean(over),
      trailLength: trailPts.length,
      rafActive: Boolean(raf),
      durationMs: traceDuration,
      intensity: traceStrength,
      mode: FROST_CURSOR_CONFIG.mode
    }),
    updateAvailability,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      resetPieces();
      doc.removeEventListener('pointermove', onPointerMove);
      doc.removeEventListener('pointerover', onPointerOver);
      doc.removeEventListener('pointerout', onPointerOut);
      doc.documentElement?.removeEventListener('mouseleave', onMouseLeave);
      doc.removeEventListener('visibilitychange', onVisibilityChange);
      win.removeEventListener('blur', onBlur);
      win.removeEventListener('pagehide', onPageHide);
      win.removeEventListener('pageshow', onPageShow);
      win.removeEventListener('resize', onResize);
      win.removeEventListener('pointerdown', onPointerDown);
      win.removeEventListener('pointerup', onPointerUp);
      win.removeEventListener('pointercancel', onPointerUp);
      win.removeEventListener('mondo:css-ready', onCssReady);
      win.removeEventListener('load', onCssReady);
      unbindFine();
      unbindReduced();
      doc.body.classList.remove(READY_CLASS, NO_POINTER_CLASS);
      if (traceCanvas.parentNode) traceCanvas.parentNode.removeChild(traceCanvas);
      if (traceHead.parentNode) traceHead.parentNode.removeChild(traceHead);
      if (activeController === controller) activeController = null;
      if (win.__MONDO_FROST_CURSOR__ === controller) delete win.__MONDO_FROST_CURSOR__;
    }
  };

  activeController = controller;
  win.__MONDO_FROST_CURSOR__ = controller;
  return controller;
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => initFrostCursor(), { once: true });
  } else {
    initFrostCursor();
  }
}

export default initFrostCursor;
