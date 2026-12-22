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

const PUBLIC_CACHE_CONTROL = 'public, max-age=0, s-maxage=60, stale-while-revalidate=300';
const SITEMAP_CACHE_CONTROL = 'public, s-maxage=60, stale-while-revalidate=300';
const NO_STORE = 'no-store';
const NOINDEX_ROBOTS = 'noindex, nofollow';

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

/**
 * Handles GET/HEAD /sitemap.xml using the authoritative published-project database source.
 * Fails closed with 503 on database unavailability or partial/corrupt catalogs so incomplete
 * sitemaps are never served as authoritative.
 */
export async function handleSitemapRequest(
  req,
  res,
  { loadPublishedProjects = getPublishedProjectsForSeo } = {}
) {
  if (!enforceReadMethod(req, res)) return;

  let result;
  try {
    result = await loadPublishedProjects();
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
 * database is unavailable or catalog completeness cannot be confirmed.
 */
export async function handleProjectDocumentRequest(
  req,
  res,
  rawSlug,
  {
    loadPublishedProjects = getPublishedProjectsForSeo,
    getTemplate = readProjectTemplate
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
    result = await loadPublishedProjects();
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
 * Single Vercel Serverless Function entry point serving /sitemap.xml and /work/:slug
 * (keeps total serverless function count at 12, matching the Hobby-plan limit).
 */
export default async function handler(req, res) {
  const routeParam = req.query?.route;
  if (routeParam === 'sitemap') {
    return handleSitemapRequest(req, res);
  }
  if (routeParam === 'project') {
    const rawSlug = req.query?.slug;
    const slug = typeof rawSlug === 'string' ? rawSlug : null;
    return handleProjectDocumentRequest(req, res, slug);
  }
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', NO_STORE);
  res.setHeader('X-Robots-Tag', NOINDEX_ROBOTS);
  return sendBody(req, res, 404, 'Not found.');
}
