import { icons } from '../../shared/icons.js';
import { escapeHtml } from '../../shared/dom.js';
import { track, loadPublicContent } from '../../shared/api.js';
import { updateFooterSocials } from '../../shared/footer-socials.js';
import { renderProjectCard, buildProjectImageAttrs } from '../work/card.js';
import { setupTrailerPreviews, stopActiveTrailerPreview, cleanupTrailerPreviews, isSafeTrailerVideoUrl } from '../work/trailer-preview.js';
import {
  createReadinessCoordinator,
  waitForImageDecode,
  waitForVideoReady
} from '../../shared/readiness.js';

/**
 * Pure helper parsing the project slug from URL pathname or search parameters.
 * Supports /work/:slug as well as ?slug=:slug.
 * @param {string} [pathname]
 * @param {string} [search]
 * @returns {string} Project slug
 */
export function getSlugFromPath(
  pathname = (typeof window !== 'undefined' ? window.location.pathname : ''),
  search = (typeof window !== 'undefined' ? window.location.search : '')
) {
  const path = (pathname || '').replace(/\/$/, '');
  const parts = path.split('/');
  if (parts.length >= 3 && parts[1] === 'work' && parts[2] !== 'project.html' && parts[2] !== 'index.html') {
    return parts[2];
  }
  const params = new URLSearchParams(search || '');
  return params.get('slug') || '';
}

let activeProjectOperationId = 0;
let activeProjectAbortController = null;
let activeTrackedSlug = null;
let activeTrackedOpId = null;

/**
 * Compares two project records for visual rendering equivalence.
 * Returns true if all rendered fields (title, category, image, video,
 * description) are identical.
 * @param {object|null} a
 * @param {object|null} b
 * @returns {boolean}
 */
export function areProjectsEquivalent(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;

  return (
    a.id === b.id &&
    a.slug === b.slug &&
    a.title === b.title &&
    a.category === b.category &&
    a.image === b.image &&
    (a.imageSmall || '') === (b.imageSmall || '') &&
    (a.imageWidth ?? null) === (b.imageWidth ?? null) &&
    (a.imageHeight ?? null) === (b.imageHeight ?? null) &&
    (a.imageSmallWidth ?? null) === (b.imageSmallWidth ?? null) &&
    (a.video || '') === (b.video || '') &&
    a.description === b.description
  );
}

/**
 * Compares the related projects slice (up to 3 other projects) for rendering equivalence.
 * @param {Array<object>} listA
 * @param {Array<object>} listB
 * @param {string} currentId
 * @returns {boolean}
 */
