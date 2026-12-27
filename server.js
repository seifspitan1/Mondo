import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

// Load environment variables from .env if present
dotenv.config();

import loadHandler from './api/v1/load.js';
import loginHandler from './api/v1/login.js';
import sessionHandler from './api/v1/session.js';
import logoutHandler from './api/v1/logout.js';
import saveHandler from './api/v1/save.js';
import deleteHandler from './api/v1/delete.js';
import uploadHandler from './api/v1/upload.js';
import uploadUrlHandler from './api/v1/upload-url.js';
import uploadConfirmHandler from './api/v1/upload-confirm.js';
import eventsHandler from './api/v1/events.js';
import mediaHandler from './api/v1/media.js';
import { handleSitemapRequest, handleProjectDocumentRequest } from './api/seo.js';
import {
  BASELINE_SECURITY_HEADERS,
  HSTS_HEADER,
  ADMIN_FRAMING_HEADERS,
  NOINDEX_ROBOTS_HEADER,
  isAdminDocumentPath
} from './src/utils/security-headers.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const port = process.env.PORT || 3000;

// Baseline security headers & enforced Admin clickjacking protection (P07-FIX-B / SEC-F02)
app.use((req, res, next) => {
  for (const h of BASELINE_SECURITY_HEADERS) {
    res.setHeader(h.key, h.value);
  }
  const isProdHttps =
    (process.env.NODE_ENV === 'production' || process.env.VERCEL === '1') &&
    (Boolean(req.socket?.encrypted) ||
      (process.env.VERCEL === '1' && String(req.headers['x-forwarded-proto'] || '').trim().toLowerCase() === 'https'));
  if (isProdHttps) {
    res.setHeader(HSTS_HEADER.key, HSTS_HEADER.value);
  }
  if (isAdminDocumentPath(req.path)) {
    for (const h of ADMIN_FRAMING_HEADERS) {
      res.setHeader(h.key, h.value);
    }
    res.setHeader('Cache-Control', 'private, no-cache, no-store, must-revalidate');
  }
  next();
});

// Middleware for parsing JSON on standard API endpoints.
// Note: /api/v1/upload is excluded from json parsing so busboy can parse multipart stream.
const jsonParser = express.json({ limit: '1mb' });

app.use((req, res, next) => {
  if (req.path === '/api/v1/upload') {
    return next();
  }
  return jsonParser(req, res, (err) => {
    if (err && req.path.startsWith('/api/')) {
      res.setHeader('Cache-Control', 'no-store');
      const status =
        err.type === 'entity.too.large' || err.status === 413
          ? 413
          : (err.type === 'request.aborted' ? 400 : 400);
      return res.status(status).json({
        error:
          status === 413
            ? 'Request payload is too large.'
            : 'Invalid JSON request body.'
      });
    }
    return next(err);
  });
});

// Adapt Vercel Serverless Function handlers
app.all('/api/v1/load', (req, res) => loadHandler(req, res));
app.all('/api/v1/login', (req, res) => loginHandler(req, res));
app.all('/api/v1/session', (req, res) => sessionHandler(req, res));
app.all('/api/v1/logout', (req, res) => logoutHandler(req, res));
app.all('/api/v1/save', (req, res) => saveHandler(req, res));
app.all('/api/v1/delete', (req, res) => deleteHandler(req, res));
app.all('/api/v1/upload', (req, res) => uploadHandler(req, res));
app.all('/api/v1/upload-url', (req, res) => uploadUrlHandler(req, res));
app.all('/api/v1/upload-confirm', (req, res) => uploadConfirmHandler(req, res));
app.all('/api/v1/events', (req, res) => eventsHandler(req, res));
app.all('/api/v1/media', (req, res) => mediaHandler(req, res));

// Rewrite media route (app.all matches vercel.json & /api/v1/media so unsupported methods return 405)
app.all('/media/:key', (req, res) => {
  req.query.key = req.params.key;
  return mediaHandler(req, res);
});

// Serve static assets from public/
const publicDir = path.join(__dirname, 'public');
const distDir = path.join(publicDir, 'dist');

// Dedicated Service Worker endpoint: never cached with long-lived headers
app.get('/sw.js', (req, res) => {
  res.setHeader('Content-Type', 'application/javascript; charset=UTF-8');
  res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
  res.setHeader('Service-Worker-Allowed', '/');
  return res.sendFile(path.join(publicDir, 'sw.js'));
});

// Dedicated SEO endpoints mirroring Vercel Edge / serverless parity
app.get('/robots.txt', (req, res) => {
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=3600, must-revalidate');
  return res.sendFile(path.join(publicDir, 'robots.txt'));
});
app.all('/sitemap.xml', (req, res) => handleSitemapRequest(req, res));

// Guard internal project template filename so it is never indexed directly
app.use((req, res, next) => {
  const lowerPath = String(req.path || '').toLowerCase();
  if (lowerPath === '/work/project' || lowerPath === '/work/project.html') {
    res.setHeader(NOINDEX_ROBOTS_HEADER.key, NOINDEX_ROBOTS_HEADER.value);
    res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
  }
  next();
});

// 1. Selective caching for /dist/: immutable for content-hashed, revalidation for unhashed
const isHashedAsset = (filePath) => /\.[0-9a-f]{8}\.(js|css)$/i.test(filePath);

