import { isSafeMediaUrl } from '../schemas/common.js';

export const CANONICAL_ORIGIN = 'https://www.mondo-studio.org';
export const DEFAULT_OG_IMAGE_URL = `${CANONICAL_ORIGIN}/assets/film/poster-brand-mark.webp`;
export const DEFAULT_OG_IMAGE_WIDTH = 1920;
export const DEFAULT_OG_IMAGE_HEIGHT = 1080;
export const PROJECT_SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const MAX_PROJECT_SLUG_LENGTH = 100;
export const MAX_META_DESCRIPTION_LENGTH = 200;

export const SEO_START_MARKER = '<!-- MONDO_SEO_START -->';
export const SEO_END_MARKER = '<!-- MONDO_SEO_END -->';

export const STATIC_SITEMAP_PATHS = Object.freeze([
  '/',
  '/work',
  '/privacy'
]);

const RESERVED_PROJECT_SLUGS = new Set(['project', 'index']);

const XML_INVALID_CONTROL_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g;
const HTML_CONTROL_RE = /[\x00-\x1F\x7F]/g;

/**
 * Validates a project detail slug strictly against the canonical schema rule
 * and excludes reserved template filenames.
 * @param {unknown} slug
 * @returns {boolean}
 */
export function isValidProjectSlug(slug) {
  if (typeof slug !== 'string') return false;
  if (!slug || slug.length > MAX_PROJECT_SLUG_LENGTH) return false;
  if (slug !== slug.trim()) return false;
  if (RESERVED_PROJECT_SLUGS.has(slug)) return false;
  return PROJECT_SLUG_REGEX.test(slug);
}

/**
 * Escapes text for safe inclusion inside HTML text nodes and quoted attributes.
 * @param {unknown} value
 * @returns {string}
 */
