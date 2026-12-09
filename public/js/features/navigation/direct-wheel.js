
let isInit = false;

export function stopDirectWheel() {}

export function initDirectWheel(options = {}) {
  const win = options.window || (typeof window !== 'undefined' ? window : null);
  if (!win || isInit) return () => {};
  if (win.matchMedia && win.matchMedia('(prefers-reduced-motion: reduce)').matches) return () => {};
  if ('ontouchstart' in win || (win.navigator && win.navigator.maxTouchPoints > 0) || (win.matchMedia && win.matchMedia('(pointer: coarse)').matches)) return () => {};

  isInit = true;

  function onWheel(e) {
    if (e.ctrlKey || e.metaKey || Math.abs(e.deltaX) > 0) return;
    if (e.target && typeof e.target.closest === 'function' && e.target.closest('textarea, select, [data-native-scroll]')) return;
    if (!Number.isInteger(e.deltaY)) return; // preserve precision trackpad gestures

    const docEl = win.document?.documentElement;
    const maxScroll = Math.max(0, (docEl ? docEl.scrollHeight : 0) - win.innerHeight);
    if (maxScroll <= 0) return;

    const currentY = win.pageYOffset || (docEl ? docEl.scrollTop : 0);
    let delta = e.deltaY;
    if (e.deltaMode === 1) delta *= 33;
    else if (e.deltaMode === 2) delta *= win.innerHeight;

    if ((currentY <= 0 && delta < 0) || (currentY >= maxScroll && delta > 0)) return;

    const adjustedDelta = Math.round(delta * 0.88);
    if (adjustedDelta === 0) return;

    e.preventDefault();
    win.scrollBy({ top: adjustedDelta, left: 0, behavior: 'auto' });
  }

  win.addEventListener('wheel', onWheel, { passive: false });

  return () => {
    win.removeEventListener('wheel', onWheel);
    isInit = false;
  };
}