export function areRelatedProjectsEquivalent(listA, listB, currentId) {
  if (listA === listB) return true;
  if (!Array.isArray(listA) || !Array.isArray(listB)) return false;

  const othersA = listA.filter((x) => x && x.id !== currentId).slice(0, 3);
  const othersB = listB.filter((x) => x && x.id !== currentId).slice(0, 3);

  if (othersA.length !== othersB.length) return false;
  for (let i = 0; i < othersA.length; i++) {
    const a = othersA[i];
    const b = othersB[i];
    if (
      a.id !== b.id ||
      a.slug !== b.slug ||
      a.title !== b.title ||
      a.category !== b.category ||
      a.image !== b.image ||
      (a.imageSmall || '') !== (b.imageSmall || '') ||
      (a.imageWidth ?? null) !== (b.imageWidth ?? null) ||
      (a.imageHeight ?? null) !== (b.imageHeight ?? null) ||
      (a.imageSmallWidth ?? null) !== (b.imageSmallWidth ?? null) ||
      (a.video || '') !== (b.video || '')
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Dispatches the project_open view tracking event exactly once per project visit/mount.
 * Safe against concurrent calls, multiple render passes, and API data reconciliation.
 * @param {string} slug
 * @param {object} [options]
 * @param {Function} [options.trackEvent=track]
 * @param {boolean} [options.force=false]
 * @returns {boolean} Whether the event was dispatched
 */
export function trackProjectView(slug, { trackEvent = track, force = false } = {}) {
  if (!slug) return false;
  if (!force && activeTrackedSlug === slug && activeTrackedOpId === activeProjectOperationId) {
    return false;
  }
  activeTrackedSlug = slug;
  activeTrackedOpId = activeProjectOperationId;
  try {
    trackEvent('project_open', slug);
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * Resets the project view tracking state (primarily for unmount and test harnesses).
 */
export function resetProjectTrackingState() {
  activeTrackedSlug = null;
  activeTrackedOpId = null;
}

/**
 * Resolves or creates the non-destructive #project-error-host container inside #project-main
 * so watchdog or transient network errors never destroy #project-intro-wrap, #project-media,
 * #project-story, or #explore-grid.
 * @param {Document|HTMLElement} root
 * @param {HTMLElement|null} main
 * @returns {HTMLElement|null}
 */
function resolveErrorHost(root, main) {
  if (!main) return null;
  let host = (root && root.getElementById)
    ? root.getElementById('project-error-host')
    : (main.querySelector ? main.querySelector('#project-error-host') : null);
  if (host) return host;

  const hasSubContainers = Boolean(
    (root && root.getElementById && root.getElementById('project-intro-wrap')) ||
    (main.querySelector && main.querySelector('#project-intro-wrap'))
  );
  if (hasSubContainers && typeof document !== 'undefined' && typeof document.createElement === 'function' && typeof main.insertBefore === 'function') {
    host = document.createElement('div');
    host.id = 'project-error-host';
    host.className = 'project-error-host';
    main.insertBefore(host, main.firstChild || null);
    return host;
  }
  return main;
}

/**
 * Clears any temporary non-destructive error or not-found state without stealing focus.
 * @param {Document|HTMLElement} [root=document]
 */
export function clearProjectErrorState(root = document) {
  if (!root) return;
  const main = root.getElementById
    ? root.getElementById('project-main')
    : (typeof root.querySelector === 'function' ? root.querySelector('#project-main') : null);
  if (main && main.classList) {
    main.classList.remove('has-project-error', 'has-project-not-found');
  }
  const docEl = (root && root.documentElement) || (typeof document !== 'undefined' ? document.documentElement : null);
  if (docEl && docEl.classList) {
    docEl.classList.remove('is-project-pilot-error');
  }
  const host = root.getElementById
    ? root.getElementById('project-error-host')
    : (main && typeof main.querySelector === 'function' ? main.querySelector('#project-error-host') : null);
  if (host && host !== main) {
    host.hidden = true;
    host.innerHTML = '';
  }
  if (typeof window !== 'undefined' && window.__MONDO_WATCHDOG_FIRED__) {
    window.__MONDO_WATCHDOG_FIRED__ = false;
    window.__MONDO_LATE_RECOVERED__ = true;
  }
}

/**
 * Awaits the pilot stylesheet readiness (if #mondo-main-stylesheet is present in the document)
 * with a bounded timeout so unstyled project content is never revealed while CSS is pending.
 * @param {Document|HTMLElement} root
 * @param {number} [timeoutMs=3500]
 * @returns {Promise<{ status: string }>}
 */
export function waitForStylesheetReady(root = document, timeoutMs = 3500) {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return Promise.resolve({ status: 'no_document' });
  }
  const linkEl = root && root.getElementById ? root.getElementById('mondo-main-stylesheet') : document.getElementById('mondo-main-stylesheet');
  if (!linkEl) {
    return Promise.resolve({ status: 'no_stylesheet_guard' });
  }
  if (
    window.__MONDO_CSS_READY__ ||
    (linkEl.media !== 'print' && linkEl.sheet) ||
    (document.documentElement && document.documentElement.classList && document.documentElement.classList.contains('is-project-css-ready'))
  ) {
    if (linkEl.media !== 'all') linkEl.media = 'all';
    window.__MONDO_CSS_READY__ = true;
    return Promise.resolve({ status: 'ready' });
  }

  return new Promise((resolve) => {
    let settled = false;
    let timerId = null;
    const finish = (status) => {
      if (settled) return;
      settled = true;
      if (timerId) clearTimeout(timerId);
      window.removeEventListener('mondo:css-ready', onCssReady);
      if (linkEl.media !== 'all') linkEl.media = 'all';
      if (document.documentElement && document.documentElement.classList) {
        document.documentElement.classList.add('is-project-css-ready');
      }
      resolve({ status });
    };
    const onCssReady = () => finish('ready');
    window.addEventListener('mondo:css-ready', onCssReady, { once: true });
    if (typeof linkEl.addEventListener === 'function') {
      linkEl.addEventListener('load', () => finish('loaded'), { once: true });
      linkEl.addEventListener('error', () => finish('error'), { once: true });
    }
    timerId = setTimeout(() => finish('timeout'), timeoutMs);
  });
}

/**
 * Renders the 404 Project Not Found state non-destructively.
 * @param {Document|HTMLElement} [root=document]
 */
export function renderNotFound(root = document) {
  if (typeof document !== 'undefined') {
    document.title = 'Project not found — MONDO';
  }
  const main = root.getElementById ? root.getElementById('project-main') : root.querySelector('#project-main');
  if (main) {
    const target = resolveErrorHost(root, main);
    if (main.classList) {
      main.classList.remove('has-project-error');
      main.classList.add('has-project-not-found');
    }
    const docEl = (root && root.documentElement) || (typeof document !== 'undefined' ? document.documentElement : null);
    if (docEl && docEl.classList) {
      docEl.classList.add('is-project-pilot-error');
    }
    if (target !== main) {
      target.hidden = false;
    }
    target.innerHTML = `
      <div class="not-found" style="text-align: center; padding: 100px 0;">
        <p class="eyebrow"><span class="lime-dot"></span> 404</p>
        <h1>Project not found.</h1>
        <p class="muted">The project you are looking for does not exist or has been moved.</p>
        <a class="button" href="/#work">Back to our work ${icons.arrowUpRight(18)}</a>
      </div>
    `;
  }
}

/**
 * Renders the recoverable connection error state for custom project lookups non-destructively.
 * Prevents treating transient network or API failures as confirmed 404s and preserves
 * #project-intro-wrap, #project-media, #project-story, and #explore-grid for late recovery or retry.
 * @param {Document|HTMLElement} [root=document]
 * @param {object} [options]
 * @param {Function} [options.onRetry]
 * @param {string} [options.message]
 */
export function renderErrorState(root = document, { onRetry = null, message = '' } = {}) {
  if (typeof document !== 'undefined') {
    document.title = 'Unable to load project — MONDO';
  }
  const main = root.getElementById ? root.getElementById('project-main') : root.querySelector('#project-main');
  if (main) {
    const target = resolveErrorHost(root, main);
    if (main.classList) {
      main.classList.remove('has-project-not-found');
      main.classList.add('has-project-error');
    }
    const docEl = (root && root.documentElement) || (typeof document !== 'undefined' ? document.documentElement : null);
    if (docEl && docEl.classList) {
      docEl.classList.add('is-project-pilot-error');
    }
    if (target !== main) {
      target.hidden = false;
    }

    const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
    const isUserInteractingInsideError = Boolean(
      activeEl &&
      target &&
      typeof target.contains === 'function' &&
      target.contains(activeEl) &&
      activeEl !== target
    );

    target.innerHTML = `
      <div class="project-error-state" role="alert" tabindex="-1" style="text-align: center; padding: 100px 20px;">
        <p class="eyebrow"><span class="lime-dot"></span> CONNECTION ISSUE</p>
        <h1>Unable to load project.</h1>
        <p class="muted" style="max-width: 480px; margin: 16px auto 32px;">${escapeHtml(message || 'We encountered a problem loading this project brief. Your connection may be offline or interrupted.')}</p>
        <div style="display: flex; gap: 16px; justify-content: center; flex-wrap: wrap;">
          <button class="button" id="project-retry-btn" type="button">Try again</button>
          <a class="button button-outline" href="/#work">Back to our work</a>
        </div>
      </div>
    `;
    const errContainer = target.querySelector ? target.querySelector('.project-error-state') : main.querySelector('.project-error-state');
    if (errContainer && typeof errContainer.focus === 'function' && !isUserInteractingInsideError) {
      if (typeof errContainer.setAttribute === 'function') {
        errContainer.setAttribute('data-focus-managed', 'true');
      }
      try {
        errContainer.focus();
      } catch (_) { }
      if (typeof requestAnimationFrame !== 'undefined') {
        requestAnimationFrame(() => {
          const currentActive = typeof document !== 'undefined' ? document.activeElement : null;
          if (!currentActive || currentActive === document.body || currentActive === errContainer) {
            try { errContainer.focus(); } catch (_) { }
          }
        });
      }
    }
    const retryBtn = target.querySelector ? target.querySelector('#project-retry-btn') : main.querySelector('#project-retry-btn');
    if (retryBtn && typeof onRetry === 'function') {
      retryBtn.addEventListener('click', onRetry);
    }
  }
}

function clearRelatedProjects(root = document) {
  const exploreGrid = root && root.getElementById
    ? root.getElementById('explore-grid')
    : (root && typeof root.querySelector === 'function' ? root.querySelector('#explore-grid') : null);
  if (exploreGrid) {
    stopActiveTrailerPreview();
    exploreGrid.innerHTML = '';
    if (exploreGrid.dataset) {
      delete exploreGrid.dataset.relatedState;
    }
  }
}

function clearProjectContent(root = document) {
  if (!root) return;
  cleanupTrailerPreviews();
  const introEl = root.getElementById
    ? root.getElementById('project-intro-wrap')
    : (typeof root.querySelector === 'function' ? root.querySelector('#project-intro-wrap') : null);
  if (introEl) introEl.innerHTML = '';

  const mediaEl = root.getElementById
    ? root.getElementById('project-media')
    : (typeof root.querySelector === 'function' ? root.querySelector('#project-media') : null);
  if (mediaEl) {
    const mediaVideo = typeof mediaEl.querySelector === 'function' ? mediaEl.querySelector('video') : null;
    if (mediaVideo) {
      try {
        if (typeof mediaVideo.pause === 'function') mediaVideo.pause();
        if (typeof mediaVideo.removeAttribute === 'function') mediaVideo.removeAttribute('src');
        if (typeof mediaVideo.querySelectorAll === 'function') {
          for (const source of Array.from(mediaVideo.querySelectorAll('source'))) {
            if (typeof source.removeAttribute === 'function') source.removeAttribute('src');
          }
        }
        if (typeof mediaVideo.load === 'function') mediaVideo.load();
      } catch (_) { }
    }
    mediaEl.innerHTML = '';
    if (mediaEl.dataset) delete mediaEl.dataset.hasRatio;
    if (mediaEl.style && typeof mediaEl.style.removeProperty === 'function') {
      mediaEl.style.removeProperty('--project-media-ar');
      mediaEl.style.removeProperty('--project-media-ratio');
    }
  }

  const storyEl = root.getElementById
    ? root.getElementById('project-story')
    : (typeof root.querySelector === 'function' ? root.querySelector('#project-story') : null);
  if (storyEl) storyEl.innerHTML = '';

  const mainEl = root.getElementById
    ? root.getElementById('project-main')
    : (typeof root.querySelector === 'function' ? root.querySelector('#project-main') : null);
  if (mainEl && mainEl.classList) {
    mainEl.classList.remove('project-main--thumbnail');
  }
  const showcaseEl = root.getElementById
    ? root.getElementById('project-showcase')
    : (typeof root.querySelector === 'function' ? root.querySelector('#project-showcase') : null);
  if (showcaseEl && showcaseEl.classList) {
    showcaseEl.classList.remove('project-showcase--thumbnail');
  }

  clearRelatedProjects(root);
}

function attachHeroMediaReadiness(root, coordinator, opId, opSignal, retryAction) {
  const heroImg = root.querySelector ? root.querySelector('#project-media img') : null;
  const heroVideo = root.querySelector ? root.querySelector('#project-media video') : null;
  if (heroImg) {
    if (coordinator && typeof coordinator.register === 'function') {
      coordinator.register('hero_media', null, { critical: true, visual: true, allowFallback: false, timeoutMs: 2500 });
    }
    waitForImageDecode(heroImg, 2500, { keepListening: true, signal: opSignal })
      .then((result) => {
        if (opId !== activeProjectOperationId || (opSignal && opSignal.aborted) || result.status === 'aborted') return;
        if (result.status === 'decoded' || result.status === 'complete' || result.status === 'loaded' || (heroImg.naturalWidth > 0)) {
          heroImg.classList.add('is-decoded');
          if (heroImg.style) {
            heroImg.style.visibility = '';
            heroImg.style.opacity = '1';
          }
          if (coordinator && typeof coordinator.markReady === 'function') {
            coordinator.markReady('hero_media', result);
          }
        } else if (result.status === 'error' || result.status === 'decode_fallback') {
          if (coordinator && typeof coordinator.markFailed === 'function') {
            coordinator.markFailed('hero_media', result.error);
          }
          clearProjectContent(root);
          renderErrorState(root, {
            onRetry: retryAction,
            message: 'Unable to load project media. Please try again.'
          });
        }
      })
      .catch((err) => {
        if (opId !== activeProjectOperationId || (opSignal && opSignal.aborted)) return;
        if (coordinator && typeof coordinator.markFailed === 'function') {
          coordinator.markFailed('hero_media', err);
        }
        clearProjectContent(root);
        renderErrorState(root, {
          onRetry: retryAction,
          message: 'Unable to load project media. Please try again.'
        });
      });
  } else if (heroVideo) {
    if (coordinator && typeof coordinator.register === 'function') {
      coordinator.register('hero_media', null, { critical: true, visual: true, allowFallback: false, timeoutMs: 2500 });
    }
    waitForVideoReady(heroVideo, 2500, { requireFirstFrame: true, signal: opSignal })
      .then((result) => {
        if (opId !== activeProjectOperationId || (opSignal && opSignal.aborted) || result.status === 'aborted') return;
        if (result.status === 'poster_ready' || result.status === 'frame_ready' || result.status === 'frame_loaded' || result.status === 'metadata_ready') {
          if (coordinator && typeof coordinator.markReady === 'function') {
            coordinator.markReady('hero_media', result);
          }
        } else {
          if (coordinator && typeof coordinator.markFailed === 'function') {
            coordinator.markFailed('hero_media', result.error);
          }
          clearProjectContent(root);
          renderErrorState(root, {
            onRetry: retryAction,
            message: 'Unable to load project video. Please try again.'
          });
        }
      })
      .catch((err) => {
        if (opId !== activeProjectOperationId || (opSignal && opSignal.aborted)) return;
        if (coordinator && typeof coordinator.markFailed === 'function') {
          coordinator.markFailed('hero_media', err);
        }
        clearProjectContent(root);
        renderErrorState(root, {
          onRetry: retryAction,
          message: 'Unable to load project video. Please try again.'
        });
      });
  }
}

/**
 * Renders the complete project detail page layout across 4 sections:
 * 1. Intro header row with category label and title
 * 2. Large media element (video trailer with play event tracking, or high-priority image)
 * 3. Story, description, concept note, and facts grid
 * 4. Keep Exploring related project cards
 *
 * @param {object|null} p - Project record or null if not found
 * @param {Array<object>} allProjects - All available projects for related cards
 * @param {object} [options]
 * @param {Document|HTMLElement} [options.root=document]
 * @param {Function} [options.trackEvent=track]
 * @param {boolean} [options.trackView=true]
 * @param {object|null} [options.previousProject=null]
 */
export function renderProject(
  p,
  allProjects,
  {
    root = document,
    trackEvent = track,
    trackView = true,
    previousProject = null
  } = {}
) {
  if (!p) {
    renderNotFound(root);
    return;
  }

  // Reconcile and remove any temporary watchdog or transient error state once valid project renders
  clearProjectErrorState(root);

  // Set page title
  if (typeof document !== 'undefined') {
    document.title = `${p.title} — MONDO`;
  }

  // Track project open event (idempotent: exactly once per project visit operation)
  if (trackView) {
    trackProjectView(p.slug, { trackEvent });
  }

  const mainEl = root.getElementById ? root.getElementById('project-main') : root.querySelector('#project-main');
  if (mainEl && mainEl.classList) {
    mainEl.classList.toggle('project-main--thumbnail', p.category === 'Thumbnails');
  }
  const showcaseEl = root.getElementById ? root.getElementById('project-showcase') : root.querySelector('#project-showcase');
  if (showcaseEl && showcaseEl.classList) {
    showcaseEl.classList.toggle('project-showcase--thumbnail', p.category === 'Thumbnails');
  }

  // 1. Project Title Row
  const introEl = root.getElementById ? root.getElementById('project-intro-wrap') : root.querySelector('#project-intro-wrap');
  if (introEl) {
    introEl.innerHTML = `
      <a href="/#work" class="back-link">${icons.arrowLeft(16)} All work</a>
      <div class="project-title-row">
        <div>
          <p class="eyebrow">
            <span class="lime-dot"></span>
            ${escapeHtml((p.category || '').toUpperCase())}
          </p>
          <h1>${escapeHtml(p.title)}</h1>
        </div>
      </div>
    `;
  }

  // 2. Large Media Section
  const mediaEl = root.getElementById ? root.getElementById('project-media') : root.querySelector('#project-media');
  if (mediaEl) {
    const existingMedia = mediaEl.firstElementChild;
    const sameMedia = Boolean(
      existingMedia &&
      previousProject &&
      previousProject.image === p.image &&
      (previousProject.imageSmall || '') === (p.imageSmall || '') &&
      (previousProject.imageWidth ?? null) === (p.imageWidth ?? null) &&
      (previousProject.imageHeight ?? null) === (p.imageHeight ?? null) &&
      (previousProject.imageSmallWidth ?? null) === (p.imageSmallWidth ?? null) &&
      (previousProject.video || '') === (p.video || '')
    );

    if (sameMedia) {
      // Preserve already-decoded media element; only update accessible alt text if title changed
      const existingImg = mediaEl.querySelector('img');
      if (existingImg) {
        const expectedAlt = `${p.title} creative, shown in full`;
        if (existingImg.getAttribute('alt') !== expectedAlt) {
          existingImg.setAttribute('alt', expectedAlt);
        }
      }
    } else {
      if (p.video) {
        const safeVideoUrl = isSafeTrailerVideoUrl(p.video) ? String(p.video).trim() : '';
        const safePosterUrl = p.image && isSafeTrailerVideoUrl(p.image) ? String(p.image).trim() : '';
        if (mediaEl.dataset) delete mediaEl.dataset.hasRatio;
        if (mediaEl.style && typeof mediaEl.style.removeProperty === 'function') {
          mediaEl.style.removeProperty('--project-media-ar');
          mediaEl.style.removeProperty('--project-media-ratio');
        }
        if (safeVideoUrl) {
          const posterAttr = safePosterUrl ? ` poster="${escapeHtml(safePosterUrl)}"` : '';
          mediaEl.innerHTML = `
          <video class="project-video" controls playsinline preload="none"${posterAttr}>
            <source src="${escapeHtml(safeVideoUrl)}" />
            Your browser does not support video. <a href="${escapeHtml(safeVideoUrl)}">Open the trailer</a>.
          </video>
        `;
          const video = mediaEl.querySelector('video');
          if (video) {
            let trackedPlay = false;
            video.addEventListener('play', () => {
              if (!trackedPlay) {
                trackedPlay = true;
                trackEvent('trailer_play', p.slug);
              }
            });
          }
        } else if (safePosterUrl) {
          mediaEl.innerHTML = `
          <img src="${escapeHtml(safePosterUrl)}" alt="${escapeHtml(p.title)} creative, shown in full" fetchpriority="high" decoding="sync" />
        `;
        } else {
          mediaEl.innerHTML = `
          <div class="empty-state" role="status"><p>Trailer preview is unavailable.</p></div>
        `;
        }
      } else {
        const imgAttrs = buildProjectImageAttrs(p, { context: 'detail' });
        const safeImgSrc = isSafeTrailerVideoUrl(imgAttrs.src) ? imgAttrs.src : '';
        if (!safeImgSrc) {
          if (mediaEl.dataset) delete mediaEl.dataset.hasRatio;
          mediaEl.innerHTML = `
          <div class="empty-state" role="status"><p>Project media is unavailable.</p></div>
        `;
        } else {
        const srcSetAttr = imgAttrs.srcset ? `srcset="${escapeHtml(imgAttrs.srcset)}"` : '';
        const sizesAttr = imgAttrs.sizes ? `sizes="${escapeHtml(imgAttrs.sizes)}"` : '';
        const hasKnownRatio =
          imgAttrs.isDynamicResponsive ||
          (Number.isInteger(p.imageWidth) && p.imageWidth > 0 && Number.isInteger(p.imageHeight) && p.imageHeight > 0);
        if (hasKnownRatio && imgAttrs.width > 0 && imgAttrs.height > 0) {
          if (mediaEl.dataset) mediaEl.dataset.hasRatio = 'true';
          if (mediaEl.style && typeof mediaEl.style.setProperty === 'function') {
            mediaEl.style.setProperty('--project-media-ar', `${imgAttrs.width} / ${imgAttrs.height}`);
            mediaEl.style.setProperty('--project-media-ratio', String(imgAttrs.width / imgAttrs.height));
          }
        } else {
          if (mediaEl.dataset) delete mediaEl.dataset.hasRatio;
          if (mediaEl.style && typeof mediaEl.style.removeProperty === 'function') {
            mediaEl.style.removeProperty('--project-media-ar');
            mediaEl.style.removeProperty('--project-media-ratio');
          }
        }
        const ratioStyleAttr = hasKnownRatio ? `style="aspect-ratio: ${imgAttrs.width} / ${imgAttrs.height};"` : '';
        mediaEl.innerHTML = `
          <img ${srcSetAttr} ${sizesAttr} ${ratioStyleAttr} src="${escapeHtml(safeImgSrc)}" alt="${escapeHtml(p.title)} creative, shown in full" width="${imgAttrs.width}" height="${imgAttrs.height}" fetchpriority="high" decoding="sync" />
        `;
        }
      }
    }
  }

  // 3. Project Story & Facts
  const storyEl = root.getElementById ? root.getElementById('project-story') : root.querySelector('#project-story');
  if (storyEl) {
    storyEl.innerHTML = `
      <div>
        <p class="eyebrow">THE IDEA</p>
        <h2>${escapeHtml(p.description)}</h2>
      </div>
    `;
  }

  // 4. Keep Exploring Section (genuinely below the fold; render with loading="lazy")
  const exploreGrid = root.getElementById ? root.getElementById('explore-grid') : root.querySelector('#explore-grid');
  if (exploreGrid) {
    const others = Array.isArray(allProjects)
      ? allProjects.filter((x) => x && x.published !== false && x.id !== p.id).slice(0, 3)
      : [];
    if (others.length > 0) {
      if (exploreGrid.dataset) {
        delete exploreGrid.dataset.relatedState;
      }
      exploreGrid.innerHTML = others.map((x, i) => renderProjectCard(x, i, { eager: false })).join('');
      setupTrailerPreviews(exploreGrid);
    } else {
      stopActiveTrailerPreview();
      exploreGrid.innerHTML = '';
      if (exploreGrid.dataset) {
        exploreGrid.dataset.relatedState = 'empty';
      }
    }
  }
}

/**
 * Route Lifecycle Contract — Mount Project Details Page (database-only unified path).
 * Every project slug resolves strictly from the authoritative /api/v1/load response.
 * Safe, idempotent, and cancellation-aware.
 *
 * @param {object} [context]
 * @param {Document|HTMLElement} [context.root=document]
 * @param {Function} [context.fetchContent=loadPublicContent]
 * @param {boolean} [context.forceRetry=false]
 * @param {string} [context.slug]
 * @param {string} [context.url]
 * @param {string} [context.search]
 * @param {number|string} [context.operationId]
 * @param {AbortSignal} [context.signal]
 * @param {Function} [context.trackEvent=track]
 * @returns {Promise<object>} Active ReadinessCoordinator instance
 */
export async function mountProject({
  root = document,
  fetchContent = loadPublicContent,
  forceRetry = false,
  slug: providedSlug = '',
  url = '',
  search = '',
  operationId = null,
  signal = null,
  trackEvent = track
} = {}) {
  const scopeEl = root.body || (root.getElementById ? root.getElementById('project-main') : null);
  if (!forceRetry && scopeEl && scopeEl.dataset && scopeEl.dataset.projectMounted === 'true') {
    return (typeof window !== 'undefined' ? window.__MONDO_READINESS_COORDINATOR__ : null);
  }
  if (scopeEl && scopeEl.dataset) {
    scopeEl.dataset.projectMounted = 'true';
    scopeEl.dataset.projectInitialized = 'true';
  }

  const opId = operationId || ++activeProjectOperationId;
  if (typeof window !== 'undefined') {
    window.__MONDO_BOOTSTRAP_STATE__ = 'hydrating';
    window.__MONDO_RETRY_INTENT__ = false;
  }

  // Abort previous project operation and clear stale DOM/media before starting a new load
  if (activeProjectAbortController) {
    try {
      activeProjectAbortController.abort();
    } catch (_) { }
    activeProjectAbortController = null;
  }
  clearProjectContent(root);
  clearProjectErrorState(root);

  const operationAbortController = (typeof AbortController !== 'undefined') ? new AbortController() : null;
  activeProjectAbortController = operationAbortController;

  if (typeof window !== 'undefined') {
    window.__MONDO_ABORT_PROJECT_OPERATION__ = () => {
      if (activeProjectAbortController) {
        try {
          activeProjectAbortController.abort();
        } catch (_) { }
      }
    };
  }

  if (signal && operationAbortController && typeof signal.addEventListener === 'function') {
    if (signal.aborted) {
      operationAbortController.abort();
    } else {
      signal.addEventListener('abort', () => {
        try { operationAbortController.abort(); } catch (_) { }
      }, { once: true });
    }
  }

  const opSignal = operationAbortController ? operationAbortController.signal : null;

  const retryAction = () => mountProject({
    root,
    fetchContent,
    forceRetry: true,
    slug: providedSlug,
    url,
    search,
    trackEvent
  });
  if (typeof window !== 'undefined') {
    window.__MONDO_RETRY_PROJECT__ = retryAction;
  }

  let slug = providedSlug;
  if (!slug && url) {
    try {
      const u = new URL(url, 'http://localhost');
      slug = getSlugFromPath(u.pathname, u.search);
    } catch (_) {
      slug = getSlugFromPath(url, search);
    }
  }
  if (!slug) {
    slug = getSlugFromPath(
      typeof window !== 'undefined' ? window.location.pathname : '',
      typeof window !== 'undefined' ? window.location.search : search
    );
  }

  // Clear any legacy loading-shell / quiet-mark DOM if present
  const legacyShellEl = root.getElementById ? root.getElementById('mondo-loading-shell') : root.querySelector('#mondo-loading-shell');
  if (legacyShellEl && legacyShellEl.parentNode && typeof legacyShellEl.parentNode.removeChild === 'function') {
    legacyShellEl.parentNode.removeChild(legacyShellEl);
  }
  const legacyQmEl = root.getElementById ? root.getElementById('mondo-quiet-mark') : root.querySelector('#mondo-quiet-mark');
  if (legacyQmEl && legacyQmEl.parentNode && typeof legacyQmEl.parentNode.removeChild === 'function') {
    legacyQmEl.parentNode.removeChild(legacyQmEl);
  }

  const isOpActive = () => opId === activeProjectOperationId && !(opSignal && opSignal.aborted);

  // Signal completion helper across module boundaries
  const notifyProjectReady = () => {
    if (!isOpActive()) return;
    if (typeof window !== 'undefined') {
      if (window.__MONDO_WATCHDOG_FIRED__) return;
      window.__MONDO_BOOTSTRAP_STATE__ = 'ready';
      window.__MONDO_PROJECT_READY__ = true;
      try {
        window.dispatchEvent(new CustomEvent('mondo:project-ready'));
      } catch (_) { }
    }
  };

  const coordinator = createReadinessCoordinator({
    appearanceThresholdMs: 250,
    longWaitMs: 2500,
    maxTimeoutMs: 4000,
    onThreshold: () => {},
    onLongWait: () => {},
    onReady: () => {
      if (!isOpActive()) return;
      notifyProjectReady();
      coordinator.dismiss();
    },
    onFallback: ({ name } = {}) => {
      if (!isOpActive()) return;
      // Do NOT notify project ready if hero media or critical visual dependency timed out or fell back
      if (name === 'hero_media') {
        return;
      }
      if (coordinator.isReady()) {
        notifyProjectReady();
      }
      coordinator.dismiss();
    },
    onDismiss: ({ state } = {}) => {
      if (!isOpActive()) return;
      if (state === 'FAILED' && !coordinator.isReady()) {
        clearProjectContent(root);
        renderErrorState(root, {
          onRetry: retryAction,
          message: 'Unable to load project media. Please try again.'
        });
      }
    }
  });

  if (typeof window !== 'undefined') {
    window.__MONDO_READINESS_COORDINATOR__ = coordinator;
  }

  // Register critical dependencies
  coordinator.register('project_slug', Promise.resolve(slug), { critical: true });

  // Gate content reveal on stylesheet readiness when #mondo-main-stylesheet is present in document
  const hasMainStylesheet = Boolean(
    root && root.getElementById && root.getElementById('mondo-main-stylesheet')
  );
  if (hasMainStylesheet) {
    coordinator.register('project_styles', waitForStylesheetReady(root, 3500), { critical: true, timeoutMs: 3500 });
  }

  // Unified database-authoritative async path for every project slug
  coordinator.register('project_data', null, { critical: true, timeoutMs: 3000 });
  coordinator.start();

  const applyProjectPayload = (data, { isLate = false } = {}) => {
    if (!isOpActive()) return false;

    const isValidObj = Boolean(data && typeof data === 'object' && !Array.isArray(data));
    if (isValidObj && data.settings && typeof data.settings === 'object' && !Array.isArray(data.settings)) {
      updateFooterSocials(data.settings, root);
    }

    const hasValidStatus =
      isValidObj &&
      (data.projectsStatus === undefined ||
        data.projectsStatus === 'complete' ||
        data.projectsStatus === 'partial');

    if (!isValidObj || data.ok === false || !Array.isArray(data.projects) || !hasValidStatus) {
      clearProjectContent(root);
      renderErrorState(root, {
        onRetry: retryAction,
        message: 'Could not load project information.'
      });
      if (!isLate) {
        coordinator.markFallback('project_data', 'invalid_payload');
      }
      return false;
    }

    const freshProjects = data.projects;
    const isPartial = data.projectsStatus === 'partial';
    const found = freshProjects.find((x) => x && x.slug === slug && x.published !== false);

    if (found) {
      renderProject(found, freshProjects, { root, trackEvent, trackView: true });
      attachHeroMediaReadiness(root, coordinator, opId, opSignal, retryAction);
      if (!isLate) {
        coordinator.markReady('project_data', found);
      }
      return true;
    }

    if (isPartial) {
      // Missing slug in a partial catalog cannot prove absence — stay recoverable (Case 3)
      clearProjectContent(root);
      renderErrorState(root, {
        onRetry: retryAction,
        message: 'This project could not be verified right now. Please try again.'
      });
      if (!isLate) {
        coordinator.markFallback('project_data', 'partial_missing');
      }
      return false;
    }

    // Complete authoritative catalog without matching published slug (incl. empty [] or unpublished)
    clearProjectContent(root);
    renderNotFound(root);
    if (!isLate) {
      coordinator.markReady('project_data', null);
    }
    return true;
  };

  let fetchPromise = null;
  let timerId = null;
  let timedOutOrFailed = false;
  let lateReconciled = false;

  try {
    if (!isOpActive()) return coordinator;
    // Bounded fetch with 3,000ms UI recovery threshold
    fetchPromise = Promise.resolve(forceRetry ? fetchContent({ fresh: true }) : fetchContent());
    const timeoutPromise = new Promise((_, reject) => {
      timerId = setTimeout(() => reject(new Error('Request timed out.')), 3000);
    });
    const data = await Promise.race([fetchPromise, timeoutPromise]);
    if (timerId) {
      clearTimeout(timerId);
      timerId = null;
    }
    if (!isOpActive()) return coordinator;

    applyProjectPayload(data, { isLate: false });
  } catch (err) {
    if (timerId) {
      clearTimeout(timerId);
      timerId = null;
    }
    if (!isOpActive()) return coordinator;
    timedOutOrFailed = true;
    // Network failure, 503, malformed response, or timeout: DO NOT render not-found!
    clearProjectContent(root);
    renderErrorState(root, {
      onRetry: retryAction,
      message: err?.message || 'We could not connect to the studio service. Please check your network.'
    });
    coordinator.markFallback('project_data', err?.message || 'fetch_failed');

    // One-shot late reconciliation when an in-flight timed-out fetch eventually resolves
    if (fetchPromise && typeof fetchPromise.then === 'function') {
      fetchPromise
        .then((lateData) => {
          if (!isOpActive() || !timedOutOrFailed || lateReconciled) return;
          lateReconciled = true;
          applyProjectPayload(lateData, { isLate: true });
        })
        .catch(() => { /* already showing recoverable error state (Case 3) */ });
    }
  }

  return coordinator;
}

/**
 * Phase 5C Stage G1: Route Lifecycle Contract — Unmount Project Details Page.
 * Destroys active readiness coordinator, releases timers, resets route-owned state,
 * and clears idempotency flags.
 * Does NOT destroy transition-owned state (__MONDO_EARLY_QM__ or __MONDO_ADAPTIVE_QM__).
 *
 * @param {object} [context]
 * @param {Document|HTMLElement} [context.root=document]
 */
export function unmountProject({ root = document } = {}) {
  // Invalidate in-flight async operations
  activeProjectOperationId++;
  cleanupTrailerPreviews();

  // Abort operation-owned media observers and listeners
  if (activeProjectAbortController) {
    try {
      activeProjectAbortController.abort();
    } catch (_) { }
    activeProjectAbortController = null;
  }

  if (typeof window !== 'undefined') {
    window.__MONDO_ABORT_PROJECT_OPERATION__ = null;
  }

  // Destroy active coordinator if present
  if (typeof window !== 'undefined' && window.__MONDO_READINESS_COORDINATOR__) {
    if (typeof window.__MONDO_READINESS_COORDINATOR__.destroy === 'function') {
      try {
        window.__MONDO_READINESS_COORDINATOR__.destroy();
      } catch (_) { }
    }
    window.__MONDO_READINESS_COORDINATOR__ = null;
  }

  // Reset route-owned global state
  if (typeof window !== 'undefined') {
    window.__MONDO_PROJECT_READY__ = false;
    window.__MONDO_BOOTSTRAP_STATE__ = 'idle';
    window.__MONDO_WATCHDOG_FIRED__ = false;
    window.__MONDO_LATE_RECOVERED__ = false;
    window.__MONDO_RETRY_INTENT__ = false;
    window.__MONDO_RETRY_PROJECT__ = null;
  }

  const scopeEl = root.body || (root.getElementById ? root.getElementById('project-main') : null);
  if (scopeEl && scopeEl.dataset) {
    delete scopeEl.dataset.projectMounted;
    delete scopeEl.dataset.projectInitialized;
  }

  // Clear non-destructive error host and stale project content/media
  clearProjectErrorState(root);
  clearProjectContent(root);

  // Reset project view tracking state for future visits
  resetProjectTrackingState();
}

// Canonical lifecycle aliases for Global Coordinator
export { mountProject as mount, unmountProject as unmount };

/**
 * Orchestrator initializing the project detail view:
 * Preserved for backward compatibility with direct document loads.
 *
 * @param {object} [options]
 * @param {Document|HTMLElement} [options.root=document]
 * @param {Function} [options.fetchContent=loadPublicContent]
 * @param {boolean} [options.forceRetry=false]
 * @param {Function} [options.trackEvent=track]
 * @returns {Promise<object>} Active ReadinessCoordinator instance
 */
export async function initProjectPage({
  root = document,
  fetchContent = loadPublicContent,
  forceRetry = false,
  trackEvent = track
} = {}) {
  return mountProject({ root, fetchContent, forceRetry, trackEvent });
}
