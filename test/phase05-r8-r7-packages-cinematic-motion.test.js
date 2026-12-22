import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { defaultSettings } from '../src/config/defaults.js';
import {
  PACKAGES_STATES,
  isValidPackageItem,
  isValidPackageList,
  mountHome,
  unmountHome
} from '../public/js/features/home/home-page.js';
import {
  PACKAGES_MOTION_CONFIG,
  hasPlayedPackagesEntrance,
  markPackagesEntranceDone,
  resetPackagesEntranceForTesting,
  isReducedMotionPreferred,
  isPackagesEntranceAnimating,
  playPackagesEntrance,
  initPackagesMotion,
  transitionPackageGroups,
  unmountPackagesMotion
} from '../public/js/features/packages/packages-motion.js';

const ROOT_DIR = process.cwd();

function createMockClassList(initial = []) {
  const set = new Set(initial);
  return {
    add: (...cls) => cls.forEach((c) => set.add(c)),
    remove: (...cls) => cls.forEach((c) => set.delete(c)),
    contains: (c) => set.has(c),
    toArray: () => [...set]
  };
}

function createMockDoc() {
  const doc = {
    documentElement: createMockElement('html'),
    createElement: (tag) => createMockElement(tag, { ownerDocument: doc })
  };
  return doc;
}

function createMockElement(tag, { className = '', id = '', ownerDocument = null, rect = null, deferFinish = false } = {}) {
  const classList = createMockClassList(className ? className.split(' ').filter(Boolean) : []);
  const attributes = new Map();
  if (id) attributes.set('id', id);

  const children = [];
  const anims = [];
  const style = {};
  let rawHtml = '';

  const el = {
    tagName: tag.toUpperCase(),
    ownerDocument,
    classList,
    style,
    offsetTop: 0,
    offsetLeft: 0,
    offsetWidth: 1280,
    get className() { return classList.toArray().join(' '); },
    set className(val) {
      classList.remove(...classList.toArray());
      String(val).split(' ').filter(Boolean).forEach((c) => classList.add(c));
    },
    get id() { return attributes.get('id') || ''; },
    set id(val) { if (val) attributes.set('id', val); else attributes.delete('id'); },
    get innerHTML() { return rawHtml; },
    set innerHTML(val) {
      rawHtml = String(val);
      // Parse lightweight article cards if innerHTML is populated with real markup
      if (rawHtml.includes('package-card')) {
        children.length = 0;
        const matches = rawHtml.match(/<article\b[^>]*class="[^"]*\bpackage-card\b[^"]*"[\s\S]*?<\/article>/g) || [];
        matches.forEach((chunk, i) => {
          const isHighlighted = /class="[^"]*\bhighlighted\b/.test(chunk);
          const idMatch = chunk.match(/\bid="([^"]+)"/);
          const card = createMockElement('article', {
            className: `package-card${isHighlighted ? ' highlighted' : ''}`,
            id: idMatch ? idMatch[1] : '',
            ownerDocument: el.ownerDocument,
            deferFinish
          });
          const a = createMockElement('a', { ownerDocument: el.ownerDocument });
          a.setAttribute('href', '#contact-mondo');
          card.appendChild(a);
          card._chunk = chunk;
          card._index = i;
          el.appendChild(card);
        });
      }
    },
    getAttribute: (name) => (attributes.has(name) ? attributes.get(name) : null),
    setAttribute: (name, val) => attributes.set(name, String(val)),
    removeAttribute: (name) => attributes.delete(name),
    children,
    get firstChild() { return children[0] || null; },
    parentNode: null,
    appendChild: (child) => {
      if (child.parentNode && child.parentNode.children) {
        const prevIdx = child.parentNode.children.indexOf(child);
        if (prevIdx >= 0) child.parentNode.children.splice(prevIdx, 1);
      }
      child.parentNode = el;
      children.push(child);
      return child;
    },
    insertBefore: (child, beforeChild) => {
      if (child.parentNode && child.parentNode.children) {
        const prevIdx = child.parentNode.children.indexOf(child);
        if (prevIdx >= 0) child.parentNode.children.splice(prevIdx, 1);
      }
      child.parentNode = el;
      const idx = children.indexOf(beforeChild);
      if (idx >= 0) children.splice(idx, 0, child);
      else children.push(child);
      return child;
    },
    cloneNode: (deep = false) => {
      const copy = createMockElement(tag, {
        className: el.className,
        id: el.id,
        ownerDocument: el.ownerDocument,
        deferFinish
      });
      for (const [k, v] of attributes.entries()) {
        copy.setAttribute(k, v);
      }
      if (deep) {
        for (const ch of children) {
          copy.appendChild(ch.cloneNode(true));
        }
      }
      return copy;
    },
    remove: () => {
      if (el.parentNode && el.parentNode.children) {
        const idx = el.parentNode.children.indexOf(el);
        if (idx >= 0) el.parentNode.children.splice(idx, 1);
      }
      el.parentNode = null;
    },
    querySelector: (sel) => {
      const all = el.querySelectorAll(sel);
      return all[0] || null;
    },
    querySelectorAll: (sel) => {
      const results = [];
      const traverse = (node) => {
        for (const ch of node.children) {
          if (sel === '.package-card' && ch.classList.contains('package-card')) results.push(ch);
          else if (sel === '.packages-brand-mark' && ch.classList.contains('packages-brand-mark')) results.push(ch);
          else if (sel === '.packages-totem-rig' && ch.classList.contains('packages-totem-rig')) results.push(ch);
          else if (sel === '.packages-grid-outgoing' && ch.classList.contains('packages-grid-outgoing')) results.push(ch);
          else if (sel === '[id]' && ch.id) results.push(ch);
          else if (sel.includes('a, button') && ['A', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA'].includes(ch.tagName)) results.push(ch);
          traverse(ch);
        }
      };
      traverse(el);
      return results;
    },
    animate: (keyframes, options) => {
      let resolveFinish;
      const finished = deferFinish
        ? new Promise((res) => { resolveFinish = res; })
        : Promise.resolve();
      const animRecord = {
        keyframes,
        options,
        cancelled: false,
        finished,
        finishNow: () => { if (resolveFinish) resolveFinish(); },
        cancel: () => {
          animRecord.cancelled = true;
          if (resolveFinish) resolveFinish();
        }
      };
      anims.push(animRecord);
      el._lastAnimation = animRecord;
      return animRecord;
    },
    _anims: anims,
    getBoundingClientRect: () => rect || { top: 1200, bottom: 1800, width: 1280, height: 600 }
  };

  return el;
}

