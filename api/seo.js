import { getPublishedProjectsForSeo } from '../src/services/project.service.js';
import {
  isValidProjectSlug,
  buildSitemapXml
} from '../src/utils/seo.js';

export const SEO_READ_TIMEOUT_MS = 5000;
const PUBLIC_REDIRECT_CACHE_CONTROL = 'public, max-age=0, s-maxage=60, stale-while-revalidate=300';
const SITEMAP_CACHE_CONTROL = 'public, s-maxage=60, stale-while-revalidate=300';
const NO_STORE = 'no-store';
const NOINDEX_ROBOTS = 'noindex, nofollow';

const INTERNAL_ROUTE_KEY = '__seo_route';
const INTERNAL_SLUG_KEY = '__seo_slug';

function sendBody(req, res, statusCode, body) {
  res.status(statusCode);
  if (req.method === 'HEAD') {
    return res.end();
  }
  return res.send(body);
}

function enforceReadMethod(req, res) {
  if (req.method === 'GET' || req.method === 'HEAD') {
    return true;
  }
  res.setHeader('Allow', 'GET, HEAD');
  res.setHeader('Cache-Control', NO_STORE);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.status(405).json({ error: 'Method not allowed.' });
  return false;
}

function sendNotFoundPlain(req, res) {
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', NO_STORE);
  res.setHeader('X-Robots-Tag', NOINDEX_ROBOTS);
  return sendBody(req, res, 404, 'Not found.');
}

function sendProjectUnavailablePlain(req, res) {
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', NO_STORE);
  res.setHeader('Retry-After', '60');
  res.setHeader('X-Robots-Tag', NOINDEX_ROBOTS);
  return sendBody(req, res, 503, 'Project lookup temporarily unavailable.');
}

function buildPreservedRedirectLocation(req) {
  let preservedSearch = '';
  if (typeof req?.url === 'string' && req.url.includes('?')) {
    try {
      const parsed = new URL(req.url, 'http://localhost');
      parsed.searchParams.delete(INTERNAL_ROUTE_KEY);
      parsed.searchParams.delete(INTERNAL_SLUG_KEY);
      const s = parsed.searchParams.toString();
      if (s) preservedSearch = `?${s}`;
    } catch {
      preservedSearch = '';
    }
  }
  return preservedSearch ? `/${preservedSearch}#work` : '/#work';
}

/**
 * Bounds an upstream SEO read so hung database sockets return a clean HTTP 503
 * instead of stalling until a platform timeout. Swallows late rejections on timeout.
 */
async function loadWithTimeout(loadPublishedProjects, timeoutMs) {
  const effectiveTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : SEO_READ_TIMEOUT_MS;
  let timerId = null;
  const readPromise = Promise.resolve().then(() => loadPublishedProjects());
  const timeoutPromise = new Promise((_, reject) => {
    timerId = setTimeout(() => {
      const err = new Error('SEO upstream lookup timed out.');
      err.status = 503;
      err.code = 'SEO_UPSTREAM_TIMEOUT';
      reject(err);
    }, effectiveTimeout);
  });
  try {
    return await Promise.race([readPromise, timeoutPromise]);
  } catch (err) {
    readPromise.catch(() => {});
    throw err;
  } finally {
    if (timerId !== null) clearTimeout(timerId);
  }
}

/**
 * Handles GET/HEAD /sitemap.xml returning strictly the active public pages
 * (`/` and `/privacy`). Retired /work archive, /work/:slug project URLs, and
 * homepage fragments are excluded (MAINTENANCE-04A-FIX-03).
 */
export async function handleSitemapRequest(req, res) {
  if (!enforceReadMethod(req, res)) return;
  const xml = buildSitemapXml();
  res.setHeader('Content-Type', 'application/xml; charset=utf-8');
  res.setHeader('Cache-Control', SITEMAP_CACHE_CONTROL);
  return sendBody(req, res, 200, xml);
}

/**
 * Handles legacy GET/HEAD /work/:slug requests after public project detail pages
 * were retired (MAINTENANCE-04A-FIX-03):
 * - Confirmed valid published project -> permanent 301 redirect to /#work
 *   (preserving non-internal query parameters)
 * - Confirmed missing, invalid, or unpublished slug -> genuine 404 (noindex, no-store)
 * - Database unavailable, timeout, or partial catalog -> 503 (Retry-After: 60, noindex)
 */
