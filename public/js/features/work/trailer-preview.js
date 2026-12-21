import { icons } from '../../shared/icons.js';
import { track } from '../../shared/api.js';

export const HOVER_INTENT_DELAY_MS = 200;

const TRAILER_SOUND_VOLUME = 0.88;
const GLYPH_MUTED_SVG = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="22" y1="9" x2="16" y2="15"/><line x1="16" y1="9" x2="22" y2="15"/></svg>`;
const GLYPH_ACTIVE_SVG = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>`;

let previewSessionSeq = 0;
let activePreview = null;
let pendingHover = null;
let lifecycleBound = false;

let modalState = {
  isOpen: false,
  previousFocus: null,
  modalEl: null,
  cleanupListeners: null
};

/**
 * Validates that a trailer video URL uses a safe relative asset/media path or HTTPS origin.
 * @param {string} url
 * @returns {boolean}
 */
export function isSafeTrailerVideoUrl(url) {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed || trimmed.length > 1000 || trimmed.includes('\\')) return false;
  if (trimmed.startsWith('/assets/')) {
    const rest = trimmed.slice('/assets/'.length);
    if (!rest) return false;
    return rest
      .split('/')
      .every((seg) => seg.length > 0 && seg !== '.' && seg !== '..' && /^[a-zA-Z0-9_.-]+$/.test(seg));
  }
  if (trimmed.startsWith('/media/')) {
    const rest = trimmed.slice('/media/'.length);
    return rest.length > 0 && !rest.includes('/') && rest !== '.' && rest !== '..' && /^[a-zA-Z0-9_.-]+$/.test(rest);
  }
  try {
    const parsed = new URL(trimmed);
    return Boolean(parsed.hostname && !parsed.username && !parsed.password && parsed.protocol === 'https:');
  } catch {
    return false;
  }
}

function canUseHoverPreview() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(hover: hover) and (pointer: fine)').matches;
}

function syncSoundButtonUi(btn, isMuted, contextLabel = 'trailer preview') {
  if (!btn) return;
  const muted = Boolean(isMuted);
  btn.classList?.toggle('is-sound-active', !muted);
  btn.setAttribute('aria-pressed', String(!muted));
  btn.setAttribute('data-sound-state', muted ? 'muted' : 'active');
  btn.setAttribute('data-icon-state', muted ? 'muted' : 'active');
  btn.setAttribute(
    'aria-label',
    muted ? `Sound muted — unmute ${contextLabel}` : `Sound active — mute ${contextLabel}`
  );
  btn.innerHTML = muted ? GLYPH_MUTED_SVG : GLYPH_ACTIVE_SVG;
}

function isCardEligibleForHoverPreview(card, grid) {
  if (!card || !grid) return false;
  if (!canUseHoverPreview() || modalState.isOpen) return false;
  if (typeof document !== 'undefined' && document.hidden) return false;
  if (card.isConnected === false || grid.isConnected === false) return false;
  if (typeof grid.contains === 'function' && !grid.contains(card)) return false;
  if (typeof card.getAttribute === 'function') {
    if (card.getAttribute('data-category') !== 'Trailers') return false;
    if (card.getAttribute('data-has-video') !== 'true') return false;
    if (!isSafeTrailerVideoUrl(card.getAttribute('data-video-src') || '')) return false;
  }
  return true;
}

function onVisibilityChange() {
  if (typeof document !== 'undefined' && document.hidden) {
    stopActiveTrailerPreview();
  }
}

function onPageHide() {
  stopActiveTrailerPreview();
}

function syncLifecycleListeners() {
  const needsListeners = Boolean(pendingHover || activePreview);
  if (needsListeners && !lifecycleBound) {
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('pagehide', onPageHide);
    }
    lifecycleBound = true;
  } else if (!needsListeners && lifecycleBound) {
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('pagehide', onPageHide);
    }
    lifecycleBound = false;
  }
}

function cancelPendingHover(targetCard = null) {
  if (!pendingHover) {
    syncLifecycleListeners();
    return false;
  }
  if (targetCard && pendingHover.card !== targetCard) {
    return false;
  }
  clearTimeout(pendingHover.timer);
  pendingHover = null;
  previewSessionSeq += 1;
  syncLifecycleListeners();
  return true;
}