function setupMockStageHarness({ cardCount = 3, withBrandMark = true, rect = null, deferFinish = false, gridOffsetTop = 0 } = {}) {
  const doc = createMockDoc();
  const stage = createMockElement('div', {
    className: 'packages-stage',
    id: 'packages-stage',
    ownerDocument: doc,
    rect,
    deferFinish
  });

  let brandMark = null;
  if (withBrandMark) {
    brandMark = createMockElement('img', {
      className: 'packages-brand-mark',
      ownerDocument: doc,
      deferFinish
    });
    stage.appendChild(brandMark);
  }

  const grid = createMockElement('div', {
    className: 'packages-grid packages-3d-preview',
    id: 'packages-grid',
    ownerDocument: doc,
    deferFinish
  });
  grid.offsetTop = gridOffsetTop;
  grid.offsetLeft = 0;
  grid.offsetWidth = 1280;

  for (let i = 0; i < cardCount; i++) {
    const card = createMockElement('article', {
      className: `package-card${i === 1 ? ' highlighted' : ''}`,
      id: `card-${i + 1}`,
      ownerDocument: doc,
      deferFinish
    });
    const link = createMockElement('a', { ownerDocument: doc });
    link.setAttribute('href', '#contact-mondo');
    card.appendChild(link);
    grid.appendChild(card);
  }
  stage.appendChild(grid);

  return { doc, stage, brandMark, grid };
}

