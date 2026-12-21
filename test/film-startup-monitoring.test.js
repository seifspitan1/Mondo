/**
 * MONDO — Batch 03-A Behavioral Reproduction & Regression Suite:
 * Poster-First Startup & Adaptive Monitoring Lifecycle Recovery (Audit Finding D-01)
 *
 * Covers required behavioral scenarios A01–A10 across OFFLINE_POSTER,
 * LOW_BANDWIDTH_POSTER, SAVE_DATA_POSTER, and normal startup without source-text checks.
 */

import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { createCleanMorphRuntime } from '../public/js/features/film/film-playback-engine.js';
import {
  QUALITY_PROFILES,
  SOUND_PREF_KEY,
  BUFFER_SAMPLE_INTERVAL_MS,
  CONTROLLER_INTERVAL_MS,
  CAPACITY_PROBE_WARMUP_MS,
  UPGRADE_STABLE_SAMPLES_REQUIRED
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

function flushMicrotasks(ticks = 10) {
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

function setupFilmEnv({
  reducedMotion = false,
  hidden = false,
  onLine = true,
  connection = null,
  savedSoundPref = null,
  onScreen = true,
  fetchImpl = null,
  decodingInfoImpl = null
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

  let perfOffsetMs = 0;
  let resourceEntries = [];
  performance.now = () => origPerfNow() + perfOffsetMs;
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
  let fetchCalls = 0;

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
      decodingInfo: decodingInfoImpl || (async () => ({ supported: true, smooth: true, powerEfficient: true }))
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
  setGlobal('fetch', async (...args) => {
    fetchCalls += 1;
    if (fetchImpl) return fetchImpl(...args);
    return createProbe206Response();
  });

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
      if (!connObj) {
        connListeners = createEventTargetMixin();
        connObj = { ...next, ...connListeners };
        return;
      }
      Object.assign(connObj, next);
    },
    dispatchConnectionChange(next = null) {
      if (next) this.setConnection(next);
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
    getRepeatingTimerCount(ms = null) {
      let count = 0;
      for (const entry of timers.values()) {
        if (entry.repeat && (ms === null || entry.ms === ms)) count += 1;
      }
      return count;
    },
    getTimerCount() {
      return timers.size;
    },
    getFetchCount() {
      return fetchCalls;
    },
    resetFetchCount() {
      fetchCalls = 0;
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

describe('MONDO Batch 03-A — Poster-First Startup & Monitoring Lifecycle Recovery (D-01)', () => {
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

  async function verifyPostRecoveryMonitoringAndUpgradeToHigh60(env, runtime) {
    const { videoEl } = env.elements;

    assert.equal(env.getRepeatingTimerCount(BUFFER_SAMPLE_INTERVAL_MS), 1, '350ms bufferSamplerTimer must be active');
    assert.equal(env.getRepeatingTimerCount(CONTROLLER_INTERVAL_MS), 1, '600ms controllerTimer must be active');

    // Verify 350ms buffer dynamics sampling actively updates buffer velocity telemetry
    videoEl.currentTime = 1.2;
    videoEl.dispatchEvent('timeupdate');
    videoEl._setBuffered([[0, 4.0]]);
    env.advanceTime(2200);
    env.runTimersMatching((t) => t.repeat && t.ms === BUFFER_SAMPLE_INTERVAL_MS);
    videoEl.currentTime = 1.55;
    videoEl._setBuffered([[0, 6.5]]);
    env.advanceTime(BUFFER_SAMPLE_INTERVAL_MS + 50);
    env.runTimersMatching((t) => t.repeat && t.ms === BUFFER_SAMPLE_INTERVAL_MS);
    assert.ok(runtime.getState().bufferSampleCount >= 1, 'Buffer sampler must record samples after poster recovery');

    // Verify 600ms adaptive controller runs capacity probe and upgrades light_30 -> high_60
    videoEl.currentTime = 2.8;
    videoEl.dispatchEvent('timeupdate');
    videoEl._setBuffered([[0, 22.95]]);
    env.advanceTime(CAPACITY_PROBE_WARMUP_MS + 1000);
    env.setConnection({ effectiveType: '4g', downlink: 12, rtt: 30, saveData: false });

    env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    env.runTimersMatching((t) => !t.repeat && t.ms === 320);
    await flushMicrotasks(12);

    for (let i = 0; i < UPGRADE_STABLE_SAMPLES_REQUIRED; i += 1) {
      env.advanceTime(CONTROLLER_INTERVAL_MS);
      env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    }
    await flushMicrotasks(6);
    videoEl.dispatchEvent('loadedmetadata');
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(6);

    assert.equal(runtime.getState().selectedProfileId, 'high_60');
    assert.equal(runtime.getState().isSwitchingQuality, false);
    assert.equal(runtime.getState().playbackState, 'ACTIVE');
  }

  it('A01: Normal startup initializes playback and both 350ms and 600ms monitoring intervals cleanly', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '4g', downlink: 10, rtt: 30, saveData: false }
    });
    const { videoEl } = env.elements;

    await flushMicrotasks(12);
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);

    assert.equal(runtime.getState().selectedProfileId, 'high_60');
    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(runtime.getState().fallbackState, 'NONE');
    assert.equal(env.getRepeatingTimerCount(BUFFER_SAMPLE_INTERVAL_MS), 1);
    assert.equal(env.getRepeatingTimerCount(CONTROLLER_INTERVAL_MS), 1);

    videoEl.currentTime = 1.0;
    videoEl._setBuffered([[0, 4.0]]);
    env.advanceTime(2200);
    env.runTimersMatching((t) => t.repeat && t.ms === BUFFER_SAMPLE_INTERVAL_MS);
    videoEl.currentTime = 1.35;
    videoEl._setBuffered([[0, 7.0]]);
    env.advanceTime(400);
    env.runTimersMatching((t) => t.repeat && t.ms === BUFFER_SAMPLE_INTERVAL_MS);
    assert.ok(runtime.getState().bufferSampleCount >= 1);
  });

  it('A02: OFFLINE_POSTER startup -> online/retry/fallback recovery resumes playback and initializes required monitoring', async () => {
    // Subcase A: Automatic window "online" recovery from OFFLINE_POSTER startup
    {
      const { env, runtime } = mountWithEnv({
        onLine: false,
        connection: { effectiveType: '3g', downlink: 1.8, rtt: 120, saveData: false },
        fetchImpl: async () => createProbe206Response(49152, 2822812)
      });
      const { videoEl, sceneEl, resilienceWrap, resilienceLabel } = env.elements;

      await flushMicrotasks(12);

      // While in initial OFFLINE_POSTER: zero polling intervals, zero media downloads, zero probes
      assert.equal(runtime.getState().fallbackState, 'OFFLINE_POSTER');
      assert.equal(runtime.getState().playbackState, 'POSTER_FALLBACK');
      assert.equal(runtime.getState().selectedProfileId, null);
      assert.equal(resilienceWrap.hidden, false);
      assert.equal(resilienceLabel.textContent, 'Offline · Retry Film');
      assert.equal(env.getRepeatingTimerCount(), 0, 'OFFLINE_POSTER must not run active polling while offline');
      assert.equal(videoEl._metrics.loadCalls, 0);
      assert.equal(env.getFetchCount(), 0);

      // Deferred play() verifies Retry Film is NOT prematurely dismissed before playback starts
      const deferredPlay = createDeferred();
      videoEl._setPlayBehavior(async () => {
        await deferredPlay.promise;
        videoEl.paused = false;
      });

      env.setOnline(true);
      env.window.dispatchEvent('online');
      await flushMicrotasks(6);

      assert.equal(resilienceWrap.hidden, false, 'Offline · Retry Film must stay visible while play() is pending');
      assert.equal(sceneEl.classList.contains('is-poster-fallback'), true);
      assert.notEqual(runtime.getState().playbackState, 'ACTIVE');

      videoEl._setPlayBehavior(async (el) => { el.paused = false; });
      deferredPlay.resolve();
      await flushMicrotasks(8);
      videoEl.dispatchEvent('playing');
      await flushMicrotasks(4);

      assert.equal(runtime.getState().playbackState, 'ACTIVE');
      assert.equal(runtime.getState().fallbackState, 'NONE');
      assert.equal(runtime.getState().selectedProfileId, 'light_30');
      assert.equal(resilienceWrap.hidden, true);

      await verifyPostRecoveryMonitoringAndUpgradeToHigh60(env, runtime);
      activeCleanup();
      activeCleanup = null;
    }

    // Subcase B: Manual Retry Film (#lcm-resilience-btn) recovery from OFFLINE_POSTER startup
    {
      const { env, runtime } = mountWithEnv({
        onLine: false,
        connection: { effectiveType: '3g', downlink: 1.8, rtt: 120, saveData: false },
        fetchImpl: async () => createProbe206Response(49152, 2822812)
      });
      const { videoEl, resilienceBtn, resilienceWrap } = env.elements;

      await flushMicrotasks(12);
      assert.equal(runtime.getState().fallbackState, 'OFFLINE_POSTER');
      assert.equal(env.getRepeatingTimerCount(), 0);

      env.setOnline(true); // connectivity returns quietly; user clicks Retry Film
      await resilienceBtn.dispatchEvent({ type: 'click' });
      await flushMicrotasks(8);
      videoEl.dispatchEvent('playing');
      await flushMicrotasks(4);

      assert.equal(runtime.getState().playbackState, 'ACTIVE');
      assert.equal(runtime.getState().fallbackState, 'NONE');
      assert.equal(resilienceWrap.hidden, true);

      await verifyPostRecoveryMonitoringAndUpgradeToHigh60(env, runtime);
      activeCleanup();
      activeCleanup = null;
    }

    // Subcase C: Autoplay fallback (#film-autoplay-btn) recovery after OFFLINE_POSTER NotAllowedError
    {
      const { env, runtime } = mountWithEnv({
        onLine: false,
        connection: { effectiveType: '3g', downlink: 1.8, rtt: 120, saveData: false },
        fetchImpl: async () => createProbe206Response(49152, 2822812)
      });
      const { videoEl, fallbackWrap, fallbackBtn } = env.elements;

      await flushMicrotasks(12);
      assert.equal(runtime.getState().fallbackState, 'OFFLINE_POSTER');

      videoEl._setPlayBehavior(async () => {
        const err = new Error('Autoplay gesture required');
        err.name = 'NotAllowedError';
        throw err;
      });
      env.setOnline(true);
      env.window.dispatchEvent('online');
      await flushMicrotasks(10);
      assert.equal(fallbackWrap.hidden, false);

      videoEl._setPlayBehavior(async (el) => { el.paused = false; });
      await fallbackBtn.dispatchEvent({ type: 'click' });
      await flushMicrotasks(8);
      videoEl.dispatchEvent('playing');
      await flushMicrotasks(4);

      assert.equal(runtime.getState().playbackState, 'ACTIVE');
      assert.equal(runtime.getState().fallbackState, 'NONE');
      await verifyPostRecoveryMonitoringAndUpgradeToHigh60(env, runtime);
    }
  });

  it('A03: LOW_BANDWIDTH_POSTER -> valid network improvement promotes playback and permits full adaptive upgrade', async () => {
    // Subcase A: Automatic NetInfo 4G improvement from LOW_BANDWIDTH_POSTER startup
    {
      const { env, runtime } = mountWithEnv({
        onLine: true,
        connection: { effectiveType: '2g', downlink: 0.35, rtt: 420, saveData: false },
        fetchImpl: async () => createProbe206Response(49152, 2822812)
      });
      const { videoEl, resilienceWrap, resilienceLabel } = env.elements;

      await flushMicrotasks(12);
      assert.equal(runtime.getState().fallbackState, 'LOW_BANDWIDTH_POSTER');
      assert.equal(runtime.getState().playbackState, 'POSTER_FALLBACK');
      assert.equal(runtime.getState().selectedProfileId, null);
      assert.equal(resilienceWrap.hidden, false);
      assert.equal(resilienceLabel.textContent, 'Play Film (2.7 MiB)');
      assert.equal(env.getRepeatingTimerCount(CONTROLLER_INTERVAL_MS), 1, 'LOW_BANDWIDTH_POSTER must monitor NetInfo recovery');
      assert.equal(env.getRepeatingTimerCount(BUFFER_SAMPLE_INTERVAL_MS), 0, 'Buffer sampler should remain off until media loads');
      assert.equal(videoEl._metrics.loadCalls, 0);

      // Improve network to sustained 4G >= 3.0 Mbps, RTT <= 180ms
      env.dispatchConnectionChange({ effectiveType: '4g', downlink: 12, rtt: 30, saveData: false });

      for (let i = 0; i < UPGRADE_STABLE_SAMPLES_REQUIRED - 1; i += 1) {
        env.advanceTime(CONTROLLER_INTERVAL_MS);
        env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
      }
      await flushMicrotasks(6);
      assert.equal(runtime.getState().fallbackState, 'LOW_BANDWIDTH_POSTER', 'Must wait for full 5 stable samples before loading');
      assert.equal(videoEl._metrics.loadCalls, 0);

      // 5th stable sample promotes LOW_BANDWIDTH_POSTER -> light_30
      env.advanceTime(CONTROLLER_INTERVAL_MS);
      env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
      await flushMicrotasks(10);
      videoEl.dispatchEvent('playing');
      await flushMicrotasks(4);

      assert.equal(runtime.getState().selectedProfileId, 'light_30');
      assert.equal(runtime.getState().playbackState, 'ACTIVE');
      assert.equal(runtime.getState().fallbackState, 'NONE');
      assert.equal(resilienceWrap.hidden, true);

      // Verify full monitoring (350ms + 600ms) is active and permits upgrade to high_60
      await verifyPostRecoveryMonitoringAndUpgradeToHigh60(env, runtime);
      activeCleanup();
      activeCleanup = null;
    }

    // Subcase B: Manual Play Film (#lcm-resilience-btn) click from LOW_BANDWIDTH_POSTER initializes full monitoring
    {
      const { env, runtime } = mountWithEnv({
        onLine: true,
        connection: { effectiveType: '2g', downlink: 0.35, rtt: 420, saveData: false },
        fetchImpl: async () => createProbe206Response(49152, 2822812)
      });
      const { videoEl, resilienceBtn } = env.elements;

      await flushMicrotasks(12);
      assert.equal(runtime.getState().fallbackState, 'LOW_BANDWIDTH_POSTER');

      await resilienceBtn.dispatchEvent({ type: 'click' });
      await flushMicrotasks(8);
      videoEl.dispatchEvent('playing');
      await flushMicrotasks(4);

      assert.equal(runtime.getState().selectedProfileId, 'light_30');
      assert.equal(runtime.getState().playbackState, 'ACTIVE');
      await verifyPostRecoveryMonitoringAndUpgradeToHigh60(env, runtime);
    }
  });

  it('A04: SAVE_DATA_POSTER respects user preference, runs zero background polling, and prevents unauthorized playback', async () => {
    // Subcase A: Online Save-Data startup
    {
      const { env, runtime } = mountWithEnv({
        onLine: true,
        connection: { effectiveType: '4g', downlink: 15, rtt: 20, saveData: true }
      });
      const { videoEl, resilienceWrap, resilienceBtn } = env.elements;

      await flushMicrotasks(12);
      assert.equal(runtime.getState().fallbackState, 'SAVE_DATA_POSTER');
      assert.equal(runtime.getState().playbackState, 'POSTER_FALLBACK');
      assert.equal(runtime.getState().selectedProfileId, null);
      assert.equal(resilienceWrap.hidden, false);
      assert.equal(env.getRepeatingTimerCount(), 0, 'SAVE_DATA_POSTER must not run active polling');
      assert.equal(videoEl._metrics.loadCalls, 0);
      assert.equal(videoEl._metrics.playCalls, 0);
      assert.equal(env.getFetchCount(), 0);

      // Network events must NOT start unauthorized playback while in SAVE_DATA_POSTER
      env.dispatchConnectionChange({ effectiveType: '4g', downlink: 25, rtt: 15, saveData: true });
      env.window.dispatchEvent('online');
      env.advanceTime(10000);
      await flushMicrotasks(8);

      assert.equal(runtime.getState().fallbackState, 'SAVE_DATA_POSTER');
      assert.equal(env.getRepeatingTimerCount(), 0);
      assert.equal(videoEl._metrics.loadCalls, 0);
      assert.equal(videoEl._metrics.playCalls, 0);
      assert.equal(env.getFetchCount(), 0);

      // Explicit user click on "Play Film (2.7 MiB)" authorizes light_30 playback + monitoring,
      // while Save-Data still blocks capacity probes and automatic upgrades above light_30
      await resilienceBtn.dispatchEvent({ type: 'click' });
      await flushMicrotasks(8);
      videoEl.dispatchEvent('playing');
      await flushMicrotasks(4);

      assert.equal(runtime.getState().playbackState, 'ACTIVE');
      assert.equal(runtime.getState().selectedProfileId, 'light_30');
      assert.equal(env.getRepeatingTimerCount(BUFFER_SAMPLE_INTERVAL_MS), 1);
      assert.equal(env.getRepeatingTimerCount(CONTROLLER_INTERVAL_MS), 1);

      videoEl.currentTime = 2.8;
      videoEl._setBuffered([[0, 22.95]]);
      for (let i = 0; i < 8; i += 1) {
        env.advanceTime(CONTROLLER_INTERVAL_MS);
        env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
      }
      await flushMicrotasks(6);
      assert.equal(runtime.getState().selectedProfileId, 'light_30', 'Save-Data must block automatic upgrades above light_30');
      assert.equal(env.getFetchCount(), 0, 'Save-Data must block capacity probes');
      activeCleanup();
      activeCleanup = null;
    }

    // Subcase B: Offline + Save-Data startup -> online event must NOT start unauthorized download
    {
      const { env, runtime } = mountWithEnv({
        onLine: false,
        connection: { effectiveType: '4g', downlink: 15, rtt: 20, saveData: true }
      });
      const { videoEl } = env.elements;

      await flushMicrotasks(12);
      assert.equal(runtime.getState().fallbackState, 'OFFLINE_POSTER');
      assert.equal(env.getRepeatingTimerCount(), 0);

      env.setOnline(true);
      env.window.dispatchEvent('online');
      await flushMicrotasks(10);

      assert.equal(videoEl._metrics.loadCalls, 0, 'Save-Data must prevent auto-download on online event');
      assert.equal(videoEl._metrics.playCalls, 0);
      assert.equal(env.getRepeatingTimerCount(), 0);
      assert.notEqual(runtime.getState().playbackState, 'ACTIVE');
    }
  });

  it('A05: Repeated online, retry, sound, fallback, and connection triggers never create duplicate intervals', async () => {
    const { env, runtime } = mountWithEnv({
      onLine: false,
      connection: { effectiveType: '2g', downlink: 0.35, rtt: 400, saveData: false }
    });
    const { videoEl, resilienceBtn, soundBtn, fallbackBtn } = env.elements;

    await flushMicrotasks(12);
    assert.equal(env.getRepeatingTimerCount(), 0);

    const deferredPlay = createDeferred();
    videoEl._setPlayBehavior(async () => {
      await deferredPlay.promise;
      videoEl.paused = false;
    });

    env.setOnline(true);
    env.window.dispatchEvent('online');
    env.window.dispatchEvent('online');
    env.window.dispatchEvent('online');
    resilienceBtn.dispatchEvent({ type: 'click' });
    resilienceBtn.dispatchEvent({ type: 'click' });
    env.dispatchConnectionChange({ effectiveType: '4g', downlink: 12, rtt: 30, saveData: false });
    await flushMicrotasks(6);

    assert.equal(env.getRepeatingTimerCount(BUFFER_SAMPLE_INTERVAL_MS), 1);
    assert.equal(env.getRepeatingTimerCount(CONTROLLER_INTERVAL_MS), 1);

    videoEl._setPlayBehavior(async (el) => { el.paused = false; });
    deferredPlay.resolve();
    await flushMicrotasks(8);

    videoEl.dispatchEvent('playing');
    videoEl.dispatchEvent('playing');
    await soundBtn.dispatchEvent({ type: 'click' });
    await soundBtn.dispatchEvent({ type: 'click' });
    await fallbackBtn.dispatchEvent({ type: 'click' });
    await resilienceBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks(8);

    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(env.getRepeatingTimerCount(BUFFER_SAMPLE_INTERVAL_MS), 1, 'Must have exactly 1 bufferSamplerTimer');
    assert.equal(env.getRepeatingTimerCount(CONTROLLER_INTERVAL_MS), 1, 'Must have exactly 1 controllerTimer');
  });

  it('A06: Hidden tab, offscreen viewport, and reduced-motion states retain strict safeguards', async () => {
    // Subcase A: Reduced motion across poster/online/click paths
    {
      const { env, runtime } = mountWithEnv({
        reducedMotion: true,
        onLine: false,
        connection: { effectiveType: '2g', downlink: 0.3, rtt: 450, saveData: false }
      });
      const { videoEl, resilienceBtn, fallbackBtn } = env.elements;

      await flushMicrotasks(10);
      assert.equal(runtime.getState().playbackState, 'REDUCED_MOTION_PAUSED');
      assert.equal(env.getRepeatingTimerCount(), 0);

      env.setOnline(true);
      env.window.dispatchEvent('online');
      env.dispatchConnectionChange({ effectiveType: '4g', downlink: 15, rtt: 20, saveData: false });
      await resilienceBtn.dispatchEvent({ type: 'click' });
      await fallbackBtn.dispatchEvent({ type: 'click' });
      await flushMicrotasks(8);

      assert.equal(runtime.getState().playbackState, 'REDUCED_MOTION_PAUSED');
      assert.equal(env.getRepeatingTimerCount(), 0);
      assert.equal(videoEl._metrics.loadCalls, 0);
      assert.equal(videoEl._metrics.playCalls, 0);
      activeCleanup();
      activeCleanup = null;
    }

    // Subcase B: Tab becomes hidden during async initial capability check before LOW_BANDWIDTH_POSTER settles
    {
      const mcDef = createDeferred();
      const { env, runtime } = mountWithEnv({
        hidden: false,
        onLine: true,
        connection: { effectiveType: '2g', downlink: 0.35, rtt: 400, saveData: false },
        decodingInfoImpl: () => mcDef.promise
      });
      const { videoEl } = env.elements;

      // Tab hides while selectInitialProfile() is awaiting decodingInfo()
      env.setHidden(true);
      env.root.dispatchEvent('visibilitychange');
      mcDef.resolve({ supported: true, smooth: true, powerEfficient: true });
      await flushMicrotasks(12);

      assert.equal(runtime.getState().fallbackState, 'LOW_BANDWIDTH_POSTER');
      assert.equal(env.getRepeatingTimerCount(), 0, 'Hidden tab must not start polling timers');
      assert.equal(videoEl._metrics.loadCalls, 0);

      // Unhide tab on improved 4G connection -> monitoring starts and promotes cleanly after 5 samples
      env.setConnection({ effectiveType: '4g', downlink: 10, rtt: 35, saveData: false });
      env.setHidden(false);
      env.root.dispatchEvent('visibilitychange');
      await flushMicrotasks(6);

      assert.equal(env.getRepeatingTimerCount(CONTROLLER_INTERVAL_MS), 1);
      for (let i = 0; i < UPGRADE_STABLE_SAMPLES_REQUIRED; i += 1) {
        env.advanceTime(CONTROLLER_INTERVAL_MS);
        env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
      }
      await flushMicrotasks(10);
      videoEl.dispatchEvent('playing');
      await flushMicrotasks(4);

      assert.equal(runtime.getState().playbackState, 'ACTIVE');
      assert.equal(runtime.getState().selectedProfileId, 'light_30');
      assert.equal(env.getRepeatingTimerCount(BUFFER_SAMPLE_INTERVAL_MS), 1);
      assert.equal(env.getRepeatingTimerCount(CONTROLLER_INTERVAL_MS), 1);
      activeCleanup();
      activeCleanup = null;
    }

    // Subcase C: Offscreen at startup defers boot & timers until scrolled into viewport
    {
      const { env, runtime } = mountWithEnv({
        onScreen: false,
        onLine: false,
        connection: { effectiveType: '3g', downlink: 1.8, rtt: 120, saveData: false }
      });
      const { videoEl } = env.elements;

      await flushMicrotasks(10);
      assert.equal(runtime.getState().playbackState, 'HIDDEN_PAUSED');
      assert.equal(env.getRepeatingTimerCount(), 0);

      // Online event while still offscreen must not load or start timers
      env.setOnline(true);
      env.window.dispatchEvent('online');
      await flushMicrotasks(8);
      assert.equal(env.getRepeatingTimerCount(), 0);
      assert.equal(videoEl._metrics.loadCalls, 0);

      // Scroll onscreen -> boots and initializes playback + monitoring
      env.setOnScreen(true);
      env.triggerIo();
      await flushMicrotasks(12);
      videoEl.dispatchEvent('playing');
      await flushMicrotasks(4);

      assert.equal(runtime.getState().playbackState, 'ACTIVE');
      assert.equal(env.getRepeatingTimerCount(BUFFER_SAMPLE_INTERVAL_MS), 1);
      assert.equal(env.getRepeatingTimerCount(CONTROLLER_INTERVAL_MS), 1);
    }
  });

  it('A07: destroy() clears all monitoring timers across poster-watch and recovered playback states', async () => {
    // Subcase A: destroy() while in LOW_BANDWIDTH_POSTER watch mode
    {
      const { env, runtime } = mountWithEnv({
        connection: { effectiveType: '2g', downlink: 0.35, rtt: 400, saveData: false }
      });
      await flushMicrotasks(12);
      assert.equal(env.getRepeatingTimerCount(CONTROLLER_INTERVAL_MS), 1);

      runtime.destroy();
      assert.equal(env.getTimerCount(), 0, 'destroy() must leave zero timers from LOW_BANDWIDTH_POSTER');

      env.dispatchConnectionChange({ effectiveType: '4g', downlink: 12, rtt: 30, saveData: false });
      env.window.dispatchEvent('online');
      await flushMicrotasks(6);
      assert.equal(env.getTimerCount(), 0);
      env.cleanup();
      activeCleanup = null;
    }

    // Subcase B: destroy() after OFFLINE_POSTER -> online playback recovery
    {
      const { env, runtime } = mountWithEnv({
        onLine: false,
        connection: { effectiveType: '3g', downlink: 1.8, rtt: 120, saveData: false }
      });
      await flushMicrotasks(12);
      env.setOnline(true);
      env.window.dispatchEvent('online');
      await flushMicrotasks(10);
      assert.equal(env.getRepeatingTimerCount(BUFFER_SAMPLE_INTERVAL_MS), 1);
      assert.equal(env.getRepeatingTimerCount(CONTROLLER_INTERVAL_MS), 1);

      runtime.destroy();
      assert.equal(env.getTimerCount(), 0, 'destroy() must leave zero timers after poster recovery');
      env.cleanup();
      activeCleanup = null;
    }
  });

  it('A08: Existing Batch 01 buffer-reuse recovery and Batch 02 downgrade/rollback remain intact after poster-first boot', async () => {
    const { env, runtime } = mountWithEnv({
      onLine: false,
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 120, saveData: false },
      savedSoundPref: 'on',
      fetchImpl: async () => createProbe206Response(49152, 2822812)
    });
    const { videoEl, resilienceBtn } = env.elements;

    await flushMicrotasks(12);
    assert.equal(runtime.getState().fallbackState, 'OFFLINE_POSTER');

    // Recover online -> light_30 -> upgrade to high_60
    env.setOnline(true);
    env.window.dispatchEvent('online');
    await flushMicrotasks(10);
    videoEl.muted = false;
    videoEl.volume = 0.64;
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);

    await verifyPostRecoveryMonitoringAndUpgradeToHigh60(env, runtime);
    assert.equal(runtime.getState().selectedProfileId, 'high_60');

    // Advance past the 450ms post-seek waiting guard, then verify Batch 02 prolonged stall downgrade high_60 -> high_30
    env.advanceTime(600);
    videoEl.currentTime = 6.2;
    videoEl.dispatchEvent('timeupdate');
    videoEl.dispatchEvent('waiting');
    env.advanceTime(2200);
    env.runTimersMatching((t) => !t.repeat && t.ms === 2200);
    await flushMicrotasks(6);
    videoEl.dispatchEvent('loadedmetadata');
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);
    assert.equal(runtime.getState().selectedProfileId, 'high_30');
    assert.equal(videoEl.currentTime, 6.2);
    assert.equal(videoEl.muted, false);
    assert.equal(videoEl.volume, 0.64);

    // Batch 01 safe buffer reuse on high_30 after transient offline poster
    videoEl.currentTime = 7.4;
    videoEl.dispatchEvent('timeupdate');
    videoEl.readyState = 2;
    videoEl._setBuffered([[0, 14.0]]);
    videoEl.pause();
    env.setOnline(false);
    env.window.dispatchEvent('offline');
    assert.equal(runtime.getState().fallbackState, 'OFFLINE_POSTER');

    videoEl.readyState = 4;
    videoEl._resetMetrics();
    env.setOnline(true);
    await resilienceBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks(8);

    assert.equal(videoEl._metrics.loadCalls, 0, 'Safe buffer reuse must perform zero load() calls');
    assert.equal(videoEl._metrics.srcAssignments.length, 0);
    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(videoEl.currentTime, 7.4);
    assert.equal(videoEl.muted, false);
    assert.equal(videoEl.volume, 0.64);
  });

  it('A09: Zero media or probe requests occur solely because monitoring was initialized while poster-only', async () => {
    const { env, runtime } = mountWithEnv({
      onLine: true,
      connection: { effectiveType: '2g', downlink: 0.35, rtt: 420, saveData: false }
    });
    const { videoEl } = env.elements;

    await flushMicrotasks(12);
    assert.equal(runtime.getState().fallbackState, 'LOW_BANDWIDTH_POSTER');
    assert.equal(env.getRepeatingTimerCount(CONTROLLER_INTERVAL_MS), 1);
    assert.equal(env.getRepeatingTimerCount(BUFFER_SAMPLE_INTERVAL_MS), 0);

    const nonQualifyingProfiles = [
      { effectiveType: '2g', downlink: 0.4, rtt: 380, saveData: false },
      { effectiveType: '3g', downlink: 1.9, rtt: 140, saveData: false },
      { effectiveType: '4g', downlink: 2.5, rtt: 60, saveData: false }, // < 3.0 Mbps threshold
      { effectiveType: '4g', downlink: 6.0, rtt: 230, saveData: false }, // > 180ms RTT threshold
      { effectiveType: '4g', downlink: 10.0, rtt: 30, saveData: true } // Save-Data blocks promotion
    ];

    for (const profile of nonQualifyingProfiles) {
      env.dispatchConnectionChange(profile);
      for (let i = 0; i < 6; i += 1) {
        env.advanceTime(CONTROLLER_INTERVAL_MS);
        env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
      }
    }

    // Transient 3-sample 4G improvement (< 5 required) that drops back to 3G must also issue zero media requests
    env.dispatchConnectionChange({ effectiveType: '4g', downlink: 9.0, rtt: 40, saveData: false });
    for (let i = 0; i < 3; i += 1) {
      env.advanceTime(CONTROLLER_INTERVAL_MS);
      env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    }
    env.dispatchConnectionChange({ effectiveType: '3g', downlink: 1.5, rtt: 190, saveData: false });
    for (let i = 0; i < 4; i += 1) {
      env.advanceTime(CONTROLLER_INTERVAL_MS);
      env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    }
    await flushMicrotasks(8);

    assert.equal(runtime.getState().fallbackState, 'LOW_BANDWIDTH_POSTER');
    assert.equal(runtime.getState().selectedProfileId, null);
    assert.equal(videoEl._metrics.srcAssignments.length, 0, 'Must never assign video.src while poster-only');
    assert.equal(videoEl._metrics.loadCalls, 0, 'Must never call video.load() while poster-only');
    assert.equal(videoEl._metrics.playCalls, 0, 'Must never call video.play() while poster-only');
    assert.equal(env.getFetchCount(), 0, 'Must never issue HTTP Range probe fetches while in LOW_BANDWIDTH_POSTER');
  });

  it('A10: Cancelled or rejected poster-recovery transitions produce zero unhandled rejections or stale continuations', async () => {
    const unhandled = [];
    const onUnhandled = (reason) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);

    try {
      // Subcase A: OFFLINE_POSTER -> online recovery cancelled mid-play() by destroy() before play() rejects
      {
        const { env, runtime } = mountWithEnv({
          onLine: false,
          connection: { effectiveType: '3g', downlink: 1.8, rtt: 120, saveData: false }
        });
        const { videoEl } = env.elements;
        await flushMicrotasks(12);

        const playDef = createDeferred();
        videoEl._setPlayBehavior(() => playDef.promise);

        env.setOnline(true);
        env.window.dispatchEvent('online');
        await flushMicrotasks(6);

        runtime.destroy();
        playDef.reject(Object.assign(new Error('Interrupted by destroy'), { name: 'NotSupportedError' }));
        await flushMicrotasks(10);

        assert.equal(runtime.getState().destroyed, true);
        assert.notEqual(runtime.getState().playbackState, 'ACTIVE');
        assert.equal(env.getTimerCount(), 0);
        env.cleanup();
        activeCleanup = null;
      }

      // Subcase B: LOW_BANDWIDTH_POSTER -> 4G promotion interrupted mid-play() by tab hide does not activate hidden or wedge subsequent unhide recovery
      {
        const { env, runtime } = mountWithEnv({
          onLine: true,
          connection: { effectiveType: '2g', downlink: 0.35, rtt: 400, saveData: false }
        });
        const { videoEl } = env.elements;
        await flushMicrotasks(12);

        const firstPlayDef = createDeferred();
        videoEl._setPlayBehavior(async () => {
          await firstPlayDef.promise;
          videoEl.paused = false;
        });

        env.setConnection({ effectiveType: '4g', downlink: 10, rtt: 30, saveData: false });
        for (let i = 0; i < UPGRADE_STABLE_SAMPLES_REQUIRED; i += 1) {
          env.advanceTime(CONTROLLER_INTERVAL_MS);
          env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
        }
        await flushMicrotasks(6);

        // Hide tab before firstPlayDef settles
        env.setHidden(true);
        env.root.dispatchEvent('visibilitychange');
        firstPlayDef.resolve();
        await flushMicrotasks(10);

        assert.notEqual(runtime.getState().playbackState, 'ACTIVE', 'Stale promotion play() must not activate while tab hidden');

        // Unhide tab while 4G remains healthy -> must recover cleanly without wedging
        videoEl._setPlayBehavior(async (el) => { el.paused = false; });
        env.setHidden(false);
        env.root.dispatchEvent('visibilitychange');
        for (let i = 0; i < UPGRADE_STABLE_SAMPLES_REQUIRED; i += 1) {
          env.advanceTime(CONTROLLER_INTERVAL_MS);
          env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
        }
        await flushMicrotasks(10);
        videoEl.dispatchEvent('playing');
        await flushMicrotasks(4);

        assert.equal(runtime.getState().playbackState, 'ACTIVE');
        assert.equal(runtime.getState().fallbackState, 'NONE');
        activeCleanup();
        activeCleanup = null;
      }

      assert.equal(unhandled.length, 0, 'Must emit zero unhandled promise rejections');
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});