function scheduleTrailerPreview(card, grid) {
  if (!isCardEligibleForHoverPreview(card, grid)) return;
  if (activePreview && activePreview.card === card) return;
  if (pendingHover && pendingHover.card === card && pendingHover.grid === grid) return;

  cancelPendingHover();
  if (activePreview && activePreview.card !== card) {
    stopActiveTrailerPreview(activePreview);
  }

  const sessionId = ++previewSessionSeq;
  const timer = setTimeout(() => {
    if (!pendingHover || pendingHover.sessionId !== sessionId || pendingHover.card !== card || pendingHover.grid !== grid) {
      return;
    }
    pendingHover = null;
    if (!isCardEligibleForHoverPreview(card, grid)) {
      syncLifecycleListeners();
      return;
    }
    startTrailerPreview(card);
    syncLifecycleListeners();
  }, HOVER_INTENT_DELAY_MS);

  pendingHover = { timer, card, grid, sessionId };
  syncLifecycleListeners();
}

/**
 * Stops and releases any currently playing hover preview video (and any pending
 * hover-intent activation), restoring the original non-hover thumbnail and muted state.
 * @param {object} [target=activePreview]
 */
export function stopActiveTrailerPreview(target) {
  const isImplicitTarget = arguments.length === 0 || target === undefined;
  if (isImplicitTarget) {
    cancelPendingHover();
  } else if (pendingHover && target && pendingHover.card === target.card) {
    cancelPendingHover(target.card);
  }

  const resolved = isImplicitTarget ? activePreview : target;
  if (!resolved) {
    syncLifecycleListeners();
    return;
  }
  if (resolved === activePreview) {
    activePreview = null;
  }
  previewSessionSeq += 1;

  if (resolved.cover && resolved.cover.classList) {
    resolved.cover.classList.remove('is-trailer-playing');
  }
  if (resolved.video) {
    try {
      if (typeof resolved.video.removeEventListener === 'function') {
        if (resolved.onPlaying) resolved.video.removeEventListener('playing', resolved.onPlaying);
        if (resolved.onLoadedData) resolved.video.removeEventListener('loadeddata', resolved.onLoadedData);
        if (resolved.onError) resolved.video.removeEventListener('error', resolved.onError);
      }
      resolved.video.pause();
      resolved.video.muted = true;
      resolved.video.removeAttribute('src');
      resolved.video.load();
      resolved.video.remove();
    } catch { /* ignore */ }
  }
  if (resolved.soundBtn) {
    syncSoundButtonUi(resolved.soundBtn, true, 'trailer preview');
  }
  resolved.onPlaying = null;
  resolved.onLoadedData = null;
  resolved.onError = null;
  resolved.video = null;
  resolved.card = null;
  resolved.cover = null;
  resolved.soundBtn = null;
  syncLifecycleListeners();
}