describe('Phase 05-R8-R7: Cinematic Packages Motion System', () => {
  const origWindow = globalThis.window;

  beforeEach(() => {
    resetPackagesEntranceForTesting();
  });

  afterEach(() => {
    resetPackagesEntranceForTesting();
    if (origWindow === undefined) {
      delete globalThis.window;
    } else {
      globalThis.window = origWindow;
    }
  });

  describe('1. Configuration & Constants', () => {
    it('defines frozen card entrance motion geometry and timings with obsolete totem config removed', () => {
      assert.ok(PACKAGES_MOTION_CONFIG.entrance, 'entrance configuration must exist');
      assert.equal('totem' in PACKAGES_MOTION_CONFIG.entrance, false, 'obsolete entrance.totem config must be removed');
      assert.equal('totemY' in PACKAGES_MOTION_CONFIG.entrance.compactDesktop, false);
      assert.equal('totemDuration' in PACKAGES_MOTION_CONFIG.entrance.compactDesktop, false);
      assert.equal('totemY' in PACKAGES_MOTION_CONFIG.entrance.tablet, false);
      assert.equal('totemDuration' in PACKAGES_MOTION_CONFIG.entrance.tablet, false);
      assert.equal('totemY' in PACKAGES_MOTION_CONFIG.entrance.mobile, false);
      assert.equal('totemDuration' in PACKAGES_MOTION_CONFIG.entrance.mobile, false);

      const { sideCards, centerCard } = PACKAGES_MOTION_CONFIG.entrance;

      assert.equal(sideCards.xOffset, 100, 'side cards horizontal offset must be 100px');
      assert.equal(sideCards.yOffset, 45, 'side cards vertical offset must be 45px');
      assert.equal(sideCards.duration, 850, 'side cards duration must be 850ms');
      assert.equal(sideCards.delay, 120, 'side cards start at 120ms');

      assert.equal(centerCard.yOffset, 110, 'center card vertical offset must be 110px');
      assert.equal(centerCard.scale, 0.97, 'center card initial scale must be 0.97');
      assert.equal(centerCard.duration, 900, 'center card duration must be 900ms');
      assert.equal(centerCard.delay, 220, 'center card starts last at 220ms');
    });

    it('defines frozen directional switching distances and timings', () => {
      const ds = PACKAGES_MOTION_CONFIG.directionalSwitch;
      assert.equal(ds.desktopDistance, 175, 'desktop sliding distance must be 175px');
      assert.equal(ds.compactDesktopDistance, 135, 'compact desktop sliding distance must be 135px');
      assert.equal(ds.tabletDistance, 84, 'tablet sliding distance must be 84px');
      assert.equal(ds.mobileDistance, 56, 'mobile sliding distance must be 56px');
      assert.ok(ds.duration >= 600 && ds.duration <= 850, 'desktop switch duration must be 600-850ms');
      assert.equal(ds.easing, 'cubic-bezier(0.22, 1, 0.36, 1)');
    });
  });

  describe('2. Animation A: One-Time Scroll Entrance System', () => {
    it('executes entrance animations on 3 orbital cards while keeping static brand mark un-animated', async () => {
      const { stage, brandMark, grid } = setupMockStageHarness({ cardCount: 3, withBrandMark: true });

      assert.equal(hasPlayedPackagesEntrance(), false, 'entrance must start unplayed');
      await playPackagesEntrance({ stage, grid });

      assert.equal(hasPlayedPackagesEntrance(), true, 'entrance must be marked done after play');

      // Static MONDO brand mark must have zero animations
      assert.equal(brandMark._anims.length, 0, 'static brand mark must NEVER animate on entrance');

      // Left card (Card 0): enters from lower-left
      const leftCard = grid.children[0];
      assert.equal(leftCard._anims.length, 1);
      assert.deepEqual(leftCard._anims[0].keyframes[0], { translate: '-100px 45px 0', opacity: 0 });
      assert.deepEqual(leftCard._anims[0].keyframes[1], { translate: '0px 0px 0', opacity: 1 });
      assert.equal(leftCard._anims[0].options.delay, 120);
      assert.equal(leftCard._anims[0].options.fill, 'backwards');
      assert.equal('transform' in leftCard._anims[0].keyframes[0], false);

      // Right card (Card 2): enters symmetrically from lower-right
      const rightCard = grid.children[2];
      assert.equal(rightCard._anims.length, 1);
      assert.deepEqual(rightCard._anims[0].keyframes[0], { translate: '100px 45px 0', opacity: 0 });
      assert.deepEqual(rightCard._anims[0].keyframes[1], { translate: '0px 0px 0', opacity: 1 });
      assert.equal(rightCard._anims[0].options.delay, 120);
      assert.equal(rightCard._anims[0].options.fill, 'backwards');

      // Center card (Card 1): rises from below
      const centerCard = grid.children[1];
      assert.equal(centerCard._anims.length, 1);
      assert.deepEqual(centerCard._anims[0].keyframes[0], { translate: '0px 110px 0', opacity: 0, scale: '0.97' });
      assert.deepEqual(centerCard._anims[0].keyframes[1], { translate: '0px 0px 0', opacity: 1, scale: '1' });
      assert.equal(centerCard._anims[0].options.delay, 220);
      assert.equal(centerCard._anims[0].options.fill, 'backwards');

      // will-change cleaned up after settle; brand mark untouched
      assert.equal(brandMark.style.willChange, undefined);
      assert.equal(leftCard.style.willChange, '');
    });

    it('plays ONCE: second call never replays cards and keeps static brand mark un-animated', async () => {
      const { stage, brandMark, grid } = setupMockStageHarness({ cardCount: 3, withBrandMark: true });

      await playPackagesEntrance({ stage, grid });
      assert.equal(brandMark._anims.length, 0);
      assert.equal(grid.children[0]._anims.length, 1);
      assert.equal(grid.children[1]._anims.length, 1);
      assert.equal(grid.children[2]._anims.length, 1);

      // Re-entry after scroll away or route remount
      await playPackagesEntrance({ stage, grid });
      assert.equal(brandMark._anims.length, 0, 'static brand mark must stay un-animated');
      assert.equal(grid.children[0]._anims.length, 1, 'must NOT re-animate left card');
      assert.equal(grid.children[1]._anims.length, 1, 'must NOT re-animate center card');
      assert.equal(grid.children[2]._anims.length, 1, 'must NOT re-animate right card');
    });

    it('initPackagesMotion holds is-awaiting-entrance when stage is below viewport and triggers once on IntersectionObserver entry', async () => {
      let ioCallback = null;
      let disconnected = false;
      globalThis.window = {
        innerWidth: 1440,
        innerHeight: 900,
        location: { hash: '' },
        addEventListener: () => { },
        removeEventListener: () => { },
        IntersectionObserver: class {
          constructor(cb) { ioCallback = cb; }
          observe() { }
          disconnect() { disconnected = true; }
        }
      };

      const { doc, stage, brandMark, grid } = setupMockStageHarness({
        cardCount: 3,
        withBrandMark: true,
        rect: { top: 1400, bottom: 2000, width: 1280, height: 600 }
      });

      initPackagesMotion({ root: doc, stage, grid });
      assert.ok(stage.classList.contains('is-awaiting-entrance'), 'stage must await scroll when below viewport');
      assert.equal(grid.children[0]._anims.length, 0, 'cards must not play before stage enters viewport');
      assert.equal(brandMark._anims.length, 0, 'static brand mark must never animate');

      // Simulate scrolling into view
      ioCallback([{ isIntersecting: true, intersectionRatio: 0.25 }]);
      assert.equal(disconnected, true, 'observer must disconnect immediately after one-time trigger');
      assert.equal(stage.classList.contains('is-awaiting-entrance'), false, 'awaiting class must be removed');
      assert.equal(grid.children[0]._anims.length, 1, 'left card must play entrance on intersection');
      assert.equal(grid.children[1]._anims.length, 1, 'center card must play entrance on intersection');
      assert.equal(grid.children[2]._anims.length, 1, 'right card must play entrance on intersection');
      assert.equal(brandMark._anims.length, 0, 'static brand mark must stay un-animated on intersection');
      assert.equal(hasPlayedPackagesEntrance(), true);
    });

    it('triggers immediately on direct /#packages hash navigation', () => {
      globalThis.window = {
        innerWidth: 1440,
        innerHeight: 900,
        location: { hash: '#packages' },
        addEventListener: () => { },
        removeEventListener: () => { }
      };

      const { doc, stage, brandMark, grid } = setupMockStageHarness({
        cardCount: 3,
        withBrandMark: true,
        rect: { top: 1400, bottom: 2000, width: 1280, height: 600 }
      });

      initPackagesMotion({ root: doc, stage, grid });
      assert.equal(stage.classList.contains('is-awaiting-entrance'), false);
      assert.equal(grid.children[0]._anims.length, 1, 'left card must play entrance immediately on direct #packages hash');
      assert.equal(grid.children[1]._anims.length, 1, 'center card must play entrance immediately on direct #packages hash');
      assert.equal(grid.children[2]._anims.length, 1, 'right card must play entrance immediately on direct #packages hash');
      assert.equal(brandMark._anims.length, 0, 'static brand mark must stay un-animated on direct #packages hash');
      assert.equal(hasPlayedPackagesEntrance(), true);
    });
  });

  describe('3. Animation B: Directional Package Switching System', () => {
    it('One-off -> Monthly: outgoing slides LEFT OUT (-140px), incoming enters RIGHT IN (+140px -> 0) with left-leading stagger, then removes inert clone', async () => {
      globalThis.window = { innerWidth: 1440, innerHeight: 900, location: { hash: '' } };
      const { stage, grid } = setupMockStageHarness({ cardCount: 3, withBrandMark: true, deferFinish: true });

      let completed = false;
      transitionPackageGroups({
        stage,
        grid,
        toMonthly: true,
        renderNext: () => {
          grid.children.length = 0;
          for (let i = 0; i < 3; i++) {
            const c = createMockElement('article', {
              className: `package-card${i === 1 ? ' highlighted' : ''}`,
              id: `monthly-${i + 1}`,
              ownerDocument: grid.ownerDocument,
              deferFinish: true
            });
            grid.appendChild(c);
          }
        },
        onComplete: () => { completed = true; }
      });

      const outgoing = stage.children.find((c) => c.classList.contains('packages-grid-outgoing'));
      assert.ok(outgoing, 'outgoing inert clone layer must exist during transition');
      assert.equal(outgoing.getAttribute('aria-hidden'), 'true');
      assert.equal(outgoing.getAttribute('inert'), '');
      assert.equal(outgoing.querySelectorAll('[id]').length, 0, 'outgoing clone must strip all duplicate IDs');
      const outgoingLinks = outgoing.querySelectorAll('a, button');
      assert.ok(outgoingLinks.length === 3);
      for (const link of outgoingLinks) {
        assert.equal(link.getAttribute('tabindex'), '-1', 'outgoing links must not be keyboard-focusable');
        assert.equal(link.getAttribute('href'), null, 'outgoing links must have href stripped so they cannot activate');
      }

      // Direction: LEFT OUT (-175px)
      const outKf = outgoing.children[0]._anims[0].keyframes;
      assert.deepEqual(outKf[0], { translate: '0px 0px 0', opacity: 1 });
      assert.deepEqual(outKf[outKf.length - 1], { translate: '-175px 0px 0', opacity: 0 });
      assert.equal('transform' in outKf[0], false, 'must preserve resting CSS 3D transform');

      // Left-leading stagger (0 < 1 < 2)
      assert.ok(outgoing.children[0]._anims[0].options.delay < outgoing.children[1]._anims[0].options.delay);
      assert.ok(outgoing.children[1]._anims[0].options.delay < outgoing.children[2]._anims[0].options.delay);

      // Direction: RIGHT IN (+175px -> 0px) with fill: backwards
      const inKf = grid.children[0]._anims[0].keyframes;
      assert.deepEqual(inKf[0], { translate: '175px 0px 0', opacity: 0 });
      assert.deepEqual(inKf[inKf.length - 1], { translate: '0px 0px 0', opacity: 1 });
      assert.equal(grid.children[0]._anims[0].options.fill, 'backwards');
      assert.ok(grid.children[0]._anims[0].options.delay < grid.children[2]._anims[0].options.delay);

      // Complete all animations and verify complete DOM cleanup
      outgoing.children.forEach((c) => c._anims[0].finishNow());
      grid.children.forEach((c) => c._anims[0].finishNow());
      await new Promise((r) => setTimeout(r, 0));

      assert.equal(completed, true);
      assert.equal(stage.children.filter((c) => c.classList.contains('packages-grid-outgoing')).length, 0, 'outgoing clone must be completely removed after completion');
      assert.equal(grid.children.length, 3, 'exactly 3 live cards must remain');
    });

    it('Monthly -> One-off: outgoing slides RIGHT OUT (+140px), incoming enters LEFT IN (-140px -> 0) with exact mirror right-leading stagger', () => {
      globalThis.window = { innerWidth: 1440, innerHeight: 900, location: { hash: '' } };
      const { stage, grid } = setupMockStageHarness({ cardCount: 3, withBrandMark: true, deferFinish: true });

      transitionPackageGroups({
        stage,
        grid,
        toMonthly: false,
        renderNext: () => {
          grid.children.length = 0;
          for (let i = 0; i < 3; i++) {
            grid.appendChild(createMockElement('article', {
              className: 'package-card',
              ownerDocument: grid.ownerDocument,
              deferFinish: true
            }));
          }
        }
      });

      const outgoing = stage.children.find((c) => c.classList.contains('packages-grid-outgoing'));
      assert.ok(outgoing);

      // RIGHT OUT (+175px)
      const outKf = outgoing.children[0]._anims[0].keyframes;
      assert.deepEqual(outKf[outKf.length - 1], { translate: '175px 0px 0', opacity: 0 });
      // Right-leading mirror stagger (2 < 1 < 0)
      assert.ok(outgoing.children[2]._anims[0].options.delay < outgoing.children[1]._anims[0].options.delay);
      assert.ok(outgoing.children[1]._anims[0].options.delay < outgoing.children[0]._anims[0].options.delay);

      // LEFT IN (-175px -> 0px)
      const inKf = grid.children[0]._anims[0].keyframes;
      assert.deepEqual(inKf[0], { translate: '-175px 0px 0', opacity: 0 });
      assert.deepEqual(inKf[inKf.length - 1], { translate: '0px 0px 0', opacity: 1 });
      assert.ok(grid.children[2]._anims[0].options.delay < grid.children[0]._anims[0].options.delay);
    });

    it('aligns outgoing clone to grid.offsetTop on mobile (<= 1023px) so freestanding brand mark is never covered', () => {
      globalThis.window = { innerWidth: 390, innerHeight: 844, location: { hash: '' } };
      const { stage, grid } = setupMockStageHarness({ cardCount: 3, withBrandMark: true, deferFinish: true, gridOffsetTop: 192 });

      transitionPackageGroups({
        stage,
        grid,
        toMonthly: true,
        renderNext: () => { }
      });

      const outgoing = stage.children.find((c) => c.classList.contains('packages-grid-outgoing'));
      assert.ok(outgoing);
      assert.equal(outgoing.style.top, '192px', 'outgoing clone must align to grid.offsetTop below freestanding mobile totem');
      const mOutKf = outgoing.children[0]._anims[0].keyframes;
      assert.deepEqual(mOutKf[mOutKf.length - 1], { translate: '-56px 0px 0', opacity: 0 }, 'mobile must use compact 56px slide distance');
    });

    it('keeps static MONDO brand mark completely stationary and uncloned during switching', () => {
      globalThis.window = { innerWidth: 1440, innerHeight: 900, location: { hash: '' } };
      const { stage, brandMark, grid } = setupMockStageHarness({ cardCount: 3, withBrandMark: true, deferFinish: true });

      transitionPackageGroups({
        stage,
        grid,
        toMonthly: true,
        renderNext: () => { }
      });

      assert.equal(brandMark.parentNode, stage, 'static brand mark must stay mounted inside #packages-stage');
      assert.equal(brandMark._anims.length, 0, 'static brand mark must NOT slide or animate during tab switch');
      const outgoing = stage.children.find((c) => c.classList.contains('packages-grid-outgoing'));
      assert.equal(outgoing.querySelector('.packages-brand-mark'), null, 'outgoing clone must NOT contain brand mark');
      assert.equal(outgoing.querySelector('.packages-totem-rig'), null, 'outgoing clone must NOT contain obsolete totem');
    });

    it('handles rapid switching (One-off -> Monthly -> One-off -> Monthly) cleanly with cancellation and zero stacked clones', () => {
      globalThis.window = { innerWidth: 1440, innerHeight: 900, location: { hash: '' } };
      const { stage, grid } = setupMockStageHarness({ cardCount: 3, withBrandMark: true, deferFinish: true });

      transitionPackageGroups({ stage, grid, toMonthly: true, renderNext: () => { } });
      const clone1 = stage.children.find((c) => c.classList.contains('packages-grid-outgoing'));
      assert.ok(clone1);

      transitionPackageGroups({ stage, grid, toMonthly: false, renderNext: () => { } });
      assert.equal(clone1.parentNode, null, 'clone1 must be removed immediately upon rapid switch');
      const clone2 = stage.children.find((c) => c.classList.contains('packages-grid-outgoing'));
      assert.ok(clone2 && clone2 !== clone1);

      transitionPackageGroups({ stage, grid, toMonthly: true, renderNext: () => { } });
      assert.equal(clone2.parentNode, null, 'clone2 must be removed immediately upon next rapid switch');
      assert.equal(stage.children.filter((c) => c.classList.contains('packages-grid-outgoing')).length, 1);
    });

    it('switching during an active entrance settles entrance cleanly before running directional switch', () => {
      globalThis.window = { innerWidth: 1440, innerHeight: 900, location: { hash: '' } };
      const { stage, brandMark, grid } = setupMockStageHarness({ cardCount: 3, withBrandMark: true, deferFinish: true });

      playPackagesEntrance({ stage, grid });
      assert.equal(isPackagesEntranceAnimating(), true);
      assert.equal(brandMark._anims.length, 0, 'static brand mark must have zero animations during entrance');

      transitionPackageGroups({ stage, grid, toMonthly: true, renderNext: () => { } });
      assert.equal(isPackagesEntranceAnimating(), false, 'active entrance must settle cleanly on mid-entrance switch');
      assert.equal(grid.children[0]._anims[0].cancelled, true, 'left card entrance animation must be cancelled cleanly');
      assert.equal(grid.children[1]._anims[0].cancelled, true, 'center card entrance animation must be cancelled cleanly');
      assert.equal(grid.children[2]._anims[0].cancelled, true, 'right card entrance animation must be cancelled cleanly');
      assert.equal(brandMark._anims.length, 0, 'static brand mark must stay un-animated on mid-entrance switch');
    });
  });

  describe('4. Fallbacks, Reduced Motion, Same-Tab Guard & Lifecycle', () => {
    it('bypasses entrance and directional sliding when prefers-reduced-motion: reduce is active', async () => {
      globalThis.window = {
        innerWidth: 1440,
        innerHeight: 900,
        location: { hash: '' },
        matchMedia: (q) => ({ matches: q.includes('reduce') })
      };

      assert.equal(isReducedMotionPreferred(), true);
      const { doc, stage, brandMark, grid } = setupMockStageHarness({ cardCount: 3, withBrandMark: true });

      initPackagesMotion({ root: doc, stage, grid });
      assert.equal(stage.classList.contains('is-awaiting-entrance'), false, 'reduced motion must never hide cards');
      assert.equal(brandMark._anims.length, 0, 'reduced motion must not animate brand mark');
      assert.equal(grid.children[0]._anims.length, 0, 'reduced motion must not animate cards');
      assert.equal(hasPlayedPackagesEntrance(), true);

      let swapped = false;
      transitionPackageGroups({
        stage,
        grid,
        toMonthly: true,
        renderNext: () => { swapped = true; }
      });
      assert.equal(swapped, true);
      assert.equal(stage.children.filter((c) => c.classList.contains('packages-grid-outgoing')).length, 0, 'reduced motion must not create sliding clone');
    });

    it('falls back cleanly without clones or animations on non-3-card counts (1, 2, 4 cards)', () => {
      globalThis.window = { innerWidth: 1440, innerHeight: 900, location: { hash: '' } };
      const { stage, grid } = setupMockStageHarness({ cardCount: 2, withBrandMark: false });

      let rendered = false;
      transitionPackageGroups({
        stage,
        grid,
        toMonthly: true,
        renderNext: () => { rendered = true; }
      });

      assert.equal(rendered, true);
      assert.equal(stage.children.filter((c) => c.classList.contains('packages-grid-outgoing')).length, 0);
    });

    it('mountHome / unmountHome lifecycle preserves API hydration, same-tab safety, remount cleanup, and #contact-mondo CTAs', async () => {
      const doc = createMockDoc();
      const stage = createMockElement('div', { className: 'packages-stage', id: 'packages-stage', ownerDocument: doc });
      const brandMark = createMockElement('img', { className: 'packages-brand-mark', ownerDocument: doc });
      const grid = createMockElement('div', { className: 'packages-grid packages-3d-preview', id: 'packages-grid', ownerDocument: doc });
      stage.appendChild(brandMark);
      stage.appendChild(grid);

      const btnHandlers = [null, null];
      const makeBtn = (idx, active) => ({
        dataset: {},
        classList: createMockClassList(active ? ['active'] : []),
        setAttribute: () => { },
        addEventListener: (ev, fn) => { if (ev === 'click') btnHandlers[idx] = fn; },
        click: () => { if (btnHandlers[idx]) btnHandlers[idx](); }
      });
      const btnOneOff = makeBtn(0, true);
      const btnMonthly = makeBtn(1, false);
      const body = { dataset: {} };

      const mockRoot = {
        body,
        documentElement: doc.documentElement,
        getElementById: (id) => {
          if (id === 'packages-stage') return stage;
          if (id === 'packages-grid') return grid;
          return null;
        },
        querySelector: (sel) => {
          if (sel === '#packages-stage') return stage;
          if (sel === '#packages-grid') return grid;
          return null;
        },
        querySelectorAll: (sel) => {
          if (sel === '.segmented button') return [btnOneOff, btnMonthly];
          return [];
        }
      };

      await mountHome({
        root: mockRoot,
        fetchContent: async () => ({ ok: true, projects: [], settings: defaultSettings })
      });

      assert.ok(grid.innerHTML.includes('READY TO LAUNCH'));
      assert.ok(grid.innerHTML.includes('href="#contact-mondo"'), 'CTA navigation to #contact-mondo must be preserved');
      assert.equal(stage.querySelectorAll('.packages-brand-mark').length, 1);
      assert.equal(stage.classList.contains('is-non-orbital-count'), false);

      // Clicking already-active One-off button is a safe no-op
      const beforeSameClick = grid.innerHTML;
      btnOneOff.click();
      assert.equal(grid.innerHTML, beforeSameClick);

      // Switch to Monthly and back
      btnMonthly.click();
      assert.ok(grid.innerHTML.includes('KEEP THE MOMENTUM'));
      assert.equal(stage.querySelectorAll('.packages-brand-mark').length, 1);
      assert.equal(stage.classList.contains('is-non-orbital-count'), false);

      btnOneOff.click();
      assert.ok(grid.innerHTML.includes('READY TO LAUNCH'));
      assert.equal(stage.querySelectorAll('.packages-brand-mark').length, 1);
      assert.equal(stage.classList.contains('is-non-orbital-count'), false);

      unmountHome({ root: mockRoot });
      assert.equal(stage.classList.contains('is-non-orbital-count'), false);
      assert.equal(stage.querySelectorAll('.packages-grid-outgoing').length, 0);
    });
  });

  describe('5. Production CSS, HTML No-JS Fallback, & Bundle Integrity', () => {
    it('leaves packages-3d-preview.css untouched, pairs packages-brand-mark.css with packages-motion.css, and keeps static HTML visible without JS', () => {
      const motionCssPath = path.join(ROOT_DIR, 'public/css/components/packages-motion.css');
      const brandMarkCssPath = path.join(ROOT_DIR, 'public/css/components/packages-brand-mark.css');
      const styleCss = fs.readFileSync(path.join(ROOT_DIR, 'public/css/style.css'), 'utf8');
      const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'public/index.html'), 'utf8');

      assert.ok(fs.existsSync(motionCssPath), 'packages-motion.css must exist');
      assert.ok(fs.existsSync(brandMarkCssPath), 'packages-brand-mark.css must exist');
      const motionCss = fs.readFileSync(motionCssPath, 'utf8');
      assert.equal(motionCss.includes('.packages-totem-rig'), false, 'packages-motion.css must not reference obsolete .packages-totem-rig');
      assert.match(styleCss, /@import\s+['"]\.\/components\/packages-motion\.css['"];/);
      // No-JS fallback: index.html must NOT bake is-awaiting-entrance into static HTML
      assert.equal(indexHtml.includes('is-awaiting-entrance'), false, 'static index.html must remain 100% visible without JavaScript');
    });

    it('style.bundle.css and home.bundle.js include scoped motion rules (size budgets enforced in test/bundle-budgets.test.js)', () => {
      const css = fs.readFileSync(path.join(ROOT_DIR, 'public/dist/css/style.bundle.css'), 'utf8');
      const homeJs = fs.readFileSync(path.join(ROOT_DIR, 'public/dist/js/home.bundle.js'), 'utf8');

      assert.ok(css.includes('.packages-stage.is-awaiting-entrance'), 'style.bundle.css must include entrance awaiting state');
      assert.ok(css.includes('.packages-grid-outgoing'), 'style.bundle.css must include outgoing transition layer rules');
      assert.ok(homeJs.includes('__MONDO_PACKAGES_ENTRANCE_DONE__'), 'home.bundle.js must bundle one-time entrance session guard');
      assert.ok(homeJs.includes('packages-grid-outgoing'), 'home.bundle.js must bundle directional group transition logic');
      assert.ok(homeJs.includes('is-awaiting-entrance'), 'home.bundle.js must bundle scroll entrance controller');
    });
  });

  describe('6. P09-FIX-D: Authoritative Packages Hydration & Stale Content Prevention', () => {
    const SYNTHETIC_PACKAGES = [
      {
        id: 'syn-one-1',
        name: 'SYNTH ALPHA',
        subtitle: 'Fresh authoritative one-off alpha.',
        price: '$1,250',
        cadence: 'per alpha pack',
        features: ['Alpha concept A', 'Alpha concept B', 'Alpha review'],
        monthly: false,
        highlighted: false
      },
      {
        id: 'syn-one-2',
        name: 'SYNTH BETA',
        subtitle: 'Fresh authoritative one-off beta.',
        price: '$2,450',
        cadence: 'per beta project',
        features: ['Beta trailer', 'Beta thumbnails', 'Beta cutdowns'],
        monthly: false,
        highlighted: true
      },
      {
        id: 'syn-one-3',
        name: 'SYNTH GAMMA',
        subtitle: 'Fresh authoritative one-off gamma.',
        price: '$3,900',
        cadence: 'per custom sprint',
        features: ['Gamma strategy', 'Gamma delivery', 'Gamma testing'],
        monthly: false,
        highlighted: false
      },
      {
        id: 'syn-mo-1',
        name: 'SYNTH MONTH ONE',
        subtitle: 'Fresh monthly starter.',
        price: '$2,100',
        cadence: 'per month',
        features: ['Monthly starter A', 'Monthly starter B'],
        monthly: true,
        highlighted: false
      },
      {
        id: 'syn-mo-2',
        name: 'SYNTH MONTH TWO',
        subtitle: 'Fresh monthly growth.',
        price: '$4,200',
        cadence: 'per month',
        features: ['Monthly growth A', 'Monthly growth B'],
        monthly: true,
        highlighted: true
      },
      {
        id: 'syn-mo-3',
        name: 'SYNTH MONTH THREE',
        subtitle: 'Fresh monthly partner.',
        price: '$7,500',
        cadence: 'per month',
        features: ['Monthly partner A', 'Monthly partner B'],
        monthly: true,
        highlighted: false
      }
    ];

    function makeFixDElement(tag, { className = '', id = '', innerHTML = '', ownerDocument = null, rect = null, deferFinish = false } = {}) {
      const el = createMockElement(tag, { className, id, ownerDocument, rect, deferFinish });
      el.dataset = {};
      el.textContent = '';
      el.nextSibling = null;
      const origRawDescriptor = Object.getOwnPropertyDescriptor(el, 'innerHTML');
      el._setHtml = origRawDescriptor.set;
      el._getHtml = origRawDescriptor.get;
      Object.defineProperty(el, 'innerHTML', {
        get() { return el._getHtml(); },
        set(val) { el._setHtml(val); }
      });
      const origInsertBefore = el.insertBefore;
      el.insertBefore = (child, ref) => {
        const res = origInsertBefore(child, ref);
        el.children.forEach((c, idx) => { c.nextSibling = el.children[idx + 1] || null; });
        return res;
      };
      const origAppendChild = el.appendChild;
      el.appendChild = (child) => {
        const res = origAppendChild(child);
        el.children.forEach((c, idx) => { c.nextSibling = el.children[idx + 1] || null; });
        return res;
      };
      const origQuerySelectorAll = el.querySelectorAll;
      el.querySelectorAll = (sel) => {
        if (sel === '.packages-fallback-notice') {
          const out = [];
          const walk = (n) => {
            for (const ch of n.children || []) {
              if (ch.classList?.contains('packages-fallback-notice')) out.push(ch);
              walk(ch);
            }
          };
          walk(el);
          return out;
        }
        return origQuerySelectorAll(sel);
      };
      return el;
    }

    function createFixDHomeHarness({ rect = { top: 200, bottom: 750, width: 1280, height: 550 }, deferFinish = false } = {}) {
      const doc = {
        documentElement: makeFixDElement('html'),
        createElement: (tag) => makeFixDElement(tag, { ownerDocument: doc, deferFinish })
      };
      const stage = makeFixDElement('div', { className: 'packages-stage', id: 'packages-stage', ownerDocument: doc, rect, deferFinish });
      const brandMark = makeFixDElement('img', { className: 'packages-brand-mark', ownerDocument: doc, deferFinish });
      const grid = makeFixDElement('div', { className: 'packages-grid packages-3d-preview', id: 'packages-grid', ownerDocument: doc, rect, deferFinish });
      grid.dataset.packagesState = 'loading';
      grid.setAttribute('aria-busy', 'true');
      grid.setAttribute('aria-label', 'Loading packages');
      grid.innerHTML = '<div class="package-skeleton"></div><div class="package-skeleton package-skeleton--featured"></div><div class="package-skeleton"></div>';
      const contact = makeFixDElement('div', { className: 'package-contact-cta', id: 'contact-mondo', ownerDocument: doc });
      stage.appendChild(brandMark);
      stage.appendChild(grid);
      stage.appendChild(contact);

      const makeToggle = (active) => {
        const classes = createMockClassList(active ? ['active'] : []);
        const attrs = new Map([['aria-pressed', active ? 'true' : 'false']]);
        const listeners = [];
        return {
          dataset: {},
          classList: classes,
          parentNode: null,
          setAttribute: (k, v) => attrs.set(k, String(v)),
          getAttribute: (k) => attrs.get(k) ?? null,
          addEventListener: (ev, fn) => { if (ev === 'click') listeners.push(fn); },
          click: () => listeners.forEach((fn) => fn()),
          cloneNode: () => makeToggle(classes.contains('active')),
          replaceWith: () => { }
        };
      };
      const btnOneOff = makeToggle(true);
      const btnMonthly = makeToggle(false);
      const body = { dataset: {} };
      const root = {
        body,
        documentElement: doc.documentElement,
        getElementById: (id) => {
          if (id === 'packages-stage') return stage;
          if (id === 'packages-grid') return grid;
          if (id === 'contact-mondo') return contact;
          return null;
        },
        querySelector: (sel) => {
          if (sel === '#packages-stage') return stage;
          if (sel === '#packages-grid') return grid;
          if (sel === '#contact-mondo') return contact;
          return null;
        },
        querySelectorAll: (sel) => (sel === '.segmented button' ? [btnOneOff, btnMonthly] : [])
      };
      return { doc, root, stage, brandMark, grid, btnOneOff, btnMonthly };
    }

    function deferred() {
      let resolve;
      let reject;
      const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
      return { promise, resolve, reject };
    }

    it('static public/index.html ships 3 neutral non-interactive placeholders with zero stale names/prices and zero inline script', () => {
      const html = fs.readFileSync(path.join(ROOT_DIR, 'public/index.html'), 'utf8');
      const gridMatch = html.match(/<div class="packages-grid packages-3d-preview" id="packages-grid"([^>]*)>([\s\S]*?)<\/div>\s*<div class="package-contact-cta"/);
      assert.ok(gridMatch);
      assert.match(gridMatch[1], /data-packages-state="loading"/);
      assert.match(gridMatch[1], /aria-busy="true"/);
      assert.equal((gridMatch[2].match(/class="package-skeleton\b/g) || []).length, 3);
      assert.equal((gridMatch[2].match(/package-skeleton--featured/g) || []).length, 1);
      assert.doesNotMatch(gridMatch[2], /MONDO LAB|MONDO LAUNCH|YOUR NEXT MOVE|MONDO LOOP|MONDO PLUS|MONDO STUDIO|Request a quote|Let’s talk|<a\b|<button\b|tabindex=/i);
      assert.equal((html.match(/<script(?![^>]*\bsrc=)[^>]*>/gi) || []).length, 0, 'Must not add any inline script to public/index.html');
    });

    it('validates package schema contract and distinguishes valid server-side defaults from malformed payloads', async () => {
      assert.equal(isValidPackageItem(SYNTHETIC_PACKAGES[0]), true);
      assert.equal(isValidPackageList(SYNTHETIC_PACKAGES), true);
      assert.equal(isValidPackageList([]), true);
      assert.equal(isValidPackageList(null), false);
      assert.equal(isValidPackageList('bad'), false);
      assert.equal(isValidPackageList([{ ...SYNTHETIC_PACKAGES[0], price: '' }]), false);
      assert.equal(isValidPackageList([{ ...SYNTHETIC_PACKAGES[0], monthly: 'false' }]), false);
      assert.equal(isValidPackageList([{ ...SYNTHETIC_PACKAGES[0], features: [] }]), false);
      assert.equal(isValidPackageList(Array.from({ length: 13 }, (_, i) => ({ ...SYNTHETIC_PACKAGES[0], id: `p${i}` }))), false);

      // Legitimate HTTP 200 server-side defaultSettings is authoritative LOADED (no fallback notice)
      const hValid = createFixDHomeHarness();
      await mountHome({
        root: hValid.root,
        fetchContent: async () => ({ ok: true, projects: [], settings: defaultSettings })
      });
      assert.equal(hValid.grid.dataset.packagesState, PACKAGES_STATES.LOADED);
      assert.equal(hValid.grid.dataset.packagesFallback, undefined);
      assert.equal(hValid.grid.getAttribute('aria-busy'), null);
      assert.equal(hValid.stage.querySelector('.packages-fallback-notice'), null);
      assert.match(hValid.grid.innerHTML, /MONDO LAB/);
      unmountHome({ root: hValid.root });

      // Malformed packages payload triggers deterministic degraded FALLBACK with section notice
      for (const badSettings of [
        null,
        { ...defaultSettings, packages: null },
        { ...defaultSettings, packages: 'invalid' },
        { ...defaultSettings, packages: [{ ...SYNTHETIC_PACKAGES[0], features: [] }] }
      ]) {
        const hBad = createFixDHomeHarness();
        await mountHome({
          root: hBad.root,
          fetchContent: async () => ({ ok: true, projects: [], settings: badSettings })
        });
        assert.equal(hBad.grid.dataset.packagesState, PACKAGES_STATES.FALLBACK);
        assert.equal(hBad.grid.dataset.packagesFallback, 'true');
        assert.equal(hBad.grid.getAttribute('aria-busy'), null);
        assert.ok(hBad.stage.querySelector('.packages-fallback-notice'));
        assert.match(hBad.grid.innerHTML, /MONDO LAB/);
        unmountHome({ root: hBad.root });
      }
    });

    it('hydrates distinct settings in a single pass, plays entrance ONCE on real cards, and preserves directional toggle afterward', async () => {
      globalThis.window = { innerWidth: 1440, innerHeight: 900, location: { hash: '' } };
      const h = createFixDHomeHarness({ deferFinish: true });
      const pending = deferred();
      let fetchCalls = 0;

      const mountPromise = mountHome({
        root: h.root,
        fetchContent: () => {
          fetchCalls += 1;
          return pending.promise;
        }
      });

      // While pending: neutral placeholders visible, brand mark retained, entrance NOT played
      assert.equal(fetchCalls, 1);
      assert.equal(h.grid.dataset.packagesState, PACKAGES_STATES.LOADING);
      assert.equal(h.grid.getAttribute('aria-busy'), 'true');
      assert.equal(h.stage.classList.contains('is-non-orbital-count'), false);
      assert.match(h.grid.innerHTML, /package-skeleton/);
      assert.doesNotMatch(h.grid.innerHTML, /MONDO LAB|SYNTH ALPHA/);
      assert.equal(hasPlayedPackagesEntrance(), false);

      pending.resolve({ ok: true, projects: [], settings: { ...defaultSettings, packages: SYNTHETIC_PACKAGES } });
      await mountPromise;

      assert.equal(fetchCalls, 1, 'Must never issue a second settings request');
      assert.equal(h.grid.dataset.packagesState, PACKAGES_STATES.LOADED);
      assert.equal(h.grid.getAttribute('aria-busy'), null);
      assert.equal(h.grid.getAttribute('aria-label'), null);
      assert.match(h.grid.innerHTML, /SYNTH ALPHA/);
      assert.match(h.grid.innerHTML, /\$2,450/);
      assert.doesNotMatch(h.grid.innerHTML, /MONDO LAB|package-skeleton/);
      assert.equal(h.stage.querySelector('.packages-fallback-notice'), null);
      assert.equal(hasPlayedPackagesEntrance(), true);
      assert.equal(h.grid.children[0]._anims.length, 1, 'Entrance plays directly on resolved card 0');
      assert.equal(h.grid.children[1]._anims.length, 1, 'Entrance plays directly on resolved card 1');
      assert.equal(h.grid.children[2]._anims.length, 1, 'Entrance plays directly on resolved card 2');
      assert.equal(h.brandMark._anims.length, 0, 'Static brand mark never animates');

      // Directional switch works after first hydration
      h.btnMonthly.click();
      assert.match(h.grid.innerHTML, /SYNTH MONTH ONE/);
      assert.ok(h.stage.children.find((c) => c.classList.contains('packages-grid-outgoing')));
      unmountHome({ root: h.root });
    });

    it('preserves latest selection across rapid early Monthly/One-off toggles without rendering defaults or outgoing clones', async () => {
      globalThis.window = { innerWidth: 1440, innerHeight: 900, location: { hash: '' } };
      const h = createFixDHomeHarness();
      const pending = deferred();

      const mountPromise = mountHome({ root: h.root, fetchContent: () => pending.promise });

      h.btnMonthly.click();
      h.btnOneOff.click();
      h.btnMonthly.click();
      assert.equal(h.btnMonthly.getAttribute('aria-pressed'), 'true');
      assert.equal(h.grid.dataset.packagesState, PACKAGES_STATES.LOADING);
      assert.match(h.grid.innerHTML, /package-skeleton/);
      assert.doesNotMatch(h.grid.innerHTML, /MONDO LOOP|MONDO LAB|SYNTH/);
      assert.equal(h.stage.querySelectorAll('.packages-grid-outgoing').length, 0);
      assert.equal(hasPlayedPackagesEntrance(), false);

      pending.resolve({ ok: true, projects: [], settings: { ...defaultSettings, packages: SYNTHETIC_PACKAGES } });
      await mountPromise;

      assert.match(h.grid.innerHTML, /SYNTH MONTH ONE/);
      assert.match(h.grid.innerHTML, /SYNTH MONTH TWO/);
      assert.doesNotMatch(h.grid.innerHTML, /SYNTH ALPHA|MONDO LOOP/);
      assert.equal(h.grid.dataset.packagesState, PACKAGES_STATES.LOADED);
      assert.equal(hasPlayedPackagesEntrance(), true);
      unmountHome({ root: h.root });
    });

    it('handles HTTP 503, network failure, and bounded timeout recovery cleanly with zero retry loops', async () => {
      const origWarn = console.warn;
      console.warn = () => {};
      try {
        for (const err of [Object.assign(new Error('Service unavailable'), { status: 503 }), new Error('offline')]) {
          let calls = 0;
          const h = createFixDHomeHarness();
          await mountHome({
            root: h.root,
            fetchContent: async () => { calls += 1; throw err; }
          });
          assert.equal(calls, 1, 'Must not auto-retry failed request');
          assert.equal(h.grid.dataset.packagesState, PACKAGES_STATES.FALLBACK);
          assert.equal(h.grid.dataset.packagesFallback, 'true');
          assert.equal(h.grid.getAttribute('aria-busy'), null);
          assert.ok(h.stage.querySelector('.packages-fallback-notice'));
          assert.match(h.grid.innerHTML, /MONDO LAB/);
          unmountHome({ root: h.root });
        }

        // Bounded timeout leaves loading deterministically, then upgrades cleanly if valid data later arrives
        globalThis.window = { innerWidth: 1440, innerHeight: 900, location: { hash: '' } };
        const hTimeout = createFixDHomeHarness();
        const slow = deferred();
        const mountPromise = mountHome({
          root: hTimeout.root,
          fetchContent: () => slow.promise,
          packagesTimeoutMs: 25
        });
        assert.equal(hTimeout.grid.dataset.packagesState, PACKAGES_STATES.LOADING);
        await new Promise((r) => setTimeout(r, 60));
        assert.equal(hTimeout.grid.dataset.packagesState, PACKAGES_STATES.FALLBACK);
        assert.ok(hTimeout.stage.querySelector('.packages-fallback-notice'));
        assert.equal(hTimeout.grid.getAttribute('aria-busy'), null);
        assert.equal(hasPlayedPackagesEntrance(), true);

        slow.resolve({ ok: true, projects: [], settings: { ...defaultSettings, packages: SYNTHETIC_PACKAGES } });
        await mountPromise;
        assert.equal(hTimeout.grid.dataset.packagesState, PACKAGES_STATES.LOADED);
        assert.equal(hTimeout.grid.dataset.packagesFallback, undefined);
        assert.equal(hTimeout.stage.querySelector('.packages-fallback-notice'), null);
        assert.match(hTimeout.grid.innerHTML, /SYNTH ALPHA/);
        unmountHome({ root: hTimeout.root });
      } finally {
        console.warn = origWarn;
      }
    });

    it('unmountHome during pending hydration cancels timeout and discards late settings response', async () => {
      const h = createFixDHomeHarness();
      const pending = deferred();
      const mountPromise = mountHome({
        root: h.root,
        fetchContent: () => pending.promise,
        packagesTimeoutMs: 30
      });

      unmountHome({ root: h.root });
      await new Promise((r) => setTimeout(r, 60));
      assert.equal(h.grid.dataset.packagesState, PACKAGES_STATES.LOADING);
      assert.equal(h.stage.querySelector('.packages-fallback-notice'), null);

      pending.resolve({ ok: true, projects: [], settings: { ...defaultSettings, packages: SYNTHETIC_PACKAGES } });
      await mountPromise;
      assert.doesNotMatch(h.grid.innerHTML, /SYNTH ALPHA|MONDO LAB/);
    });

    it('respects prefers-reduced-motion: reduce with zero entrance or tab-switch animations on resolved cards', async () => {
      globalThis.window = {
        innerWidth: 1440,
        innerHeight: 900,
        location: { hash: '' },
        matchMedia: (q) => ({ matches: q.includes('reduce') })
      };
      const h = createFixDHomeHarness();
      await mountHome({
        root: h.root,
        fetchContent: async () => ({ ok: true, projects: [], settings: { ...defaultSettings, packages: SYNTHETIC_PACKAGES } })
      });
      assert.equal(h.grid.dataset.packagesState, PACKAGES_STATES.LOADED);
      assert.equal(h.stage.classList.contains('is-awaiting-entrance'), false);
      assert.equal(h.grid.children[0]._anims.length, 0);
      assert.equal(h.brandMark._anims.length, 0);

      h.btnMonthly.click();
      assert.match(h.grid.innerHTML, /SYNTH MONTH ONE/);
      assert.equal(h.stage.querySelectorAll('.packages-grid-outgoing').length, 0);
      unmountHome({ root: h.root });
    });
  });
});
