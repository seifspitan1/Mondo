import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import mediaHandler, {
  MEDIA_REDIRECT_CACHE_CONTROL,
  MEDIA_ERROR_CACHE_CONTROL
} from '../api/v1/media.js';
import { getSupabase, _resetSupabaseClientForTesting } from '../src/config/supabase.js';
import {
  buildProjectImageAttrs,
  renderProjectCard,
  DYNAMIC_CARD_SIZES,
  DYNAMIC_DETAIL_SIZES
} from '../public/js/features/work/card.js';
import {
  renderProject,
  renderErrorState,
  renderNotFound,
  unmountProject,
  clearProjectErrorState
} from '../public/js/features/project/project-page.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

function createMockRes() {
  const headers = new Map();
  let statusCode = 200;
  let body = null;
  let ended = false;
  return {
    setHeader(k, v) { headers.set(String(k).toLowerCase(), String(v)); },
    getHeader(k) { return headers.get(String(k).toLowerCase()); },
    status(code) { statusCode = code; return this; },
    json(payload) { body = payload; ended = true; return this; },
    send(payload) { body = payload; ended = true; return this; },
    end(payload) { if (payload !== undefined) body = payload; ended = true; return this; },
    snapshot() { return { statusCode, headers: Object.fromEntries(headers), body, ended }; }
  };
}

function withMockEnv(envOverrides, fn) {
  const saved = {};
  for (const [k, v] of Object.entries(envOverrides)) {
    saved[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  _resetSupabaseClientForTesting();
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      _resetSupabaseClientForTesting();
    });
}

function withMockSupabasePublicUrl(publicUrlFactory, fn) {
  return withMockEnv(
    {
      SUPABASE_URL: 'https://mockproj.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'mock-service-role-key-p05-fix-c'
    },
    async () => {
      const sb = getSupabase();
      const origFrom = sb.storage.from.bind(sb.storage);
      sb.storage.from = (bucket) => ({
        getPublicUrl: (key) => ({ data: { publicUrl: publicUrlFactory(bucket, key) } })
      });
      try {
        await fn();
      } finally {
        sb.storage.from = origFrom;
      }
    }
  );
}

// ---------------------------------------------------------------------------
// 1. Media Redirect Cache Policy (CACHE-01..08)
// ---------------------------------------------------------------------------
test('CACHE-01 & CACHE-02 & CACHE-07: public image and video redirects return 302 with conservative Cache-Control', async () => {
  const imageKey = '11111111-1111-4111-8111-111111111111.webp';
  const videoKey = '22222222-2222-4222-8222-222222222222.mp4';
  assert.equal(MEDIA_REDIRECT_CACHE_CONTROL, 'public, max-age=60, s-maxage=300');
  assert.equal(MEDIA_ERROR_CACHE_CONTROL, 'no-store');

  await withMockSupabasePublicUrl(
    (bucket, key) => `https://mockproj.supabase.co/storage/v1/object/public/${bucket}/${key}`,
    async () => {
      for (const key of [imageKey, videoKey]) {
        const res = createMockRes();
        await mediaHandler({ method: 'GET', query: { key }, url: `/api/v1/media?key=${key}` }, res);
        const snap = res.snapshot();
        assert.equal(snap.statusCode, 302);
        assert.equal(snap.headers['cache-control'], 'public, max-age=60, s-maxage=300');
        assert.ok(!snap.headers['cache-control'].includes('immutable'));
        assert.ok(!snap.headers['cache-control'].includes('stale-while-revalidate'));
        assert.equal(
          snap.headers.location,
          `https://mockproj.supabase.co/storage/v1/object/public/mondo-media/${key}`
        );
      }
    }
  );
});

test('CACHE-08: signed, expiring, query-bearing, credentialed, or non-public redirect targets fail safe to no-store', async () => {
  const key = '33333333-3333-4333-8333-333333333333.webp';
  const privateTargets = [
    `https://mockproj.supabase.co/storage/v1/object/sign/mondo-media/${key}?token=abc`,
    `https://mockproj.supabase.co/storage/v1/object/public/mondo-media/${key}?download=1`,
    `https://user:pass@mockproj.supabase.co/storage/v1/object/public/mondo-media/${key}`,
    `http://mockproj.supabase.co/storage/v1/object/public/mondo-media/${key}`,
    `https://mockproj.supabase.co/storage/v1/object/authenticated/mondo-media/${key}`
  ];

  for (const target of privateTargets) {
    await withMockSupabasePublicUrl(
      () => target,
      async () => {
        const res = createMockRes();
        await mediaHandler({ method: 'GET', query: { key }, url: `/api/v1/media?key=${key}` }, res);
        const snap = res.snapshot();
        assert.equal(snap.statusCode, 302);
        assert.equal(snap.headers['cache-control'], 'no-store', `must not cache: ${target}`);
        assert.equal(snap.headers.location, target);
      }
    );
  }
});