function startTrailerPreview(card) {
  if (!card || !canUseHoverPreview() || modalState.isOpen) return;

  const src = card.getAttribute('data-video-src') || '';
  if (!isSafeTrailerVideoUrl(src)) return;

  const cover = card.querySelector('.project-cover');
  if (!cover || typeof document === 'undefined') return;

  if (activePreview && activePreview.card === card) return;

  stopActiveTrailerPreview();

  const soundBtn = cover.querySelector('.trailer-sound-btn');
  syncSoundButtonUi(soundBtn, true, 'trailer preview');

  const video = document.createElement('video');
  video.className = 'trailer-preview-video';
  video.muted = true;
  video.defaultMuted = true;
  video.loop = true;
  video.playsInline = true;
  video.preload = 'metadata';
  video.setAttribute('playsinline', '');
  video.setAttribute('webkit-playsinline', '');
  video.setAttribute('aria-hidden', 'true');

  const posterImg = cover.querySelector('img');
  if (posterImg && (posterImg.currentSrc || posterImg.getAttribute('src'))) {
    video.poster = posterImg.currentSrc || posterImg.getAttribute('src');
  }

  const sessionId = ++previewSessionSeq;
  const preview = {
    card,
    cover,
    video,
    soundBtn,
    sessionId,
    onPlaying: null,
    onLoadedData: null,
    onError: null
  };
  activePreview = preview;
  syncLifecycleListeners();

  const markPlaying = () => {
    if (activePreview !== preview || preview.sessionId !== sessionId) return;
    cover.classList.add('is-trailer-playing');
  };

  const onPlaying = markPlaying;
  const onLoadedData = () => {
    if (activePreview === preview && preview.sessionId === sessionId && !video.paused) {
      markPlaying();
    }
  };
  const onError = () => {
    if (activePreview === preview) {
      stopActiveTrailerPreview(preview);
    }
  };

  preview.onPlaying = onPlaying;
  preview.onLoadedData = onLoadedData;
  preview.onError = onError;

  video.addEventListener('playing', onPlaying, { once: true });
  video.addEventListener('loadeddata', onLoadedData, { once: true });
  video.addEventListener('error', onError, { once: true });

  if (posterImg && posterImg.parentNode === cover) {
    posterImg.insertAdjacentElement('afterend', video);
  } else {
    cover.insertBefore(video, cover.firstChild);
  }

  video.src = src;
  const playAttempt = video.play();
  if (playAttempt && typeof playAttempt.catch === 'function') {
    playAttempt.catch(() => {
      if (activePreview === preview && preview.sessionId === sessionId && video.paused) {
        stopActiveTrailerPreview(preview);
      }
    });
  }
}

function togglePreviewSound(card, soundBtn) {
  if (!card || !soundBtn) return;
  cancelPendingHover(card);
  if (!activePreview || activePreview.card !== card || !activePreview.video) {
    startTrailerPreview(card);
  }
  if (!activePreview || activePreview.card !== card || !activePreview.video) return;

  const video = activePreview.video;
  const nextMuted = !video.muted;
  video.muted = nextMuted;
  if (!nextMuted) {
    video.volume = TRAILER_SOUND_VOLUME;
    if (video.paused) {
      video.play().catch(() => {});
    }
  }
  syncSoundButtonUi(soundBtn, nextMuted, 'trailer preview');
}

function ensureModalElements() {
  if (typeof document === 'undefined') return null;

  let modalEl = document.getElementById('mondo-trailer-modal');
  if (modalEl) return modalEl;

  modalEl = document.createElement('div');
  modalEl.id = 'mondo-trailer-modal';
  modalEl.className = 'mondo-trailer-modal';
  modalEl.setAttribute('role', 'dialog');
  modalEl.setAttribute('aria-modal', 'true');
  modalEl.setAttribute('aria-labelledby', 'mondo-trailer-modal-title');
  modalEl.hidden = true;
  modalEl.innerHTML = `
    <div class="mondo-trailer-modal__dialog">
      <div class="mondo-trailer-modal__bar">
        <h2 class="mondo-trailer-modal__title" id="mondo-trailer-modal-title"></h2>
        <button type="button" class="mondo-trailer-modal__close" aria-label="Close trailer video">
          ${icons.close(18)}
        </button>
      </div>
      <div class="mondo-trailer-modal__frame">
        <video class="mondo-trailer-modal__video" controls playsinline webkit-playsinline muted autoplay loop preload="metadata"></video>
        <button type="button" class="lcm-sound-btn mondo-trailer-modal__sound" aria-pressed="false" aria-label="Sound muted — unmute trailer" data-sound-state="muted" data-icon-state="muted">
          ${GLYPH_MUTED_SVG}
        </button>
      </div>
    </div>
  `;
  document.body.appendChild(modalEl);
  return modalEl;
}

/**
 * Closes the centered trailer video modal, pauses and releases video resources,
 * and returns focus to the triggering element without scrolling.
 */
