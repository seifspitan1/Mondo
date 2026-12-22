import { getProjectsWithStatus } from '../../src/services/project.service.js';
import { getSettings } from '../../src/services/settings.service.js';

export default async function handler(req, res) {
  // Prevent indexing the public JSON payload itself while allowing crawlers to fetch it for rendering.
  res.setHeader('X-Robots-Tag', 'noindex');

  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    res.setHeader('Cache-Control', 'no-store');
    return res.status(405).json({ error: 'Method not allowed.' });
  }

  try {
    const [projectsResult, settings] = await Promise.all([
      getProjectsWithStatus(false), // authoritative published DB projects only
      getSettings() // non-destructive defaultSettings fallback preserved
    ]);

    if (projectsResult.status === 'partial') {
      // Partial catalog: preserve valid published siblings without caching or exposing invalid rows
      res.setHeader('Cache-Control', 'no-store');
      return res.status(200).json({
        ok: true,
        projects: projectsResult.projects,
        projectsStatus: 'partial',
        settings
      });
    }

    // Complete authoritative response (including valid empty []): 60s shared CDN max-age, SWR 300s
    res.setHeader('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=300');
    return res.status(200).json({
      ok: true,
      projects: projectsResult.projects,
      settings
    });
  } catch (err) {
    res.setHeader('Cache-Control', 'no-store');
    if (
      err?.status === 503 ||
      err?.code === 'PROJECTS_UNAVAILABLE' ||
      err?.code === 'UNCONFIGURED' ||
      err?.code === 'INCOMPLETE_SCAN'
    ) {
      console.warn('API load unavailable:', err?.code || 'PROJECTS_UNAVAILABLE');
      return res.status(503).json({
        ok: false,
        code: 'PROJECTS_UNAVAILABLE',
        error: 'Portfolio projects are temporarily unavailable.'
      });
    }
    console.error('API load error:', err?.message || err);
    const status =
      Number.isInteger(err?.status) && err.status >= 400 && err.status <= 599 ? err.status : 500;
    return res.status(status).json({ ok: false, error: 'Failed to load studio content.' });
  }
}
