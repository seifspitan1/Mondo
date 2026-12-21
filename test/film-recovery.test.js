/**
 * MONDO — Batch 01 Behavioral Regression Suite: Safe Playback Recovery & Buffer Preservation
 *
 * Exercises `createCleanMorphRuntime` behaviorally across all Batch 01 recovery paths,
 * guards, concurrency races, and failure/outage modes without source-string assertions.
 */

import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { createCleanMorphRuntime } from '../public/js/features/film/film-playback-engine.js';
import {
  QUALITY_PROFILES,
  SOUND_PREF_KEY,
  BASE_SOUND_VOLUME
} from '../public/js/features/film/film-profiles.js';

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function flushMicrotasks(ticks = 6) {
  let p = Promise.resolve();
  for (let i = 0; i < ticks; i += 1) {
    p = p.then(() => undefined);
  }
  return p;
}

function makeTimeRanges(pairs) {
  return {
    get length() {
      return pairs.length;
    },
    start(i) {
      if (i < 0 || i >= pairs.length) throw new RangeError('Index out of range');
      return pairs[i][0];
    },
    end(i) {
      if (i < 0 || i >= pairs.length) throw new RangeError('Index out of range');
      return pairs[i][1];
    }
  };
}

function createEventTargetMixin() {
  const listeners = new Map();
  return {
    addEventListener(type, fn, opts) {
      if (typeof fn !== 'function') return;
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push({ fn, once: Boolean(opts && opts.once) });
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type);
      if (!list) return;
      listeners.set(type, list.filter((entry) => entry.fn !== fn));
    },
    dispatchEvent(evt) {
      const event = typeof evt === 'string' ? { type: evt } : { ...evt };
      const list = listeners.get(event.type);
      if (!list || !list.length) return true;
      for (const entry of [...list]) {
        if (entry.once) {
          this.removeEventListener(event.type, entry.fn);
        }
        entry.fn.call(this, event);
      }
      return true;
    },
    _listenerCount(type) {
      return (listeners.get(type) || []).length;
    }
  };
}

function createMockElement(tag, id = '', initialRect = { left: 0, top: 0, width: 1440, height: 900 }) {
  const evtMixin = createEventTargetMixin();
  const classSet = new Set();
  const attrs = new Map();
  const children = [];
  const dataset = {};
  let rect = {
    left: initialRect.left ?? 0,
    top: initialRect.top ?? 0,
    width: initialRect.width ?? 1440,
    height: initialRect.height ?? 900
  };
  const styleProps = new Map();
  const style = {
    setProperty(k, v) {
      styleProps.set(k, String(v));
    },
    getPropertyValue(k) {
      return styleProps.get(k) || '';
    }
  };

  const el = {
    tagName: tag.toUpperCase(),
    id,
    dataset,
    style,
    children,
    parentElement: null,
    hidden: false,
    tabIndex: 0,
    innerHTML: '',
    textContent: '',
    offsetWidth: rect.width,
    offsetHeight: rect.height,
    classList: {
      add(...cls) { cls.forEach((c) => classSet.add(c)); },
      remove(...cls) { cls.forEach((c) => classSet.delete(c)); },
      contains(c) { return classSet.has(c); },
      toggle(c, force) {
        if (force === undefined) {
          if (classSet.has(c)) { classSet.delete(c); return false; }
          classSet.add(c);
          return true;
        }
        if (force) classSet.add(c);
        else classSet.delete(c);
        return Boolean(force);
      }
    },
    getAttribute(name) {
      if (name === 'id') return el.id || null;
      if (name === 'class') return Array.from(classSet).join(' ');
      if (name.startsWith('data-')) {
        const camel = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        if (dataset[camel] !== undefined) return dataset[camel];
      }
      return attrs.has(name) ? attrs.get(name) : null;
    },
    setAttribute(name, val) {
      const s = String(val);
      if (name === 'id') el.id = s;
      else if (name === 'class') {
        classSet.clear();
        s.split(/\s+/).filter(Boolean).forEach((c) => classSet.add(c));
      } else if (name.startsWith('data-')) {
        const camel = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        dataset[camel] = s;
      }
      attrs.set(name, s);
    },
    hasAttribute(name) {
      return attrs.has(name);
    },
    removeAttribute(name) {
      attrs.delete(name);
      if (name.startsWith('data-')) {
        const camel = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        delete dataset[camel];
      }
    },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    contains(other) {
      if (other === el) return true;
      return children.some((c) => c === other || (typeof c.contains === 'function' && c.contains(other)));
    },
    appendChild(child) {
      child.parentElement = el;
      children.push(child);
      return child;
    },
    getBoundingClientRect() {
      return {
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
        right: rect.left + rect.width,
        bottom: rect.top + rect.height
      };
    },
    _setRect(next) {
      rect = { ...rect, ...next };
      el.offsetWidth = rect.width;
      el.offsetHeight = rect.height;
    },
    ...evtMixin
  };

  if (id) attrs.set('id', id);
  return el;
}

function createMockVideoElement() {
  const el = createMockElement('video', 'mondo-film-video', { left: 0, top: 0, width: 1440, height: 810 });
  let _src = '';
  let _currentSrc = '';
  let _muted = true;
  let _volume = 1;
  let _paused = true;
  let _currentTime = 0;
  let _duration = 22.95;
  let _readyState = 0;
  let _networkState = 0;
  let _videoWidth = 0;
  let _videoHeight = 0;
  let _buffered = [];
  let _error = null;
  let _loop = true;
  let _preload = 'none';
  let _poster = '/assets/film/a-r5/poster-frame0-1080p.v5.webp';

  const metrics = {
    srcAssignments: [],
    loadCalls: 0,
    playCalls: 0,
    pauseCalls: 0,
    seekCalls: [],
    rvfcCalls: 0
  };

  let playBehavior = async () => {
    _paused = false;
  };
  let loadBehavior = null;
  let nextRvfcId = 1;

  Object.defineProperties(el, {
    src: {
      get() { return _src; },
      set(val) {
        const next = String(val || '');
        _src = next;
        if (next) el.setAttribute('src', next);
        else el.removeAttribute('src');
        metrics.srcAssignments.push(next);
      }
    },
    currentSrc: {
      get() { return _currentSrc; },
      set(val) { _currentSrc = String(val || ''); }
    },
    poster: {
      get() { return _poster; },
      set(val) { _poster = String(val || ''); el.setAttribute('poster', _poster); }
    },
    preload: {
      get() { return _preload; },
      set(val) { _preload = String(val || ''); }
    },
    loop: {
      get() { return _loop; },
      set(val) { _loop = Boolean(val); }
    },
    muted: {
      get() { return _muted; },
      set(val) { _muted = Boolean(val); }
    },
    volume: {
      get() { return _volume; },
      set(val) { _volume = Number(val); }
    },
    paused: {
      get() { return _paused; },
      set(val) { _paused = Boolean(val); }
    },
    seeking: {
      get() { return false; }
    },
    currentTime: {
      get() { return _currentTime; },
      set(val) {
        const n = Number(val);
        _currentTime = n;
        metrics.seekCalls.push(n);
      }
    },
    duration: {
      get() { return _duration; },
      set(val) { _duration = val; }
    },
    readyState: {
      get() { return _readyState; },
      set(val) { _readyState = val; }
    },
    networkState: {
      get() { return _networkState; },
      set(val) { _networkState = val; }
    },
    videoWidth: {
      get() { return _videoWidth; },
      set(val) { _videoWidth = val; }
    },
    videoHeight: {
      get() { return _videoHeight; },
      set(val) { _videoHeight = val; }
    },
    error: {
      get() { return _error; },
      set(val) { _error = val; }
    },
    buffered: {
      get() { return makeTimeRanges(_buffered); }
    }
  });

  const baseRemoveAttr = el.removeAttribute.bind(el);
  el.removeAttribute = (name) => {
    baseRemoveAttr(name);
    if (name === 'src') {
      _src = '';
    }
  };

  el.canPlayType = () => 'probably';
  el.getVideoPlaybackQuality = () => ({ totalVideoFrames: 120, droppedVideoFrames: 0 });
  el.requestVideoFrameCallback = () => {
    metrics.rvfcCalls += 1;
    return nextRvfcId++;
  };
  el.cancelVideoFrameCallback = () => {};

  el.load = () => {
    metrics.loadCalls += 1;
    _error = null;
    if (typeof loadBehavior === 'function') {
      loadBehavior(el);
    } else if (_src) {
      _currentSrc = _src;
      _readyState = 4;
      _networkState = 1;
      _duration = 22.95;
      _videoWidth = _src.includes('light') ? 960 : 1920;
      _videoHeight = _src.includes('light') ? 540 : 1080;
      _buffered = [[0, 12]];
    } else {
      _currentSrc = '';
      _readyState = 0;
      _networkState = 0;
      _videoWidth = 0;
      _videoHeight = 0;
      _buffered = [];
    }
  };

  el.play = async () => {
    metrics.playCalls += 1;
    return playBehavior(el);
  };

  el.pause = () => {
    metrics.pauseCalls += 1;
    _paused = true;
  };

  el._metrics = metrics;
  el._setBuffered = (pairs) => { _buffered = pairs.map((r) => [...r]); };
  el._setPlayBehavior = (fn) => { playBehavior = fn; };
  el._setLoadBehavior = (fn) => { loadBehavior = fn; };
  el._resetMetrics = () => {
    metrics.srcAssignments.length = 0;
    metrics.loadCalls = 0;
    metrics.playCalls = 0;
    metrics.pauseCalls = 0;
    metrics.seekCalls.length = 0;
    metrics.rvfcCalls = 0;
  };

  return el;
}

