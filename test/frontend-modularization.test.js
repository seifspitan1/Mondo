import { test } from 'node:test';
import assert from 'node:assert/strict';

// Canonical backend defaults vs browser-safe client defaults
import { defaultSettings as serverSettings } from '../lib/defaults.js';
import { defaultSettings as clientSettings } from '../public/js/shared/defaults.js';
import { TEST_PROJECTS as clientProjects } from './fixtures/projects.fixture.js';

// Shared utilities
import { escapeHtml } from '../public/js/shared/dom.js';
import { icons } from '../public/js/shared/icons.js';
import { mondoMark, sectionSignature } from '../public/js/shared/brand.js';

// Feature modules
import { renderProjectCard } from '../public/js/features/work/card.js';
import { filterProjects, renderWorkEmptyState } from '../public/js/features/work/filter.js';
import { formatProjectCount } from '../public/js/features/work/work-page.js';
import { renderPackageCard, renderPackagesHtml } from '../public/js/features/packages/package-toggle.js';
import { getSlugFromPath } from '../public/js/features/project/project-page.js';

// Re-exported root modules (backward compatibility check)
import * as siteEntry from '../public/js/site.js';
import * as iconsEntry from '../public/js/icons.js';
import * as brandEntry from '../public/js/brand.js';
import * as apiEntry from '../public/js/api.js';
import * as homeEntry from '../public/js/home.js';
import * as workEntry from '../public/js/work.js';
import * as projectEntry from '../public/js/project.js';
import * as introEntry from '../public/js/intro.js';

// =============================================================================
// 1. DATA SYNCHRONIZATION & PARITY INTEGRITY
// =============================================================================

test('browser client defaults maintain 100% parity with canonical lib/defaults.js', () => {
  // Verifies that public/js/shared/defaults.js and lib/defaults.js never drift (projects are DB-only post P06-FIX-C)
  assert.equal(clientSettings.packages.length, serverSettings.packages.length);
  assert.deepEqual(clientSettings.packages, serverSettings.packages, 'Packages must be identical');
  assert.deepEqual(clientSettings.services, serverSettings.services, 'Services must be identical');
  assert.deepEqual(clientSettings.faqs, serverSettings.faqs, 'FAQs must be identical');
  assert.equal(clientSettings.tagline, serverSettings.tagline);
});

// =============================================================================
// 2. ROOT BACKWARD COMPATIBILITY ENTRY POINTS
// =============================================================================

test('root entry points re-export all legacy symbols required by admin and consumers', () => {
  assert.equal(typeof siteEntry.escapeHtml, 'function');
  assert.equal(typeof siteEntry.renderProjectCard, 'function');
  assert.equal(typeof siteEntry.initNavigation, 'function');

  assert.equal(typeof iconsEntry.icons, 'object');
  assert.equal(typeof iconsEntry.icons.arrowUpRight, 'function');
  assert.equal(typeof iconsEntry.icons.spinner, 'function');

  assert.equal(typeof brandEntry.mondoMark, 'function');
  assert.equal(typeof brandEntry.sectionSignature, 'function');

  assert.equal(typeof apiEntry.loadPublicContent, 'function');
  assert.equal(apiEntry.submitEnquiry, undefined);
  assert.equal(apiEntry.updateEnquiryStatus, undefined);
  assert.equal(apiEntry.deleteEnquiry, undefined);
  assert.equal(typeof apiEntry.track, 'function');
  assert.equal(typeof apiEntry.checkSession, 'function');

  assert.equal(typeof homeEntry.initHome, 'function');
  assert.equal(typeof workEntry.initWorkPage, 'function');
  assert.equal(typeof projectEntry.initProjectPage, 'function');
  assert.equal(typeof introEntry.initIntro, 'function');
});

// =============================================================================
// 3. SHARED DOM UTILITIES & ICONS
// =============================================================================

