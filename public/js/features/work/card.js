import { icons } from '../../shared/icons.js';
import { escapeHtml } from '../../shared/dom.js';

export const DYNAMIC_CARD_SIZES = '(max-width: 639px) calc(100vw - 40px), (max-width: 1023px) calc(50vw - 36px), 411px';
export const DYNAMIC_DETAIL_SIZES = '(max-width: 899px) calc(100vw - 40px), min(53vw, 683px)';

function isSafeResponsiveImageUrl(url) {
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

/**
 * Computes validated responsive image attributes for project cards and detail heroes
 * strictly from explicit project database metadata. Preserves legacy single-URL
 * records without inventing derivative URLs or dimensions.
 *
 * @param {object} project
 * @param {object} [options]
 * @param {'card'|'detail'} [options.context='card']
 * @returns {{ src: string, srcset: string, sizes: string, width: number, height: number, isDynamicResponsive: boolean }}
 */
export function buildProjectImageAttrs(project, { context = 'card' } = {}) {
  const isDetail = context === 'detail';
  const primaryUrl = typeof project?.image === 'string' ? project.image.trim() : '';

  const hasPrimaryDims =
    Number.isInteger(project?.imageWidth) &&
    project.imageWidth > 0 &&
    project.imageWidth <= 8192 &&
    Number.isInteger(project?.imageHeight) &&
    project.imageHeight > 0 &&
    project.imageHeight <= 8192;

  const secondaryUrl = typeof project?.imageSmall === 'string' ? project.imageSmall.trim() : '';
  const hasSecondaryWidth =
    Number.isInteger(project?.imageSmallWidth) &&
    project.imageSmallWidth > 0 &&
    project.imageSmallWidth <= 800;

  const hasDynamicPair =
    Boolean(secondaryUrl) &&
    secondaryUrl !== primaryUrl &&
    isSafeResponsiveImageUrl(primaryUrl) &&
    isSafeResponsiveImageUrl(secondaryUrl) &&
    hasPrimaryDims &&
    hasSecondaryWidth &&
    project.imageSmallWidth <= project.imageWidth;

  if (hasDynamicPair) {
    return {
      src: primaryUrl,
      srcset: `${secondaryUrl} ${project.imageSmallWidth}w, ${primaryUrl} ${project.imageWidth}w`,
      sizes: isDetail ? DYNAMIC_DETAIL_SIZES : DYNAMIC_CARD_SIZES,
      width: project.imageWidth,
      height: project.imageHeight,
      isDynamicResponsive: true
    };
  }

  return {
    src: primaryUrl,
    srcset: '',
    sizes: isDetail ? '' : DYNAMIC_CARD_SIZES,
    width: hasPrimaryDims ? project.imageWidth : 1600,
    height: hasPrimaryDims ? project.imageHeight : 900,
    isDynamicResponsive: false
  };
}

/**
 * Pure template generator rendering a responsive non-navigating 16:9 portfolio card.
 * Public project detail pages are retired (MAINTENANCE-04A-FIX-03); trailer playback
 * uses the in-page preview and modal via data-slug and data-video attributes.
 * @param {object} project - Project data record
 * @param {number} [index=0] - Card index used for eager/lazy loading decision
 * @param {object} [options={}] - Optional rendering configuration
 * @param {boolean} [options.eager] - Explicit eager loading override
 * @returns {string} HTML string representing the card article element
 */
export function renderProjectCard(project, index = 0, options = {}) {
  if (!project) return '';

  const isEager = typeof options.eager === 'boolean' ? options.eager : index < 3;
  const fetchPriorityAttr = options.fetchPriority === 'high' ? ' fetchpriority="high"' : '';
  const imgAttrs = buildProjectImageAttrs(project, { context: 'card' });
  const srcSetAttr = imgAttrs.srcset ? `srcset="${escapeHtml(imgAttrs.srcset)}" ` : '';
  const sizesAttr = imgAttrs.sizes ? `sizes="${escapeHtml(imgAttrs.sizes)}" ` : '';

  const categoryLabel = project.category === 'Thumbnails'
    ? 'Game thumbnail'
    : project.category === 'Trailers'
      ? 'Game trailer'
      : 'Creative campaign';

  return `<article class="project-card" data-slug="${escapeHtml(project.slug)}" data-category="${escapeHtml(project.category)}"${project.video ? ` data-video="${escapeHtml(project.video)}"` : ''}><div class="project-cover"><img ${srcSetAttr}${sizesAttr}src="${escapeHtml(imgAttrs.src)}" alt="${escapeHtml(project.title)} — ${escapeHtml(project.category ? project.category.toLowerCase() : '')} creative" width="${imgAttrs.width}" height="${imgAttrs.height}" loading="${isEager ? 'eager' : 'lazy'}"${fetchPriorityAttr} decoding="async" />${project.video ? `<span class="video-label">${icons.play(12)} Watch trailer</span>` : ''}</div><div class="project-meta"><div><h3>${escapeHtml(project.title)}</h3><p>${categoryLabel}</p></div></div></article>`;
}