test('CACHE-03..06: 404, 405, unconfigured, missing URL, and 500 error responses return no-store', async () => {
  // CACHE-04: 405
  {
    const res = createMockRes();
    await mediaHandler({ method: 'POST', query: {}, url: '/api/v1/media' }, res);
    assert.equal(res.snapshot().statusCode, 405);
    assert.equal(res.snapshot().headers.allow, 'GET, HEAD');
    assert.equal(res.snapshot().headers['cache-control'], 'no-store');
  }

  // CACHE-03: missing / invalid key
  for (const badKey of ['', '../secret.jpg', 'not-a-uuid.webp', '11111111-1111-4111-8111-111111111111.svg']) {
    const res = createMockRes();
    await mediaHandler({ method: 'GET', query: { key: badKey }, url: '/api/v1/media' }, res);
    assert.equal(res.snapshot().statusCode, 404);
    assert.equal(res.snapshot().headers['cache-control'], 'no-store');
  }

  // CACHE-05: unconfigured
  await withMockEnv({ SUPABASE_URL: undefined, SUPABASE_SERVICE_ROLE_KEY: undefined }, async () => {
    const key = '44444444-4444-4444-8444-444444444444.webp';
    const res = createMockRes();
    await mediaHandler({ method: 'GET', query: { key }, url: `/api/v1/media?key=${key}` }, res);
    assert.equal(res.snapshot().statusCode, 404);
    assert.equal(res.snapshot().headers['cache-control'], 'no-store');
  });

  // Missing publicUrl (404)
  await withMockSupabasePublicUrl(
    () => '',
    async () => {
      const key = '55555555-5555-4555-8555-555555555555.webp';
      const res = createMockRes();
      await mediaHandler({ method: 'GET', query: { key }, url: `/api/v1/media?key=${key}` }, res);
      assert.equal(res.snapshot().statusCode, 404);
      assert.equal(res.snapshot().headers['cache-control'], 'no-store');
    }
  );

  // CACHE-06a: storage exception caught by getMediaPublicUrl -> 404 + no-store
  await withMockEnv(
    { SUPABASE_URL: 'https://mockproj.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'mock-service-role-key-p05-fix-c-500' },
    async () => {
      const sb = getSupabase();
      const origFrom = sb.storage.from.bind(sb.storage);
      sb.storage.from = () => ({ getPublicUrl: () => { throw new Error('boom'); } });
      try {
        const res = createMockRes();
        const key = '66666666-6666-4666-8666-666666666666.webp';
        await mediaHandler({ method: 'GET', query: { key }, url: `/api/v1/media?key=${key}` }, res);
        assert.equal(res.snapshot().statusCode, 404);
        assert.equal(res.snapshot().headers['cache-control'], 'no-store');
      } finally {
        sb.storage.from = origFrom;
      }
    }
  );

  // CACHE-06b: uncaught error inside handler try block -> 500 + no-store
  await withMockSupabasePublicUrl(
    (bucket, key) => `https://mockproj.supabase.co/storage/v1/object/public/${bucket}/${key}`,
    async () => {
      const res = createMockRes();
      const origSet = res.setHeader.bind(res);
      res.setHeader = (k, v) => {
        if (String(k).toLowerCase() === 'location') throw new Error('unexpected header error');
        origSet(k, v);
      };
      const key = '77777777-7777-4777-8777-777777777777.webp';
      await mediaHandler({ method: 'GET', query: { key }, url: `/api/v1/media?key=${key}` }, res);
      assert.equal(res.snapshot().statusCode, 500);
      assert.equal(res.snapshot().headers['cache-control'], 'no-store');
    }
  );
});

// ---------------------------------------------------------------------------
// 2. Responsive Image Sizing (PERF-008)
// ---------------------------------------------------------------------------
test('migrated WebP pairs with explicit DB metadata use slot-accurate card and detail sizes matching dynamic formulas', () => {
  const migratedProject = {
    id: 'concept-orchard',
    slug: 'rainbow-orchard',
    title: 'Rainbow Orchard',
    category: 'Thumbnails',
    image: '/assets/rainbow-orchard.webp',
    imageSmall: '/assets/rainbow-orchard-small.webp',
    imageWidth: 1600,
    imageHeight: 900,
    imageSmallWidth: 800
  };

  const cardAttrs = buildProjectImageAttrs(migratedProject, { context: 'card' });
  assert.equal(cardAttrs.sizes, DYNAMIC_CARD_SIZES);
  assert.equal(cardAttrs.srcset, '/assets/rainbow-orchard-small.webp 800w, /assets/rainbow-orchard.webp 1600w');
  assert.equal(cardAttrs.width, 1600);
  assert.equal(cardAttrs.height, 900);
  assert.equal(cardAttrs.isDynamicResponsive, true);

  const detailAttrs = buildProjectImageAttrs(migratedProject, { context: 'detail' });
  assert.equal(detailAttrs.sizes, DYNAMIC_DETAIL_SIZES);
  assert.equal(detailAttrs.srcset, '/assets/rainbow-orchard-small.webp 800w, /assets/rainbow-orchard.webp 1600w');
  assert.equal(detailAttrs.isDynamicResponsive, true);

  // Without explicit metadata, never invent derivative filenames or srcset
  const bareLegacy = {
    id: 'legacy-orchard',
    slug: 'rainbow-orchard',
    title: 'Rainbow Orchard',
    category: 'Thumbnails',
    image: '/assets/rainbow-orchard.webp'
  };
  assert.equal(buildProjectImageAttrs(bareLegacy, { context: 'card' }).srcset, '');
  assert.equal(buildProjectImageAttrs(bareLegacy, { context: 'detail' }).srcset, '');

  const cardHtml = renderProjectCard(migratedProject, 0);
  assert.ok(cardHtml.includes(`sizes="${DYNAMIC_CARD_SIZES}"`));
});

test('dynamic pairs preserve responsive metadata and legacy single / HTTPS images never fabricate srcset', () => {
  const dynProject = {
    image: '/media/11111111-1111-4111-8111-111111111111.webp',
    imageSmall: '/media/22222222-2222-4222-8222-222222222222.webp',
    imageWidth: 1600,
    imageHeight: 2400,
    imageSmallWidth: 800
  };
  const dynDet = buildProjectImageAttrs(dynProject, { context: 'detail' });
  assert.equal(dynDet.isDynamicResponsive, true);
  assert.equal(dynDet.sizes, DYNAMIC_DETAIL_SIZES);
  assert.equal(dynDet.width, 1600);
  assert.equal(dynDet.height, 2400);

  const singleManaged = { image: '/media/33333333-3333-4333-8333-333333333333.webp' };
  const singleAttrs = buildProjectImageAttrs(singleManaged, { context: 'detail' });
  assert.equal(singleAttrs.srcset, '');
  assert.equal(singleAttrs.isDynamicResponsive, false);

  const externalHttps = { image: 'https://cdn.example.com/hero.webp' };
  const extAttrs = buildProjectImageAttrs(externalHttps, { context: 'detail' });
  assert.equal(extAttrs.srcset, '');
  assert.equal(extAttrs.isDynamicResponsive, false);
});

// ---------------------------------------------------------------------------
// 3. Project Hydration Reservation Lifecycle (PERF-006)
// ---------------------------------------------------------------------------
function makeProjectRoot() {
  const makeEl = (id) => {
    const classes = new Set();
    const styleProps = new Map();
    return {
      id,
      hidden: id === 'project-error-host',
      innerHTML: '',
      dataset: {},
      style: {
        setProperty: (k, v) => styleProps.set(k, v),
        getPropertyValue: (k) => styleProps.get(k) || '',
        removeProperty: (k) => styleProps.delete(k)
      },
      classList: {
        add: (...n) => n.forEach((x) => classes.add(x)),
        remove: (...n) => n.forEach((x) => classes.delete(x)),
        contains: (x) => classes.has(x),
        toggle: (x, force) => {
          if (force === undefined) {
            if (classes.has(x)) { classes.delete(x); return false; }
            classes.add(x); return true;
          }
          if (force) classes.add(x); else classes.delete(x);
          return Boolean(force);
        }
      },
      querySelector: () => null,
      addEventListener: () => {}
    };
  };
  const els = new Map([
    ['project-main', makeEl('project-main')],
    ['project-error-host', makeEl('project-error-host')],
    ['project-intro-wrap', makeEl('project-intro-wrap')],
    ['project-showcase', makeEl('project-showcase')],
    ['project-media', makeEl('project-media')],
    ['project-story', makeEl('project-story')],
    ['explore-grid', makeEl('explore-grid')]
  ]);
  const docEl = { classList: makeEl('html').classList };
  return {
    els,
    documentElement: docEl,
    getElementById: (id) => els.get(id) || null,
    querySelector: (sel) => els.get(sel.replace(/^#/, '')) || null
  };
}

test('renderProject manages empty related-state reservation, known aspect-ratio style, error/not-found cleanup, and unmount reset', () => {
  const root = makeProjectRoot();
  const sample = {
    id: 'p1',
    slug: 'p1',
    title: 'Portrait Study',
    category: 'Thumbnails',
    description: 'Tall portrait project.',
    image: '/media/11111111-1111-4111-8111-111111111111.webp',
    imageSmall: '/media/22222222-2222-4222-8222-222222222222.webp',
    imageWidth: 1600,
    imageHeight: 2400,
    imageSmallWidth: 800,
    video: ''
  };
  const other = {
    id: 'p2',
    slug: 'p2',
    title: 'Other Project',
    category: 'Thumbnails',
    description: 'Other',
    image: '/assets/cat-battle.webp',
    video: ''
  };

  // 1. Zero related projects sets data-related-state="empty" (avoids blank reservation box)
  renderProject(sample, [sample], { root, trackView: false });
  assert.equal(root.els.get('explore-grid').dataset.relatedState, 'empty');
  assert.equal(root.els.get('explore-grid').innerHTML, '');
  assert.equal(root.els.get('project-media').dataset.hasRatio, 'true');
  assert.equal(root.els.get('project-media').style.getPropertyValue('--project-media-ar'), '1600 / 2400');
  assert.ok(root.els.get('project-media').innerHTML.includes('style="aspect-ratio: 1600 / 2400;"'));

  // 2. Rendering with related project clears data-related-state
  renderProject(sample, [sample, other], { root, trackView: false });
  assert.equal(root.els.get('explore-grid').dataset.relatedState, undefined);
  assert.ok(root.els.get('explore-grid').innerHTML.includes('Other Project'));

  // 3. Unknown-dimension legacy single image omits forced inline aspect-ratio and clears data-has-ratio
  renderProject({
    id: 'p3',
    slug: 'p3',
    title: 'Legacy Single',
    category: 'Thumbnails',
    description: 'No dimensions stored.',
    image: '/media/33333333-3333-4333-8333-333333333333.webp',
    video: ''
  }, [sample], { root, trackView: false });
  assert.equal(root.els.get('project-media').dataset.hasRatio, undefined);
  assert.equal(root.els.get('project-media').style.getPropertyValue('--project-media-ar'), '');
  assert.ok(!root.els.get('project-media').innerHTML.includes('style="aspect-ratio:'));

  // 4. Error state and not-found hide main content cleanly; clear restores
  renderErrorState(root, { message: 'Offline' });
  assert.equal(root.els.get('project-main').classList.contains('has-project-error'), true);
  clearProjectErrorState(root);
  assert.equal(root.els.get('project-main').classList.contains('has-project-error'), false);

  renderNotFound(root);
  assert.equal(root.els.get('project-main').classList.contains('has-project-not-found'), true);

  // 5. Repeated navigation + unmount clears relatedState cleanly
  renderProject(sample, [sample], { root, trackView: false });
  assert.equal(root.els.get('explore-grid').dataset.relatedState, 'empty');
  unmountProject({ root });
  assert.equal(root.els.get('explore-grid').dataset.relatedState, undefined);
  assert.equal(root.els.get('project-main').classList.contains('has-project-not-found'), false);
});

test('project.html empty hydration containers have zero whitespace/comments so CSS :empty matches pre-hydration', () => {
  const html = fs.readFileSync(path.join(repoRoot, 'public/work/project.html'), 'utf8');
  for (const id of ['project-intro-wrap', 'project-media', 'project-story', 'explore-grid']) {
    const re = new RegExp(`id="${id}"></`);
    assert.ok(re.test(html), `#${id} must be strictly empty pre-hydration for CSS :empty reservation`);
  }
  const css = fs.readFileSync(path.join(repoRoot, 'public/css/pages/project.css'), 'utf8');
  assert.ok(css.includes('.project-intro:empty'));
  assert.ok(css.includes('.project-large-media:empty'));
  assert.ok(css.includes('#explore-grid:empty:not([data-related-state="empty"])'));
  assert.ok(css.includes('#explore-grid[data-related-state="empty"]'));
});
