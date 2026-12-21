import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

function createClassList() {
  const set = new Set();
  return {
    add: (...names) => names.forEach((n) => set.add(n)),
    remove: (...names) => names.forEach((n) => set.delete(n)),
    contains: (name) => set.has(name),
    toggle: (name, force) => {
      if (force === undefined) {
        if (set.has(name)) {
          set.delete(name);
          return false;
        }
        set.add(name);
        return true;
      }
      if (force) set.add(name);
      else set.delete(name);
      return Boolean(force);
    }
  };
}

class FakeElement {
  constructor(tagName, doc) {
    this.tagName = String(tagName).toUpperCase();
    this.ownerDocument = doc;
    this.attrs = new Map();
    this.dataset = {};
    this.classList = createClassList();
    this._className = '';
    this.children = [];
    this.parentNode = null;
    this.listeners = new Map();
    this.listenerStats = { added: [], removed: [] };
    this.isConnected = true;
    this.hidden = false;
    this.disabled = false;
    this.textContent = '';
    this.innerHTML = '';
    this.id = '';
    this.type = '';
    this.href = '';
    this.focused = false;
    this.ops = [];
    this._src = '';
    this._preload = '';
    this._poster = '';
    this.muted = false;
    this.defaultMuted = false;
    this.volume = 1;
    this.loop = false;
    this.playsInline = false;
    this.paused = true;
    this.playCalls = 0;
    this.pauseCalls = 0;
    this.loadCalls = 0;
    this.removeCalls = 0;
  }

  get className() {
    return this._className;
  }
  set className(val) {
    this._className = String(val || '');
    this.classList = createClassList();
    this._className.split(/\s+/).filter(Boolean).forEach((c) => this.classList.add(c));
  }

  get src() {
    return this._src;
  }
  set src(val) {
    this.ops.push({ op: 'set:src', value: String(val), preloadAtSet: this._preload });
    this._src = String(val);
    this.attrs.set('src', String(val));
  }

  get preload() {
    return this._preload;
  }
  set preload(val) {
    this.ops.push({ op: 'set:preload', value: String(val) });
    this._preload = String(val);
    this.attrs.set('preload', String(val));
  }

  get poster() {
    return this._poster;
  }
  set poster(val) {
    this._poster = String(val);
    this.attrs.set('poster', String(val));
  }

  get firstChild() {
    return this.children[0] || null;
  }

  setAttribute(name, val) {
    const k = String(name);
    const v = String(val);
    this.attrs.set(k, v);
    if (k === 'id') this.id = v;
    if (k === 'class') this.className = v;
    if (k === 'preload') this.preload = v;
    if (k === 'src') this.src = v;
  }

  getAttribute(name) {
    return this.attrs.has(name) ? this.attrs.get(name) : null;
  }

  removeAttribute(name) {
    this.ops.push({ op: `removeAttr:${name}` });
    this.attrs.delete(name);
    if (name === 'src') this._src = '';
    if (name === 'poster') this._poster = '';
  }

  appendChild(child) {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    child.isConnected = this.isConnected;
    this.children.push(child);
    return child;
  }

  insertBefore(child, ref) {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    child.isConnected = this.isConnected;
    const idx = ref ? this.children.indexOf(ref) : -1;
    if (idx >= 0) this.children.splice(idx, 0, child);
    else this.children.push(child);
    return child;
  }

  insertAdjacentElement(pos, el) {
    if (pos === 'afterend' && this.parentNode) {
      if (el.parentNode) el.parentNode.removeChild(el);
      el.parentNode = this.parentNode;
      el.isConnected = this.parentNode.isConnected;
      const idx = this.parentNode.children.indexOf(this);
      this.parentNode.children.splice(idx + 1, 0, el);
      return el;
    }
    return this.parentNode?.appendChild(el) || el;
  }