function createStorageMock() {
  const store = new Map();
  return {
    getItem(k) { return store.has(k) ? store.get(k) : null; },
    setItem(k, v) { store.set(k, String(v)); },
    removeItem(k) { store.delete(k); },
    clear() { store.clear(); }
  };
}

function createProbe206Response(byteCount = 16384, totalBytes = 2822812) {
  let readDone = false;
  return {
    status: 206,
    headers: {
      get(name) {
        const key = String(name).toLowerCase();
        if (key === 'content-range') return `bytes 0-${byteCount - 1}/${totalBytes}`;
        if (key === 'content-length') return String(byteCount);
        return null;
      }
    },
    body: {
      getReader() {
        return {
          async read() {
            if (!readDone) {
              readDone = true;
              return { value: new Uint8Array(byteCount), done: false };
            }
            return { value: undefined, done: true };
          },
          async cancel() {},
          releaseLock() {}
        };
      },
      async cancel() {}
    }
  };
}

function createProbeStatusResponse(status) {
  return {
    status,
    headers: { get() { return null; } },
    body: { async cancel() {} }
  };
}

function setupFilmEnv({
  reducedMotion = false,
  hidden = false,
  onLine = true,
  connection = null,
  savedSoundPref = null,
  onScreen = true,
  fetchImpl = null,
  manualTimers = false
} = {}) {
  const globalKeys = [
    'window',
    'document',
    'navigator',
    'localStorage',
    'sessionStorage',
    'fetch',
    'requestAnimationFrame',
    'cancelAnimationFrame',
    'IntersectionObserver',
    'MutationObserver',
    'CSS'
  ];
  const prevDescriptors = new Map();
  for (const key of globalKeys) {
    prevDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const setGlobal = (key, value) => {
    Object.defineProperty(globalThis, key, {
      value,
      configurable: true,
      writable: true,
      enumerable: true
    });
  };

  const localStore = createStorageMock();
  const sessionStore = createStorageMock();
  if (savedSoundPref) {
    sessionStore.setItem(SOUND_PREF_KEY, savedSoundPref);
    localStore.setItem(SOUND_PREF_KEY, savedSoundPref);
  }

  const byId = new Map();
  const register = (el) => {
    if (el.id) byId.set(el.id, el);
    return el;
  };

  const docEl = register(createMockElement('html', ''));
  const bodyEl = register(createMockElement('body', ''));
  const headerEl = register(createMockElement('header', 'site-header', { left: 0, top: 0, width: 1440, height: 87 }));
  headerEl.classList.add('site-header');

  const sceneEl = register(createMockElement('section', 'top', { left: 0, top: 0, width: 1440, height: 2200 }));
  sceneEl.classList.add('lcm-scene');

  const stickyRect = onScreen
    ? { left: 0, top: 0, width: 1440, height: 900 }
    : { left: 0, top: -2000, width: 1440, height: 900 };
  const stickyEl = register(createMockElement('div', 'lcm-sticky', stickyRect));
  const heroStageEl = register(createMockElement('div', 'lcm-hero-stage', stickyRect));
  const heroCopyEl = register(createMockElement('div', 'lcm-hero-copy', { left: 80, top: 200, width: 520, height: 420 }));
  const bgMarkEl = register(createMockElement('div', 'lcm-bg-mark'));
  const slotEl = register(createMockElement('div', 'lcm-film-slot', { left: 680, top: 200, width: 640, height: 360 }));
  const discWrap = register(createMockElement('div', 'lcm-disc-wrap', { left: 0, top: 800, width: 1440, height: 76 }));
  const clipEl = register(createMockElement('div', 'lcm-film-clip', stickyRect));
  const frameEl = register(createMockElement('div', 'lcm-film-frame', stickyRect));
  const posterUnderlayEl = register(createMockElement('img', 'lcm-poster-underlay', stickyRect));
  posterUnderlayEl.src = '/assets/film/a-r5/poster-frame0-1080p.v5.webp';

  const videoEl = register(createMockVideoElement());
  const switchBridgeCanvas = register(createMockElement('canvas', 'lcm-switch-bridge'));
  switchBridgeCanvas.hidden = true;
  switchBridgeCanvas.width = 1;
  switchBridgeCanvas.height = 1;
  switchBridgeCanvas.getContext = () => ({ drawImage() {} });

  const soundBtn = register(createMockElement('button', 'lcm-sound-btn', { left: 1368, top: 20, width: 48, height: 48 }));
  const fallbackWrap = register(createMockElement('div', 'film-autoplay-fallback'));
  fallbackWrap.hidden = true;
  const fallbackBtn = register(createMockElement('button', 'film-autoplay-btn'));
  const resilienceWrap = register(createMockElement('div', 'lcm-resilience-wrap'));
  resilienceWrap.hidden = true;
  const resilienceBtn = register(createMockElement('button', 'lcm-resilience-btn'));
  const resilienceLabel = register(createMockElement('span', 'lcm-resilience-label'));

  clipEl.appendChild(posterUnderlayEl);
  clipEl.appendChild(videoEl);
  clipEl.appendChild(switchBridgeCanvas);
  sceneEl.appendChild(stickyEl);
  stickyEl.appendChild(heroStageEl);
  stickyEl.appendChild(clipEl);
  stickyEl.appendChild(frameEl);
  heroStageEl.appendChild(heroCopyEl);
  heroStageEl.appendChild(bgMarkEl);
  heroStageEl.appendChild(slotEl);
  heroStageEl.appendChild(discWrap);

  const docEvents = createEventTargetMixin();
  const winEvents = createEventTargetMixin();

  let _hidden = hidden;
  let _onLine = onLine;

  let nextTimerId = 1;
  const timers = new Map();
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  const realSetInterval = globalThis.setInterval;
  const realClearInterval = globalThis.clearInterval;

  const scheduleTimer = (fn, ms, repeat) => {
    if (!manualTimers) {
      return repeat ? realSetInterval(fn, ms) : realSetTimeout(fn, ms);
    }
    const id = nextTimerId++;
    timers.set(id, { fn, ms, repeat });
    return id;
  };
  const cancelTimer = (id) => {
    if (!manualTimers) {
      realClearTimeout(id);
      realClearInterval(id);
      return;
    }
    timers.delete(id);
  };

  const mockWindow = {
    location: { href: 'https://mondo.test/', hash: '', origin: 'https://mondo.test' },
    innerWidth: 1440,
    innerHeight: 900,
    scrollY: 0,
    pageYOffset: 0,
    devicePixelRatio: 1,
    scrollTo() {},
    matchMedia(q) {
      return { matches: q.includes('prefers-reduced-motion') ? reducedMotion : false };
    },
    setTimeout: (fn, ms) => scheduleTimer(fn, ms, false),
    clearTimeout: cancelTimer,
    setInterval: (fn, ms) => scheduleTimer(fn, ms, true),
    clearInterval: cancelTimer,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    ...winEvents
  };

  const mockDocument = {
    documentElement: docEl,
    body: bodyEl,
    get hidden() { return _hidden; },
    set hidden(val) { _hidden = Boolean(val); },
    fonts: { ready: Promise.resolve() },
    getElementById(id) {
      return byId.get(id) || null;
    },
    querySelector(sel) {
      if (sel === '.site-header') return headerEl;
      if (sel.startsWith('#')) return byId.get(sel.slice(1)) || null;
      return null;
    },
    querySelectorAll() {
      return [];
    },
    ...docEvents
  };

  let connListeners = null;
  let connObj = null;
  if (connection) {
    connListeners = createEventTargetMixin();
    connObj = { ...connection, ...connListeners };
  }

  const mockNavigator = {
    get onLine() { return _onLine; },
    set onLine(val) { _onLine = Boolean(val); },
    get connection() { return connObj; },
    userActivation: { hasBeenActive: false },
    mediaCapabilities: {
      decodingInfo: async () => ({ supported: true, smooth: true, powerEfficient: true })
    }
  };

  const ioInstances = [];
  class MockIO {
    constructor(cb) {
      this.cb = cb;
      this.disconnected = false;
      ioInstances.push(this);
    }
    observe() {}
    disconnect() { this.disconnected = true; }
  }

  setGlobal('window', mockWindow);
  setGlobal('document', mockDocument);
  setGlobal('navigator', mockNavigator);
  setGlobal('localStorage', localStore);
  setGlobal('sessionStorage', sessionStore);
  setGlobal('requestAnimationFrame', mockWindow.requestAnimationFrame);
  setGlobal('cancelAnimationFrame', mockWindow.cancelAnimationFrame);
  setGlobal('IntersectionObserver', MockIO);
  setGlobal('CSS', { escape: (s) => s });
  setGlobal('fetch', fetchImpl || (async () => createProbe206Response()));

  return {
    root: mockDocument,
    window: mockWindow,
    navigator: mockNavigator,
    elements: {
      sceneEl,
      stickyEl,
      clipEl,
      posterUnderlayEl,
      videoEl,
      soundBtn,
      fallbackWrap,
      fallbackBtn,
      resilienceWrap,
      resilienceBtn,
      resilienceLabel
    },
    setOnScreen(val) {
      stickyEl._setRect({ top: val ? 0 : -2000 });
    },
    setHidden(val) {
      _hidden = Boolean(val);
    },
    setOnline(val) {
      _onLine = Boolean(val);
    },
    setConnection(next) {
      if (!connObj) return;
      Object.assign(connObj, next);
    },
    triggerIo() {
      for (const io of ioInstances) {
        if (!io.disconnected) io.cb([]);
      }
    },
    runTimersMatching(predicate) {
      for (const [id, entry] of [...timers.entries()]) {
        if (predicate(entry)) {
          if (!entry.repeat) timers.delete(id);
          entry.fn();
        }
      }
    },
    getTimerCount() {
      return timers.size;
    },
    cleanup() {
      for (const id of [...timers.keys()]) timers.delete(id);
      for (const [key, desc] of prevDescriptors.entries()) {
        if (desc) {
          Object.defineProperty(globalThis, key, desc);
        } else {
          delete globalThis[key];
        }
      }
    }
  };
}

describe('MONDO Batch 01 — Safe Playback Recovery & Buffer Preservation', () => {
  let activeCleanup = null;

  afterEach(() => {
    if (typeof activeCleanup === 'function') {
      activeCleanup();
      activeCleanup = null;
    }
  });

  function mountWithEnv(options = {}) {
    const env = setupFilmEnv({ manualTimers: true, ...options });
    const runtime = createCleanMorphRuntime({ root: env.root });
    activeCleanup = () => {
      runtime.destroy();
      env.cleanup();
    };
    return { env, runtime };
  }

  async function bootToPlayingLight30(env) {
    // Boot under 3g so initial tier is light_30
    env.setConnection({ effectiveType: '3g', downlink: 1.8, rtt: 120, saveData: false });
    await flushMicrotasks(10);
    env.elements.videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);
  }

  function enterStalledPosterViaWaiting(env, { time = 4.5, buffered = [[0, 5.0]] } = {}) {
    const { videoEl } = env.elements;
    videoEl.currentTime = time;
    videoEl.dispatchEvent('timeupdate');
    videoEl._setBuffered(buffered); // < 0.85s ahead
    videoEl.dispatchEvent('waiting');
    env.runTimersMatching((t) => !t.repeat && t.ms === 3200);
  }

  it('T01: Same source + healthy media + buffered position reuses resource with no src reassignment or load()', async () => {
    // Subcase A: NetInfo poster recovery reuses buffered light_30 and preserves adaptive state
    {
      const { env, runtime } = mountWithEnv({
        connection: { effectiveType: '3g', downlink: 1.8, rtt: 120, saveData: false },
        fetchImpl: async () => createProbe206Response(32768, 2822812)
      });
      const { videoEl, sceneEl, resilienceWrap, posterUnderlayEl } = env.elements;

      await bootToPlayingLight30(env);
      assert.equal(runtime.getState().selectedProfileId, 'light_30');
      assert.equal(runtime.getState().playbackState, 'ACTIVE');
      const initialLoadCount = videoEl._metrics.loadCalls;
      const initialSrcCount = videoEl._metrics.srcAssignments.length;
      const initialSwitches = runtime.getState().totalSwitchCount;
      assert.equal(initialLoadCount, 1);
      assert.equal(initialSrcCount, 1);

      // Enter STALLED_POSTER when buffer briefly dipped, then buffer fills again while on poster
      enterStalledPosterViaWaiting(env, { time: 4.5, buffered: [[0, 5.0]] });
      assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');
      assert.equal(resilienceWrap.hidden, false);

      videoEl.readyState = 4;
      videoEl.error = null;
      videoEl._setBuffered([[0, 12.0]]);

      // Trigger NetInfo 4g recovery (5 stable controller ticks -> loadAndStartSelectedProfile('light_30', { preserveTime: true }))
      env.setConnection({ effectiveType: '4g', downlink: 6.0, rtt: 40, saveData: false });
      for (let i = 0; i < 5; i += 1) {
        env.runTimersMatching((t) => t.repeat && t.ms === 600);
      }
      await flushMicrotasks(10);

      assert.equal(videoEl._metrics.loadCalls, initialLoadCount, 'load() must NOT be called during safe reuse');
      assert.equal(videoEl._metrics.srcAssignments.length, initialSrcCount, 'videoEl.src must NOT be reassigned during safe reuse');
      assert.equal(runtime.getState().playbackState, 'ACTIVE');
      assert.equal(runtime.getState().fallbackState, 'NONE');
      assert.equal(runtime.getState().totalSwitchCount, initialSwitches);
      assert.equal(resilienceWrap.hidden, true);
      assert.equal(sceneEl.classList.contains('is-poster-fallback'), false);
      assert.equal(posterUnderlayEl.style.opacity, '0');
      assert.equal(videoEl.currentTime, 4.5);
      activeCleanup();
      activeCleanup = null;
    }

    // Subcase B: executeRecoveryProbe (2x 206 probes) reuses buffered light_30 without reload
    {
      let probeCalls = 0;
      const origPerfNow = performance.now.bind(performance);
      const origGetEntriesByName = performance.getEntriesByName?.bind(performance);
      let perfOffsetMs = 0;
      performance.now = () => origPerfNow() + perfOffsetMs;
      performance.getEntriesByName = (href) => {
        if (String(href).includes('cmfl_probe=')) {
          return [{
            name: String(href),
            transferSize: 32768,
            encodedBodySize: 32768,
            requestStart: 1,
            responseStart: 12,
            responseEnd: 32
          }];
        }
        return origGetEntriesByName ? origGetEntriesByName(href) : [];
      };

      try {
        const { env, runtime } = mountWithEnv({
          connection: { effectiveType: '3g', downlink: 1.8, rtt: 120, saveData: false },
          fetchImpl: async () => {
            probeCalls += 1;
            perfOffsetMs += 20;
            return createProbe206Response(32768, 2822812);
          }
        });
        const { videoEl } = env.elements;
        await bootToPlayingLight30(env);

        enterStalledPosterViaWaiting(env, { time: 4.5, buffered: [[0, 5.0]] });
        videoEl.readyState = 4;
        videoEl._setBuffered([[0, 12.0]]);
        videoEl._resetMetrics();

        // Run 1st recovery probe timer (exclude 6500ms abort timeout)
        env.runTimersMatching((t) => !t.repeat && t.ms !== 6500);
        await flushMicrotasks(10);
        // Advance controller tick (600ms) so next recovery probe is scheduled, then run it
        env.runTimersMatching((t) => t.repeat && t.ms === 600);
        env.runTimersMatching((t) => !t.repeat && t.ms !== 6500);
        await flushMicrotasks(12);

        assert.equal(probeCalls, 2);
        assert.equal(videoEl._metrics.loadCalls, 0, 'Probe-triggered recovery must reuse buffered resource without load()');
        assert.equal(videoEl._metrics.srcAssignments.length, 0);
        assert.equal(videoEl._metrics.playCalls, 1);
        assert.equal(runtime.getState().playbackState, 'ACTIVE');
        assert.equal(runtime.getState().fallbackState, 'NONE');
      } finally {
        performance.now = origPerfNow;
        if (origGetEntriesByName) performance.getEntriesByName = origGetEntriesByName;
      }
    }
  });

  it('T02: Manual Retry Film with reusable buffer safely resumes without forced reload and waits for play() confirmation', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 120, saveData: false }
    });
    const { videoEl, resilienceBtn, resilienceWrap, sceneEl, posterUnderlayEl } = env.elements;

    await bootToPlayingLight30(env);
    enterStalledPosterViaWaiting(env, { time: 6.2, buffered: [[0, 6.5]] });
    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');

    // Buffer recovers to cover currentTime=6.2 with >=1.5s margin
    videoEl._setBuffered([[0, 14.0]]);
    videoEl.readyState = 4;

    const deferredPlay = createDeferred();
    videoEl._setPlayBehavior(async () => {
      await deferredPlay.promise;
      videoEl.paused = false;
    });

    videoEl._resetMetrics();
    const clickPromise = resilienceBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks(4);

    // While play() is still pending: poster & Retry Film MUST stay visible, NOT ACTIVE yet!
    assert.equal(videoEl._metrics.loadCalls, 0);
    assert.equal(videoEl._metrics.srcAssignments.length, 0);
    assert.equal(resilienceWrap.hidden, false);
    assert.equal(sceneEl.classList.contains('is-poster-fallback'), true);
    assert.notEqual(runtime.getState().playbackState, 'ACTIVE');

    // Confirm playback
    deferredPlay.resolve();
    await clickPromise;
    await flushMicrotasks(4);

    assert.equal(videoEl._metrics.loadCalls, 0, 'Manual Retry Film must not call load() when buffer is reusable');
    assert.equal(videoEl._metrics.srcAssignments.length, 0, 'Manual Retry Film must not reassign src when buffer is reusable');
    assert.equal(videoEl._metrics.playCalls, 1);
    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(runtime.getState().fallbackState, 'NONE');
    assert.equal(resilienceWrap.hidden, true);
    assert.equal(sceneEl.classList.contains('is-poster-fallback'), false);
    assert.equal(posterUnderlayEl.style.opacity, '0');
    assert.equal(videoEl.currentTime, 6.2);
  });

  it('T03: Online recovery from OFFLINE_POSTER with reusable buffer resumes safely without unnecessary reload', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '4g', downlink: 10, rtt: 30, saveData: false }
    });
    const { videoEl, sceneEl, resilienceWrap } = env.elements;

    await flushMicrotasks(10); // boots high_60
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);
    assert.equal(runtime.getState().selectedProfileId, 'high_60');

    // Simulate offline when readyState briefly dropped to 2 while buffered range still covers position
    videoEl.currentTime = 5.0;
    videoEl.dispatchEvent('timeupdate');
    videoEl.readyState = 2;
    videoEl._setBuffered([[0, 9.0]]);
    videoEl.pause();
    env.setOnline(false);
    env.window.dispatchEvent('offline');

    assert.equal(runtime.getState().fallbackState, 'OFFLINE_POSTER');
    assert.equal(resilienceWrap.hidden, false);
    assert.equal(sceneEl.classList.contains('is-poster-fallback'), true);

    const deferredPlay = createDeferred();
    videoEl._setPlayBehavior(async () => {
      await deferredPlay.promise;
      videoEl.paused = false;
    });

    videoEl._resetMetrics();
    env.setOnline(true);
    env.window.dispatchEvent('online');
    await flushMicrotasks(4);

    // Must not clear OFFLINE_POSTER before play() resolves
    assert.equal(resilienceWrap.hidden, false);
    assert.equal(sceneEl.classList.contains('is-poster-fallback'), true);
    assert.equal(videoEl._metrics.loadCalls, 0);
    assert.equal(videoEl._metrics.srcAssignments.length, 0);

    deferredPlay.resolve();
    await flushMicrotasks(6);

    assert.equal(videoEl._metrics.loadCalls, 0, 'Online recovery with reusable buffer must not call load()');
    assert.equal(videoEl._metrics.srcAssignments.length, 0, 'Online recovery with reusable buffer must not reassign src');
    assert.equal(videoEl._metrics.playCalls, 1);
    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(runtime.getState().fallbackState, 'NONE');
    assert.equal(resilienceWrap.hidden, true);
    assert.equal(videoEl.currentTime, 5.0);
  });

  it('T04: Different requested source/profile performs legitimate source switch and reload', async () => {
    // Subcase A: Adaptive stall downgrade switches high_60 -> high_30 via switchProfile
    {
      const { env, runtime } = mountWithEnv({
        connection: { effectiveType: '4g', downlink: 10, rtt: 30, saveData: false }
      });
      const { videoEl } = env.elements;

      await flushMicrotasks(10); // boots high_60
      videoEl.dispatchEvent('playing');
      await flushMicrotasks(4);
      assert.equal(runtime.getState().selectedProfileId, 'high_60');

      videoEl.currentTime = 4.0;
      videoEl.dispatchEvent('timeupdate');
      videoEl._resetMetrics();

      // Trigger prolonged stall waiting -> downgrade from high_60 to high_30
      videoEl.dispatchEvent('waiting');
      env.runTimersMatching((t) => !t.repeat && t.ms === 2200);
      await flushMicrotasks(8);

      assert.equal(runtime.getState().selectedProfileId, 'high_30');
      assert.equal(videoEl._metrics.srcAssignments.length, 1);
      assert.equal(videoEl._metrics.srcAssignments[0], QUALITY_PROFILES.high_30.src);
      assert.equal(videoEl._metrics.loadCalls, 1);
      activeCleanup();
      activeCleanup = null;
    }

    // Subcase B (I-2): Direct cross-profile recovery via loadAndStartSelectedProfile (high_60 outage -> light_30)
    {
      let phase = 'outage';
      const origPerfNow = performance.now.bind(performance);
      const origGetEntriesByName = performance.getEntriesByName?.bind(performance);
      let perfOffsetMs = 0;
      performance.now = () => origPerfNow() + perfOffsetMs;
      performance.getEntriesByName = (href) => {
        if (String(href).includes('cmfl_probe=')) {
          return [{
            name: String(href),
            transferSize: 32768,
            encodedBodySize: 32768,
            requestStart: 1,
            responseStart: 12,
            responseEnd: 32
          }];
        }
        return origGetEntriesByName ? origGetEntriesByName(href) : [];
      };

      try {
        const { env, runtime } = mountWithEnv({
          connection: { effectiveType: '4g', downlink: 10, rtt: 30, saveData: false },
          fetchImpl: async () => {
            if (phase === 'outage') {
              return createProbeStatusResponse(503);
            }
            perfOffsetMs += 20;
            return createProbe206Response(32768, 2822812);
          }
        });
        const { videoEl, resilienceBtn, resilienceWrap } = env.elements;

        await flushMicrotasks(10); // boots high_60
        videoEl.dispatchEvent('playing');
        await flushMicrotasks(4);
        assert.equal(runtime.getState().selectedProfileId, 'high_60');
        assert.equal(videoEl.src, QUALITY_PROFILES.high_60.src);

        // Confirm origin outage on high_60 -> MEDIA_ERROR_POSTER
        videoEl.currentTime = 4.2;
        videoEl.dispatchEvent('timeupdate');
        videoEl.error = { code: 2, message: 'MEDIA_ERR_NETWORK' };
        videoEl.dispatchEvent('error');
        await flushMicrotasks(12);
        assert.equal(runtime.getState().fallbackState, 'MEDIA_ERROR_POSTER');
        assert.equal(resilienceWrap.hidden, false);

        // Origin recovers; recovery probe calls loadAndStartSelectedProfile('light_30', { preserveTime: true })
        phase = 'healthy';
        const deferredPlay = createDeferred();
        videoEl._setPlayBehavior(async () => {
          await deferredPlay.promise;
          videoEl.paused = false;
        });
        videoEl._resetMetrics();

        // Probe 1
        env.runTimersMatching((t) => !t.repeat && t.ms !== 6500);
        await flushMicrotasks(10);
        // Poll controller so Probe 2 schedules, then run Probe 2
        env.runTimersMatching((t) => t.repeat && t.ms === 600);
        env.runTimersMatching((t) => !t.repeat && t.ms !== 6500);
        await flushMicrotasks(12);

        // While loadAndStartSelectedProfile('light_30') is awaiting play():
        assert.equal(runtime.getState().selectedProfileId, 'light_30');
        assert.equal(videoEl.src, QUALITY_PROFILES.light_30.src);
        assert.equal(videoEl._metrics.loadCalls, 1);
        assert.equal(videoEl._metrics.playCalls, 1);
        assert.equal(runtime.getState().fallbackState, 'MEDIA_ERROR_POSTER');
        assert.equal(resilienceWrap.hidden, false);
        assert.equal(runtime.getState().recoveryInFlight, true);

        // Concurrent triggers while recovery is in flight must coalesce with no duplicate load/play
        env.window.dispatchEvent('online');
        const dupClick = resilienceBtn.dispatchEvent({ type: 'click' });
        await flushMicrotasks(4);
        assert.equal(videoEl._metrics.loadCalls, 1, 'Concurrent trigger must not cause duplicate load()');
        assert.equal(videoEl._metrics.playCalls, 1, 'Concurrent trigger must not cause duplicate play()');

        deferredPlay.resolve();
        await dupClick;
        await flushMicrotasks(6);

        assert.equal(runtime.getState().selectedProfileId, 'light_30');
        assert.equal(videoEl.src, QUALITY_PROFILES.light_30.src);
        assert.equal(runtime.getState().playbackState, 'ACTIVE');
        assert.equal(runtime.getState().fallbackState, 'NONE');
        assert.equal(resilienceWrap.hidden, true);
        assert.equal(runtime.getState().recoveryInFlight, false);
      } finally {
        performance.now = origPerfNow;
        if (origGetEntriesByName) performance.getEntriesByName = origGetEntriesByName;
      }
    }
  });

  it('T05: Active MediaError rejects unsafe reuse and performs full reload', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 120, saveData: false }
    });
    const { videoEl, resilienceBtn } = env.elements;

    await bootToPlayingLight30(env);
    enterStalledPosterViaWaiting(env, { time: 5.0, buffered: [[0, 5.4]] });

    // Even with matching src, readyState=4, and full buffered coverage, active MediaError forbids reuse
    videoEl.readyState = 4;
    videoEl._setBuffered([[0, 15.0]]);
    videoEl.error = { code: 4, message: 'MEDIA_ERR_SRC_NOT_SUPPORTED' };

    videoEl._resetMetrics();
    resilienceBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks(8);

    assert.equal(videoEl._metrics.srcAssignments.length, 1, 'Active MediaError must trigger src reassignment');
    assert.equal(videoEl._metrics.srcAssignments[0], QUALITY_PROFILES.light_30.src);
    assert.equal(videoEl._metrics.loadCalls, 1, 'Active MediaError must trigger load()');
    assert.equal(runtime.getState().playbackState, 'ACTIVE');
  });

  it('T06: Missing metadata or unusable/disjoint buffered ranges trigger full reload rather than unsafe reuse', async () => {
    // Subcase A: Disjoint buffered ranges where last range end is large (22.95), but gap exists at resumeTime (5.0)
    {
      const { env } = mountWithEnv({
        connection: { effectiveType: '3g', downlink: 1.8, rtt: 120, saveData: false }
      });
      const { videoEl, resilienceBtn } = env.elements;
      await bootToPlayingLight30(env);

      enterStalledPosterViaWaiting(env, { time: 5.0, buffered: [[0, 2.0]] });
      videoEl.readyState = 4;
      // Trap: end(length - 1) is 22.95, but [2.0, 18.0] is unbuffered!
      videoEl._setBuffered([[0, 2.0], [18.0, 22.95]]);

      videoEl._resetMetrics();
      resilienceBtn.dispatchEvent({ type: 'click' });
      await flushMicrotasks(8);

      assert.equal(videoEl._metrics.loadCalls, 1, 'Disjoint buffered range with gap at resumeTime must reload');
      assert.equal(videoEl._metrics.srcAssignments.length, 1);
      activeCleanup();
      activeCleanup = null;
    }

    // Subcase B: Insufficient safety margin ahead of resumeTime (only 0.3s buffered ahead)
    {
      const { env } = mountWithEnv({
        connection: { effectiveType: '3g', downlink: 1.8, rtt: 120, saveData: false }
      });
      const { videoEl, resilienceBtn } = env.elements;
      await bootToPlayingLight30(env);

      enterStalledPosterViaWaiting(env, { time: 5.0, buffered: [[0, 5.3]] });
      videoEl.readyState = 4;
      videoEl._setBuffered([[0, 5.3], [19.0, 22.95]]);

      videoEl._resetMetrics();
      resilienceBtn.dispatchEvent({ type: 'click' });
      await flushMicrotasks(8);

      assert.equal(videoEl._metrics.loadCalls, 1, 'Insufficient contiguous safety margin must reload');
      activeCleanup();
      activeCleanup = null;
    }

    // Subcase C: Missing metadata (readyState < 2 / NaN duration / zero dimensions)
    {
      const { env } = mountWithEnv({
        connection: { effectiveType: '3g', downlink: 1.8, rtt: 120, saveData: false }
      });
      const { videoEl, resilienceBtn } = env.elements;
      await bootToPlayingLight30(env);

      enterStalledPosterViaWaiting(env, { time: 4.0, buffered: [[0, 12.0]] });
      videoEl.readyState = 1; // HAVE_METADATA only
      videoEl.duration = NaN;
      videoEl.videoWidth = 0;

      videoEl._resetMetrics();
      resilienceBtn.dispatchEvent({ type: 'click' });
      await flushMicrotasks(8);

      assert.equal(videoEl._metrics.loadCalls, 1, 'Missing metadata / readyState < 2 must reload');
      activeCleanup();
      activeCleanup = null;
    }

    // Subcase D: Near-end tail with tiny isolated range and no wrap buffer triggers reload
    {
      const { env } = mountWithEnv({
        connection: { effectiveType: '3g', downlink: 1.8, rtt: 120, saveData: false }
      });
      const { videoEl, resilienceBtn } = env.elements;
      await bootToPlayingLight30(env);

      enterStalledPosterViaWaiting(env, { time: 22.8, buffered: [[22.7, 22.95]] });
      videoEl.readyState = 4;
      videoEl._setBuffered([[22.7, 22.95]]);

      videoEl._resetMetrics();
      resilienceBtn.dispatchEvent({ type: 'click' });
      await flushMicrotasks(8);

      assert.equal(videoEl._metrics.loadCalls, 1, 'Tiny near-end fragment without loop-wrap buffer must reload');
    }
  });

  it('T07: Timestamp, loop behavior, mute and volume remain preserved through recovery', async () => {
    // Subcase A: Unmuted with custom volume and preserved timestamp
    {
      const { env, runtime } = mountWithEnv({
        connection: { effectiveType: '3g', downlink: 1.8, rtt: 120, saveData: false },
        savedSoundPref: 'on'
      });
      const { videoEl, resilienceBtn } = env.elements;
      await bootToPlayingLight30(env);

      videoEl.muted = false;
      videoEl.volume = 0.64;
      videoEl.loop = false; // verify recovery enforces loop=true
      enterStalledPosterViaWaiting(env, { time: 7.5, buffered: [[0, 7.8]] });
      videoEl._setBuffered([[0, 15.0]]);
      videoEl.readyState = 4;

      videoEl._resetMetrics();
      resilienceBtn.dispatchEvent({ type: 'click' });
      await flushMicrotasks(8);

      assert.equal(videoEl._metrics.loadCalls, 0);
      assert.equal(runtime.getState().playbackState, 'ACTIVE');
      assert.equal(videoEl.loop, true);
      assert.equal(videoEl.muted, false);
      assert.equal(videoEl.volume, 0.64);
      assert.equal(videoEl.currentTime, 7.5);
      activeCleanup();
      activeCleanup = null;
    }

    // Subcase B: Explicitly muted preference + drifted currentTime restores lastPreservedTimestamp without unmuting
    {
      const { env, runtime } = mountWithEnv({
        connection: { effectiveType: '3g', downlink: 1.8, rtt: 120, saveData: false },
        savedSoundPref: 'muted'
      });
      const { videoEl, resilienceBtn } = env.elements;
      await bootToPlayingLight30(env);

      videoEl.muted = true;
      videoEl.volume = BASE_SOUND_VOLUME;
      enterStalledPosterViaWaiting(env, { time: 8.4, buffered: [[0, 8.7]] });
      videoEl._setBuffered([[0, 16.0]]);
      videoEl.readyState = 4;
      videoEl.currentTime = 0.1; // simulate drift

      videoEl._resetMetrics();
      resilienceBtn.dispatchEvent({ type: 'click' });
      await flushMicrotasks(8);

      assert.equal(videoEl._metrics.loadCalls, 0);
      assert.equal(runtime.getState().playbackState, 'ACTIVE');
      assert.equal(videoEl.loop, true);
      assert.equal(videoEl.muted, true);
      assert.equal(videoEl.volume, BASE_SOUND_VOLUME);
      assert.equal(videoEl.currentTime, 8.4);
    }
  });

  it('T08: Rapid repeated recovery triggers coalesce with no overlapping recovery or duplicate loads', async () => {
    // Subcase A: Rapid Retry Film clicks + online event on reusable buffer
    {
      const { env, runtime } = mountWithEnv({
        connection: { effectiveType: '3g', downlink: 1.8, rtt: 120, saveData: false }
      });
      const { videoEl, resilienceBtn } = env.elements;
      await bootToPlayingLight30(env);

      enterStalledPosterViaWaiting(env, { time: 5.0, buffered: [[0, 5.2]] });
      videoEl._setBuffered([[0, 12.0]]);
      videoEl.readyState = 4;

      const deferredPlay = createDeferred();
      videoEl._setPlayBehavior(async () => {
        await deferredPlay.promise;
        videoEl.paused = false;
      });

      videoEl._resetMetrics();
      const p1 = resilienceBtn.dispatchEvent({ type: 'click' });
      const p2 = resilienceBtn.dispatchEvent({ type: 'click' });
      const p3 = resilienceBtn.dispatchEvent({ type: 'click' });
      env.window.dispatchEvent('online');
      await flushMicrotasks(6);

      assert.equal(videoEl._metrics.playCalls, 1, 'Rapid repeated triggers must coalesce onto one play() attempt');
      assert.equal(videoEl._metrics.loadCalls, 0);

      deferredPlay.resolve();
      await Promise.all([p1, p2, p3]);
      await flushMicrotasks(4);

      assert.equal(videoEl._metrics.playCalls, 1);
      assert.equal(runtime.getState().playbackState, 'ACTIVE');
      assert.equal(runtime.getState().recoveryInFlight, false);
      activeCleanup();
      activeCleanup = null;
    }

    // Subcase B: Rapid repeated triggers when reload IS required -> only 1 load() and 1 play()
    {
      const { env, runtime } = mountWithEnv({
        connection: { effectiveType: '3g', downlink: 1.8, rtt: 120, saveData: false }
      });
      const { videoEl, resilienceBtn } = env.elements;
      await bootToPlayingLight30(env);

      enterStalledPosterViaWaiting(env, { time: 5.0, buffered: [[0, 5.2]] });
      videoEl._setBuffered([]); // unusable -> reload required

      const deferredPlay = createDeferred();
      videoEl._setPlayBehavior(async () => {
        await deferredPlay.promise;
        videoEl.paused = false;
      });

      videoEl._resetMetrics();
      resilienceBtn.dispatchEvent({ type: 'click' });
      resilienceBtn.dispatchEvent({ type: 'click' });
      env.window.dispatchEvent('online');
      await flushMicrotasks(6);

      assert.equal(videoEl._metrics.loadCalls, 1, 'Rapid triggers must not trigger duplicate loads');
      assert.equal(videoEl._metrics.playCalls, 1, 'Rapid triggers must not trigger overlapping play() calls');

      deferredPlay.resolve();
      await flushMicrotasks(6);

      assert.equal(runtime.getState().playbackState, 'ACTIVE');
      assert.equal(runtime.getState().recoveryInFlight, false);
    }
  });

  it('T09: Hidden tab, offscreen media, and reduced-motion guards remain respected', async () => {
    // Subcase A: Reduced motion
    {
      const { env, runtime } = mountWithEnv({ reducedMotion: true });
      const { videoEl, resilienceBtn } = env.elements;
      await flushMicrotasks(6);

      assert.equal(runtime.getState().playbackState, 'REDUCED_MOTION_PAUSED');
      videoEl._resetMetrics();
      env.window.dispatchEvent('online');
      resilienceBtn.dispatchEvent({ type: 'click' });
      await flushMicrotasks(6);

      assert.equal(videoEl._metrics.playCalls, 0);
      assert.equal(videoEl._metrics.loadCalls, 0);
      assert.equal(runtime.getState().playbackState, 'REDUCED_MOTION_PAUSED');
      activeCleanup();
      activeCleanup = null;
    }

    // Subcase B: Hidden tab blocks recovery and cancels mid-flight recovery
    {
      const { env, runtime } = mountWithEnv({
        connection: { effectiveType: '3g', downlink: 1.8, rtt: 120, saveData: false }
      });
      const { videoEl, resilienceBtn } = env.elements;
      await bootToPlayingLight30(env);

      enterStalledPosterViaWaiting(env, { time: 4.0, buffered: [[0, 4.3]] });
      videoEl._setBuffered([[0, 12.0]]);
      videoEl.readyState = 4;

      // Attempt while tab is already hidden
      env.setHidden(true);
      env.root.dispatchEvent('visibilitychange');
      videoEl._resetMetrics();
      env.window.dispatchEvent('online');
      resilienceBtn.dispatchEvent({ type: 'click' });
      await flushMicrotasks(6);

      assert.equal(videoEl._metrics.playCalls, 0, 'Hidden tab must block recovery play()');
      assert.notEqual(runtime.getState().playbackState, 'ACTIVE');

      // Tab becomes visible, start recovery, then tab hides mid-flight before play() resolves
      env.setHidden(false);
      env.root.dispatchEvent('visibilitychange');
      const deferredPlay = createDeferred();
      videoEl._setPlayBehavior(async () => {
        await deferredPlay.promise;
        videoEl.paused = false;
      });
      resilienceBtn.dispatchEvent({ type: 'click' });
      await flushMicrotasks(4);

      env.setHidden(true);
      env.root.dispatchEvent('visibilitychange');
      deferredPlay.resolve();
      await flushMicrotasks(6);

      assert.notEqual(runtime.getState().playbackState, 'ACTIVE', 'Mid-flight tab hide must prevent ACTIVE state');
      activeCleanup();
      activeCleanup = null;
    }

    // Subcase C: Offscreen media blocks recovery
    {
      const { env, runtime } = mountWithEnv({
        connection: { effectiveType: '3g', downlink: 1.8, rtt: 120, saveData: false }
      });
      const { videoEl, resilienceBtn } = env.elements;
      await bootToPlayingLight30(env);

      enterStalledPosterViaWaiting(env, { time: 4.0, buffered: [[0, 4.3]] });
      videoEl._setBuffered([[0, 12.0]]);
      videoEl.readyState = 4;

      env.setOnScreen(false);
      env.triggerIo();
      videoEl._resetMetrics();

      env.window.dispatchEvent('online');
      resilienceBtn.dispatchEvent({ type: 'click' });
      await flushMicrotasks(6);

      assert.equal(videoEl._metrics.playCalls, 0, 'Offscreen media must not play during recovery');
      assert.notEqual(runtime.getState().playbackState, 'ACTIVE');
    }
  });

  it('T10: play() rejection, especially NotAllowedError, does not produce false ACTIVE state', async () => {
    // Subcase A: NotAllowedError on both unmuted and muted fallback during safe reuse recovery
    {
      const { env, runtime } = mountWithEnv({
        connection: { effectiveType: '3g', downlink: 1.8, rtt: 120, saveData: false },
        savedSoundPref: 'on'
      });
      const { videoEl, resilienceBtn, fallbackWrap, sceneEl, posterUnderlayEl, soundBtn } = env.elements;
      await bootToPlayingLight30(env);

      enterStalledPosterViaWaiting(env, { time: 4.5, buffered: [[0, 4.8]] });
      videoEl._setBuffered([[0, 12.0]]);
      videoEl.readyState = 4;

      videoEl._setPlayBehavior(async () => {
        const err = new Error('Autoplay blocked');
        err.name = 'NotAllowedError';
        throw err;
      });

      videoEl._resetMetrics();
      resilienceBtn.dispatchEvent({ type: 'click' });
      await flushMicrotasks(8);

      assert.equal(videoEl._metrics.loadCalls, 0, 'NotAllowedError must not trigger reload');
      assert.equal(videoEl._metrics.playCalls, 2, 'Unmuted NotAllowedError should try muted fallback once');
      assert.notEqual(runtime.getState().playbackState, 'ACTIVE');
      assert.notEqual(runtime.getState().fallbackState, 'NONE');
      assert.equal(fallbackWrap.hidden, false);
      assert.equal(sceneEl.classList.contains('is-poster-fallback'), true);
      assert.equal(posterUnderlayEl.style.opacity, '1');
      assert.notEqual(soundBtn.getAttribute('data-sound-state'), 'on');
      activeCleanup();
      activeCleanup = null;
    }

    // Subcase B: Unmuted NotAllowedError falls back to muted play() and succeeds cleanly
    {
      const { env, runtime } = mountWithEnv({
        connection: { effectiveType: '3g', downlink: 1.8, rtt: 120, saveData: false },
        savedSoundPref: 'on'
      });
      const { videoEl, fallbackWrap, sceneEl } = env.elements;
      await bootToPlayingLight30(env);

      videoEl.readyState = 2;
      videoEl._setBuffered([[0, 10.0]]);
      videoEl.pause();
      env.setOnline(false);
      env.window.dispatchEvent('offline');

      videoEl._setPlayBehavior(async (el) => {
        if (!el.muted) {
          const err = new Error('Unmuted blocked');
          err.name = 'NotAllowedError';
          throw err;
        }
        el.paused = false;
      });

      videoEl._resetMetrics();
      env.setOnline(true);
      env.window.dispatchEvent('online');
      await flushMicrotasks(8);

      assert.equal(videoEl._metrics.loadCalls, 0);
      assert.equal(videoEl.muted, true);
      assert.equal(runtime.getState().playbackState, 'ACTIVE');
      assert.equal(runtime.getState().fallbackState, 'NONE');
      assert.equal(fallbackWrap.hidden, true);
      assert.equal(sceneEl.classList.contains('is-poster-fallback'), false);
      activeCleanup();
      activeCleanup = null;
    }

    // Subcase C: Generic non-NotAllowedError rejection leaves state non-ACTIVE and poster visible
    {
      const { env, runtime } = mountWithEnv({
        connection: { effectiveType: '3g', downlink: 1.8, rtt: 120, saveData: false }
      });
      const { videoEl, resilienceBtn, sceneEl } = env.elements;
      await bootToPlayingLight30(env);

      enterStalledPosterViaWaiting(env, { time: 4.5, buffered: [[0, 4.8]] });
      videoEl._setBuffered([[0, 12.0]]);
      videoEl.readyState = 4;

      videoEl._setPlayBehavior(async () => {
        const err = new Error('Decoder play failed');
        err.name = 'NotSupportedError';
        throw err;
      });

      resilienceBtn.dispatchEvent({ type: 'click' });
      await flushMicrotasks(8);

      assert.notEqual(runtime.getState().playbackState, 'ACTIVE');
      assert.notEqual(runtime.getState().fallbackState, 'NONE');
      assert.equal(sceneEl.classList.contains('is-poster-fallback'), true);
      activeCleanup();
      activeCleanup = null;
    }

    // Subcase D: NotAllowedError during tab-resume (resumePreservedPlayback) does not produce ACTIVE state
    {
      const { env, runtime } = mountWithEnv({
        connection: { effectiveType: '3g', downlink: 1.8, rtt: 120, saveData: false }
      });
      const { videoEl, fallbackWrap } = env.elements;
      await bootToPlayingLight30(env);

      env.setHidden(true);
      env.root.dispatchEvent('visibilitychange');
      assert.equal(runtime.getState().playbackState, 'TAB_PAUSED');

      videoEl._setPlayBehavior(async () => {
        const err = new Error('Tab resume blocked');
        err.name = 'NotAllowedError';
        throw err;
      });

      env.setHidden(false);
      env.root.dispatchEvent('visibilitychange');
      await flushMicrotasks(8);

      assert.notEqual(runtime.getState().playbackState, 'ACTIVE');
      assert.equal(fallbackWrap.hidden, false);
    }
  });

  it('T11: Existing outage confirmation (HTTP 503 x2) and poster fallback behavior remain intact', async () => {
    // Subcase A: 2x HTTP 503 confirms outage -> MEDIA_ERROR_POSTER + src cleared
    {
      const probedUrls = [];
      const { env, runtime } = mountWithEnv({
        connection: { effectiveType: '4g', downlink: 10, rtt: 30, saveData: false },
        fetchImpl: async (url) => {
          probedUrls.push(String(url));
          return createProbeStatusResponse(503);
        }
      });
      const { videoEl, sceneEl, resilienceWrap, resilienceLabel } = env.elements;

      await flushMicrotasks(10);
      videoEl.dispatchEvent('playing');
      await flushMicrotasks(4);

      videoEl.error = { code: 2, message: 'MEDIA_ERR_NETWORK' };
      videoEl.dispatchEvent('error');
      await flushMicrotasks(12);

      assert.equal(probedUrls.length, 2, 'Outage check must probe 2 renditions before confirming outage');
      assert.equal(runtime.getState().fallbackState, 'MEDIA_ERROR_POSTER');
      assert.equal(runtime.getState().playbackState, 'POSTER_FALLBACK');
      assert.equal(sceneEl.classList.contains('is-poster-fallback'), true);
      assert.equal(resilienceWrap.hidden, false);
      assert.equal(resilienceLabel.textContent, 'Retry Film');
      assert.equal(videoEl.hasAttribute('src'), false, 'Confirmed outage must clear src and release decoder');
      activeCleanup();
      activeCleanup = null;
    }

    // Subcase B: Isolated 503 on high_60 with healthy 206 on light_30 downgrades to high_30
    {
      let callIdx = 0;
      const { env, runtime } = mountWithEnv({
        connection: { effectiveType: '4g', downlink: 10, rtt: 30, saveData: false },
        fetchImpl: async () => {
          callIdx += 1;
          return callIdx === 1 ? createProbeStatusResponse(503) : createProbe206Response(16384, 2822812);
        }
      });
      const { videoEl } = env.elements;

      await flushMicrotasks(10);
      videoEl.dispatchEvent('playing');
      await flushMicrotasks(4);

      videoEl.error = { code: 2, message: 'MEDIA_ERR_NETWORK' };
      videoEl.dispatchEvent('error');
      await flushMicrotasks(12);

      assert.equal(callIdx, 2);
      assert.equal(runtime.getState().selectedProfileId, 'high_30');
      assert.equal(runtime.getState().fallbackState, 'NONE');
      activeCleanup();
      activeCleanup = null;
    }

    // Subcase C: MediaError code 3 (MEDIA_ERR_DECODE) triggers immediate downgrade without outage probes
    {
      let probeCalls = 0;
      const { env, runtime } = mountWithEnv({
        connection: { effectiveType: '4g', downlink: 10, rtt: 30, saveData: false },
        fetchImpl: async () => {
          probeCalls += 1;
          return createProbeStatusResponse(503);
        }
      });
      const { videoEl } = env.elements;

      await flushMicrotasks(10);
      videoEl.dispatchEvent('playing');
      await flushMicrotasks(4);

      videoEl.error = { code: 3, message: 'MEDIA_ERR_DECODE' };
      videoEl.dispatchEvent('error');
      await flushMicrotasks(8);

      assert.equal(probeCalls, 0);
      assert.equal(runtime.getState().selectedProfileId, 'high_30');
      assert.equal(runtime.getState().fallbackState, 'NONE');
    }
  });

  it('T12: destroy() prevents pending recovery operations from mutating an unmounted runtime', async () => {
    // Subcase A: Pending play() resolves AFTER runtime.destroy()
    {
      const { env, runtime } = mountWithEnv({
        connection: { effectiveType: '3g', downlink: 1.8, rtt: 120, saveData: false }
      });
      const { videoEl, resilienceBtn, sceneEl, resilienceWrap, fallbackWrap } = env.elements;
      await bootToPlayingLight30(env);

      enterStalledPosterViaWaiting(env, { time: 4.5, buffered: [[0, 4.8]] });
      videoEl._setBuffered([[0, 12.0]]);
      videoEl.readyState = 4;

      const deferredPlay = createDeferred();
      videoEl._setPlayBehavior(async () => {
        await deferredPlay.promise;
        videoEl.paused = false;
      });

      const pendingClick = resilienceBtn.dispatchEvent({ type: 'click' });
      await flushMicrotasks(4);

      runtime.destroy();
      const postDestroyState = runtime.getState();
      const postDestroyFallbackHidden = fallbackWrap.hidden;
      const postDestroyResilienceHidden = resilienceWrap.hidden;
      const postDestroyScenePoster = sceneEl.classList.contains('is-poster-fallback');
      const postDestroyPlayCalls = videoEl._metrics.playCalls;
      const postDestroyRvfcCalls = videoEl._metrics.rvfcCalls;

      deferredPlay.resolve();
      await pendingClick;
      await flushMicrotasks(6);

      assert.equal(runtime.getState().destroyed, true);
      assert.equal(runtime.getState().playbackState, postDestroyState.playbackState);
      assert.notEqual(runtime.getState().playbackState, 'ACTIVE');
      assert.equal(fallbackWrap.hidden, postDestroyFallbackHidden);
      assert.equal(resilienceWrap.hidden, postDestroyResilienceHidden);
      assert.equal(sceneEl.classList.contains('is-poster-fallback'), postDestroyScenePoster);
      assert.equal(videoEl._metrics.playCalls, postDestroyPlayCalls);
      assert.equal(videoEl._metrics.rvfcCalls, postDestroyRvfcCalls);
      env.cleanup();
      activeCleanup = null;
    }

    // Subcase B: Pending unmuted play() rejects with NotAllowedError AFTER runtime.destroy()
    {
      const { env, runtime } = mountWithEnv({
        connection: { effectiveType: '3g', downlink: 1.8, rtt: 120, saveData: false },
        savedSoundPref: 'on'
      });
      const { videoEl, resilienceBtn, fallbackWrap } = env.elements;
      await bootToPlayingLight30(env);

      enterStalledPosterViaWaiting(env, { time: 4.5, buffered: [[0, 4.8]] });
      videoEl._setBuffered([[0, 12.0]]);
      videoEl.readyState = 4;
      videoEl._resetMetrics();

      const deferredPlay = createDeferred();
      videoEl._setPlayBehavior(async () => {
        await deferredPlay.promise;
      });

      const pendingClick = resilienceBtn.dispatchEvent({ type: 'click' });
      await flushMicrotasks(4);

      runtime.destroy();
      const hiddenAtDestroy = fallbackWrap.hidden;
      const mutedAtDestroy = videoEl.muted;

      const err = new Error('Autoplay blocked');
      err.name = 'NotAllowedError';
      deferredPlay.reject(err);
      await pendingClick;
      await flushMicrotasks(6);

      assert.equal(fallbackWrap.hidden, hiddenAtDestroy, 'Rejected play() after destroy must not mutate fallbackWrap');
      assert.equal(videoEl.muted, mutedAtDestroy, 'Destroyed runtime must not mutate mute state on rejection');
      assert.equal(videoEl._metrics.playCalls, 1, 'Destroyed runtime must not retry muted play()');
      env.cleanup();
      activeCleanup = null;
    }

    // Subcase C: Pending recovery probe fetch resolves AFTER runtime.destroy()
    {
      const deferredFetch = createDeferred();
      const { env, runtime } = mountWithEnv({
        connection: { effectiveType: '3g', downlink: 1.8, rtt: 120, saveData: false },
        fetchImpl: () => deferredFetch.promise
      });
      const { videoEl } = env.elements;
      await bootToPlayingLight30(env);

      enterStalledPosterViaWaiting(env, { time: 4.5, buffered: [[0, 4.8]] });
      videoEl._resetMetrics();

      // Fire scheduled recovery probe timer
      env.runTimersMatching((t) => !t.repeat);
      await flushMicrotasks(4);

      runtime.destroy();
      deferredFetch.resolve(createProbe206Response(32768, 2822812));
      await flushMicrotasks(6);

      assert.equal(videoEl._metrics.playCalls, 0);
      assert.equal(runtime.getState().destroyed, true);
    }
  });

  it('T13 (I-1): Non-autoplay play() rejection from fallbackState === NONE surfaces Retry Film without unbounded retries and recovers on user Retry', async () => {
    // Subcase A: Boot with readyState >= 2 and videoEl.error === null rejects with NotSupportedError
    {
      const { env, runtime } = mountWithEnv({
        connection: { effectiveType: '4g', downlink: 10, rtt: 30, saveData: false },
        savedSoundPref: 'on'
      });
      const { videoEl, resilienceBtn, resilienceWrap, resilienceLabel, sceneEl, posterUnderlayEl } = env.elements;

      videoEl._setPlayBehavior(async () => {
        const err = new Error('Playback engine decode/start failure');
        err.name = 'NotSupportedError';
        throw err;
      });

      await flushMicrotasks(10);

      assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');
      assert.equal(runtime.getState().playbackState, 'STALLED');
      assert.notEqual(runtime.getState().playbackState, 'ACTIVE');
      assert.equal(resilienceWrap.hidden, false);
      assert.equal(resilienceLabel.textContent, 'Retry Film');
      assert.equal(sceneEl.classList.contains('is-poster-fallback'), true);
      assert.equal(posterUnderlayEl.style.opacity, '1');

      // Ensure no unbounded automatic retries occur on 4G NetInfo ticks or recovery probe timers
      videoEl._resetMetrics();
      for (let i = 0; i < 8; i += 1) {
        env.runTimersMatching((t) => t.repeat && t.ms === 600);
        env.runTimersMatching((t) => !t.repeat);
      }
      await flushMicrotasks(8);
      assert.equal(videoEl._metrics.playCalls, 0, 'Must not spin automatic retries after PLAY_REJECTED');
      assert.equal(videoEl._metrics.loadCalls, 0);

      // Subsequent user Retry Film recovers cleanly and preserves audio preference
      videoEl._setPlayBehavior(async (el) => {
        el.paused = false;
      });
      resilienceBtn.dispatchEvent({ type: 'click' });
      await flushMicrotasks(8);

      assert.equal(runtime.getState().playbackState, 'ACTIVE');
      assert.equal(runtime.getState().fallbackState, 'NONE');
      assert.equal(resilienceWrap.hidden, true);
      assert.equal(sceneEl.classList.contains('is-poster-fallback'), false);
      assert.equal(posterUnderlayEl.style.opacity, '0');
      assert.equal(videoEl.muted, false);
      assert.equal(videoEl.volume, BASE_SOUND_VOLUME);
      activeCleanup();
      activeCleanup = null;
    }

    // Subcase B: Tab-resume play() rejection from fallbackState === NONE (readyState >= 2, no error) surfaces Retry Film & recovers on click
    {
      const { env, runtime } = mountWithEnv({
        connection: { effectiveType: '3g', downlink: 1.8, rtt: 120, saveData: false }
      });
      const { videoEl, resilienceBtn, resilienceWrap, resilienceLabel, sceneEl, posterUnderlayEl } = env.elements;
      await bootToPlayingLight30(env);
      videoEl.currentTime = 5.4;
      videoEl.dispatchEvent('timeupdate');

      env.setHidden(true);
      env.root.dispatchEvent('visibilitychange');
      assert.equal(runtime.getState().playbackState, 'TAB_PAUSED');
      assert.equal(runtime.getState().fallbackState, 'NONE');

      videoEl._setPlayBehavior(async () => {
        const err = new Error('Transient pipeline failure');
        err.name = 'InvalidStateError';
        throw err;
      });

      env.setHidden(false);
      env.root.dispatchEvent('visibilitychange');
      await flushMicrotasks(8);

      assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');
      assert.equal(runtime.getState().playbackState, 'STALLED');
      assert.equal(resilienceWrap.hidden, false);
      assert.equal(resilienceLabel.textContent, 'Retry Film');
      assert.equal(sceneEl.classList.contains('is-poster-fallback'), true);
      assert.equal(posterUnderlayEl.style.opacity, '1');

      // User Retry Film reuses healthy buffer and restores timestamp
      videoEl._setPlayBehavior(async (el) => {
        el.paused = false;
      });
      videoEl._resetMetrics();
      resilienceBtn.dispatchEvent({ type: 'click' });
      await flushMicrotasks(8);

      assert.equal(videoEl._metrics.loadCalls, 0);
      assert.equal(runtime.getState().playbackState, 'ACTIVE');
      assert.equal(runtime.getState().fallbackState, 'NONE');
      assert.equal(resilienceWrap.hidden, true);
      assert.equal(videoEl.currentTime, 5.4);
      activeCleanup();
      activeCleanup = null;
    }

    // Subcase C: Stale AbortError from cancelled recovery is NOT misclassified as an active failure
    {
      const { env, runtime } = mountWithEnv({
        connection: { effectiveType: '3g', downlink: 1.8, rtt: 120, saveData: false }
      });
      const { videoEl, resilienceWrap } = env.elements;
      await bootToPlayingLight30(env);

      // Pause via tab hide, begin tab-resume with deferred play(), then hide tab again and reject with AbortError
      env.setHidden(true);
      env.root.dispatchEvent('visibilitychange');

      const deferredPlay = createDeferred();
      videoEl._setPlayBehavior(async () => {
        await deferredPlay.promise;
      });

      env.setHidden(false);
      env.root.dispatchEvent('visibilitychange');
      await flushMicrotasks(4);

      env.setHidden(true);
      env.root.dispatchEvent('visibilitychange');
      const abortErr = new Error('The play() request was interrupted');
      abortErr.name = 'AbortError';
      deferredPlay.reject(abortErr);
      await flushMicrotasks(6);

      assert.equal(runtime.getState().fallbackState, 'NONE', 'Stale AbortError must not trigger STALLED_POSTER');
      assert.equal(resilienceWrap.hidden, true);
      assert.notEqual(runtime.getState().playbackState, 'ACTIVE');
    }
  });

  it('T14 (O-2): Safe reuse restores intended sound preference and volume even when videoEl.paused is false', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '4g', downlink: 10, rtt: 30, saveData: false },
      savedSoundPref: 'on'
    });
    const { videoEl, resilienceBtn } = env.elements;

    // Initial boot fails unmuted autoplay with NotAllowedError -> muted playback proceeds (paused=false, muted=true)
    videoEl._setPlayBehavior(async (el) => {
      if (!el.muted) {
        const err = new Error('Autoplay blocked');
        err.name = 'NotAllowedError';
        throw err;
      }
      el.paused = false;
    });

    await flushMicrotasks(10);
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);
    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(videoEl.muted, true);
    assert.equal(videoEl.paused, false);

    // Offline event with readyState < 3 enters OFFLINE_POSTER without calling videoEl.pause()
    videoEl.currentTime = 3.5;
    videoEl.dispatchEvent('timeupdate');
    videoEl.readyState = 2;
    videoEl._setBuffered([[0, 10.0]]);
    videoEl.volume = 0;
    env.setOnline(false);
    env.window.dispatchEvent('offline');
    assert.equal(runtime.getState().fallbackState, 'OFFLINE_POSTER');
    assert.equal(videoEl.paused, false);

    // Now user activation exists and Retry Film recovers in place; sound & volume must be restored
    videoEl._setPlayBehavior(async (el) => {
      el.paused = false;
    });
    videoEl._resetMetrics();
    env.setOnline(true);
    resilienceBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks(8);

    assert.equal(videoEl._metrics.loadCalls, 0);
    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(runtime.getState().fallbackState, 'NONE');
    assert.equal(videoEl.muted, false, 'Must restore unmuted preference even if paused was false');
    assert.equal(videoEl.volume, BASE_SOUND_VOLUME, 'Must restore volume when videoEl.volume was 0');
  });
});
