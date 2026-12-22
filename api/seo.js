import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getPublishedProjectsForSeo } from '../src/services/project.service.js';
import {
  isValidProjectSlug,
  buildProjectHeadMarkup,
  buildStatusHeadMarkup,
  injectProjectHeadMarkup,
  buildSitemapXml
} from '../src/utils/seo.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const SEO_READ_TIMEOUT_MS = 5000;
const PUBLIC_CACHE_CONTROL = 'public, max-age=0, s-maxage=60, stale-while-revalidate=300';
const SITEMAP_CACHE_CONTROL = 'public, s-maxage=60, stale-while-revalidate=300';
const NO_STORE = 'no-store';
const NOINDEX_ROBOTS = 'noindex, nofollow';

const INTERNAL_ROUTE_KEY = '__seo_route';
const INTERNAL_SLUG_KEY = '__seo_slug';

let cachedProjectTemplate = null;

function readProjectTemplate() {
  if (cachedProjectTemplate !== null) {
    return cachedProjectTemplate;
  }
  const candidates = [
    path.resolve(__dirname, '..', 'public', 'work', 'project.html'),
    path.resolve(process.cwd(), 'public', 'work', 'project.html')
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      cachedProjectTemplate = fs.readFileSync(candidate, 'utf8');
      return cachedProjectTemplate;
    }
  }
  throw new Error('Project HTML template could not be located.');
}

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

function sendSitemapUnavailable(req, res) {
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', NO_STORE);
  res.setHeader('Retry-After', '60');
  return sendBody(req, res, 503, 'Sitemap temporarily unavailable.');
}

function sendNotFoundPlain(req, res) {
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', NO_STORE);
  res.setHeader('X-Robots-Tag', NOINDEX_ROBOTS);
  return sendBody(req, res, 404, 'Not found.');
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
 * Handles GET/HEAD /sitemap.xml using the authoritative published-project database source.
 * Fails closed with 503 on database unavailability, timeout, or partial/corrupt catalogs
 * so incomplete sitemaps are never served as authoritative.
 */
export async function handleSitemapRequest(
  req,
  res,
  { loadPublishedProjects = getPublishedProjectsForSeo, timeoutMs = SEO_READ_TIMEOUT_MS } = {}
) {
  if (!enforceReadMethod(req, res)) return;

  let result;
  try {
    result = await loadWithTimeout(loadPublishedProjects, timeoutMs);
  } catch (err) {
    console.warn('SEO sitemap unavailable:', err?.code || 'PROJECTS_UNAVAILABLE');
    return sendSitemapUnavailable(req, res);
  }

  if (!result || result.status !== 'complete' || !Array.isArray(result.projects)) {
    console.warn('SEO sitemap suppressed for incomplete catalog:', result?.status || 'invalid');
    return sendSitemapUnavailable(req, res);
  }

  const xml = buildSitemapXml(result.projects);
  res.setHeader('Content-Type', 'application/xml; charset=utf-8');
  res.setHeader('Cache-Control', SITEMAP_CACHE_CONTROL);
  return sendBody(req, res, 200, xml);
}

function sendProjectStatusHtml(req, res, statusCode, { title, description, retryAfter = null, templateHtml }) {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', NO_STORE);
  res.setHeader('X-Robots-Tag', NOINDEX_ROBOTS);
  if (retryAfter !== null) {
    res.setHeader('Retry-After', String(retryAfter));
  }
  const html = injectProjectHeadMarkup(templateHtml, buildStatusHeadMarkup({ title, description }));
  return sendBody(req, res, statusCode, html);
}

/**
 * Handles GET/HEAD /work/:slug returning project-specific metadata in the initial HTTP
 * HTML response, HTTP 404 for confirmed missing/unpublished slugs, and HTTP 503 when the
 * database is unavailable, times out, or catalog completeness cannot be confirmed.
 */
export async function handleProjectDocumentRequest(
  req,
  res,
  rawSlug,
  {
    loadPublishedProjects = getPublishedProjectsForSeo,
    getTemplate = readProjectTemplate,
    timeoutMs = SEO_READ_TIMEOUT_MS
  } = {}
) {
  if (!enforceReadMethod(req, res)) return;

  let templateHtml;
  try {
    templateHtml = getTemplate();
  } catch (err) {
    console.error('SEO project template error:', err?.message || err);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', NO_STORE);
    res.setHeader('X-Robots-Tag', NOINDEX_ROBOTS);
    return sendBody(req, res, 500, 'Internal Server Error');
  }

  if (typeof rawSlug !== 'string' || !isValidProjectSlug(rawSlug)) {
    return sendProjectStatusHtml(req, res, 404, {
      title: 'Project not found — MONDO',
      description: 'The project you are looking for does not exist or has been moved.',
      templateHtml
    });
  }

  let result;
  try {
    result = await loadWithTimeout(loadPublishedProjects, timeoutMs);
  } catch (err) {
    console.warn('SEO project lookup unavailable:', err?.code || 'PROJECTS_UNAVAILABLE');
    return sendProjectStatusHtml(req, res, 503, {
      title: 'Unable to load project — MONDO',
      description: 'Portfolio projects are temporarily unavailable. Please try again shortly.',
      retryAfter: 60,
      templateHtml
    });
  }

  if (!result || !Array.isArray(result.projects) || (result.status !== 'complete' && result.status !== 'partial')) {
    return sendProjectStatusHtml(req, res, 503, {
      title: 'Unable to load project — MONDO',
      description: 'Portfolio projects are temporarily unavailable. Please try again shortly.',
      retryAfter: 60,
      templateHtml
    });
  }

  const project = result.projects.find((p) => p && p.published === true && p.slug === rawSlug) || null;

  if (!project) {
    if (result.status === 'partial') {
      // Do not emit a confirmed 404 when invalid database rows prevented a complete catalog scan.
      return sendProjectStatusHtml(req, res, 503, {
        title: 'Unable to load project — MONDO',
        description: 'Portfolio projects are temporarily unavailable. Please try again shortly.',
        retryAfter: 60,
        templateHtml
      });
    }
    return sendProjectStatusHtml(req, res, 404, {
      title: 'Project not found — MONDO',
      description: 'The project you are looking for does not exist or has been moved.',
      templateHtml
    });
  }

  const html = injectProjectHeadMarkup(templateHtml, buildProjectHeadMarkup(project));
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', result.status === 'complete' ? PUBLIC_CACHE_CONTROL : NO_STORE);
  return sendBody(req, res, 200, html);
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
 * Single Vercel Serverless Function entry point serving /sitemap.xml and /work/:slug
 * (keeps total serverless function count at 12, matching the Hobby-plan limit).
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
