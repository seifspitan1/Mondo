import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { DYNAMIC_CARD_SIZES } from '../public/js/features/work/card.js';
import {
  MEDIA_REDIRECT_CACHE_CONTROL,
  MEDIA_ERROR_CACHE_CONTROL
} from '../api/v1/media.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

function extractCardImgTags(html) {
  return [...html.matchAll(/<div class="project-cover">\s*<img\b([^>]*)\/>/g)].map((m) => m[1]);
}

test('public/index.html contains zero static project cards and neutral loading placeholder + neutral og:image', () => {
  const html = fs.readFileSync(path.join(repoRoot, 'public/index.html'), 'utf8');
  const imgs = extractCardImgTags(html);
  assert.equal(imgs.length, 0, 'expected 0 static homepage project cards after P06-FIX-C');
  assert.equal(html.includes('class="project-card"'), false);
  assert.equal(html.includes('data-catalog-state="loading"'), true);
  assert.equal(html.includes('class="work-skeleton"'), true);
  assert.equal(html.includes('(max-width: 650px) 100vw, (max-width: 950px) 50vw, 33vw'), false);
  assert.equal(html.includes('content="https://www.mondo-studio.org/assets/film/poster-brand-mark.webp"'), true);
});

test('public/work/index.html contains zero static project cards and neutral loading placeholder + neutral og:image', () => {
  const html = fs.readFileSync(path.join(repoRoot, 'public/work/index.html'), 'utf8');
  const imgs = extractCardImgTags(html);
  assert.equal(imgs.length, 0, 'expected 0 static /work project cards after P06-FIX-C');
  assert.equal(html.includes('class="project-card"'), false);
  assert.equal(html.includes('data-catalog-state="loading"'), true);
  assert.equal(html.includes('class="work-skeleton"'), true);
  assert.equal(html.includes('(max-width: 650px) 100vw, (max-width: 950px) 50vw, 33vw'), false);
  assert.equal(html.includes('content="https://www.mondo-studio.org/assets/film/poster-brand-mark.webp"'), true);
});

test('P05-FIX-C media cache constants and project.html :empty shells remain intact', () => {
  assert.equal(MEDIA_REDIRECT_CACHE_CONTROL, 'public, max-age=60, s-maxage=300');
  assert.equal(MEDIA_ERROR_CACHE_CONTROL, 'no-store');
  const projectHtml = fs.readFileSync(path.join(repoRoot, 'public/work/project.html'), 'utf8');
  for (const id of ['project-intro-wrap', 'project-media', 'project-story', 'explore-grid']) {
    assert.ok(new RegExp(`id="${id}"></`).test(projectHtml), `#${id} must stay strictly empty`);
  }
});