app.use('/dist', express.static(distDir, {
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.css')) res.setHeader('Content-Type', 'text/css; charset=UTF-8');
    if (filePath.endsWith('.js')) res.setHeader('Content-Type', 'application/javascript; charset=UTF-8');
    if (isHashedAsset(filePath)) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    } else {
      res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
    }
  }
}));

// 2. Production bundle router: serves optimized bundles when built unless ?source=1 is requested
const bundleMappings = {
  '/css/style.css': path.join(distDir, 'css', 'style.bundle.css'),
  '/js/home.js': path.join(distDir, 'js', 'home.bundle.js'),
  '/js/site.js': path.join(distDir, 'js', 'site.bundle.js'),
  '/js/intro.js': path.join(distDir, 'js', 'intro.bundle.js'),
  '/js/project.js': path.join(distDir, 'js', 'project.bundle.js'),
  '/js/admin.js': path.join(distDir, 'js', 'admin.bundle.js')
};

for (const [routePath, bundleFilePath] of Object.entries(bundleMappings)) {
  app.get(routePath, (req, res, next) => {
    if (req.query.source !== '1' && fs.existsSync(bundleFilePath)) {
      const ctype = routePath.endsWith('.css') ? 'text/css; charset=UTF-8' : 'application/javascript; charset=UTF-8';
      res.setHeader('Content-Type', ctype);
      res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
      return res.sendFile(bundleFilePath);
    }
    next();
  });
}

// Permanent redirect for retired standalone /work archive variants (never matches /work/:slug)
app.get(['/work', '/work/', '/work/index', '/work/index.html'], (req, res) => {
  const rawUrl = String(req.originalUrl || req.url || '');
  const qIdx = rawUrl.indexOf('?');
  const search = qIdx >= 0 ? rawUrl.slice(qIdx) : '';
  res.setHeader('Cache-Control', 'public, max-age=3600');
  return res.redirect(301, search ? `/${search}#work` : '/#work');
});

// 3. Serve static assets with appropriate caching
app.use(express.static(publicDir, {
  extensions: ['html'],
  setHeaders: (res, filePath) => {
    const adminDirLower = path.join(publicDir, 'admin').toLowerCase();
    const lowerFilePath = path.resolve(filePath).toLowerCase();
    if (lowerFilePath === adminDirLower || lowerFilePath.startsWith(adminDirLower + path.sep)) {
      res.setHeader('Cache-Control', 'private, no-cache, no-store, must-revalidate');
      for (const h of ADMIN_FRAMING_HEADERS) {
        res.setHeader(h.key, h.value);
      }
      return;
    }
    const isAsset = filePath.includes(path.join('public', 'assets')) ||
      filePath.includes('/assets/') ||
      filePath.includes(path.join('public', 'fonts')) ||
      filePath.includes('/fonts/') ||
      /(favicon|apple-touch-icon)/i.test(path.basename(filePath));
    if (filePath.endsWith('.woff2')) {
      res.setHeader('Content-Type', 'font/woff2');
    }
    if (isAsset) {
      res.setHeader('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800');
    } else if (filePath.endsWith('.html')) {
      res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
    } else if (filePath.endsWith('.js') || filePath.endsWith('.css')) {
      res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
    }
  }
}));

// Route rewrites for clean URLs matching Vercel
app.all('/work/:slug', (req, res, next) => {
  const slug = req.params.slug;
  if (slug && !slug.includes('.') && slug !== 'project' && slug !== 'index') {
    return handleProjectDocumentRequest(req, res, slug);
  }
  next();
});

app.get('/privacy', (req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
  res.sendFile(path.join(publicDir, 'privacy', 'index.html'));
});

app.get('/admin', (req, res) => {
  res.setHeader('Cache-Control', 'private, no-cache, no-store, must-revalidate');
  for (const h of ADMIN_FRAMING_HEADERS) {
    res.setHeader(h.key, h.value);
  }
  res.sendFile(path.join(publicDir, 'admin', 'index.html'));
});

// 404 handler for unknown routes — returns non-application 404 response
app.use((req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ error: 'Not found.' });
  }
  return res.status(404).type('text/plain').send('404 Not Found');
});

// Sanitized API error handler (never emits HTML Express stack traces on /api/*)
app.use((err, req, res, next) => {
  void next;
  if (res.headersSent) return;
  res.setHeader('Cache-Control', 'no-store');
  if (req.path.startsWith('/api/')) {
    const status =
      err?.type === 'entity.too.large' || err?.status === 413
        ? 413
        : (err?.status >= 400 && err?.status < 500 ? err.status : 500);
    const message =
      status === 413
        ? 'Request payload is too large.'
        : (status === 400 ? 'Invalid request.' : 'Internal server error.');
    console.error('Unhandled API error:', err?.code || err?.type || status);
    return res.status(status).json({ error: message });
  }
  console.error('Unhandled server error:', err?.code || err?.status || 500);
  return res.status(500).type('text/plain').send('500 Internal Server Error');
});

// If run directly via node server.js, start listening
const isMain = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (isMain) {
  app.listen(port, () => {
    console.log(`MONDO local server running at http://localhost:${port}`);
  });
}

export default app;
