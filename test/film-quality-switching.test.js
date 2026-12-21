/**
 * MONDO — Batch 02 Behavioral Regression & Reproduction Suite: Quality Switching Safety (R07 & R10)
 *
 * Exercises `createCleanMorphRuntime` across scenarios S01–S14 using deterministic
 * mock media elements, manual timers, and controllable clocks without source-text checks.
 */

import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { createCleanMorphRuntime } from '../public/js/features/film/film-playback-engine.js';
import {
  QUALITY_PROFILES,
  SOUND_PREF_KEY,
  BASE_SOUND_VOLUME,
  CONTROLLER_INTERVAL_MS,
  CAPACITY_PROBE_WARMUP_MS,
  DOWNGRADE_COOLDOWN_MS,
  UPGRADE_COOLDOWN_AFTER_DOWNGRADE_MS,
  FAILED_UPGRADE_BACKOFF_MS,
  MAX_AUTO_SWITCHES_PER_SESSION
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

function flushMicrotasks(ticks = 8) {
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
    setProperty(k, v) { styleProps.set(k, String(v)); },
    getPropertyValue(k) { return styleProps.get(k) || ''; }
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
    hasAttribute(name) { return attrs.has(name); },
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
    seekCalls: []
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
    seeking: { get() { return false; } },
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
    if (name === 'src') _src = '';
  };

  el.canPlayType = () => 'probably';
  el.getVideoPlaybackQuality = () => ({ totalVideoFrames: 120, droppedVideoFrames: 0 });
  el.requestVideoFrameCallback = () => nextRvfcId++;
  el.cancelVideoFrameCallback = () => {};

  el.load = () => {
    metrics.loadCalls += 1;
    _error = null;
    _paused = true;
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

function createProbe206Response(byteCount = 49152, totalBytes = 2822812) {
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
  fetchImpl = null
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
  const origPerfNow = performance.now.bind(performance);
  const origGetEntriesByName = performance.getEntriesByName?.bind(performance);
  const origGetEntriesByType = performance.getEntriesByType?.bind(performance);

  const basePerfNow = origPerfNow();
  let perfOffsetMs = 0;
  let resourceEntries = [];
  performance.now = () => basePerfNow + perfOffsetMs;
  performance.getEntriesByName = (href) => {
    if (String(href).includes('cmfl_cap_probe=') || String(href).includes('cmfl_probe=')) {
      return [{
        name: String(href),
        transferSize: 49152,
        encodedBodySize: 49152,
        requestStart: 1,
        responseStart: 5,
        responseEnd: 20
      }];
    }
    return origGetEntriesByName ? origGetEntriesByName(href) : [];
  };
  performance.getEntriesByType = (type) => {
    if (type === 'resource') return resourceEntries;
    return origGetEntriesByType ? origGetEntriesByType(type) : [];
  };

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

  const scheduleTimer = (fn, ms, repeat) => {
    const id = nextTimerId++;
    timers.set(id, { fn, ms, repeat });
    return id;
  };
  const cancelTimer = (id) => {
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
    getElementById(id) { return byId.get(id) || null; },
    querySelector(sel) {
      if (sel === '.site-header') return headerEl;
      if (sel.startsWith('#')) return byId.get(sel.slice(1)) || null;
      return null;
    },
    querySelectorAll() { return []; },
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
      switchBridgeCanvas,
      soundBtn,
      fallbackWrap,
      fallbackBtn,
      resilienceWrap,
      resilienceBtn,
      resilienceLabel
    },
    advanceTime(ms) {
      perfOffsetMs += ms;
    },
    setResourceEntries(entries) {
      resourceEntries = entries;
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
    dispatchConnectionChange(next = null) {
      if (next && connObj) Object.assign(connObj, next);
      connListeners?.dispatchEvent({ type: 'change' });
    },
    triggerIo() {
      for (const io of ioInstances) {
        if (!io.disconnected) io.cb([]);
      }
    },
    runTimersMatching(predicate) {
      let ran = 0;
      for (const [id, entry] of [...timers.entries()]) {
        if (predicate(entry)) {
          if (!entry.repeat) timers.delete(id);
          entry.fn();
          ran += 1;
        }
      }
      return ran;
    },
    hasTimerMatching(predicate) {
      for (const entry of timers.values()) {
        if (predicate(entry)) return true;
      }
      return false;
    },
    getTimerCount() {
      return timers.size;
    },
    cleanup() {
      for (const id of [...timers.keys()]) timers.delete(id);
      performance.now = origPerfNow;
      if (origGetEntriesByName) performance.getEntriesByName = origGetEntriesByName;
      if (origGetEntriesByType) performance.getEntriesByType = origGetEntriesByType;
      for (const [key, desc] of prevDescriptors.entries()) {
        if (desc) Object.defineProperty(globalThis, key, desc);
        else delete globalThis[key];
      }
    }
  };
}

describe('MONDO Batch 02 — Quality Switching Safety (R07 & R10)', () => {
  let activeCleanup = null;

  afterEach(() => {
    if (typeof activeCleanup === 'function') {
      activeCleanup();
      activeCleanup = null;
    }
  });

  function mountWithEnv(options = {}) {
    const env = setupFilmEnv(options);
    const runtime = createCleanMorphRuntime({ root: env.root });
    activeCleanup = () => {
      runtime.destroy();
      env.cleanup();
    };
    return { env, runtime };
  }

  async function bootHigh60(env) {
    await flushMicrotasks(12);
    env.elements.videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);
  }

  async function bootLight30AndPrepareUpgrade(env, {
    targetDownlink = 12,
    safeTime = 2.8,
    loadBehaviorForUpgrade = null
  } = {}) {
    const { videoEl } = env.elements;
    await flushMicrotasks(12);
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);

    // Loop fully buffered so capacity probe & upgrade eligibility pass
    videoEl.currentTime = safeTime;
    videoEl.dispatchEvent('timeupdate');
    videoEl._setBuffered([[0, 22.95]]);
    env.advanceTime(CAPACITY_PROBE_WARMUP_MS + 500);

    // Upgrade network conditions and run capacity probe
    env.setConnection({ effectiveType: '4g', downlink: targetDownlink, rtt: 30, saveData: false });
    env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    env.runTimersMatching((t) => !t.repeat && t.ms === 320);
    await flushMicrotasks(10);

    // Set optional load behavior right before the 5th stable sample fires upgrade
    if (loadBehaviorForUpgrade) {
      videoEl._setLoadBehavior(loadBehaviorForUpgrade);
    }

    // Feed 5 stable controller ticks
    for (let i = 0; i < 5; i += 1) {
      env.advanceTime(CONTROLLER_INTERVAL_MS);
      env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    }
    await flushMicrotasks(4);
  }

  it('S01: Normal quality upgrade completes cleanly without stuck state or bridge frame', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 120, saveData: false },
      fetchImpl: async () => createProbe206Response(49152, 2822812)
    });
    const { videoEl, switchBridgeCanvas } = env.elements;

    await bootLight30AndPrepareUpgrade(env, { targetDownlink: 12, safeTime: 2.8 });

    assert.equal(runtime.getState().selectedProfileId, 'high_60');
    assert.equal(runtime.getState().isSwitchingQuality, true);
    assert.equal(videoEl.src, QUALITY_PROFILES.high_60.src);
    assert.equal(switchBridgeCanvas.hidden, false);

    videoEl.dispatchEvent('loadedmetadata');
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(6);

    assert.equal(runtime.getState().selectedProfileId, 'high_60');
    assert.equal(runtime.getState().isSwitchingQuality, false);
    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(switchBridgeCanvas.hidden, true);
    assert.equal(runtime.getState().totalSwitchCount, 1);
  });

  it('S02: Normal downgrade completes correctly and preserves playback continuity', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '4g', downlink: 10, rtt: 30, saveData: false }
    });
    const { videoEl, switchBridgeCanvas } = env.elements;

    await bootHigh60(env);
    assert.equal(runtime.getState().selectedProfileId, 'high_60');

    videoEl.currentTime = 6.2;
    videoEl.dispatchEvent('timeupdate');
    videoEl._resetMetrics();

    videoEl.dispatchEvent('waiting');
    env.advanceTime(2200);
    env.runTimersMatching((t) => !t.repeat && t.ms === 2200);
    await flushMicrotasks(4);

    assert.equal(runtime.getState().selectedProfileId, 'high_30');
    assert.equal(runtime.getState().isSwitchingQuality, true);
    assert.equal(switchBridgeCanvas.hidden, false);
    assert.equal(videoEl._metrics.loadCalls, 1);

    videoEl.dispatchEvent('loadedmetadata');
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(6);

    assert.equal(runtime.getState().selectedProfileId, 'high_30');
    assert.equal(runtime.getState().isSwitchingQuality, false);
    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(switchBridgeCanvas.hidden, true);
    assert.equal(videoEl.currentTime, 6.2);
  });

  it('S03: Upgrade timeout causes valid rollback and activates failed-upgrade backoff', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 120, saveData: false },
      fetchImpl: async () => createProbe206Response(49152, 2822812)
    });
    const { videoEl, switchBridgeCanvas } = env.elements;

    await bootLight30AndPrepareUpgrade(env, {
      targetDownlink: 12,
      safeTime: 2.8,
      loadBehaviorForUpgrade: (el) => {
        el.currentSrc = el.src;
        el.readyState = 0; // stalled upgrade load
        el.duration = NaN;
      }
    });

    assert.equal(runtime.getState().selectedProfileId, 'high_60');
    assert.equal(runtime.getState().isSwitchingQuality, true);

    // Restore healthy load behavior for rollback
    videoEl._setLoadBehavior(null);
    videoEl._resetMetrics();

    env.advanceTime(2800);
    env.runTimersMatching((t) => !t.repeat && t.ms === 2800);
    await flushMicrotasks(6);

    assert.equal(runtime.getState().selectedProfileId, 'light_30');
    assert.equal(videoEl.src, QUALITY_PROFILES.light_30.src);
    assert.equal(videoEl._metrics.loadCalls, 1);

    videoEl.dispatchEvent('loadedmetadata');
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(6);

    assert.equal(runtime.getState().isSwitchingQuality, false);
    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(switchBridgeCanvas.hidden, true);
    assert.equal(videoEl.currentTime, 2.8);

    // Backoff prevents immediate re-upgrade to high_60 on subsequent controller ticks
    const countBefore = runtime.getState().totalSwitchCount;
    for (let i = 0; i < 8; i += 1) {
      env.advanceTime(CONTROLLER_INTERVAL_MS);
      env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    }
    await flushMicrotasks(4);
    assert.equal(runtime.getState().selectedProfileId, 'light_30');
    assert.equal(runtime.getState().totalSwitchCount, countBefore);
  });

  it('S04: Stale playing / play() callbacks cannot finalize the wrong transaction after rollback', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 120, saveData: false },
      fetchImpl: async () => createProbe206Response(49152, 2822812)
    });
    const { videoEl, switchBridgeCanvas, resilienceWrap } = env.elements;

    const deferredUpgradePlay = createDeferred();
    let capturePlayCount = 0;
    let deferredRollbackPlay = createDeferred();

    await bootLight30AndPrepareUpgrade(env, {
      targetDownlink: 12,
      safeTime: 2.8,
      loadBehaviorForUpgrade: (el) => {
        el.currentSrc = el.src;
        el.readyState = 0;
        el.duration = NaN;
      }
    });

    // Replace play behavior after upgrade started? Wait: bootLight30AndPrepareUpgrade already ran play().
    // Test again cleanly by setting deferred play right before the 5th stable tick!
    activeCleanup();
    activeCleanup = null;

    const { env: env2, runtime: rt2 } = mountWithEnv({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 120, saveData: false },
      fetchImpl: async () => createProbe206Response(49152, 2822812)
    });
    const v2 = env2.elements.videoEl;
    const bridge2 = env2.elements.switchBridgeCanvas;
    const resWrap2 = env2.elements.resilienceWrap;

    await flushMicrotasks(12);
    v2.dispatchEvent('playing');
    await flushMicrotasks(4);

    v2.currentTime = 2.8;
    v2.dispatchEvent('timeupdate');
    v2._setBuffered([[0, 22.95]]);
    env2.advanceTime(CAPACITY_PROBE_WARMUP_MS + 500);
    env2.setConnection({ effectiveType: '4g', downlink: 12, rtt: 30, saveData: false });
    env2.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    env2.runTimersMatching((t) => !t.repeat && t.ms === 320);
    await flushMicrotasks(10);

    const upgradePlayDef = createDeferred();
    const rollbackPlayDef = createDeferred();
    let playCallIdx = 0;
    v2._setPlayBehavior(async () => {
      playCallIdx += 1;
      if (playCallIdx === 1) {
        await upgradePlayDef.promise;
        v2.paused = false;
      } else {
        await rollbackPlayDef.promise;
        v2.paused = false;
      }
    });
    v2._setLoadBehavior((el) => {
      el.currentSrc = el.src;
      el.readyState = 0; // loading
      el.duration = NaN;
    });

    for (let i = 0; i < 5; i += 1) {
      env2.advanceTime(CONTROLLER_INTERVAL_MS);
      env2.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    }
    await flushMicrotasks(4);
    assert.equal(rt2.getState().selectedProfileId, 'high_60');
    assert.equal(rt2.getState().isSwitchingQuality, true);

    // Abort upgrade via rollback timeout while upgradePlayDef is still pending and rollback has NOT played yet
    env2.advanceTime(2800);
    env2.runTimersMatching((t) => !t.repeat && t.ms === 2800);
    await flushMicrotasks(4);

    assert.equal(rt2.getState().selectedProfileId, 'light_30');
    assert.equal(rt2.getState().isSwitchingQuality, true);
    assert.equal(bridge2.hidden, false);

    // Now reject the OLD aborted upgrade's play() (simulating AbortError or delayed non-Abort error)
    // AND confirm a stale playing event for the upgrade does NOT finalize rollback!
    upgradePlayDef.reject(Object.assign(new Error('Delayed upgrade play reject'), { name: 'NotSupportedError' }));
    await flushMicrotasks(8);

    // Stale upgrade play rejection must NOT trigger STALLED_POSTER or pause rollback or clear isSwitchingQuality!
    assert.equal(rt2.getState().fallbackState, 'NONE');
    assert.equal(resWrap2.hidden, true);
    assert.equal(rt2.getState().selectedProfileId, 'light_30');
    assert.equal(rt2.getState().isSwitchingQuality, true);
    assert.equal(bridge2.hidden, false);

    // Subcase A end: let rollback play() resolve and complete rollback cleanly
    rollbackPlayDef.resolve();
    await flushMicrotasks(4);
    v2.readyState = 4;
    v2.duration = 22.95;
    v2.dispatchEvent('loadedmetadata');
    v2.dispatchEvent('playing');
    await flushMicrotasks(6);

    assert.equal(rt2.getState().isSwitchingQuality, false);
    assert.equal(rt2.getState().playbackState, 'ACTIVE');
    assert.equal(bridge2.hidden, true);
    activeCleanup();
    activeCleanup = null;

    // Subcase B: Rollback itself is superseded by a newer error/downgrade before rollback play() settles;
    // late resolution/playing of the superseded rollback cannot corrupt the newer state or hide poster UI.
    const { env: env3, runtime: rt3 } = mountWithEnv({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 120, saveData: false },
      fetchImpl: async () => createProbe206Response(49152, 2822812)
    });
    const v3 = env3.elements.videoEl;
    const resWrap3 = env3.elements.resilienceWrap;

    await flushMicrotasks(12);
    v3.dispatchEvent('playing');
    await flushMicrotasks(4);

    v3.currentTime = 2.8;
    v3.dispatchEvent('timeupdate');
    v3._setBuffered([[0, 22.95]]);
    env3.advanceTime(CAPACITY_PROBE_WARMUP_MS + 500);
    env3.setConnection({ effectiveType: '4g', downlink: 12, rtt: 30, saveData: false });
    env3.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    env3.runTimersMatching((t) => !t.repeat && t.ms === 320);
    await flushMicrotasks(10);

    const up3Def = createDeferred();
    const rb3Def = createDeferred();
    let p3Idx = 0;
    v3._setPlayBehavior(async () => {
      p3Idx += 1;
      if (p3Idx === 1) {
        await up3Def.promise;
        v3.paused = false;
      } else if (p3Idx === 2) {
        await rb3Def.promise;
        v3.paused = false;
      } else {
        v3.paused = false;
      }
    });
    v3._setLoadBehavior((el) => {
      el.currentSrc = el.src;
      el.readyState = 0;
      el.duration = NaN;
    });

    for (let i = 0; i < 5; i += 1) {
      env3.advanceTime(CONTROLLER_INTERVAL_MS);
      env3.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    }
    await flushMicrotasks(4);

    // Rollback begins at 2800ms while rb3Def stays pending
    env3.advanceTime(2800);
    env3.runTimersMatching((t) => !t.repeat && t.ms === 2800);
    await flushMicrotasks(4);
    assert.equal(rt3.getState().selectedProfileId, 'light_30');
    assert.equal(rt3.getState().isSwitchingQuality, true);

    // Supersede rollback with media error while already at lowest tier (light_30)
    // Outage probe confirms origin outage -> enters OFFLINE_POSTER / RETRY UI
    env3.setConnection({ effectiveType: '4g', downlink: 12, rtt: 30, saveData: false });
    v3.error = { code: 2 };
    v3.dispatchEvent('error');
    await flushMicrotasks(16);

    assert.equal(rt3.getState().isSwitchingQuality, false);
    assert.equal(rt3.getState().fallbackState, 'MEDIA_ERROR_POSTER');
    const supersededStateBeforeLateResolve = rt3.getState();

    // Late resolution of BOTH upgrade and superseded rollback must not flip state or clobber UI
    v3._resetMetrics();
    up3Def.resolve();
    rb3Def.resolve();
    v3.dispatchEvent('loadeddata');
    v3.dispatchEvent('playing');
    await flushMicrotasks(8);

    assert.equal(rt3.getState().fallbackState, 'MEDIA_ERROR_POSTER');
    assert.equal(rt3.getState().fallbackState, supersededStateBeforeLateResolve.fallbackState);
    assert.equal(resWrap3.hidden, false);
  });

  it('S05: Stale metadata/durationchange event cannot apply an obsolete timestamp', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 120, saveData: false },
      fetchImpl: async () => createProbe206Response(49152, 2822812)
    });
    const { videoEl } = env.elements;

    await flushMicrotasks(12);
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);

    videoEl.currentTime = 2.8;
    videoEl.dispatchEvent('timeupdate');
    videoEl._setBuffered([[0, 22.95]]);
    env.advanceTime(CAPACITY_PROBE_WARMUP_MS + 500);
    env.setConnection({ effectiveType: '4g', downlink: 12, rtt: 30, saveData: false });
    env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    env.runTimersMatching((t) => !t.repeat && t.ms === 320);
    await flushMicrotasks(10);

    // Keep metadata pending (duration = NaN) during upgrade
    videoEl._setLoadBehavior((el) => {
      el.currentSrc = el.src;
      el.readyState = 0;
      el.duration = NaN;
    });

    for (let i = 0; i < 5; i += 1) {
      env.advanceTime(CONTROLLER_INTERVAL_MS);
      env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    }
    await flushMicrotasks(4);
    assert.equal(runtime.getState().selectedProfileId, 'high_60');
    // At least 1 durationchange and 1 loadedmetadata listener are attached for upgrade
    const preRollbackMetaCount = videoEl._listenerCount('loadedmetadata');
    assert.ok(preRollbackMetaCount >= 1);

    // Roll back upgrade (still keeping duration = NaN so rollback metadata hasn't fired yet)
    env.advanceTime(2800);
    env.runTimersMatching((t) => !t.repeat && t.ms === 2800);
    await flushMicrotasks(4);
    assert.equal(runtime.getState().selectedProfileId, 'light_30');

    // Old upgrade's listeners must have been detached cleanly (only 1 active transaction listener per event)
    assert.equal(videoEl._listenerCount('loadedmetadata'), 1, 'Stale upgrade loadedmetadata listener must be removed');
    assert.equal(videoEl._listenerCount('durationchange'), 1, 'Stale upgrade durationchange listener must be removed');

    // Now simulate recovery taking over at a newer timestamp (11.5s) BEFORE rollback metadata arrived
    videoEl._setLoadBehavior(null);
    videoEl.readyState = 4;
    videoEl.duration = 22.95;
    videoEl.currentTime = 11.5;
    videoEl.dispatchEvent('timeupdate');
    videoEl._setBuffered([[0, 22.95]]);
    videoEl.pause();
    env.setOnline(false);
    env.window.dispatchEvent('offline');
    // Force offline poster (readyState < 3) then recover online with new load at 11.5s
    videoEl.readyState = 1;
    env.window.dispatchEvent('offline');
    assert.equal(runtime.getState().fallbackState, 'OFFLINE_POSTER');

    videoEl._resetMetrics();
    env.setOnline(true);
    env.window.dispatchEvent('online');
    await flushMicrotasks(4);

    // Fire metadata events now — must seek ONLY to 11.5, NEVER to obsolete 2.8!
    videoEl.duration = 22.95;
    videoEl.dispatchEvent('durationchange');
    videoEl.dispatchEvent('loadedmetadata');
    await flushMicrotasks(6);

    assert.equal(videoEl._metrics.seekCalls.includes(2.8), false, 'Obsolete timestamp 2.8 must NOT be applied');
    assert.equal(videoEl.currentTime, 11.5);
  });

  it('S06: Repeated waiting/stalled events do not create conflicting concurrent downgrades and startup watchdog does not deadlock', async () => {
    // Subcase A: Repeated waiting + stalled during active downgrade from high_60 -> high_30
    {
      const { env, runtime } = mountWithEnv({
        connection: { effectiveType: '4g', downlink: 10, rtt: 30, saveData: false }
      });
      const { videoEl } = env.elements;

      await bootHigh60(env);
      videoEl.currentTime = 5.0;
      videoEl.dispatchEvent('timeupdate');

      // Make subsequent loads stall initially (readyState=0) so we inspect concurrent events mid-downgrade
      videoEl._setLoadBehavior((el) => {
        el.currentSrc = el.src;
        el.readyState = 0;
        el.duration = NaN;
      });
      videoEl._resetMetrics();

      // Trigger first downgrade via waiting + prolonged stall watchdog
      videoEl.dispatchEvent('waiting');
      env.advanceTime(2200);
      env.runTimersMatching((t) => !t.repeat && t.ms === 2200);
      await flushMicrotasks(4);

      assert.equal(runtime.getState().selectedProfileId, 'high_30');
      assert.equal(runtime.getState().isSwitchingQuality, true);
      assert.equal(videoEl._metrics.loadCalls, 1);

      // Bombard with repeated stalled and waiting events while high_30 downgrade is in flight
      videoEl.dispatchEvent('stalled');
      videoEl.dispatchEvent('stalled');
      videoEl.dispatchEvent('stalled');
      videoEl.dispatchEvent('waiting');
      videoEl.dispatchEvent('waiting');
      await flushMicrotasks(6);

      assert.equal(runtime.getState().selectedProfileId, 'high_30', 'Repeated stalled/waiting must NOT cascade mid-downgrade');
      assert.equal(videoEl._metrics.loadCalls, 1, 'Duplicate video.load() must NOT be issued');
      assert.equal(runtime.getState().totalSwitchCount, 1);

      // Now simulate high_30 genuinely timing out at 3200ms startup watchdog:
      // Must NOT deadlock on isSwitchingQuality === true; must step down cleanly!
      videoEl._setLoadBehavior(null);
      env.advanceTime(3200);
      env.runTimersMatching((t) => !t.repeat && t.ms === 3200);
      await flushMicrotasks(6);

      assert.equal(runtime.getState().selectedProfileId, 'balanced_30');
      videoEl.dispatchEvent('playing');
      await flushMicrotasks(4);
      assert.equal(runtime.getState().isSwitchingQuality, false);
      assert.equal(runtime.getState().playbackState, 'ACTIVE');
      activeCleanup();
      activeCleanup = null;
    }

    // Subcase B: Initial startup rapid stalled bursts trigger only 1 downgrade (not cascaded to light_30)
    {
      const { env, runtime } = mountWithEnv({
        connection: { effectiveType: '4g', downlink: 10, rtt: 30, saveData: false }
      });
      const { videoEl } = env.elements;
      videoEl._setLoadBehavior((el) => {
        el.currentSrc = el.src;
        el.readyState = 0;
        el.duration = NaN;
      });

      await flushMicrotasks(12); // boots high_60 (no playing yet)
      assert.equal(runtime.getState().selectedProfileId, 'high_60');
      videoEl._resetMetrics();

      videoEl.dispatchEvent('stalled');
      videoEl.dispatchEvent('stalled');
      videoEl.dispatchEvent('stalled');
      await flushMicrotasks(4);

      assert.equal(runtime.getState().selectedProfileId, 'high_30');
      assert.equal(videoEl._metrics.loadCalls, 1);
      activeCleanup();
      activeCleanup = null;
    }

    // Subcase C: Initial-range startupWaitConfirmTimer (980ms) must not trigger a concurrent downgrade if a switch begins
    {
      const { env, runtime } = mountWithEnv({
        connection: { effectiveType: '4g', downlink: 10, rtt: 30, saveData: false },
        fetchImpl: async () => createProbe206Response(49152, 2822812)
      });
      const { videoEl } = env.elements;

      await bootHigh60(env);
      videoEl.currentTime = 0.2; // < 0.45 -> initial range fill waiting window
      videoEl.readyState = 2;
      videoEl.paused = false;
      videoEl.dispatchEvent('waiting');
      assert.equal(env.hasTimerMatching((t) => !t.repeat && t.ms === 980), true);

      // Advance outside initial-range window & trigger prolonged-stall downgrade to high_30;
      // clearWatchdogs() must cancel startupWaitConfirmTimer (980ms) so no concurrent downgrade fires later.
      videoEl._setLoadBehavior((el) => {
        el.currentSrc = el.src;
        el.readyState = 0;
        el.duration = NaN;
      });
      videoEl._resetMetrics();
      videoEl.currentTime = 2.0;
      videoEl.dispatchEvent('timeupdate');
      videoEl.dispatchEvent('waiting');
      env.advanceTime(2200);
      env.runTimersMatching((t) => !t.repeat && t.ms === 2200);
      await flushMicrotasks(4);
      assert.equal(runtime.getState().selectedProfileId, 'high_30');
      assert.equal(videoEl._metrics.loadCalls, 1);
      assert.equal(env.hasTimerMatching((t) => !t.repeat && t.ms === 980), false);
    }
  });

  it('S07: Rapid network deterioration during an upgrade aborts safely and selects a sustainable tier', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '4g', downlink: 5.2, rtt: 50, saveData: false } // boots high_60 or high_30? Wait: 5.2 >= 3.4 -> high_60
    });
    const { videoEl, switchBridgeCanvas } = env.elements;

    // Boot on balanced_30 via initial 3.0 Mbps downlink
    activeCleanup();
    activeCleanup = null;

    const { env: env2, runtime: rt2 } = mountWithEnv({
      connection: { effectiveType: '4g', downlink: 3.0, rtt: 50, saveData: false },
      fetchImpl: async () => createProbe206Response(49152, 2822812)
    });
    const v2 = env2.elements.videoEl;

    await flushMicrotasks(12);
    assert.equal(rt2.getState().selectedProfileId, 'balanced_30');
    v2.dispatchEvent('playing');
    await flushMicrotasks(4);

    v2.currentTime = 2.8;
    v2.dispatchEvent('timeupdate');
    v2._setBuffered([[0, 22.95]]);
    env2.advanceTime(CAPACITY_PROBE_WARMUP_MS + 500);
    env2.setConnection({ effectiveType: '4g', downlink: 12, rtt: 30, saveData: false });
    env2.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    env2.runTimersMatching((t) => !t.repeat && t.ms === 320);
    await flushMicrotasks(10);

    v2._setLoadBehavior((el) => {
      el.currentSrc = el.src;
      el.readyState = 0;
      el.duration = NaN;
    });
    for (let i = 0; i < 5; i += 1) {
      env2.advanceTime(CONTROLLER_INTERVAL_MS);
      env2.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    }
    await flushMicrotasks(4);
    assert.equal(rt2.getState().selectedProfileId, 'high_60');
    assert.equal(rt2.getState().isSwitchingQuality, true);

    // Network suddenly collapses to 2g / 0.45 Mbps mid-upgrade (below balanced_30 too!)
    v2._setLoadBehavior(null);
    v2._resetMetrics();
    env2.dispatchConnectionChange({ effectiveType: '2g', downlink: 0.45, rtt: 450, saveData: false });
    await flushMicrotasks(6);

    // Must abort high_60 upgrade AND select sustainable light_30 directly (not unsustainable balanced_30)
    assert.equal(rt2.getState().selectedProfileId, 'light_30');
    assert.equal(v2.src, QUALITY_PROFILES.light_30.src);
    assert.equal(v2._metrics.loadCalls, 1);
    assert.equal(rt2.getState().networkCap, 'light_30');

    v2.dispatchEvent('playing');
    await flushMicrotasks(4);
    assert.equal(rt2.getState().isSwitchingQuality, false);
    assert.equal(rt2.getState().playbackState, 'ACTIVE');
    assert.equal(env2.elements.switchBridgeCanvas.hidden, true);
  });

  it('S08: Visibility hide during an upgrade prevents invalid post-hide continuation and allows clean unhide resume', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 120, saveData: false },
      fetchImpl: async () => createProbe206Response(49152, 2822812)
    });
    const { videoEl, switchBridgeCanvas } = env.elements;

    await flushMicrotasks(12);
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);

    videoEl.currentTime = 2.8;
    videoEl.dispatchEvent('timeupdate');
    videoEl._setBuffered([[0, 22.95]]);
    env.advanceTime(CAPACITY_PROBE_WARMUP_MS + 500);
    env.setConnection({ effectiveType: '4g', downlink: 12, rtt: 30, saveData: false });
    env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    env.runTimersMatching((t) => !t.repeat && t.ms === 320);
    await flushMicrotasks(10);

    const upgradePlayDef = createDeferred();
    let allowPlay = false;
    videoEl._setPlayBehavior(async () => {
      if (!allowPlay) {
        await upgradePlayDef.promise;
      }
      videoEl.paused = false;
    });
    videoEl._setLoadBehavior((el) => {
      el.currentSrc = el.src;
      el.readyState = 0;
      el.duration = NaN;
    });

    for (let i = 0; i < 5; i += 1) {
      env.advanceTime(CONTROLLER_INTERVAL_MS);
      env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    }
    await flushMicrotasks(4);
    assert.equal(runtime.getState().selectedProfileId, 'high_60');
    assert.equal(runtime.getState().isSwitchingQuality, true);

    // Hide tab mid-upgrade while play() is pending
    env.setHidden(true);
    env.root.dispatchEvent('visibilitychange');
    await flushMicrotasks(4);

    assert.equal(runtime.getState().selectedProfileId, 'light_30');
    assert.equal(runtime.getState().pausedByTabHide, true);
    assert.equal(runtime.getState().playbackState, 'TAB_PAUSED');
    assert.equal(runtime.getState().isSwitchingQuality, false);
    assert.equal(switchBridgeCanvas.hidden, true);
    assert.equal(videoEl.paused, true);

    // Resolve stale upgrade play() while still hidden: must NOT activate or unpause
    upgradePlayDef.resolve();
    await flushMicrotasks(8);
    assert.equal(runtime.getState().playbackState, 'TAB_PAUSED');
    assert.equal(videoEl.paused, true);

    // Unhide tab: must cleanly resume playback on light_30
    videoEl._setLoadBehavior(null);
    allowPlay = true;
    env.setHidden(false);
    env.root.dispatchEvent('visibilitychange');
    await flushMicrotasks(8);

    assert.equal(runtime.getState().pausedByTabHide, false);
    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(videoEl.paused, false);
  });

  it('S09: Media error during switching does not leave isSwitchingQuality permanently true', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '4g', downlink: 10, rtt: 30, saveData: false },
      fetchImpl: async () => createProbeStatusResponse(503)
    });
    const { videoEl, switchBridgeCanvas, resilienceWrap } = env.elements;

    await bootHigh60(env);
    videoEl.currentTime = 5.0;
    videoEl.dispatchEvent('timeupdate');

    videoEl._setLoadBehavior((el) => {
      el.currentSrc = el.src;
      el.readyState = 0;
      el.duration = NaN;
    });

    // Enter downgrade high_60 -> high_30
    videoEl.dispatchEvent('waiting');
    env.advanceTime(2200);
    env.runTimersMatching((t) => !t.repeat && t.ms === 2200);
    await flushMicrotasks(4);
    assert.equal(runtime.getState().selectedProfileId, 'high_30');
    assert.equal(runtime.getState().isSwitchingQuality, true);

    // Simulate network media error on high_30 while downgrade is switching
    videoEl.error = { code: 2, message: 'MEDIA_ERR_NETWORK' };
    videoEl.dispatchEvent('error');
    // Immediately after error (even before async 503 outage check settles), isSwitchingQuality must NOT remain stuck true
    assert.equal(runtime.getState().isSwitchingQuality, false, 'isSwitchingQuality must clear on media error');
    assert.equal(switchBridgeCanvas.hidden, true);

    await flushMicrotasks(12);
    assert.equal(runtime.getState().isSwitchingQuality, false);
    assert.equal(runtime.getState().fallbackState, 'MEDIA_ERROR_POSTER');
    assert.equal(resilienceWrap.hidden, false);
  });

  it('S10: destroy() invalidates pending switch callbacks, listeners, and timers', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 120, saveData: false },
      fetchImpl: async () => createProbe206Response(49152, 2822812)
    });
    const { videoEl } = env.elements;

    await flushMicrotasks(12);
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);

    videoEl.currentTime = 2.8;
    videoEl.dispatchEvent('timeupdate');
    videoEl._setBuffered([[0, 22.95]]);
    env.advanceTime(CAPACITY_PROBE_WARMUP_MS + 500);
    env.setConnection({ effectiveType: '4g', downlink: 12, rtt: 30, saveData: false });
    env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    env.runTimersMatching((t) => !t.repeat && t.ms === 320);
    await flushMicrotasks(10);

    const upgradePlayDef = createDeferred();
    videoEl._setPlayBehavior(async () => {
      await upgradePlayDef.promise;
      videoEl.paused = false;
    });
    videoEl._setLoadBehavior((el) => {
      el.currentSrc = el.src;
      el.readyState = 0;
      el.duration = NaN;
    });

    for (let i = 0; i < 5; i += 1) {
      env.advanceTime(CONTROLLER_INTERVAL_MS);
      env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    }
    await flushMicrotasks(4);
    assert.equal(runtime.getState().isSwitchingQuality, true);

    runtime.destroy();
    const stateAtDestroy = runtime.getState();
    assert.equal(stateAtDestroy.destroyed, true);
    assert.equal(stateAtDestroy.isSwitchingQuality, false);
    assert.equal(env.getTimerCount(), 0, 'destroy() must clear all timers');
    assert.equal(videoEl._listenerCount('loadedmetadata'), 0);
    assert.equal(videoEl._listenerCount('durationchange'), 0);
    assert.equal(videoEl._listenerCount('playing'), 0);

    videoEl._resetMetrics();
    upgradePlayDef.resolve();
    videoEl.dispatchEvent('durationchange');
    videoEl.dispatchEvent('loadedmetadata');
    videoEl.dispatchEvent('playing');
    videoEl.dispatchEvent('stalled');
    videoEl.dispatchEvent('error');
    await flushMicrotasks(8);

    assert.equal(videoEl._metrics.loadCalls, 0);
    assert.equal(videoEl._metrics.playCalls, 0);
    assert.equal(videoEl._metrics.seekCalls.length, 0);
    assert.equal(runtime.getState().destroyed, true);
  });

  it('S11: Sound, volume, loop, and timestamp remain correct across upgrade, rollback, and downgrade', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 120, saveData: false },
      savedSoundPref: 'on',
      fetchImpl: async () => createProbe206Response(49152, 2822812)
    });
    const { videoEl } = env.elements;

    await flushMicrotasks(12);
    videoEl.muted = false;
    videoEl.volume = 0.63;
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);

    // 1. Upgrade light_30 -> high_60 at t = 5.4
    videoEl.currentTime = 5.4;
    videoEl.dispatchEvent('timeupdate');
    videoEl._setBuffered([[0, 22.95]]);
    env.advanceTime(CAPACITY_PROBE_WARMUP_MS + 500);
    env.setConnection({ effectiveType: '4g', downlink: 12, rtt: 30, saveData: false });
    env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    env.runTimersMatching((t) => !t.repeat && t.ms === 320);
    await flushMicrotasks(10);

    for (let i = 0; i < 5; i += 1) {
      env.advanceTime(CONTROLLER_INTERVAL_MS);
      env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    }
    await flushMicrotasks(4);
    videoEl.dispatchEvent('loadedmetadata');
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);
    env.advanceTime(600);

    assert.equal(runtime.getState().selectedProfileId, 'high_60');
    assert.equal(videoEl.muted, false);
    assert.equal(videoEl.volume, 0.63);
    assert.equal(videoEl.loop, true);
    assert.equal(videoEl.currentTime, 5.4);

    // 2. Downgrade high_60 -> high_30 at t = 8.3
    videoEl.currentTime = 8.3;
    videoEl.dispatchEvent('timeupdate');
    videoEl.dispatchEvent('waiting');
    env.advanceTime(2200);
    env.runTimersMatching((t) => !t.repeat && t.ms === 2200);
    await flushMicrotasks(4);
    videoEl.dispatchEvent('loadedmetadata');
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);

    assert.equal(runtime.getState().selectedProfileId, 'high_30');
    assert.equal(videoEl.muted, false);
    assert.equal(videoEl.volume, 0.63);
    assert.equal(videoEl.loop, true);
    assert.equal(videoEl.currentTime, 8.3);

    // 3. Upgrade high_30 -> high_60 fails and rolls back at t = 13.6
    videoEl.currentTime = 13.6;
    videoEl.dispatchEvent('timeupdate');
    videoEl._setBuffered([[0, 22.95]]);
    env.advanceTime(Math.max(UPGRADE_COOLDOWN_AFTER_DOWNGRADE_MS, 10000) + 1500);
    env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    env.runTimersMatching((t) => !t.repeat && t.ms === 320);
    await flushMicrotasks(10);

    videoEl._setLoadBehavior((el) => {
      el.currentSrc = el.src;
      el.readyState = 0;
      el.duration = NaN;
    });
    for (let i = 0; i < 5; i += 1) {
      env.advanceTime(CONTROLLER_INTERVAL_MS);
      env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    }
    await flushMicrotasks(4);
    assert.equal(runtime.getState().selectedProfileId, 'high_60');

    videoEl._setLoadBehavior(null);
    env.advanceTime(2800);
    env.runTimersMatching((t) => !t.repeat && t.ms === 2800);
    await flushMicrotasks(4);
    videoEl.dispatchEvent('loadedmetadata');
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);

    assert.equal(runtime.getState().selectedProfileId, 'high_30');
    assert.equal(videoEl.muted, false);
    assert.equal(videoEl.volume, 0.63);
    assert.equal(videoEl.loop, true);
    assert.equal(videoEl.currentTime, 13.6);
  });

  it('S12: No stale switch completion hides a valid poster or Retry Film recovery UI', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 120, saveData: false },
      fetchImpl: async () => createProbe206Response(49152, 2822812)
    });
    const { videoEl, resilienceWrap, posterUnderlayEl } = env.elements;

    await flushMicrotasks(12);
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);

    videoEl.currentTime = 2.8;
    videoEl.dispatchEvent('timeupdate');
    videoEl._setBuffered([[0, 22.95]]);
    env.advanceTime(CAPACITY_PROBE_WARMUP_MS + 500);
    env.setConnection({ effectiveType: '4g', downlink: 12, rtt: 30, saveData: false });
    env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    env.runTimersMatching((t) => !t.repeat && t.ms === 320);
    await flushMicrotasks(10);

    const switchPlayDef = createDeferred();
    let playSeq = 0;
    videoEl._setPlayBehavior(async () => {
      playSeq += 1;
      if (playSeq === 1) {
        await switchPlayDef.promise;
      }
      videoEl.paused = false;
    });
    videoEl._setLoadBehavior((el) => {
      el.currentSrc = el.src;
      el.readyState = 1;
      el.duration = NaN;
    });

    for (let i = 0; i < 5; i += 1) {
      env.advanceTime(CONTROLLER_INTERVAL_MS);
      env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    }
    await flushMicrotasks(4);
    assert.equal(runtime.getState().isSwitchingQuality, true);

    // Device goes offline mid-upgrade (readyState < 3 -> OFFLINE_POSTER)
    env.setOnline(false);
    env.window.dispatchEvent('offline');
    await flushMicrotasks(4);

    assert.equal(runtime.getState().fallbackState, 'OFFLINE_POSTER');
    assert.equal(resilienceWrap.hidden, false);
    assert.equal(posterUnderlayEl.style.opacity, '1');
    assert.equal(runtime.getState().isSwitchingQuality, false);

    // Resolving stale play() from pre-offline switch must NOT hide OFFLINE_POSTER or Retry Film UI
    switchPlayDef.resolve();
    await flushMicrotasks(8);

    assert.equal(runtime.getState().fallbackState, 'OFFLINE_POSTER');
    assert.equal(resilienceWrap.hidden, false);
    assert.equal(posterUnderlayEl.style.opacity, '1');
    assert.equal(runtime.getState().isSwitchingQuality, false);
  });

  it('S13: Existing Batch 01 safe buffer reuse behavior remains unchanged after switching', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '4g', downlink: 10, rtt: 30, saveData: false }
    });
    const { videoEl, resilienceBtn, resilienceWrap } = env.elements;

    await bootHigh60(env);
    videoEl.currentTime = 4.0;
    videoEl.dispatchEvent('timeupdate');

    // Downgrade sequentially to light_30
    videoEl.dispatchEvent('waiting');
    env.advanceTime(2200);
    env.runTimersMatching((t) => !t.repeat && t.ms === 2200);
    await flushMicrotasks(4);
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);
    assert.equal(runtime.getState().selectedProfileId, 'high_30');

    // Simulate offline poster while buffered, then online buffer reuse
    videoEl.currentTime = 6.5;
    videoEl.dispatchEvent('timeupdate');
    videoEl.readyState = 2;
    videoEl._setBuffered([[0, 12.0]]);
    videoEl.pause();
    env.setOnline(false);
    env.window.dispatchEvent('offline');
    assert.equal(runtime.getState().fallbackState, 'OFFLINE_POSTER');
    assert.equal(resilienceWrap.hidden, false);

    videoEl.readyState = 4;
    videoEl._resetMetrics();
    env.setOnline(true);
    resilienceBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks(8);

    assert.equal(videoEl._metrics.loadCalls, 0, 'Safe buffer reuse must perform zero video.load() calls');
    assert.equal(videoEl._metrics.srcAssignments.length, 0);
    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(runtime.getState().fallbackState, 'NONE');
    assert.equal(resilienceWrap.hidden, true);
    assert.equal(videoEl.currentTime, 6.5);
  });

  it('S14: Existing automatic switch-count caps and cooldown protections remain intact', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '4g', downlink: 10, rtt: 30, saveData: false },
      fetchImpl: async () => createProbe206Response(49152, 2822812)
    });
    const { videoEl } = env.elements;

    await bootHigh60(env);

    // 1. Downgrade high_60 -> high_30
    videoEl.currentTime = 4.0;
    videoEl.dispatchEvent('timeupdate');
    videoEl.dispatchEvent('waiting');
    env.advanceTime(2200);
    env.runTimersMatching((t) => !t.repeat && t.ms === 2200);
    await flushMicrotasks(4);
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);
    assert.equal(runtime.getState().selectedProfileId, 'high_30');
    assert.equal(runtime.getState().totalSwitchCount, 1);

    // Immediate controller ticks BEFORE UPGRADE_COOLDOWN_AFTER_DOWNGRADE_MS (6500ms) must NOT upgrade
    videoEl.currentTime = 2.8;
    videoEl.dispatchEvent('timeupdate');
    videoEl._setBuffered([[0, 22.95]]);
    env.advanceTime(2000); // < 6500ms
    for (let i = 0; i < 6; i += 1) {
      env.advanceTime(CONTROLLER_INTERVAL_MS);
      env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    }
    await flushMicrotasks(4);
    // Still within 6500ms cooldown (2000 + 3600 = 5600ms < 6500ms): must NOT upgrade yet
    assert.equal(runtime.getState().selectedProfileId, 'high_30');
    assert.equal(runtime.getState().totalSwitchCount, 1);

    // Pass upgrade cooldown + post-stall lockout & perform switches up to MAX_AUTO_SWITCHES_PER_SESSION (4)
    for (let sw = 2; sw <= MAX_AUTO_SWITCHES_PER_SESSION; sw += 1) {
      if (sw % 2 === 0) {
        videoEl.currentTime = 2.8;
        videoEl.dispatchEvent('timeupdate');
        videoEl._setBuffered([[0, 22.95]]);
        env.advanceTime(Math.max(UPGRADE_COOLDOWN_AFTER_DOWNGRADE_MS, 10000) + 1500);
        // upgrade to high_60
        for (let i = 0; i < 5; i += 1) {
          env.advanceTime(CONTROLLER_INTERVAL_MS);
          env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
        }
        await flushMicrotasks(4);
        videoEl.dispatchEvent('playing');
        await flushMicrotasks(4);
        assert.equal(runtime.getState().selectedProfileId, 'high_60');
      } else {
        env.advanceTime(Math.max(UPGRADE_COOLDOWN_AFTER_DOWNGRADE_MS, 10000) + 1500);
        // downgrade to high_30
        videoEl.currentTime = 4.0;
        videoEl.dispatchEvent('timeupdate');
        videoEl.dispatchEvent('waiting');
        env.advanceTime(2200);
        env.runTimersMatching((t) => !t.repeat && t.ms === 2200);
        await flushMicrotasks(4);
        videoEl.dispatchEvent('playing');
        await flushMicrotasks(4);
        assert.equal(runtime.getState().selectedProfileId, 'high_30');
      }
      assert.equal(runtime.getState().totalSwitchCount, sw);
    }

    // After hitting MAX_AUTO_SWITCHES_PER_SESSION (4), critical downgrade still works,
    // while subsequent automatic upgrades remain blocked by totalSwitchCount >= 4.
    assert.equal(runtime.getState().selectedProfileId, 'high_60');
    env.advanceTime(DOWNGRADE_COOLDOWN_MS + 500);
    videoEl.currentTime = 4.0;
    videoEl.dispatchEvent('timeupdate');
    videoEl.dispatchEvent('waiting');
    env.advanceTime(2200);
    env.runTimersMatching((t) => !t.repeat && t.ms === 2200);
    await flushMicrotasks(4);
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);
    assert.equal(runtime.getState().selectedProfileId, 'high_30');
    const switchesAfterDowngrade = runtime.getState().totalSwitchCount;
    assert.equal(switchesAfterDowngrade, MAX_AUTO_SWITCHES_PER_SESSION + 1);

    videoEl.currentTime = 2.8;
    videoEl.dispatchEvent('timeupdate');
    videoEl._setBuffered([[0, 22.95]]);
    env.advanceTime(20000);
    for (let i = 0; i < 8; i += 1) {
      env.advanceTime(CONTROLLER_INTERVAL_MS);
      env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    }
    await flushMicrotasks(4);
    assert.equal(runtime.getState().selectedProfileId, 'high_30', 'Upgrades must remain blocked after MAX_AUTO_SWITCHES_PER_SESSION');
    assert.equal(runtime.getState().totalSwitchCount, switchesAfterDowngrade);
  });
});