export function escapeHtml(value) {
  return String(value ?? '')
    .replace(HTML_CONTROL_RE, ' ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Escapes text for safe inclusion inside UTF-8 XML 1.0 text nodes.
 * @param {unknown} value
 * @returns {string}
 */
export function escapeXml(value) {
  return String(value ?? '')
    .replace(XML_INVALID_CONTROL_RE, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Normalizes a plain-text description for <meta name="description"> / Open Graph
 * without inventing marketing copy.
 * @param {unknown} value
 * @param {number} [maxLength=200]
 * @returns {string}
 */
export function normalizeMetaDescription(value, maxLength = MAX_META_DESCRIPTION_LENGTH) {
  const cleaned = String(value ?? '')
    .replace(HTML_CONTROL_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  if (cleaned.length <= maxLength) return cleaned;
  const slice = cleaned.slice(0, maxLength - 1);
  const lastSpace = slice.lastIndexOf(' ');
  const trimmed = lastSpace > Math.floor(maxLength * 0.6) ? slice.slice(0, lastSpace) : slice;
  return `${trimmed.replace(/[,:;.\s-]+$/, '')}\u2026`;
}

/**
 * Builds an absolute canonical URL on https://www.mondo-studio.org with no query,
 * fragment, trailing slash (except root "/"), or .html extension.
 * @param {string} rawPath
 * @returns {string}
 */
export function buildCanonicalUrl(rawPath) {
  const input = typeof rawPath === 'string' ? rawPath.trim() : '/';
  const withoutQueryOrHash = input.split('?')[0].split('#')[0] || '/';
  let normalized = withoutQueryOrHash.startsWith('/') ? withoutQueryOrHash : `/${withoutQueryOrHash}`;
  normalized = normalized.replace(/\/+/g, '/');
  if (normalized !== '/' && normalized.endsWith('/')) {
    normalized = normalized.slice(0, -1);
  }
  return `${CANONICAL_ORIGIN}${normalized}`;
}

/**
 * Resolves a project image URL to a safe absolute HTTPS URL for Open Graph / Twitter cards.
 * Falls back to the official studio OG image if missing or unsafe.
 * @param {unknown} rawUrl
 * @returns {{ url: string, isCustomProjectImage: boolean }}
 */
export function resolveAbsoluteOgImageUrl(rawUrl) {
  if (typeof rawUrl !== 'string') {
    return { url: DEFAULT_OG_IMAGE_URL, isCustomProjectImage: false };
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || !isSafeMediaUrl(trimmed)) {
    return { url: DEFAULT_OG_IMAGE_URL, isCustomProjectImage: false };
  }
  if (trimmed.startsWith('/assets/') || trimmed.startsWith('/media/')) {
    return { url: `${CANONICAL_ORIGIN}${trimmed}`, isCustomProjectImage: true };
  }
  if (trimmed.startsWith('https://')) {
    return { url: trimmed, isCustomProjectImage: true };
  }
  return { url: DEFAULT_OG_IMAGE_URL, isCustomProjectImage: false };
}

/**
 * Formats a persisted database modification timestamp as a valid W3C Datetime (ISO 8601).
 * Returns null if missing or invalid so <lastmod> is never fabricated.
 * @param {unknown} rawTimestamp
 * @returns {string | null}
 */
export function formatLastMod(rawTimestamp) {
  if (typeof rawTimestamp !== 'string') return null;
  const trimmed = rawTimestamp.trim();
  if (!trimmed) return null;
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

/**
 * Renders server-side <head> metadata markup for an eligible published project page.
 * @param {object} project
 * @returns {string}
 */
export function buildProjectHeadMarkup(project) {
  const titleText = `${String(project.title || '').replace(HTML_CONTROL_RE, ' ').trim()} — MONDO`;
  const descText =
    normalizeMetaDescription(project.description) ||
    'Explore project creative directions, hooks, and production details from MONDO.';
  const canonicalUrl = buildCanonicalUrl(`/work/${project.slug}`);
  const { url: ogImageUrl, isCustomProjectImage } = resolveAbsoluteOgImageUrl(project.image);

  const safeTitle = escapeHtml(titleText);
  const safeDesc = escapeHtml(descText);
  const safeCanonical = escapeHtml(canonicalUrl);
  const safeImage = escapeHtml(ogImageUrl);
  const safeImageAlt = escapeHtml(
    isCustomProjectImage
      ? `${String(project.title || '').replace(HTML_CONTROL_RE, ' ').trim()} — MONDO`
      : 'MONDO — Game Creative Studio'
  );

  const imgWidth = isCustomProjectImage ? project.imageWidth : DEFAULT_OG_IMAGE_WIDTH;
  const imgHeight = isCustomProjectImage ? project.imageHeight : DEFAULT_OG_IMAGE_HEIGHT;
  const hasDims =
    Number.isInteger(imgWidth) && imgWidth > 0 && imgWidth <= 8192 &&
    Number.isInteger(imgHeight) && imgHeight > 0 && imgHeight <= 8192;

  const lines = [
    `  <title>${safeTitle}</title>`,
    `  <meta name="description" content="${safeDesc}" />`,
    `  <meta name="robots" content="index, follow" />`,
    `  <link rel="canonical" href="${safeCanonical}" />`,
    `  <meta property="og:type" content="website" />`,
    `  <meta property="og:site_name" content="MONDO" />`,
    `  <meta property="og:title" content="${safeTitle}" />`,
    `  <meta property="og:description" content="${safeDesc}" />`,
    `  <meta property="og:url" content="${safeCanonical}" />`,
    `  <meta property="og:image" content="${safeImage}" />`,
    `  <meta property="og:image:alt" content="${safeImageAlt}" />`
  ];

  if (hasDims) {
    lines.push(`  <meta property="og:image:width" content="${imgWidth}" />`);
    lines.push(`  <meta property="og:image:height" content="${imgHeight}" />`);
  }

  lines.push(
    `  <meta name="twitter:card" content="summary_large_image" />`,
    `  <meta name="twitter:title" content="${safeTitle}" />`,
    `  <meta name="twitter:description" content="${safeDesc}" />`,
    `  <meta name="twitter:image" content="${safeImage}" />`,
    `  <meta name="twitter:image:alt" content="${safeImageAlt}" />`
  );

  return lines.join('\n');
}

/**
 * Renders non-indexable <head> metadata for 404 (missing/unpublished) or 503 (unavailable)
 * project detail responses without leaking project data or emitting a canonical link.
 * @param {object} options
 * @param {string} options.title
 * @param {string} options.description
 * @returns {string}
 */
export function buildStatusHeadMarkup({ title, description }) {
  return [
    `  <title>${escapeHtml(title)}</title>`,
    `  <meta name="description" content="${escapeHtml(description)}" />`,
    `  <meta name="robots" content="noindex, nofollow" />`
  ].join('\n');
}

/**
 * Injects server-generated metadata strictly between MONDO_SEO_START and MONDO_SEO_END
 * markers in public/work/project.html without modifying any <script> tags or CSP hashes.
 * @param {string} templateHtml
 * @param {string} headMarkup
 * @returns {string}
 */
export function injectProjectHeadMarkup(templateHtml, headMarkup) {
  const startIdx = templateHtml.indexOf(SEO_START_MARKER);
  const endIdx = templateHtml.indexOf(SEO_END_MARKER);
  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) {
    throw new Error('Project HTML template is missing MONDO SEO marker comments.');
  }
  const before = templateHtml.slice(0, startIdx + SEO_START_MARKER.length);
  const after = templateHtml.slice(endIdx);
  return `${before}\n${headMarkup}\n  ${after}`;
}

/**
 * Generates a UTF-8 XML sitemap containing static public routes and authoritative
 * published project URLs with optional verified <lastmod> timestamps and zero duplicates.
 * @param {Array<{ slug: string, published?: boolean, updatedAt?: string | null }>} publishedProjects
 * @returns {string}
 */
export function buildSitemapXml(publishedProjects = []) {
  const seen = new Set();
  const entries = [];

  for (const staticPath of STATIC_SITEMAP_PATHS) {
    const loc = buildCanonicalUrl(staticPath);
    if (seen.has(loc)) continue;
    seen.add(loc);
    entries.push({ loc, lastmod: null });
  }

  for (const project of Array.isArray(publishedProjects) ? publishedProjects : []) {
    if (!project || project.published !== true) continue;
    if (!isValidProjectSlug(project.slug)) continue;
    const loc = buildCanonicalUrl(`/work/${project.slug}`);
    if (seen.has(loc)) continue;
    seen.add(loc);
    entries.push({ loc, lastmod: formatLastMod(project.updatedAt) });
  }

  const body = entries
    .map((entry) => {
      if (entry.lastmod) {
        return `  <url>\n    <loc>${escapeXml(entry.loc)}</loc>\n    <lastmod>${escapeXml(entry.lastmod)}</lastmod>\n  </url>`;
      }
      return `  <url>\n    <loc>${escapeXml(entry.loc)}</loc>\n  </url>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>\n`;
}