export function closeTrailerModal() {
  if (!modalState.isOpen) return;
  modalState.isOpen = false;

  const modalEl = modalState.modalEl || (typeof document !== 'undefined' ? document.getElementById('mondo-trailer-modal') : null);
  if (typeof modalState.cleanupListeners === 'function') {
    modalState.cleanupListeners();
    modalState.cleanupListeners = null;
  }

  if (modalEl) {
    modalEl.classList.remove('is-open');
    modalEl.hidden = true;
    const videoEl = modalEl.querySelector('.mondo-trailer-modal__video');
    const soundBtn = modalEl.querySelector('.mondo-trailer-modal__sound');
    if (videoEl) {
      try {
        videoEl.pause();
        videoEl.muted = true;
        videoEl.removeAttribute('src');
        videoEl.removeAttribute('poster');
        videoEl.load();
      } catch { /* ignore */ }
    }
    if (soundBtn) {
      syncSoundButtonUi(soundBtn, true, 'trailer');
    }
  }

  if (typeof window !== 'undefined' && window.__MONDO_LENIS__ && typeof window.__MONDO_LENIS__.start === 'function') {
    try { window.__MONDO_LENIS__.start(); } catch { /* ignore */ }
  }

  const returnTarget = modalState.previousFocus;
  modalState.previousFocus = null;
  if (returnTarget && typeof returnTarget.focus === 'function' && returnTarget.isConnected !== false) {
    try {
      returnTarget.focus({ preventScroll: true });
    } catch {
      try { returnTarget.focus(); } catch { /* ignore */ }
    }
  }
}

/**
 * Opens the centered trailer video modal preserving the video's natural aspect ratio.
 * Stops any background trailer hover playback and starts muted.
 * @param {object} options
 * @param {string} options.src
 * @param {string} [options.poster='']
 * @param {string} [options.title='']
 * @param {string} [options.slug='']
 * @param {HTMLElement|null} [options.triggerEl=null]
 */
export function openTrailerModal({ src, poster = '', title = '', slug = '', triggerEl = null } = {}) {
  if (!isSafeTrailerVideoUrl(src) || typeof document === 'undefined') return false;

  stopActiveTrailerPreview();

  const modalEl = ensureModalElements();
  if (!modalEl) return false;

  if (modalState.isOpen) {
    closeTrailerModal();
  }

  const titleEl = modalEl.querySelector('#mondo-trailer-modal-title');
  const closeBtn = modalEl.querySelector('.mondo-trailer-modal__close');
  const videoEl = modalEl.querySelector('.mondo-trailer-modal__video');
  const soundBtn = modalEl.querySelector('.mondo-trailer-modal__sound');
  if (!videoEl || !closeBtn) return false;

  modalState.isOpen = true;
  modalState.modalEl = modalEl;
  modalState.previousFocus = triggerEl || document.activeElement || null;

  if (titleEl) {
    titleEl.textContent = title || 'Game Trailer';
  }

  if (poster) {
    videoEl.poster = poster;
  } else {
    videoEl.removeAttribute('poster');
  }

  videoEl.muted = true;
  videoEl.defaultMuted = true;
  videoEl.src = src;
  syncSoundButtonUi(soundBtn, true, 'trailer');

  let trackedPlay = false;

  const onBackdropClick = (e) => {
    if (e.target === modalEl) {
      closeTrailerModal();
    }
  };

  const onCloseClick = (e) => {
    e.preventDefault();
    closeTrailerModal();
  };

  const onModalSoundClick = (e) => {
    e.preventDefault();
    e.stopPropagation();
    const nextMuted = !videoEl.muted;
    videoEl.muted = nextMuted;
    if (!nextMuted) {
      videoEl.volume = TRAILER_SOUND_VOLUME;
      if (videoEl.paused) {
        videoEl.play().catch(() => {});
      }
    }
    syncSoundButtonUi(soundBtn, nextMuted, 'trailer');
  };

  const onVolumeChange = () => {
    syncSoundButtonUi(soundBtn, videoEl.muted || videoEl.volume === 0, 'trailer');
  };

  const onPlay = () => {
    if (!trackedPlay && slug) {
      trackedPlay = true;
      track('trailer_play', slug);
    }
  };

  const onWheelBlock = (e) => {
    e.preventDefault();
  };

  const onKeyDown = (e) => {
    if (!modalState.isOpen) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeTrailerModal();
      return;
    }
    if (e.key === 'Tab') {
      const focusables = [closeBtn, videoEl, soundBtn].filter((el) => el && !el.disabled);
      if (!focusables.length) return;
      const idx = focusables.indexOf(document.activeElement);
      if (e.shiftKey) {
        if (idx <= 0) {
          e.preventDefault();
          focusables[focusables.length - 1].focus();
        }
      } else if (idx === focusables.length - 1 || idx === -1) {
        e.preventDefault();
        focusables[0].focus();
      }
      return;
    }
    if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'].includes(e.key) && document.activeElement !== videoEl) {
      e.preventDefault();
    }
  };

  modalEl.addEventListener('click', onBackdropClick);
  modalEl.addEventListener('wheel', onWheelBlock, { passive: false });
  modalEl.addEventListener('touchmove', onWheelBlock, { passive: false });
  closeBtn.addEventListener('click', onCloseClick);
  soundBtn?.addEventListener('click', onModalSoundClick);
  videoEl.addEventListener('volumechange', onVolumeChange);
  videoEl.addEventListener('play', onPlay);
  document.addEventListener('keydown', onKeyDown, true);

  modalState.cleanupListeners = () => {
    modalEl.removeEventListener('click', onBackdropClick);
    modalEl.removeEventListener('wheel', onWheelBlock);
    modalEl.removeEventListener('touchmove', onWheelBlock);
    closeBtn.removeEventListener('click', onCloseClick);
    soundBtn?.removeEventListener('click', onModalSoundClick);
    videoEl.removeEventListener('volumechange', onVolumeChange);
    videoEl.removeEventListener('play', onPlay);
    document.removeEventListener('keydown', onKeyDown, true);
  };

  if (typeof window !== 'undefined' && window.__MONDO_LENIS__ && typeof window.__MONDO_LENIS__.stop === 'function') {
    try { window.__MONDO_LENIS__.stop(); } catch { /* ignore */ }
  }

  modalEl.hidden = false;
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      if (modalState.isOpen) {
        modalEl.classList.add('is-open');
      }
    });
  } else {
    modalEl.classList.add('is-open');
  }

  videoEl.play().catch(() => {});

  try {
    closeBtn.focus({ preventScroll: true });
  } catch {
    closeBtn.focus();
  }

  return true;
}

