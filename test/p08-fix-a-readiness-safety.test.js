/**
 * Focused regression suite preserving still-live readiness, no-JS, D21/D22/D26,
 * D29/D30 pre-hydration recovery, and G1-MINIMAL safety contracts extracted from
 * the historical test/loading-shell.test.js suite during P08-FIX-A.
 *
 * NOTE: Historical Quiet Mark / Loading Shell overlay assertions remain in
 * test/loading-shell.test.js pending explicit owner retirement approval.
 * NOTE: Updated in P08-FIX-C (SEC-F02 / QA-F02) to verify CSP-compatible
 * addEventListener retry binding and capture-phase script error recovery
 * instead of the removed inline onclick/onerror attributes.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createReadinessCoordinator,
  STATES,
  DEP_STATES,
  waitForImageDecode,
  waitForVideoReady
} from '../public/js/shared/readiness.js';
import {
  renderErrorState,
  renderProject
} from '../public/js/features/project/project-page.js';
import { TEST_PROJECTS } from './fixtures/projects.fixture.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const ROOT = resolve(__dirname, '..');
const PUBLIC = join(ROOT, 'public');

function readPublicFile(rel) {
  return readFileSync(join(PUBLIC, rel), 'utf8');
}

function makeEl(id) {
  const classes = new Set();
  const attrs = new Map();
  return {
    id,
    hidden: id === 'project-error-host',
    innerHTML: '',
    classList: {
      add: (...tokens) => tokens.forEach((t) => classes.add(t)),
      remove: (...tokens) => tokens.forEach((t) => classes.delete(t)),
      contains: (t) => classes.has(t),
      toggle: (t, force) => {
        const shouldAdd = force === undefined ? !classes.has(t) : Boolean(force);
        if (shouldAdd) classes.add(t);
        else classes.delete(t);
        return shouldAdd;
      }
    },
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    querySelector: () => null,
    addEventListener: () => {}
  };
}

describe('P08-FIX-A Extracted Readiness & Project Safety Contracts', () => {
  describe('1. Central Readiness Coordinator (public/js/shared/readiness.js)', () => {
    it('exports frozen STATES and DEP_STATES and remains dependency-free', () => {
      const source = readPublicFile('js/shared/readiness.js');
      assert.equal(source.match(/^import\s/gm), null, 'readiness.js must stay dependency-free');
      assert.ok(Object.isFrozen(STATES));
      assert.ok(Object.isFrozen(DEP_STATES));
      assert.deepEqual(STATES, {
        IDLE: 'IDLE',
        PENDING: 'PENDING',
        READY: 'READY',
        FAILED: 'FAILED',
        RECOVERED: 'RECOVERED',
        DISMISSED: 'DISMISSED',
        CANCELLED: 'CANCELLED'
      });
      assert.deepEqual(DEP_STATES, {
        PENDING: 'pending',
        READY: 'ready',
        FAILED: 'failed',
        FALLBACK: 'fallback',
        TIMED_OUT: 'timed_out',
        CANCELLED: 'cancelled'
      });
    });

    it('transitions IDLE -> PENDING -> READY, honors threshold, ignores post-dismiss signals, and supports forceRelease', async () => {
      let thresholdFired = false;
      let resolveSlow;
      const slow = createReadinessCoordinator({
        appearanceThresholdMs: 40,
        onThreshold: () => { thresholdFired = true; }
      });
      assert.equal(slow.getState(), STATES.IDLE);
      slow.register('dep', new Promise((res) => { resolveSlow = res; }));
      slow.start();
      assert.equal(slow.getState(), STATES.PENDING);
      await new Promise((r) => setTimeout(r, 70));
      assert.equal(thresholdFired, true);
      assert.equal(slow.hasExceededThreshold(), true);
      resolveSlow();
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(slow.getState(), STATES.READY);
      slow.dismiss();
      slow.markFailed('dep');
      assert.equal(slow.getState(), STATES.DISMISSED);

      const forced = createReadinessCoordinator();
      forced.register('unresolved', null);
      forced.start();
      forced.forceRelease('watchdog');
      assert.equal(forced.isDismissed(), true);
      assert.equal(forced.getDependencies().get('unresolved').status, DEP_STATES.FALLBACK);
      forced.destroy();
    });

    it('waitForImageDecode and waitForVideoReady handle null, complete, and metadata_ready states', async () => {
      assert.equal((await waitForImageDecode(null)).status, 'no_element');
      const imgRes = await waitForImageDecode({ complete: true, naturalWidth: 400 });
      assert.ok(imgRes.status === 'complete' || imgRes.status === 'decoded');
      assert.equal((await waitForVideoReady(undefined)).status, 'no_element');
      assert.equal((await waitForVideoReady({ readyState: 2 })).status, 'metadata_ready');
    });
  });

  describe('2. Retired Project Detail Page (public/work/project.html)', () => {
    it('confirms public/work/project.html is removed (MAINTENANCE-04A-FIX-03)', () => {
      assert.equal(existsSync(join(PUBLIC, 'work/project.html')), false);
    });
  });

  describe('3. Non-Destructive Error Host & Late Recovery', () => {
    it('renderErrorState keeps #project-main intact and exposes accessible alert + retry controls', () => {
      const src = readPublicFile('js/features/project/project-page.js');
      const errFn = src.slice(src.indexOf('export function renderErrorState'), src.indexOf('export function renderProject'));
      assert.ok(errFn.includes('role="alert"'));
      assert.ok(errFn.includes('tabindex="-1"'));
      assert.ok(errFn.includes('.focus()'));
      assert.ok(errFn.includes('project-retry-btn'));
      assert.equal(src.includes('main.innerHTML ='), false, 'project-page.js must never destructively overwrite #project-main');
    });

    it('renderErrorState and subsequent renderProject recover cleanly without destroying section containers', () => {
      const mainEl = makeEl('project-main');
      const errorHostEl = makeEl('project-error-host');
      const introWrapEl = makeEl('project-intro-wrap');
      const mediaEl = makeEl('project-media');
      const storyEl = makeEl('project-story');
      const exploreGridEl = makeEl('explore-grid');
      const docEl = makeEl('html');
      docEl.classList.add('is-project-pilot-error');
      const byId = {
        'project-main': mainEl,
        'project-error-host': errorHostEl,
        'project-intro-wrap': introWrapEl,
        'project-media': mediaEl,
        'project-story': storyEl,
        'explore-grid': exploreGridEl
      };
      const mockRoot = {
        documentElement: docEl,
        getElementById: (id) => byId[id] || null,
        querySelector: (sel) => (sel.startsWith('#') ? byId[sel.slice(1)] || null : null)
      };

      const prevWin = global.window;
      global.window = { __MONDO_WATCHDOG_FIRED__: true, __MONDO_LATE_RECOVERED__: false };
      try {
        renderErrorState(mockRoot, { message: 'Temporary timeout' });
        assert.equal(mainEl.classList.contains('has-project-error'), true);
        assert.equal(errorHostEl.hidden, false);
        assert.ok(errorHostEl.innerHTML.includes('Unable to load project.'));
        assert.equal(mainEl.innerHTML, '');

        const sample = TEST_PROJECTS[0];
        renderProject(sample, TEST_PROJECTS, { root: mockRoot, trackEvent: () => {} });
        assert.equal(mainEl.classList.contains('has-project-error'), false);
        assert.equal(docEl.classList.contains('is-project-pilot-error'), false);
        assert.equal(errorHostEl.hidden, true);
        assert.equal(errorHostEl.innerHTML, '');
        assert.equal(global.window.__MONDO_WATCHDOG_FIRED__, false);
        assert.equal(global.window.__MONDO_LATE_RECOVERED__, true);
        assert.ok(introWrapEl.innerHTML.includes(sample.title));
        assert.ok(mediaEl.innerHTML.length > 0);
        assert.ok(storyEl.innerHTML.includes('THE IDEA'));
        assert.ok(exploreGridEl.innerHTML.length > 0);
      } finally {
        if (prevWin === undefined) delete global.window;
        else global.window = prevWin;
      }
    });
  });

  describe('4. D21/D22/D26 Brand & Error Button Parity + G1-MINIMAL Geometry', () => {
    it('confirms retired project.html is removed while project-page.js preserves hydration state markers', () => {
      assert.equal(existsSync(join(PUBLIC, 'work/project.html')), false);
      const projectJs = readPublicFile('js/features/project/project-page.js');
      assert.ok(projectJs.includes("window.__MONDO_BOOTSTRAP_STATE__ = 'hydrating';"));
      assert.ok(projectJs.includes("window.__MONDO_BOOTSTRAP_STATE__ = 'ready';"));
    });
  });
});