export async function handleProjectDocumentRequest(
  req,
  res,
  rawSlug,
  {
    loadPublishedProjects = getPublishedProjectsForSeo,
    timeoutMs = SEO_READ_TIMEOUT_MS
  } = {}
) {
  if (!enforceReadMethod(req, res)) return;

  if (typeof rawSlug !== 'string' || !isValidProjectSlug(rawSlug)) {
    return sendNotFoundPlain(req, res);
  }

  let result;
  try {
    result = await loadWithTimeout(loadPublishedProjects, timeoutMs);
  } catch (err) {
    console.warn('SEO legacy project redirect lookup unavailable:', err?.code || 'PROJECTS_UNAVAILABLE');
    return sendProjectUnavailablePlain(req, res);
  }

  if (!result || !Array.isArray(result.projects) || (result.status !== 'complete' && result.status !== 'partial')) {
    return sendProjectUnavailablePlain(req, res);
  }

  const project = result.projects.find((p) => p && p.published === true && p.slug === rawSlug) || null;

  if (!project) {
    if (result.status === 'partial') {
      // Do not emit a confirmed 404 when invalid database rows prevented a complete catalog scan.
      return sendProjectUnavailablePlain(req, res);
    }
    return sendNotFoundPlain(req, res);
  }

  const location = buildPreservedRedirectLocation(req);
  res.setHeader('Location', location);
  res.setHeader('Cache-Control', result.status === 'complete' ? PUBLIC_REDIRECT_CACHE_CONTROL : NO_STORE);
  res.status(301);
  return res.end();
}

/**
 * Resolves the intended SEO route and slug strictly without letting ordinary query params
 * (?route=..., ?slug=...) or duplicate internal params (__seo_route / __seo_slug) override them.
 */
export function resolveSeoDispatch(req) {
  let pathname = '';
  let searchParams = null;

  if (typeof req?.url === 'string' && req.url) {
    try {
      const parsed = new URL(req.url, 'http://localhost');
      pathname = parsed.pathname;
      searchParams = parsed.searchParams;
    } catch {
      return { kind: 'invalid' };
    }
  }

  // Prefer the original public pathname when preserved (Express or non-rewritten requests).
  if (pathname === '/sitemap.xml') {
    return { kind: 'sitemap' };
  }
  const workMatch = /^\/work\/([^/]+)\/?$/.exec(pathname);
  if (workMatch) {
    let decodedSlug;
    try {
      decodedSlug = decodeURIComponent(workMatch[1]);
    } catch {
      return { kind: 'project', slug: null };
    }
    return { kind: 'project', slug: decodedSlug };
  }

  // Rewritten /api/seo dispatch: enforce unique internal parameter names and reject duplicates/conflicts.
  const routeFromQuery = req?.query?.[INTERNAL_ROUTE_KEY];
  const slugFromQuery = req?.query?.[INTERNAL_SLUG_KEY];
  const urlRoutes = searchParams ? searchParams.getAll(INTERNAL_ROUTE_KEY) : [];
  const urlSlugs = searchParams ? searchParams.getAll(INTERNAL_SLUG_KEY) : [];

  if (Array.isArray(routeFromQuery) || urlRoutes.length > 1) {
    return { kind: 'invalid' };
  }
  if (Array.isArray(slugFromQuery) || urlSlugs.length > 1) {
    return { kind: 'invalid' };
  }

  const route = urlRoutes.length === 1
    ? urlRoutes[0]
    : (typeof routeFromQuery === 'string' ? routeFromQuery : null);
  const slug = urlSlugs.length === 1
    ? urlSlugs[0]
    : (typeof slugFromQuery === 'string' ? slugFromQuery : null);
  const hasSlug = urlSlugs.length > 0 || slugFromQuery !== undefined;

  if (route === 'sitemap') {
    if (hasSlug) return { kind: 'invalid' };
    return { kind: 'sitemap' };
  }
  if (route === 'project') {
    if (typeof slug !== 'string') return { kind: 'invalid' };
    return { kind: 'project', slug };
  }
  return { kind: 'invalid' };
}

/**
 * Single Vercel Serverless Function entry point serving /sitemap.xml and legacy /work/:slug
 * reconciliation (keeps total serverless function count at 12, matching the Hobby-plan limit).
 */
export default async function handler(req, res, deps) {
  const target = resolveSeoDispatch(req);
  if (target.kind === 'sitemap') {
    return handleSitemapRequest(req, res, deps);
  }
  if (target.kind === 'project') {
    return handleProjectDocumentRequest(req, res, target.slug, deps);
  }
  return sendNotFoundPlain(req, res);
}