function enhanceTrailerCards(grid) {
  if (!grid || typeof grid.querySelectorAll !== 'function' || typeof document === 'undefined') return;
  const cards = Array.from(grid.querySelectorAll('.project-card[data-category="Trailers"][data-video], .project-card[data-category="Trailers"][data-video-src]'));
  for (const card of cards) {
    if (card.getAttribute('data-has-video') === 'true') continue;
    const src = (card.getAttribute('data-video-src') || card.getAttribute('data-video') || '').trim();
    if (!isSafeTrailerVideoUrl(src)) continue;

    const href = card.getAttribute('href') || card.getAttribute('data-href') || '';
    const title = card.querySelector('h3')?.textContent?.trim() || '';
    const slugMatch = href.match(/^\/work\/([^/?#]+)$/);
    const slug = slugMatch ? slugMatch[1] : '';
    const cover = card.querySelector('.project-cover');
    const meta = card.querySelector('.project-meta');
    if (!cover || !meta) continue;

    const article = document.createElement('article');
    article.className = card.className;
    article.setAttribute('data-category', 'Trailers');
    article.setAttribute('data-video-src', src);
    article.setAttribute('data-has-video', 'true');
    if (href) article.setAttribute('data-href', href);
    if (slug) article.setAttribute('data-slug', slug);
    if (title) article.setAttribute('data-title', title);

    if (!cover.querySelector('.trailer-cover-trigger')) {
      const trigger = document.createElement('button');
      trigger.type = 'button';
      trigger.className = 'trailer-cover-trigger';
      trigger.setAttribute('aria-label', title ? `Play trailer: ${title}` : 'Play trailer');
      cover.appendChild(trigger);
    }

    if (!cover.querySelector('.trailer-sound-btn')) {
      const soundBtn = document.createElement('button');
      soundBtn.type = 'button';
      soundBtn.className = 'lcm-sound-btn trailer-sound-btn';
      syncSoundButtonUi(soundBtn, true, 'trailer preview');
      cover.appendChild(soundBtn);
    }

    const viewBadge = cover.querySelector('.project-view');
    if (viewBadge) {
      viewBadge.setAttribute('aria-hidden', 'true');
    }

    if (href && !meta.querySelector('.project-meta-link')) {
      const link = document.createElement('a');
      link.className = 'project-meta-link';
      link.href = href;
      while (meta.firstChild) {
        link.appendChild(meta.firstChild);
      }
      meta.appendChild(link);
    }

    article.appendChild(cover);
    article.appendChild(meta);
    if (typeof card.replaceWith === 'function') {
      card.replaceWith(article);
    }
  }
}

/**
 * Enhances playable trailer cards and attaches idempotent delegated
 * hover-playback, mute toggle, and modal click handlers to a Work/Portfolio grid element.
 * @param {HTMLElement|null} grid
 */
export function setupTrailerPreviews(grid) {
  if (!grid || typeof grid.addEventListener !== 'function') return;
  enhanceTrailerCards(grid);
  if (pendingHover && !isCardEligibleForHoverPreview(pendingHover.card, pendingHover.grid)) {
    cancelPendingHover();
  }
  if (activePreview && activePreview.card && activePreview.card.isConnected === false) {
    stopActiveTrailerPreview(activePreview);
  }
  if (grid.dataset && grid.dataset.trailerBound === 'true') return;
  if (grid.dataset) {
    grid.dataset.trailerBound = 'true';
  }

  grid.addEventListener('pointerover', (e) => {
    if (e.pointerType === 'touch') return;
    const card = e.target && typeof e.target.closest === 'function'
      ? e.target.closest('.project-card[data-category="Trailers"][data-has-video="true"]')
      : null;
    if (!card || !grid.contains(card)) return;
    scheduleTrailerPreview(card, grid);
  });

  grid.addEventListener('pointerout', (e) => {
    if (!pendingHover && !activePreview) return;
    const card = e.target && typeof e.target.closest === 'function'
      ? e.target.closest('.project-card[data-category="Trailers"][data-has-video="true"]')
      : null;
    if (!card) return;
    const matchesPending = Boolean(pendingHover && pendingHover.card === card);
    const matchesActive = Boolean(activePreview && activePreview.card === card);
    if (!matchesPending && !matchesActive) return;
    const related = e.relatedTarget;
    if (related && typeof card.contains === 'function' && card.contains(related)) return;
    if (matchesPending) {
      cancelPendingHover(card);
    }
    if (matchesActive) {
      stopActiveTrailerPreview(activePreview);
    }
  });

  grid.addEventListener('click', (e) => {
    const soundBtn = e.target && typeof e.target.closest === 'function'
      ? e.target.closest('.trailer-sound-btn')
      : null;
    if (soundBtn && grid.contains(soundBtn)) {
      e.preventDefault();
      e.stopPropagation();
      const card = soundBtn.closest('.project-card[data-category="Trailers"][data-has-video="true"]');
      togglePreviewSound(card, soundBtn);
      return;
    }

    const trigger = e.target && typeof e.target.closest === 'function'
      ? e.target.closest('.trailer-cover-trigger')
      : null;
    if (!trigger || !grid.contains(trigger)) return;

    const card = trigger.closest('.project-card[data-category="Trailers"][data-has-video="true"]');
    if (!card) return;

    const src = card.getAttribute('data-video-src') || '';
    if (!isSafeTrailerVideoUrl(src)) return;

    e.preventDefault();
    e.stopPropagation();

    const posterImg = card.querySelector('.project-cover > img');
    const poster = posterImg ? (posterImg.currentSrc || posterImg.getAttribute('src') || '') : '';
    const title = card.getAttribute('data-title') || card.querySelector('h3')?.textContent?.trim() || '';
    const slug = card.getAttribute('data-slug') || '';

    openTrailerModal({
      src,
      poster,
      title,
      slug,
      triggerEl: trigger
    });
  });
}

/**
 * Releases any active preview video and closes the modal (used on filter switch or route unmount).
 */
export function cleanupTrailerPreviews() {
  stopActiveTrailerPreview();
  closeTrailerModal();
}