  removeChild(child) {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  remove() {
    this.removeCalls += 1;
    this.isConnected = false;
    if (this.parentNode) {
      this.parentNode.removeChild(this);
    }
  }

  contains(node) {
    if (!node) return false;
    if (node === this) return true;
    return this.children.some((c) => typeof c.contains === 'function' && c.contains(node));
  }

  matchesSelector(sel) {
    const s = sel.trim();
    if (s.startsWith('#')) {
      return this.id === s.slice(1);
    }
    const attrMatches = [...s.matchAll(/\[([^=\]]+)(?:="([^"]*)")?\]/g)];
    let stripped = s.replace(/\[[^\]]+\]/g, '');
    const classMatches = [...stripped.matchAll(/\.([a-zA-Z0-9_-]+)/g)].map((m) => m[1]);
    const tagPart = stripped.replace(/\.[a-zA-Z0-9_-]+/g, '').trim();
    if (tagPart && this.tagName !== tagPart.toUpperCase()) return false;
    if (!classMatches.every((c) => this.classList.contains(c))) return false;
    for (const [, attr, expected] of attrMatches) {
      if (!this.attrs.has(attr)) return false;
      if (expected !== undefined && this.attrs.get(attr) !== expected) return false;
    }
    return true;
  }

  matches(selector) {
    return String(selector).split(',').some((part) => this.matchesSelector(part));
  }

  closest(selector) {
    let cur = this;
    while (cur) {
      if (typeof cur.matches === 'function' && cur.matches(selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }

  querySelectorAll(selector) {
    const out = [];
    const visit = (node) => {
      for (const ch of node.children) {
        if (ch.matches && ch.matches(selector)) out.push(ch);
        visit(ch);
      }
    };
    visit(this);
    return out;
  }

  addEventListener(type, fn, opts) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push({ fn, once: Boolean(opts && opts.once) });
    this.listenerStats.added.push({ type, fn });
  }

  removeEventListener(type, fn) {
    const list = this.listeners.get(type);
    if (list) {
      this.listeners.set(type, list.filter((entry) => entry.fn !== fn));
    }
    this.listenerStats.removed.push({ type, fn });
  }

  dispatchEvent(evt) {
    const event = {
      type: evt.type,
      target: evt.target || this,
      relatedTarget: evt.relatedTarget ?? null,
      pointerType: evt.pointerType || 'mouse',
      key: evt.key || '',
      shiftKey: Boolean(evt.shiftKey),
      defaultPrevented: false,
      stopped: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.stopped = true; }
    };
    const bubble = evt.bubbles !== false;
    let cur = this;
    while (cur) {
      const list = cur.listeners?.get(event.type);
      if (list) {
        for (const entry of [...list]) {
          if (entry.once) {
            cur.removeEventListener(event.type, entry.fn);
          }
          entry.fn.call(cur, event);
        }
      }
      if (!bubble || event.stopped) break;
      cur = cur.parentNode;
    }
    return event;
  }

  focus() {
    this.focused = true;
    this.ownerDocument.activeElement = this;
  }

  play() {
    this.playCalls += 1;
    this.paused = false;
    this.ops.push({ op: 'play' });
    this.dispatchEvent({ type: 'playing', bubbles: false });
    return Promise.resolve();
  }

  pause() {
    this.pauseCalls += 1;
    this.paused = true;
    this.ops.push({ op: 'pause' });
  }

  load() {
    this.loadCalls += 1;
    this.ops.push({ op: 'load' });
  }
}

function installHarness({ hoverFine = true, reducedMotion = false } = {}) {
  const createdVideos = [];
  const docListeners = new Map();
  const winListeners = new Map();
  const timers = new Map();
  let now = 0;
  let nextTimerId = 1;
  const capturedCallbacks = [];

  const doc = {
    hidden: false,
    activeElement: null,
    body: null,
    createElement(tag) {
      const el = new FakeElement(tag, doc);
      if (String(tag).toLowerCase() === 'video') createdVideos.push(el);
      // Populate modal structure lazily when trailer modal container is created
      Object.defineProperty(el, '_modalInjected', { writable: true, value: false });
      return el;
    },
    getElementById(id) {
      return doc.body.querySelector(`#${id}`);
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(type) {
      for (const fn of [...(docListeners.get(type) || [])]) {
        fn({ type });
      }
    },
    listenerCount(type) {
      return docListeners.get(type)?.size || 0;
    }
  };
  doc.body = new FakeElement('body', doc);

  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  const origDocument = globalThis.document;
  const origWindow = globalThis.window;
  const origRAF = globalThis.requestAnimationFrame;

  const win = {
    location: { origin: 'http://127.0.0.1:4400' },
    matchMedia(query) {
      if (query.includes('hover: hover') && query.includes('pointer: fine')) {
        return { matches: hoverFine };
      }
      if (query.includes('prefers-reduced-motion: reduce')) {
        return { matches: reducedMotion };
      }
      return { matches: false };
    },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
    dispatchEvent(type) {
      for (const fn of [...(winListeners.get(type) || [])]) {
        fn({ type });
      }
    },
    listenerCount(type) {
      return winListeners.get(type)?.size || 0;
    }
  };

  // Override innerHTML setter on modal div so ensureModalElements() yields real FakeElements
  const origCreate = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    const el = origCreate(tag);
    let rawHtml = '';
    Object.defineProperty(el, 'innerHTML', {
      get() { return rawHtml; },
      set(val) {
        rawHtml = String(val);
        if (el.id === 'mondo-trailer-modal') {
          el.children = [];
          const dialog = origCreate('div');
          dialog.className = 'mondo-trailer-modal__dialog';
          const title = origCreate('h2');
          title.id = 'mondo-trailer-modal-title';
          title.className = 'mondo-trailer-modal__title';
          const closeBtn = origCreate('button');
          closeBtn.className = 'mondo-trailer-modal__close';
          const video = origCreate('video');
          video.className = 'mondo-trailer-modal__video';
          video.setAttribute('preload', 'metadata');
          createdVideos.push(video);
          const soundBtn = origCreate('button');
          soundBtn.className = 'lcm-sound-btn mondo-trailer-modal__sound';
          dialog.appendChild(title);
          dialog.appendChild(closeBtn);
          dialog.appendChild(video);
          dialog.appendChild(soundBtn);
          el.appendChild(dialog);
        }
      }
    });
    return el;
  };

  globalThis.document = doc;
  globalThis.window = win;
  globalThis.requestAnimationFrame = (fn) => { fn(); return 1; };
  globalThis.setTimeout = (fn, delay = 0) => {
    const id = nextTimerId++;
    const entry = { id, fn, runAt: now + Number(delay || 0), cancelled: false };
    timers.set(id, entry);
    capturedCallbacks.push(entry);
    return id;
  };
  globalThis.clearTimeout = (id) => {
    const entry = timers.get(id);
    if (entry) {
      entry.cancelled = true;
      timers.delete(id);
    }
  };

  function advanceBy(ms) {
    const target = now + ms;
    while (true) {
      const due = [...timers.values()]
        .filter((t) => !t.cancelled && t.runAt <= target)
        .sort((a, b) => a.runAt - b.runAt || a.id - b.id)[0];
      if (!due) break;
      now = due.runAt;
      timers.delete(due.id);
      due.fn();
    }
    now = target;
  }

  function makeTrailerCard({ slug = 'alpha', title = 'Alpha Trailer', src = '/assets/trailer-a.mp4' } = {}) {
    const card = origCreate('article');
    card.className = 'project-card';
    card.setAttribute('data-category', 'Trailers');
    card.setAttribute('data-has-video', 'true');
    card.setAttribute('data-video-src', src);
    card.setAttribute('data-slug', slug);
    card.setAttribute('data-title', title);
    card.setAttribute('data-href', `/work/${slug}`);

    const cover = origCreate('div');
    cover.className = 'project-cover';
    const img = origCreate('img');
    img.src = `/assets/${slug}-800.webp`;
    img.currentSrc = `http://127.0.0.1:4400/assets/${slug}-800.webp`;
    const trigger = origCreate('button');
    trigger.className = 'trailer-cover-trigger';
    const soundBtn = origCreate('button');
    soundBtn.className = 'lcm-sound-btn trailer-sound-btn';
    cover.appendChild(img);
    cover.appendChild(trigger);
    cover.appendChild(soundBtn);

    const meta = origCreate('div');
    meta.className = 'project-meta';
    const h3 = origCreate('h3');
    h3.textContent = title;
    meta.appendChild(h3);

    card.appendChild(cover);
    card.appendChild(meta);
    return { card, cover, img, trigger, soundBtn, meta, h3 };
  }

  function makeGrid() {
    const grid = origCreate('div');
    grid.id = 'work-grid';
    doc.body.appendChild(grid);
    return grid;
  }

  function cleanup() {
    timers.clear();
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
    globalThis.document = origDocument;
    globalThis.window = origWindow;
    globalThis.requestAnimationFrame = origRAF;
  }

  return {
    doc,
    win,
    createdVideos,
    capturedCallbacks,
    activeTimerCount: () => timers.size,
    advanceBy,
    makeGrid,
    makeTrailerCard,
    cleanup
  };
}

let moduleCounter = 0;
async function loadFreshTrailerPreview() {
  moduleCounter += 1;
  return import(`../public/js/features/work/trailer-preview.js?case=${moduleCounter}`);
}

test('HOVER_INTENT_DELAY_MS is 200 and no activation occurs before 200 ms', async () => {
  const h = installHarness();
  try {
    const mod = await loadFreshTrailerPreview();
    assert.equal(mod.HOVER_INTENT_DELAY_MS, 200);

    const grid = h.makeGrid();
    const { card, img } = h.makeTrailerCard();
    grid.appendChild(card);
    mod.setupTrailerPreviews(grid);

    img.dispatchEvent({ type: 'pointerover', pointerType: 'mouse' });
    assert.equal(h.createdVideos.length, 0);
    assert.equal(h.activeTimerCount(), 1);
    assert.equal(h.doc.listenerCount('visibilitychange'), 1);
    assert.equal(h.win.listenerCount('pagehide'), 1);

    h.advanceBy(100);
    assert.equal(h.createdVideos.length, 0);

    h.advanceBy(99);
    assert.equal(h.createdVideos.length, 0);

    h.advanceBy(1);
    assert.equal(h.createdVideos.length, 1);
    assert.equal(h.createdVideos[0].preload, 'metadata');
    assert.equal(h.createdVideos[0].playCalls, 1);
    mod.cleanupTrailerPreviews();
  } finally {
    h.cleanup();
  }
});

test('cancellation before 200 ms prevents any video creation or request and releases lifecycle listeners', async () => {
  const h = installHarness();
  try {
    const mod = await loadFreshTrailerPreview();
    const grid = h.makeGrid();
    const { card, img } = h.makeTrailerCard();
    grid.appendChild(card);
    mod.setupTrailerPreviews(grid);

    img.dispatchEvent({ type: 'pointerover', pointerType: 'mouse' });
    h.advanceBy(150);
    img.dispatchEvent({ type: 'pointerout', pointerType: 'mouse', relatedTarget: grid });

    assert.equal(h.activeTimerCount(), 0);
    assert.equal(h.doc.listenerCount('visibilitychange'), 0);
    assert.equal(h.win.listenerCount('pagehide'), 0);

    h.advanceBy(400);
    assert.equal(h.createdVideos.length, 0);
  } finally {
    h.cleanup();
  }
});

test('rapid sweep across 4 cards (100 ms each) activates 0 videos', async () => {
  const h = installHarness();
  try {
    const mod = await loadFreshTrailerPreview();
    const grid = h.makeGrid();
    const cards = ['a', 'b', 'c', 'd'].map((slug) => h.makeTrailerCard({ slug, src: `/assets/${slug}.mp4` }));
    cards.forEach((c) => grid.appendChild(c.card));
    mod.setupTrailerPreviews(grid);

    for (const c of cards) {
      c.img.dispatchEvent({ type: 'pointerover', pointerType: 'mouse' });
      h.advanceBy(100);
      c.img.dispatchEvent({ type: 'pointerout', pointerType: 'mouse', relatedTarget: grid });
    }
    h.advanceBy(500);
    assert.equal(h.createdVideos.length, 0);
    assert.equal(h.activeTimerCount(), 0);
  } finally {
    h.cleanup();
  }
});

test('switching cards before activation cancels first card and activates only second card at its own 200 ms', async () => {
  const h = installHarness();
  try {
    const mod = await loadFreshTrailerPreview();
    const grid = h.makeGrid();
    const a = h.makeTrailerCard({ slug: 'a', src: '/assets/a.mp4' });
    const b = h.makeTrailerCard({ slug: 'b', src: '/assets/b.mp4' });
    grid.appendChild(a.card);
    grid.appendChild(b.card);
    mod.setupTrailerPreviews(grid);

    a.img.dispatchEvent({ type: 'pointerover', pointerType: 'mouse' });
    h.advanceBy(100);
    // Jump directly to card B without pointerout on A
    b.img.dispatchEvent({ type: 'pointerover', pointerType: 'mouse' });
    h.advanceBy(100); // t=200 (A would have fired if not cancelled)
    assert.equal(h.createdVideos.length, 0);
    h.advanceBy(99);
    assert.equal(h.createdVideos.length, 0);
    h.advanceBy(1); // t=300 (B fires)
    assert.equal(h.createdVideos.length, 1);
    assert.equal(h.createdVideos[0].src, '/assets/b.mp4');
    mod.cleanupTrailerPreviews();
  } finally {
    h.cleanup();
  }
});

test('moving between child elements inside one card and repeated pointerover do not cancel or reset timer', async () => {
  const h = installHarness();
  try {
    const mod = await loadFreshTrailerPreview();
    const grid = h.makeGrid();
    const { card, img, h3, soundBtn } = h.makeTrailerCard();
    grid.appendChild(card);
    mod.setupTrailerPreviews(grid);

    img.dispatchEvent({ type: 'pointerover', pointerType: 'mouse' });
    h.advanceBy(80);
    img.dispatchEvent({ type: 'pointerout', pointerType: 'mouse', relatedTarget: h3 });
    h3.dispatchEvent({ type: 'pointerover', pointerType: 'mouse' });
    h.advanceBy(70);
    h3.dispatchEvent({ type: 'pointerout', pointerType: 'mouse', relatedTarget: soundBtn });
    soundBtn.dispatchEvent({ type: 'pointerover', pointerType: 'mouse' });
    assert.equal(h.createdVideos.length, 0);
    assert.equal(h.activeTimerCount(), 1);
    h.advanceBy(50); // total 200 ms from original entry (NOT 350 ms)
    assert.equal(h.createdVideos.length, 1);
    mod.cleanupTrailerPreviews();
  } finally {
    h.cleanup();
  }
});

test('filter change (stopActiveTrailerPreview) cancels pending hover activation', async () => {
  const h = installHarness();
  try {
    const mod = await loadFreshTrailerPreview();
    const grid = h.makeGrid();
    const { card, img } = h.makeTrailerCard();
    grid.appendChild(card);
    mod.setupTrailerPreviews(grid);

    img.dispatchEvent({ type: 'pointerover', pointerType: 'mouse' });
    h.advanceBy(120);
    mod.stopActiveTrailerPreview(); // called by filter.js renderFilteredProjectsGrid
    h.advanceBy(400);
    assert.equal(h.createdVideos.length, 0);
    assert.equal(h.doc.listenerCount('visibilitychange'), 0);
  } finally {
    h.cleanup();
  }
});

test('grid replacement and card removal cancel or reject pending activation', async () => {
  const h = installHarness();
  try {
    const mod = await loadFreshTrailerPreview();
    const grid = h.makeGrid();
    const { card, img } = h.makeTrailerCard();
    grid.appendChild(card);
    mod.setupTrailerPreviews(grid);

    // Case 1: grid replacement via setupTrailerPreviews re-run
    img.dispatchEvent({ type: 'pointerover', pointerType: 'mouse' });
    h.advanceBy(100);
    grid.removeChild(card);
    card.isConnected = false;
    mod.setupTrailerPreviews(grid);
    h.advanceBy(300);
    assert.equal(h.createdVideos.length, 0);

    // Case 2: card removed without calling setupTrailerPreviews
    const second = h.makeTrailerCard({ slug: 'second', src: '/assets/second.mp4' });
    grid.appendChild(second.card);
    second.img.dispatchEvent({ type: 'pointerover', pointerType: 'mouse' });
    h.advanceBy(100);
    second.card.isConnected = false;
    h.advanceBy(200);
    assert.equal(h.createdVideos.length, 0);
  } finally {
    h.cleanup();
  }
});

test('stale timer callback invoked manually after cancel cannot activate outdated card', async () => {
  const h = installHarness();
  try {
    const mod = await loadFreshTrailerPreview();
    const grid = h.makeGrid();
    const { card, img } = h.makeTrailerCard();
    grid.appendChild(card);
    mod.setupTrailerPreviews(grid);

    img.dispatchEvent({ type: 'pointerover', pointerType: 'mouse' });
    const staleCb = h.capturedCallbacks[0].fn;
    img.dispatchEvent({ type: 'pointerout', pointerType: 'mouse', relatedTarget: grid });
    // Even if an already-queued macrotask runs manually, it must be rejected
    staleCb();
    assert.equal(h.createdVideos.length, 0);
  } finally {
    h.cleanup();
  }
});

test('modal opens immediately without 200 ms delay and cancels pending hover preview', async () => {
  const h = installHarness();
  try {
    const mod = await loadFreshTrailerPreview();
    const grid = h.makeGrid();
    const { card, img, trigger } = h.makeTrailerCard({ src: '/assets/modal.mp4' });
    grid.appendChild(card);
    mod.setupTrailerPreviews(grid);

    img.dispatchEvent({ type: 'pointerover', pointerType: 'mouse' });
    h.advanceBy(50);
    trigger.dispatchEvent({ type: 'click' });

    assert.equal(h.activeTimerCount(), 0);
    const modalVideo = h.createdVideos.find((v) => v.classList.contains('mondo-trailer-modal__video'));
    assert.ok(modalVideo, 'modal video created immediately');
    assert.equal(modalVideo.preload, 'metadata');
    assert.equal(modalVideo.src, '/assets/modal.mp4');
    assert.equal(modalVideo.playCalls, 1);

    h.advanceBy(400);
    const hoverVideos = h.createdVideos.filter((v) => v.classList.contains('trailer-preview-video'));
    assert.equal(hoverVideos.length, 0);

    mod.closeTrailerModal();
  } finally {
    h.cleanup();
  }
});

test('cleanupTrailerPreviews, pagehide, and visibilitychange cancel pending hover and stop active preview', async () => {
  const h = installHarness();
  try {
    const mod = await loadFreshTrailerPreview();
    const grid = h.makeGrid();
    const { card, img } = h.makeTrailerCard();
    grid.appendChild(card);
    mod.setupTrailerPreviews(grid);

    // 1. cleanupTrailerPreviews during pending hover
    img.dispatchEvent({ type: 'pointerover', pointerType: 'mouse' });
    h.advanceBy(100);
    mod.cleanupTrailerPreviews();
    h.advanceBy(300);
    assert.equal(h.createdVideos.length, 0);

    // 2. pagehide during pending hover
    img.dispatchEvent({ type: 'pointerover', pointerType: 'mouse' });
    h.advanceBy(100);
    h.win.dispatchEvent('pagehide');
    h.advanceBy(300);
    assert.equal(h.createdVideos.length, 0);

    // 3. pagehide during active playback
    img.dispatchEvent({ type: 'pointerover', pointerType: 'mouse' });
    h.advanceBy(200);
    assert.equal(h.createdVideos.length, 1);
    const v1 = h.createdVideos[0];
    h.win.dispatchEvent('pagehide');
    assert.equal(v1.pauseCalls, 1);
    assert.equal(v1.removeCalls, 1);
    assert.equal(h.doc.listenerCount('visibilitychange'), 0);
    assert.equal(h.win.listenerCount('pagehide'), 0);

    // 4. visibilitychange hidden during pending hover and active playback
    h.doc.hidden = true;
    img.dispatchEvent({ type: 'pointerover', pointerType: 'mouse' });
    assert.equal(h.activeTimerCount(), 0);
    h.doc.hidden = false;
    img.dispatchEvent({ type: 'pointerover', pointerType: 'mouse' });
    h.advanceBy(100);
    h.doc.hidden = true;
    h.doc.dispatchEvent('visibilitychange');
    h.advanceBy(300);
    assert.equal(h.createdVideos.length, 1);
    h.doc.hidden = false;
    img.dispatchEvent({ type: 'pointerover', pointerType: 'mouse' });
    h.advanceBy(200);
    assert.equal(h.createdVideos.length, 2);
    h.doc.hidden = true;
    h.doc.dispatchEvent('visibilitychange');
    assert.equal(h.createdVideos[1].pauseCalls, 1);
  } finally {
    h.cleanup();
  }
});

test('preload="metadata" is assigned before src and stopActiveTrailerPreview detaches video listeners cleanly', async () => {
  const h = installHarness();
  try {
    const mod = await loadFreshTrailerPreview();
    const grid = h.makeGrid();
    const { card, img, cover, soundBtn } = h.makeTrailerCard({ src: '/assets/ordered.mp4' });
    grid.appendChild(card);
    mod.setupTrailerPreviews(grid);

    img.dispatchEvent({ type: 'pointerover', pointerType: 'mouse' });
    h.advanceBy(200);
    const video = h.createdVideos[0];
    assert.ok(video);

    const preloadIdx = video.ops.findIndex((o) => o.op === 'set:preload' && o.value === 'metadata');
    const srcIdx = video.ops.findIndex((o) => o.op === 'set:src' && o.value === '/assets/ordered.mp4');
    assert.ok(preloadIdx >= 0 && srcIdx > preloadIdx, 'preload="metadata" must be set before src');
    assert.equal(video.ops[srcIdx].preloadAtSet, 'metadata');
    assert.equal(cover.classList.contains('is-trailer-playing'), true);

    mod.stopActiveTrailerPreview();
    assert.equal(cover.classList.contains('is-trailer-playing'), false);
    assert.equal(video.pauseCalls, 1);
    assert.equal(video.loadCalls, 1);
    assert.equal(video.removeCalls, 1);
    assert.equal(video.getAttribute('src'), null);
    assert.equal(soundBtn.getAttribute('data-sound-state'), 'muted');

    // All three explicit listeners registered on video must have removeEventListener called during stop
    const addedTypes = video.listenerStats.added.map((e) => e.type).sort();
    const removedTypes = video.listenerStats.removed.map((e) => e.type).sort();
    assert.deepEqual(addedTypes, ['error', 'loadeddata', 'playing']);
    for (const t of ['error', 'loadeddata', 'playing']) {
      assert.ok(removedTypes.includes(t), `expected removeEventListener('${t}')`);
    }
    assert.equal(h.doc.listenerCount('visibilitychange'), 0);
    assert.equal(h.win.listenerCount('pagehide'), 0);
  } finally {
    h.cleanup();
  }
});

test('sound toggle cancels pending hover and starts immediate playback without 200 ms delay', async () => {
  const h = installHarness();
  try {
    const mod = await loadFreshTrailerPreview();
    const grid = h.makeGrid();
    const { card, img, soundBtn } = h.makeTrailerCard({ src: '/assets/sound.mp4' });
    grid.appendChild(card);
    mod.setupTrailerPreviews(grid);

    img.dispatchEvent({ type: 'pointerover', pointerType: 'mouse' });
    h.advanceBy(40);
    soundBtn.dispatchEvent({ type: 'click' });

    assert.equal(h.activeTimerCount(), 0);
    assert.equal(h.createdVideos.length, 1);
    assert.equal(h.createdVideos[0].muted, false);
    assert.equal(soundBtn.getAttribute('data-sound-state'), 'active');

    soundBtn.dispatchEvent({ type: 'click' });
    assert.equal(h.createdVideos[0].muted, true);
    assert.equal(soundBtn.getAttribute('data-sound-state'), 'muted');

    mod.stopActiveTrailerPreview();
    assert.equal(soundBtn.getAttribute('data-sound-state'), 'muted');
  } finally {
    h.cleanup();
  }
});

test('touch pointer events and coarse/no-hover devices do not start hover previews; reduced-motion preserves existing gate', async () => {
  // 1. Touch pointerType on desktop
  {
    const h = installHarness({ hoverFine: true, reducedMotion: false });
    try {
      const mod = await loadFreshTrailerPreview();
      const grid = h.makeGrid();
      const { card, img } = h.makeTrailerCard();
      grid.appendChild(card);
      mod.setupTrailerPreviews(grid);
      img.dispatchEvent({ type: 'pointerover', pointerType: 'touch' });
      h.advanceBy(500);
      assert.equal(h.createdVideos.length, 0);
    } finally {
      h.cleanup();
    }
  }
  // 2. Mobile / coarse pointer (matchMedia hover:hover & pointer:fine = false)
  {
    const h = installHarness({ hoverFine: false, reducedMotion: false });
    try {
      const mod = await loadFreshTrailerPreview();
      const grid = h.makeGrid();
      const { card, img } = h.makeTrailerCard();
      grid.appendChild(card);
      mod.setupTrailerPreviews(grid);
      img.dispatchEvent({ type: 'pointerover', pointerType: 'mouse' });
      h.advanceBy(500);
      assert.equal(h.createdVideos.length, 0);
    } finally {
      h.cleanup();
    }
  }
  // 3. Reduced motion on fine-pointer desktop preserves existing JS matchMedia gate
  {
    const h = installHarness({ hoverFine: true, reducedMotion: true });
    try {
      const mod = await loadFreshTrailerPreview();
      const grid = h.makeGrid();
      const { card, img } = h.makeTrailerCard();
      grid.appendChild(card);
      mod.setupTrailerPreviews(grid);
      img.dispatchEvent({ type: 'pointerover', pointerType: 'mouse' });
      h.advanceBy(200);
      assert.equal(h.createdVideos.length, 1);
      mod.cleanupTrailerPreviews();
    } finally {
      h.cleanup();
    }
  }
});

test('project-detail page retains preload="none" untouched', () => {
  const projectPageSrc = fs.readFileSync(
    path.join(repoRoot, 'public/js/features/project/project-page.js'),
    'utf8'
  );
  assert.match(projectPageSrc, /<video class="project-video" controls playsinline preload="none"/);
});