test('escapeHtml handles all dangerous characters and edge cases cleanly', () => {
  assert.equal(escapeHtml('<script>alert("xss")</script>'), '&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
  assert.equal(escapeHtml(`' or 1=1;--`), '&#039; or 1=1;--');
  assert.equal(escapeHtml('&amp; & < >'), '&amp;amp; &amp; &lt; &gt;');
  assert.equal(escapeHtml(null), '');
  assert.equal(escapeHtml(undefined), '');
  assert.equal(escapeHtml(''), '');
  assert.equal(escapeHtml(0), '0');
  assert.equal(escapeHtml(false), 'false');
});

test('icons object produces valid well-formed SVGs with correct dimensions and class attributes', () => {
  const iconNames = [
    'arrowUpRight', 'arrowDownRight', 'arrowLeft', 'menu', 'close',
    'check', 'play', 'image', 'clapperboard', 'chart', 'plus',
    'mail', 'folderOpen', 'layers', 'settings', 'trash',
    'chevronDown', 'upload', 'save', 'spinner'
  ];
  assert.equal(icons.inbox, undefined);

  for (const name of iconNames) {
    assert.equal(typeof icons[name], 'function', `Icon ${name} should be a function`);
    const svg = icons[name](24, 'custom-test-cls');
    assert.match(svg, /^<svg/);
    assert.match(svg, /<\/svg>$/);
    assert.match(svg, /width="24"/);
    assert.match(svg, /custom-test-cls/);
  }
});

test('brand module produces authentic mark markup with expected classes and ARIA attributes', () => {
  const mark = mondoMark('compact');
  assert.match(mark, /class="mondo-mark mondo-mark--compact"/);
  assert.match(mark, /aria-hidden="true"/);
  assert.match(mark, /src="\/assets\/mondo-mark\.webp"/);

  const sig = sectionSignature();
  assert.match(sig, /class="section-signature"/);
  assert.match(sig, /mondo-mark--signature/);

  const persistent = mondoMark('persistent', { decorative: false });
  assert.match(persistent, /alt="MONDO"/);
});

// =============================================================================
// 4. WORK PORTFOLIO & CARD GENERATION
// =============================================================================

test('renderProjectCard generates eager/lazy loading, concept tags, and video badges', () => {
  const p1 = clientProjects[0]; // rainbow-orchard, concept, no video
  const card1 = renderProjectCard(p1, 0);
  assert.match(card1, /href="\/work\/rainbow-orchard"/);
  assert.match(card1, /loading="eager"/);
  assert.doesNotMatch(card1, /class="concept-label"/);
  assert.match(card1, /Game thumbnail/);
  assert.match(card1, /srcset="\/assets\/rainbow-orchard-small\.webp 800w, \/assets\/rainbow-orchard\.webp 1600w"/);

  // 4th card should be lazy
  const card4 = renderProjectCard(p1, 3);
  assert.match(card4, /loading="lazy"/);

  // Video card badge test
  const videoProject = {
    id: 'test-video',
    slug: 'trailer-project',
    title: 'Trailer Project',
    category: 'Trailers',
    image: 'https://example.com/cover.webp',
    video: 'https://example.com/trailer.mp4',
    concept: false
  };
  const videoCard = renderProjectCard(videoProject, 0);
  assert.match(videoCard, /class="video-label"/);
  assert.match(videoCard, /Watch trailer/);
  assert.match(videoCard, /Game trailer/);
  assert.doesNotMatch(videoCard, /class="concept-label"/);
});

test('filterProjects correctly filters by category and enforces slice limits', () => {
  const all = filterProjects(clientProjects, 'All');
  assert.equal(all.length, 5);

  const thumbnailsOnly = filterProjects(clientProjects, 'Thumbnails');
  assert.equal(thumbnailsOnly.length, 5);

  const trailersOnly = filterProjects(clientProjects, 'Trailers');
  assert.equal(trailersOnly.length, 0);

  const limited = filterProjects(clientProjects, 'All', 3);
  assert.equal(limited.length, 3);
  assert.equal(limited[0].slug, clientProjects[0].slug);

  const empty = filterProjects(null, 'All');
  assert.deepEqual(empty, []);
});

test('renderWorkEmptyState generates contextual copy and #contact-mondo CTA for trailers vs generic', () => {
  const trailerEmpty = renderWorkEmptyState('Trailers');
  assert.match(trailerEmpty, /Something worth pressing play on\./);
  assert.match(trailerEmpty, /Trailer projects will appear here/);
  assert.doesNotMatch(trailerEmpty, /href="\/start|data-cta-inert/);
  assert.match(trailerEmpty, /<a class="text-link" href="\/#contact-mondo">/);

  const genericEmpty = renderWorkEmptyState('Campaigns');
  assert.match(genericEmpty, /No projects in this category yet\./);
  assert.match(genericEmpty, /New creative projects will appear here/);
});

test('formatProjectCount formats numbers with two-digit zero padding', () => {
  assert.equal(formatProjectCount(5), '05 creative projects');
  assert.equal(formatProjectCount(12), '12 creative projects');
  assert.equal(formatProjectCount(0), '00 creative projects');
  assert.equal(formatProjectCount(null), '00 creative projects');
});

// =============================================================================
// 5. PACKAGES & PRICING
// =============================================================================

test('renderPackageCard renders highlighted badges, #contact-mondo CTA controls, and cadence', () => {
  const launchPack = clientSettings.packages.find((p) => p.id === 'launch');
  assert.ok(launchPack);

  const html = renderPackageCard(launchPack, 1, false);
  assert.match(html, /class="package-card highlighted"/);
  assert.doesNotMatch(html, /0[123] \/ PROJECT/);
  assert.match(html, /READY TO LAUNCH/);
  assert.doesNotMatch(html, /href="\/start|data-cta-inert/);
  assert.match(html, /<a class="button " href="#contact-mondo">/);
  assert.match(html, /Let’s talk LAUNCH/);

  const monthlyPack = clientSettings.packages.find((p) => p.id === 'loop');
  assert.ok(monthlyPack);
  const monthlyHtml = renderPackageCard(monthlyPack, 0, true);
  assert.doesNotMatch(monthlyHtml, /0[123] \/ ONGOING/);
  assert.doesNotMatch(monthlyHtml, /href="\/start/);
  assert.match(monthlyHtml, /Let’s talk LOOP/);

  const monthlySecond = clientSettings.packages.find((p) => p.id === 'plus');
  assert.ok(monthlySecond);
  const monthlySecondHtml = renderPackageCard(monthlySecond, 1, true);
  assert.doesNotMatch(monthlySecondHtml, /0[123] \/ ONGOING/);
  assert.match(monthlySecondHtml, /KEEP THE MOMENTUM/);
  assert.doesNotMatch(monthlySecondHtml, /display\s*:\s*none|visibility\s*:\s*hidden/i);
});

test('renderPackagesHtml correctly filters monthly vs one-off packages', () => {
  const oneOffHtml = renderPackagesHtml(clientSettings.packages, false);
  assert.match(oneOffHtml, /MONDO LAB/);
  assert.match(oneOffHtml, /MONDO LAUNCH/);
  assert.match(oneOffHtml, /YOUR NEXT MOVE/);
  assert.doesNotMatch(oneOffHtml, /0[123] \/ PROJECT|\/ PROJECT/);
  assert.match(oneOffHtml, /READY TO LAUNCH/);
  assert.doesNotMatch(oneOffHtml, /display\s*:\s*none|visibility\s*:\s*hidden/i);
  assert.doesNotMatch(oneOffHtml, /MONDO LOOP/);

  const monthlyHtml = renderPackagesHtml(clientSettings.packages, true);
  assert.match(monthlyHtml, /MONDO LOOP/);
  assert.match(monthlyHtml, /MONDO PLUS/);
  assert.match(monthlyHtml, /MONDO STUDIO/);
  assert.doesNotMatch(monthlyHtml, /0[123] \/ ONGOING|\/ ONGOING/);
  assert.match(monthlyHtml, /KEEP THE MOMENTUM/);
  assert.doesNotMatch(monthlyHtml, /display\s*:\s*none|visibility\s*:\s*hidden/i);
  assert.doesNotMatch(monthlyHtml, /MONDO LAB/);
});

// =============================================================================
// 6. PROJECT DETAIL SLUG RESOLUTION
// =============================================================================

test('getSlugFromPath extracts slug from URL pathname or query parameters', () => {
  assert.equal(getSlugFromPath('/work/rainbow-orchard', ''), 'rainbow-orchard');
  assert.equal(getSlugFromPath('/work/cat-battle/', ''), 'cat-battle');
  assert.equal(getSlugFromPath('/work', '?slug=cosmic-egg'), 'cosmic-egg');
  assert.equal(getSlugFromPath('/', '?slug=dragon-escape'), 'dragon-escape');
  assert.equal(getSlugFromPath('/work/project.html', '?slug=legendary-orchard'), 'legendary-orchard');
  assert.equal(getSlugFromPath('', ''), '');
});
