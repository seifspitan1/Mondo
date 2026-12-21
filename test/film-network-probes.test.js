/**
 * MONDO — Batch 03-B Behavioral Reproduction & Regression Suite:
 * Recovery Probe Scheduling & Network Measurement Accuracy (D-02, R06, R11)
 *
 * Covers required behavioral scenarios P01–P14 with deterministic clocks,
 * controlled HTTP 206 Range streams, ResourceTiming fixtures, and explicit
 * lifecycle / concurrency assertions (no source-text checks).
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
  UPGRADE_STABLE_SAMPLES_REQUIRED,
  POSTER_PROBE_CONFIRM_DELAY_MS,
  POSTER_PROBE_BACKOFF_SCHEDULE_MS,
  POSTER_PROBE_MAX_CONSECUTIVE,
  POSTER_PROBE_MAX_SESSION_TOTAL,
  POSTER_PROBE_RANGE_BYTES,
  PROBE_MIN_VALID_BYTES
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

function flushMicrotasks(ticks = 12) {
  let p = Promise.resolve();
  for (let i = 0; i < ticks; i += 1) {
    p = p.then(() => undefined);
  }
  return p;
}

function makeAbortError(reason = 'The operation was aborted.') {
  const err = new Error(typeof reason === 'string' ? reason : 'The operation was aborted.');
  err.name = 'AbortError';
  return err;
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

function createControlled206Response({
  status = 206,
  contentRange = null,
  contentLength = undefined,
  chunks = [49152],
  totalBytes = 2822812,
  onBodyChunk = null,
  onCancel = null,
  signal = null
} = {}) {
  const totalChunkBytes = chunks.reduce((acc, n) => acc + n, 0);
  const effectiveContentRange =
    contentRange !== null
      ? contentRange
      : `bytes 0-${Math.max(0, totalChunkBytes - 1)}/${totalBytes}`;
  const effectiveContentLength =
    contentLength !== undefined
      ? contentLength
      : String(totalChunkBytes);

  let idx = 0;
  let cancelled = false;

  return {
    status,
    headers: {
      get(name) {
        const key = String(name).toLowerCase();
        if (key === 'content-range') return effectiveContentRange;
        if (key === 'content-length') return effectiveContentLength;
        return null;
      }
    },
    body: {
      getReader() {
        return {
          async read() {
            if (signal && signal.aborted) {
              throw makeAbortError(signal.reason);
            }
            if (cancelled || idx >= chunks.length) {
              return { value: undefined, done: true };
            }
            const size = chunks[idx++];
            if (typeof onBodyChunk === 'function') {
              await onBodyChunk(size, idx - 1);
            }
            if (signal && signal.aborted) {
              throw makeAbortError(signal.reason);
            }
            return { value: new Uint8Array(size), done: false };
          },
          async cancel(reason) {
            cancelled = true;
            if (typeof onCancel === 'function') onCancel(reason);
          },
          releaseLock() {}
        };
      },
      async cancel(reason) {
        cancelled = true;
        if (typeof onCancel === 'function') onCancel(reason);
      }
    }
  };
}

function setupFilmEnv({
  reducedMotion = false,
  hidden = false,
  onLine = true,
  connection = undefined,
  savedSoundPref = null,
  onScreen = true,
  fetchImpl = null,
  probeTimingImpl = null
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

  let clockMs = 1000;
  let resourceEntries = [];
  let currentProbeTimingFn = probeTimingImpl || ((href) => [{
    name: String(href),
    transferSize: 49152,
    encodedBodySize: 49152,
    startTime: clockMs - 30,
    requestStart: clockMs - 28,
    responseStart: clockMs - 18,
    responseEnd: clockMs
  }]);

  performance.now = () => clockMs;
  performance.getEntriesByName = (href) => {
    const str = String(href);
    if (str.includes('cmfl_probe=') || str.includes('cmfl_cap_probe=') || str.includes('cmfl_outage_probe=')) {
      if (typeof currentProbeTimingFn === 'function') {
        const res = currentProbeTimingFn(str, clockMs);
        return Array.isArray(res) ? res : [];
      }
      return [];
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
  frameEl.appendChild(clipEl);
  heroStageEl.appendChild(heroCopyEl);
  heroStageEl.appendChild(slotEl);
  stickyEl.appendChild(bgMarkEl);
  stickyEl.appendChild(heroStageEl);
  stickyEl.appendChild(frameEl);
  stickyEl.appendChild(discWrap);
  stickyEl.appendChild(soundBtn);
  stickyEl.appendChild(fallbackWrap);
  stickyEl.appendChild(resilienceWrap);
  fallbackWrap.appendChild(fallbackBtn);
  resilienceWrap.appendChild(resilienceBtn);
  resilienceBtn.appendChild(resilienceLabel);
  sceneEl.appendChild(stickyEl);
  bodyEl.appendChild(headerEl);
  bodyEl.appendChild(sceneEl);

  let _hidden = Boolean(hidden);
  let _onLine = Boolean(onLine);

  let nextTimerId = 1;
  const timers = new Map();

  const winEvents = createEventTargetMixin();
  const docEvents = createEventTargetMixin();
  const mqEvents = createEventTargetMixin();

  const mockWindow = {
    innerWidth: 1440,
    innerHeight: 900,
    devicePixelRatio: 1,
    scrollY: 0,
    pageYOffset: 0,
    location: {
      href: 'https://mondo.local/',
      origin: 'https://mondo.local',
      hash: ''
    },
    matchMedia(query) {
      const isRm = String(query).includes('prefers-reduced-motion');
      return {
        matches: isRm ? Boolean(reducedMotion) : false,
        media: query,
        addEventListener: mqEvents.addEventListener.bind(mqEvents),
        removeEventListener: mqEvents.removeEventListener.bind(mqEvents)
      };
    },
    requestAnimationFrame(cb) {
      const id = nextTimerId++;
      timers.set(id, { id, fn: () => cb(performance.now()), ms: 16, repeat: false, isRaf: true });
      return id;
    },
    cancelAnimationFrame(id) {
      timers.delete(id);
    },
    setTimeout(fn, ms = 0) {
      const id = nextTimerId++;
      timers.set(id, { id, fn, ms: Number(ms) || 0, repeat: false });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    setInterval(fn, ms = 0) {
      const id = nextTimerId++;
      timers.set(id, { id, fn, ms: Number(ms) || 0, repeat: true });
      return id;
    },
    clearInterval(id) {
      timers.delete(id);
    },
    getComputedStyle() {
      return { position: 'sticky' };
    },
    ...winEvents
  };

  const mockDocument = {
    documentElement: docEl,
    body: bodyEl,
    get hidden() { return _hidden; },
    getElementById(id) { return byId.get(id) || null; },
    querySelector(sel) {
      if (sel === '.site-header') return headerEl;
      if (sel && sel.startsWith('#')) return byId.get(sel.slice(1)) || null;
      return null;
    },
    querySelectorAll() { return []; },
    ...docEvents
  };

  let connListeners = null;
  let connObj = null;
  if (connection !== null) {
    connListeners = createEventTargetMixin();
    const initialConn = connection !== undefined
      ? connection
      : { effectiveType: '4g', downlink: 10, rtt: 30, saveData: false };
    connObj = {
      effectiveType: initialConn.effectiveType ?? '4g',
      downlink: initialConn.downlink ?? 10,
      rtt: initialConn.rtt ?? 30,
      saveData: Boolean(initialConn.saveData),
      addEventListener: connListeners.addEventListener.bind(connListeners),
      removeEventListener: connListeners.removeEventListener.bind(connListeners)
    };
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

  class MockMO {
    constructor(cb) { this.cb = cb; }
    observe() {}
    disconnect() {}
  }

  const fetchCalls = [];
  const defaultFetch = async (url, init = {}) => {
    clockMs += 12;
    return createControlled206Response({
      chunks: [49152],
      signal: init.signal,
      onBodyChunk: () => { clockMs += 18; }
    });
  };
  const wrappedFetch = async (url, init = {}) => {
    const record = {
      url: String(url),
      init,
      rangeHeader: init?.headers?.Range || init?.headers?.range || null,
      cacheMode: init?.cache || null,
      signal: init?.signal || null,
      startedAtMs: clockMs
    };
    fetchCalls.push(record);
    if (init?.signal?.aborted) {
      throw makeAbortError(init.signal.reason);
    }
    const handler = currentFetchImpl || defaultFetch;
    return handler(url, init, record);
  };
  let currentFetchImpl = fetchImpl;

  setGlobal('window', mockWindow);
  setGlobal('document', mockDocument);
  setGlobal('navigator', mockNavigator);
  setGlobal('localStorage', localStore);
  setGlobal('sessionStorage', sessionStore);
  setGlobal('requestAnimationFrame', mockWindow.requestAnimationFrame);
  setGlobal('cancelAnimationFrame', mockWindow.cancelAnimationFrame);
  setGlobal('IntersectionObserver', MockIO);
  setGlobal('MutationObserver', MockMO);
  setGlobal('CSS', { escape: (s) => s });
  setGlobal('fetch', wrappedFetch);

  return {
    root: mockDocument,
    window: mockWindow,
    document: mockDocument,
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
    now() {
      return clockMs;
    },
    advanceTime(ms) {
      clockMs += ms;
    },
    setFetchImpl(fn) {
      currentFetchImpl = fn;
    },
    setProbeTimingImpl(fn) {
      currentProbeTimingFn = fn;
    },
    setResourceEntries(entries) {
      resourceEntries = entries;
    },
    getFetchCalls() {
      return [...fetchCalls];
    },
    getFetchCount() {
      return fetchCalls.length;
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
    countTimersMatching(predicate) {
      let count = 0;
      for (const entry of timers.values()) {
        if (predicate(entry)) count += 1;
      }
      return count;
    },
    getTimers() {
      return [...timers.values()].map((t) => ({ id: t.id, ms: t.ms, repeat: t.repeat, isRaf: Boolean(t.isRaf) }));
    },
    getTimerCount() {
      return timers.size;
    },
    getRepeatingTimerCount(ms = null) {
      let count = 0;
      for (const entry of timers.values()) {
        if (entry.repeat && (ms === null || entry.ms === ms)) count += 1;
      }
      return count;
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

describe('MONDO Batch 03-B — Recovery Probe Scheduling & Network Measurement Accuracy (D-02, R06, R11)', () => {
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

  async function bootToPlayingLight30(env) {
    const { videoEl } = env.elements;
    await flushMicrotasks(12);
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);
    env.advanceTime(1200);
  }

  function enterStalledPosterFromLight30(env, { time = 5.4, buffered = [[0, 5.8]] } = {}) {
    const { videoEl } = env.elements;
    videoEl.currentTime = time;
    videoEl.dispatchEvent('timeupdate');
    videoEl._setBuffered(buffered);
    videoEl.dispatchEvent('waiting');
    env.advanceTime(3200);
    env.runTimersMatching((t) => !t.repeat && t.ms === 3200);
  }

  it('P01: First healthy recovery probe schedules the intended 950ms confirmation', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false }
    });

    await bootToPlayingLight30(env);
    enterStalledPosterFromLight30(env);
    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');

    // Initial backoff probe timer (2600ms) is scheduled on STALLED_POSTER entry
    assert.equal(
      env.hasTimerMatching((t) => !t.repeat && t.ms === POSTER_PROBE_BACKOFF_SCHEDULE_MS[0]),
      true,
      'Initial 2600ms recovery probe timer must be armed upon entering STALLED_POSTER'
    );

    // Fire Probe 1 without running the 600ms controller polling interval
    env.advanceTime(POSTER_PROBE_BACKOFF_SCHEDULE_MS[0]);
    env.runTimersMatching((t) => !t.repeat && t.ms === POSTER_PROBE_BACKOFF_SCHEDULE_MS[0]);
    // Flush any ResourceTiming wait timer if present, plus microtasks
    env.runTimersMatching((t) => !t.repeat && t.ms === 15);
    await flushMicrotasks(12);

    assert.equal(env.getFetchCount(), 1, 'Exactly one recovery probe fetch must have executed');
    assert.equal(
      runtime.getState().fallbackState,
      'STALLED_POSTER',
      'Single healthy probe must NOT exit STALLED_POSTER before confirmation'
    );
    assert.equal(
      env.hasTimerMatching((t) => !t.repeat && t.ms === POSTER_PROBE_CONFIRM_DELAY_MS),
      true,
      `First healthy recovery probe must directly schedule the ${POSTER_PROBE_CONFIRM_DELAY_MS}ms confirmation timer`
    );
    assert.equal(
      env.countTimersMatching((t) => !t.repeat && !t.isRaf),
      1,
      'At most one pending recovery probe timer may exist after Probe 1 cleanup'
    );
  });

  it('P02: Two valid consecutive healthy probes permit the expected recovery path', async () => {
    // Subcase A: STALLED_POSTER -> 2600ms Probe 1 -> 950ms Probe 2 -> safe buffered reuse recovery
    {
      const { env, runtime } = mountWithEnv({
        connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false }
      });
      const { videoEl, resilienceWrap, sceneEl } = env.elements;

      await bootToPlayingLight30(env);
      enterStalledPosterFromLight30(env, { time: 5.4, buffered: [[0, 5.8]] });
      assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');

      // Buffer now covers currentTime=5.4 with >=1.5s margin for safe in-place reuse
      videoEl.readyState = 4;
      videoEl._setBuffered([[0, 14.0]]);
      videoEl._resetMetrics();

      // Run Probe 1 (2600ms)
      env.advanceTime(POSTER_PROBE_BACKOFF_SCHEDULE_MS[0]);
      env.runTimersMatching((t) => !t.repeat && t.ms === POSTER_PROBE_BACKOFF_SCHEDULE_MS[0]);
      await flushMicrotasks(12);
      assert.equal(env.getFetchCount(), 1);
      assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');

      // Run confirmation Probe 2 at its exact 950ms scheduled delay (without waiting 2600ms!)
      env.advanceTime(POSTER_PROBE_CONFIRM_DELAY_MS);
      const ranConfirm = env.runTimersMatching((t) => !t.repeat && t.ms === POSTER_PROBE_CONFIRM_DELAY_MS);
      await flushMicrotasks(14);

      assert.equal(ranConfirm, 1, '950ms confirmation timer must fire Probe 2');
      assert.equal(env.getFetchCount(), 2, 'Two consecutive HTTP 206 probes must run');
      assert.equal(videoEl._metrics.loadCalls, 0, 'Reusable buffer must resume without forced load()');
      assert.equal(videoEl._metrics.playCalls, 1);
      assert.equal(runtime.getState().playbackState, 'ACTIVE');
      assert.equal(runtime.getState().fallbackState, 'NONE');
      assert.equal(resilienceWrap.hidden, true);
      assert.equal(sceneEl.classList.contains('is-poster-fallback'), false);
      assert.equal(videoEl.currentTime, 5.4);

      activeCleanup();
      activeCleanup = null;
    }

    // Subcase B: Confirmed HTTP 503 origin outage -> MEDIA_ERROR_POSTER -> 2600ms Probe 1 + 950ms Probe 2 -> reload recovery
    {
      let originHealthy = false;
      const { env, runtime } = mountWithEnv({
        connection: { effectiveType: '4g', downlink: 10, rtt: 30, saveData: false },
        fetchImpl: async (_url, init) => {
          if (!originHealthy) {
            return { status: 503, headers: { get: () => null }, body: null };
          }
          env.advanceTime(12);
          return createControlled206Response({
            chunks: [POSTER_PROBE_RANGE_BYTES],
            signal: init.signal,
            onBodyChunk: () => env.advanceTime(16)
          });
        }
      });
      const { videoEl } = env.elements;

      await flushMicrotasks(12);
      videoEl.dispatchEvent('playing');
      await flushMicrotasks(4);
      assert.equal(runtime.getState().selectedProfileId, 'high_60');

      videoEl.currentTime = 4.2;
      videoEl.dispatchEvent('timeupdate');
      videoEl.error = { code: 2, message: 'MEDIA_ERR_NETWORK' };
      videoEl.dispatchEvent('error');
      await flushMicrotasks(14);
      assert.equal(runtime.getState().fallbackState, 'MEDIA_ERROR_POSTER');

      originHealthy = true;
      videoEl._resetMetrics();

      // Probe 1 at 2600ms
      env.advanceTime(POSTER_PROBE_BACKOFF_SCHEDULE_MS[0]);
      env.runTimersMatching((t) => !t.repeat && t.ms === POSTER_PROBE_BACKOFF_SCHEDULE_MS[0]);
      await flushMicrotasks(12);

      // Confirmation Probe 2 at 950ms
      env.advanceTime(POSTER_PROBE_CONFIRM_DELAY_MS);
      const ranConfirm = env.runTimersMatching((t) => !t.repeat && t.ms === POSTER_PROBE_CONFIRM_DELAY_MS);
      await flushMicrotasks(14);
      videoEl.dispatchEvent('loadedmetadata');
      videoEl.dispatchEvent('playing');
      await flushMicrotasks(6);

      assert.equal(ranConfirm, 1, 'Outage recovery must execute 950ms confirmation probe');
      assert.equal(videoEl._metrics.loadCalls, 1);
      assert.equal(runtime.getState().selectedProfileId, 'light_30');
      assert.equal(runtime.getState().playbackState, 'ACTIVE');
      assert.equal(runtime.getState().fallbackState, 'NONE');
      assert.equal(videoEl.currentTime, 4.2);
    }
  });

  it('P03: Failed confirmation maintains the correct bounded retry behavior', async () => {
    let probeAttempt = 0;
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false },
      fetchImpl: async (_url, init) => {
        probeAttempt += 1;
        if (probeAttempt === 2) {
          // Confirmation probe fails with degraded throughput (~0.56 Mbps < 1.65 Mbps)
          env.advanceTime(40);
          return createControlled206Response({
            chunks: [POSTER_PROBE_RANGE_BYTES],
            signal: init.signal,
            onBodyChunk: () => env.advanceTime(700)
          });
        }
        env.advanceTime(12);
        return createControlled206Response({
          chunks: [POSTER_PROBE_RANGE_BYTES],
          signal: init.signal,
          onBodyChunk: () => env.advanceTime(18)
        });
      },
      probeTimingImpl: (href, now) => {
        if (probeAttempt === 2) {
          return [{
            name: href,
            transferSize: POSTER_PROBE_RANGE_BYTES,
            encodedBodySize: POSTER_PROBE_RANGE_BYTES,
            startTime: now - 740,
            requestStart: now - 738,
            responseStart: now - 700,
            responseEnd: now
          }];
        }
        return [{
          name: href,
          transferSize: POSTER_PROBE_RANGE_BYTES,
          encodedBodySize: POSTER_PROBE_RANGE_BYTES,
          startTime: now - 30,
          requestStart: now - 28,
          responseStart: now - 18,
          responseEnd: now
        }];
      }
    });
    const { videoEl } = env.elements;

    await bootToPlayingLight30(env);
    enterStalledPosterFromLight30(env);
    videoEl._resetMetrics();

    // Probe 1 (healthy) -> schedules 950ms confirmation
    env.advanceTime(POSTER_PROBE_BACKOFF_SCHEDULE_MS[0]);
    env.runTimersMatching((t) => !t.repeat && t.ms === POSTER_PROBE_BACKOFF_SCHEDULE_MS[0]);
    await flushMicrotasks(12);
    assert.equal(env.hasTimerMatching((t) => !t.repeat && t.ms === POSTER_PROBE_CONFIRM_DELAY_MS), true);

    // Probe 2 (950ms confirmation) fails -> must NOT restart, must reset consecutive streak,
    // and must schedule bounded backoff step[1] (5200ms) directly upon cleanup!
    env.advanceTime(POSTER_PROBE_CONFIRM_DELAY_MS);
    env.runTimersMatching((t) => !t.repeat && t.ms === POSTER_PROBE_CONFIRM_DELAY_MS);
    await flushMicrotasks(12);

    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');
    assert.equal(videoEl._metrics.playCalls, 0);
    assert.equal(
      env.hasTimerMatching((t) => !t.repeat && t.ms === POSTER_PROBE_BACKOFF_SCHEDULE_MS[1]),
      true,
      `Failed confirmation must schedule bounded backoff (${POSTER_PROBE_BACKOFF_SCHEDULE_MS[1]}ms)`
    );
    assert.equal(
      env.hasTimerMatching((t) => !t.repeat && t.ms === POSTER_PROBE_CONFIRM_DELAY_MS),
      false,
      'Failed confirmation must not re-arm 950ms confirmation delay'
    );

    // Probe 3 (after 5200ms backoff, healthy) must only count as consecutive=1 (requires Probe 4 confirmation!)
    env.advanceTime(POSTER_PROBE_BACKOFF_SCHEDULE_MS[1]);
    env.runTimersMatching((t) => !t.repeat && t.ms === POSTER_PROBE_BACKOFF_SCHEDULE_MS[1]);
    await flushMicrotasks(12);
    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER', 'Must require 2 fresh consecutive probes after failed confirmation');
    assert.equal(env.hasTimerMatching((t) => !t.repeat && t.ms === POSTER_PROBE_CONFIRM_DELAY_MS), true);

    // Probe 4 (950ms confirmation, healthy) completes recovery
    videoEl.readyState = 4;
    videoEl._setBuffered([[0, 14.0]]);
    env.advanceTime(POSTER_PROBE_CONFIRM_DELAY_MS);
    env.runTimersMatching((t) => !t.repeat && t.ms === POSTER_PROBE_CONFIRM_DELAY_MS);
    await flushMicrotasks(14);
    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(runtime.getState().fallbackState, 'NONE');
  });

  it('P04: No duplicate probe scheduling under concurrent triggers', async () => {
    const inFlightDeferred = createDeferred();
    let activeProbes = 0;
    let maxConcurrentProbes = 0;

    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false },
      fetchImpl: async (_url, init) => {
        activeProbes += 1;
        maxConcurrentProbes = Math.max(maxConcurrentProbes, activeProbes);
        try {
          await inFlightDeferred.promise;
          env.advanceTime(25);
          return createControlled206Response({ chunks: [POSTER_PROBE_RANGE_BYTES], signal: init.signal });
        } finally {
          activeProbes -= 1;
        }
      }
    });

    await bootToPlayingLight30(env);
    enterStalledPosterFromLight30(env);
    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');

    // Concurrent polling, connection change, and visibility refresh while timer is pending
    for (let i = 0; i < 6; i += 1) {
      env.advanceTime(CONTROLLER_INTERVAL_MS);
      env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
      env.dispatchConnectionChange({ effectiveType: '3g', downlink: 2.0, rtt: 100, saveData: false });
      runtime.refresh();
    }
    assert.equal(
      env.countTimersMatching((t) => !t.repeat && t.ms === POSTER_PROBE_BACKOFF_SCHEDULE_MS[0]),
      1,
      'Must keep strictly one pending recoveryProbeTimer under concurrent triggers'
    );
    assert.equal(env.getFetchCount(), 0);

    // Launch Probe 1 and hold it in flight while firing concurrent triggers
    env.runTimersMatching((t) => !t.repeat && t.ms === POSTER_PROBE_BACKOFF_SCHEDULE_MS[0]);
    await flushMicrotasks(4);
    assert.equal(activeProbes, 1);

    for (let i = 0; i < 6; i += 1) {
      env.advanceTime(CONTROLLER_INTERVAL_MS);
      env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
      env.dispatchConnectionChange({ effectiveType: '3g', downlink: 2.2, rtt: 95, saveData: false });
    }

    assert.equal(maxConcurrentProbes, 1, 'At most one active recovery probe may execute at any time');
    assert.equal(env.getFetchCount(), 1, 'No second probe fetch may start while Probe 1 is in flight');
    assert.equal(
      env.countTimersMatching((t) => !t.repeat && t.ms !== 6500 && !t.isRaf),
      0,
      'No pending recovery timer may coexist with an active in-flight recovery probe'
    );

    inFlightDeferred.resolve();
    await flushMicrotasks(14);
    assert.equal(activeProbes, 0);
  });

  it('P05: Cancellation during an in-flight probe prevents stale recovery', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false },
      // Absent ResourceTiming forces runBoundedRangeProbe to await the 15ms waitForResourceTimingEntry window
      // AFTER fetch() and reader.read() have already resolved cleanly without AbortError!
      probeTimingImpl: () => []
    });
    const { videoEl } = env.elements;

    await bootToPlayingLight30(env);
    enterStalledPosterFromLight30(env);
    videoEl.readyState = 4;
    videoEl._setBuffered([[0, 14.0]]);
    videoEl._resetMetrics();

    // Complete Probe 1 cleanly (consecutive good probes = 1 -> 950ms confirmation armed)
    env.advanceTime(POSTER_PROBE_BACKOFF_SCHEDULE_MS[0]);
    env.runTimersMatching((t) => !t.repeat && t.ms === POSTER_PROBE_BACKOFF_SCHEDULE_MS[0]);
    await flushMicrotasks(6);
    env.advanceTime(15);
    env.runTimersMatching((t) => !t.repeat && t.ms === 15);
    await flushMicrotasks(10);
    assert.equal(env.getFetchCount(), 1);
    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');

    // Start Probe 2 (950ms confirmation); let fetch + body read resolve so it sits in the 15ms post-read window
    env.advanceTime(POSTER_PROBE_CONFIRM_DELAY_MS);
    env.runTimersMatching((t) => !t.repeat && t.ms === POSTER_PROBE_CONFIRM_DELAY_MS);
    await flushMicrotasks(6);
    assert.equal(env.getFetchCount(), 2);

    // Mid-probe invalidation: Save-Data toggles ON (cancelling Probe 2) and then OFF before the 15ms timer fires!
    env.dispatchConnectionChange({ effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: true });
    env.dispatchConnectionChange({ effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false });

    // Now fire any remaining 15ms post-read timer and flush microtasks
    env.advanceTime(15);
    env.runTimersMatching((t) => !t.repeat && t.ms === 15);
    await flushMicrotasks(14);

    assert.equal(
      runtime.getState().fallbackState,
      'STALLED_POSTER',
      'Cancelled in-flight Probe 2 must NOT complete recovery after Save-Data toggle'
    );
    assert.equal(videoEl._metrics.playCalls, 0, 'Cancelled Probe 2 must NOT call play()');

    // Furthermore, cancellation must have invalidated the pre-cancellation streak so the next single probe
    // after re-eligibility cannot count as "2 consecutive probes"!
    env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    env.advanceTime(POSTER_PROBE_BACKOFF_SCHEDULE_MS[0]);
    env.runTimersMatching((t) => !t.repeat && t.ms === POSTER_PROBE_BACKOFF_SCHEDULE_MS[0]);
    await flushMicrotasks(6);
    env.advanceTime(15);
    env.runTimersMatching((t) => !t.repeat && t.ms === 15);
    await flushMicrotasks(12);

    assert.equal(
      runtime.getState().fallbackState,
      'STALLED_POSTER',
      'First probe after cancellation must require a fresh confirmation probe (must not reuse pre-cancellation streak)'
    );
  });

  it('P06: Destroy and visibility invalidation prevent unwanted continuation', async () => {
    // Subcase A: Tab hide / off-viewport cancels active probe and resets partial confirmation streak
    {
      const probe2Deferred = createDeferred();
      let probeNum = 0;
      let capturedProbe2Signal = null;

      const { env, runtime } = mountWithEnv({
        connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false },
        fetchImpl: async (_url, init) => {
          probeNum += 1;
          if (probeNum === 2) {
            capturedProbe2Signal = init.signal;
            await probe2Deferred.promise;
            if (init.signal?.aborted) throw makeAbortError(init.signal.reason);
          }
          env.advanceTime(12);
          return createControlled206Response({
            chunks: [POSTER_PROBE_RANGE_BYTES],
            signal: init.signal,
            onBodyChunk: () => env.advanceTime(18)
          });
        }
      });
      const { videoEl } = env.elements;

      await bootToPlayingLight30(env);
      enterStalledPosterFromLight30(env);
      videoEl.readyState = 4;
      videoEl._setBuffered([[0, 14.0]]);
      videoEl._resetMetrics();

      // Probe 1 succeeds (consecutive = 1)
      env.advanceTime(POSTER_PROBE_BACKOFF_SCHEDULE_MS[0]);
      env.runTimersMatching((t) => !t.repeat && t.ms === POSTER_PROBE_BACKOFF_SCHEDULE_MS[0]);
      await flushMicrotasks(12);

      // Probe 2 starts and hangs in flight
      env.advanceTime(POSTER_PROBE_CONFIRM_DELAY_MS);
      env.runTimersMatching((t) => !t.repeat && t.ms === POSTER_PROBE_CONFIRM_DELAY_MS);
      await flushMicrotasks(4);
      assert.equal(probeNum, 2);

      // Hide document -> must abort Probe 2 and prevent any probes while hidden
      env.setHidden(true);
      env.document.dispatchEvent('visibilitychange');
      assert.equal(capturedProbe2Signal?.aborted, true, 'Hiding document must abort in-flight recovery probe');

      probe2Deferred.resolve();
      await flushMicrotasks(12);

      for (let i = 0; i < 6; i += 1) {
        env.advanceTime(CONTROLLER_INTERVAL_MS);
        env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
      }
      assert.equal(probeNum, 2, 'Zero recovery probes may run while document is hidden');
      assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');

      // Unhide document -> first healthy probe after unhide must NOT immediately recover without confirmation
      env.setHidden(false);
      env.document.dispatchEvent('visibilitychange');
      env.advanceTime(POSTER_PROBE_BACKOFF_SCHEDULE_MS[0]);
      env.runTimersMatching((t) => !t.repeat && t.ms === POSTER_PROBE_BACKOFF_SCHEDULE_MS[0]);
      await flushMicrotasks(12);
      assert.equal(probeNum, 3);
      assert.equal(
        runtime.getState().fallbackState,
        'STALLED_POSTER',
        'Visibility invalidation must require 2 fresh consecutive probes after returning visible'
      );

      activeCleanup();
      activeCleanup = null;
    }

    // Subcase B: runtime.destroy() during an in-flight probe synchronously clears ALL timers and prevents continuation
    {
      const hungFetch = createDeferred();
      let capturedSignal = null;
      const { env, runtime } = mountWithEnv({
        connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false },
        fetchImpl: async (_url, init) => {
          capturedSignal = init.signal;
          return hungFetch.promise;
        }
      });

      await bootToPlayingLight30(env);
      enterStalledPosterFromLight30(env);

      // Fire Probe 1 so 6500ms abortTimer and fetch are active
      env.advanceTime(POSTER_PROBE_BACKOFF_SCHEDULE_MS[0]);
      env.runTimersMatching((t) => !t.repeat && t.ms === POSTER_PROBE_BACKOFF_SCHEDULE_MS[0]);
      await flushMicrotasks(4);
      assert.equal(env.getFetchCount(), 1);

      runtime.destroy();
      assert.equal(capturedSignal?.aborted, true, 'destroy() must abort active recovery probe signal');
      assert.equal(
        env.getTimerCount(),
        0,
        'destroy() must synchronously clear every pending timeout and interval (including probe abort timers)'
      );

      // Late resolution after destroy() must be a silent no-op
      hungFetch.resolve(createControlled206Response({ chunks: [POSTER_PROBE_RANGE_BYTES] }));
      await flushMicrotasks(14);
      assert.equal(env.getTimerCount(), 0);
      assert.equal(runtime.getState().destroyed, true);
    }
  });

  it('P07: High latency / short Range response does not produce unjustified confidence in sustained bandwidth', async () => {
    // Subcase A: High request latency (460ms TTFB) + fast 8ms socket-buffer flush of 48 KiB
    // Raw body rate = 49.15 Mbps, but actual end-to-end delivery over 468ms is 0.84 Mbps!
    {
      const { env, runtime } = mountWithEnv({
        // Missing Network Information API (Safari/Firefox) where rawRtt previously defaulted to 50ms
        connection: null,
        fetchImpl: async (_url, init) => {
          env.advanceTime(460); // 460ms TTFB / high latency
          return createControlled206Response({
            chunks: [POSTER_PROBE_RANGE_BYTES],
            signal: init.signal,
            onBodyChunk: () => env.advanceTime(8) // 8ms socket-buffered body flush
          });
        },
        probeTimingImpl: (href, now) => [{
          name: href,
          transferSize: POSTER_PROBE_RANGE_BYTES,
          encodedBodySize: POSTER_PROBE_RANGE_BYTES,
          startTime: now - 468,
          requestStart: now - 468,
          responseStart: now - 8,
          responseEnd: now
        }]
      });
      const { videoEl } = env.elements;

      // Without navigator.connection, engine boots cautiously into balanced_30 / light_30; force STALLED_POSTER check first
      await flushMicrotasks(12);
      videoEl.dispatchEvent('playing');
      await flushMicrotasks(4);

      // Downgrade / stall down to light_30 -> STALLED_POSTER
      if (runtime.getState().selectedProfileId !== 'light_30') {
        // Trigger stalls until light_30
        while (runtime.getState().selectedProfileId && runtime.getState().selectedProfileId !== 'light_30') {
          env.advanceTime(4000);
          videoEl.dispatchEvent('waiting');
          env.advanceTime(2200);
          env.runTimersMatching((t) => !t.repeat && t.ms === 2200);
          await flushMicrotasks(6);
          videoEl.dispatchEvent('loadedmetadata');
          videoEl.dispatchEvent('playing');
          await flushMicrotasks(6);
        }
      }

      enterStalledPosterFromLight30(env);
      assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');
      videoEl.readyState = 4;
      videoEl._setBuffered([[0, 14.0]]);
      videoEl._resetMetrics();

      // Run 2 recovery probes with 460ms TTFB + 8ms body (0.84 Mbps end-to-end < 1.65 Mbps required)
      env.advanceTime(POSTER_PROBE_BACKOFF_SCHEDULE_MS[0]);
      env.runTimersMatching((t) => !t.repeat && t.ms === POSTER_PROBE_BACKOFF_SCHEDULE_MS[0]);
      await flushMicrotasks(12);

      // Tick controller so pre-fix D-02 also schedules Probe 2, ensuring both probes execute
      env.advanceTime(CONTROLLER_INTERVAL_MS);
      env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
      env.advanceTime(POSTER_PROBE_BACKOFF_SCHEDULE_MS[1]);
      env.runTimersMatching((t) => !t.repeat && !t.isRaf && t.ms !== 6500);
      await flushMicrotasks(14);

      assert.equal(
        runtime.getState().fallbackState,
        'STALLED_POSTER',
        '460ms TTFB + 8ms buffered 48 KiB flush (~0.84 Mbps end-to-end) must NOT falsely exit STALLED_POSTER'
      );
      assert.equal(videoEl._metrics.playCalls, 0);

      activeCleanup();
      activeCleanup = null;
    }

    // Subcase B: Active light_30 capacity probe with high latency (320ms TTFB + 8ms body) OR short 16 KiB initial-window burst
    // must NOT falsely promote light_30 to high_60 (1080p60)
    {
      let mode = 'high_latency_48k';
      const { env, runtime } = mountWithEnv({
        connection: { effectiveType: '3g', downlink: 1.7, rtt: 95, saveData: false },
        fetchImpl: async (_url, init) => {
          if (mode === 'high_latency_48k') {
            env.advanceTime(320); // 320ms TTFB > maxRttMs (120/175/260)
            return createControlled206Response({
              chunks: [POSTER_PROBE_RANGE_BYTES],
              signal: init.signal,
              onBodyChunk: () => env.advanceTime(8)
            });
          }
          // Short 16 KiB (PROBE_MIN_VALID_BYTES) single-IW10 response in 6ms after 48ms TTFB
          env.advanceTime(48);
          return createControlled206Response({
            chunks: [PROBE_MIN_VALID_BYTES],
            signal: init.signal,
            onBodyChunk: () => env.advanceTime(6)
          });
        },
        probeTimingImpl: (href, now) => {
          if (mode === 'high_latency_48k') {
            return [{
              name: href,
              transferSize: POSTER_PROBE_RANGE_BYTES,
              encodedBodySize: POSTER_PROBE_RANGE_BYTES,
              startTime: now - 328,
              requestStart: now - 328,
              responseStart: now - 8,
              responseEnd: now
            }];
          }
          return [{
            name: href,
            transferSize: PROBE_MIN_VALID_BYTES,
            encodedBodySize: PROBE_MIN_VALID_BYTES,
            startTime: now - 54,
            requestStart: now - 54,
            responseStart: now - 6,
            responseEnd: now
          }];
        }
      });
      const { videoEl } = env.elements;

      await bootToPlayingLight30(env);
      assert.equal(runtime.getState().selectedProfileId, 'light_30');

      // Fully buffered loop at safe cut point so capacity probe runs
      videoEl.currentTime = 2.8;
      videoEl.dispatchEvent('timeupdate');
      videoEl._setBuffered([[0, 22.95]]);
      env.advanceTime(CAPACITY_PROBE_WARMUP_MS + 600);

      // Run high-latency (320ms TTFB + 8ms body) capacity probe
      env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
      env.advanceTime(320);
      env.runTimersMatching((t) => !t.repeat && t.ms === 320);
      await flushMicrotasks(12);

      // Verify (A) measured transfer throughput, (B) request latency, and (C) sustained estimate remain separated
      const probeStateAfterHighLat = runtime.getState();
      assert.ok(
        probeStateAfterHighLat.lastCapacityProbeTransferMbps >= 40,
        'Raw body transfer measurement (A) must reflect the 8ms socket-buffer burst separately'
      );
      assert.equal(
        probeStateAfterHighLat.lastCapacityProbeLatencyMs,
        320,
        'End-to-end request latency (B) must preserve the 320ms TTFB'
      );
      assert.ok(
        probeStateAfterHighLat.lastCapacityProbeSustainedMbps < 2.0,
        'Sustained media delivery estimate (C) must discount the 320ms TTFB burst'
      );

      for (let i = 0; i < UPGRADE_STABLE_SAMPLES_REQUIRED + 2; i += 1) {
        env.advanceTime(CONTROLLER_INTERVAL_MS);
        env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
      }
      await flushMicrotasks(6);
      assert.equal(
        runtime.getState().selectedProfileId,
        'light_30',
        '320ms TTFB + 8ms socket-buffer burst must NOT promote light_30'
      );

      // Advance past capacity probe backoff and test short 16 KiB Range response
      mode = 'short_16k';
      env.advanceTime(25000);
      videoEl.currentTime = 2.8;
      videoEl.dispatchEvent('timeupdate');
      env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
      env.advanceTime(320);
      env.runTimersMatching((t) => !t.repeat && t.ms === 320);
      await flushMicrotasks(12);

      for (let i = 0; i < UPGRADE_STABLE_SAMPLES_REQUIRED + 2; i += 1) {
        env.advanceTime(CONTROLLER_INTERVAL_MS);
        env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
      }
      await flushMicrotasks(6);
      assert.notEqual(
        runtime.getState().selectedProfileId,
        'high_60',
        'Short 16 KiB Range burst must NOT produce unjustified confidence for high_60 (1080p60)'
      );
      assert.notEqual(
        runtime.getState().selectedProfileId,
        'high_30',
        'Short 16 KiB Range burst must NOT produce unjustified confidence for high_30 (1080p30)'
      );
    }
  });

  it('P08: Cache-hit or invalid timing evidence is handled safely', async () => {
    let timingCase = 'zero_transfer_cache';
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '3g', downlink: 1.7, rtt: 95, saveData: false },
      fetchImpl: async (_url, init) => {
        if (timingCase === 'clamped_zero_body_with_slow_wall') {
          env.advanceTime(25);
          return createControlled206Response({
            chunks: [POSTER_PROBE_RANGE_BYTES],
            signal: init.signal,
            onBodyChunk: () => env.advanceTime(190) // Real wall-clock body took 190ms (~2.07 Mbps, NOT 45 Mbps!)
          });
        }
        env.advanceTime(4);
        return createControlled206Response({
          chunks: [POSTER_PROBE_RANGE_BYTES],
          signal: init.signal,
          onBodyChunk: () => env.advanceTime(2)
        });
      },
      probeTimingImpl: (href, now) => {
        if (timingCase === 'zero_transfer_cache') {
          return [{
            name: href,
            transferSize: 0,
            encodedBodySize: POSTER_PROBE_RANGE_BYTES,
            startTime: now - 6,
            requestStart: now - 5,
            responseStart: now - 2,
            responseEnd: now
          }];
        }
        if (timingCase === 'revalidated_header_only_cache') {
          // 304 / conditional cache revalidation: transferSize is ~320B of HTTP headers while body was 49,152B from disk cache
          return [{
            name: href,
            transferSize: 320,
            encodedBodySize: POSTER_PROBE_RANGE_BYTES,
            startTime: now - 6,
            requestStart: now - 5,
            responseStart: now - 2,
            responseEnd: now
          }];
        }
        // Timer-clamped ResourceTiming entry where responseEnd === responseStart (0ms body delta!)
        return [{
          name: href,
          transferSize: POSTER_PROBE_RANGE_BYTES,
          encodedBodySize: POSTER_PROBE_RANGE_BYTES,
          startTime: now - 215,
          requestStart: now - 210,
          responseStart: now - 190,
          responseEnd: now - 190
        }];
      }
    });
    const { videoEl } = env.elements;

    await bootToPlayingLight30(env);
    videoEl.currentTime = 2.8;
    videoEl.dispatchEvent('timeupdate');
    videoEl._setBuffered([[0, 22.95]]);
    env.advanceTime(CAPACITY_PROBE_WARMUP_MS + 600);

    // 1. Zero-transfer cache hit -> rejected, stays on light_30
    env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    env.advanceTime(320);
    env.runTimersMatching((t) => !t.repeat && t.ms === 320);
    await flushMicrotasks(12);
    for (let i = 0; i < 6; i += 1) {
      env.advanceTime(CONTROLLER_INTERVAL_MS);
      env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    }
    assert.equal(runtime.getState().selectedProfileId, 'light_30', 'transferSize=0 cache hit must be rejected');

    // 2. Revalidated header-only transferSize (320B << 49152B) -> rejected, must NOT fabricate 45 Mbps upgrade!
    timingCase = 'revalidated_header_only_cache';
    env.advanceTime(30000);
    videoEl.currentTime = 2.8;
    videoEl.dispatchEvent('timeupdate');
    env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    env.advanceTime(320);
    env.runTimersMatching((t) => !t.repeat && t.ms === 320);
    await flushMicrotasks(12);
    for (let i = 0; i < 6; i += 1) {
      env.advanceTime(CONTROLLER_INTERVAL_MS);
      env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    }
    assert.equal(
      runtime.getState().selectedProfileId,
      'light_30',
      'Header-only revalidated cache entry (transferSize=320B for 48KiB body) must NOT trigger upgrade'
    );

    // 3. Clamped zero-duration ResourceTiming (responseEnd === responseStart) while real wall-clock body took 190ms (~2.07 Mbps)
    // Must fall back to wall-clock (~2.07 Mbps < 2.55 Mbps) rather than clamping 0ms -> 6ms (45 Mbps -> high_60)!
    timingCase = 'clamped_zero_body_with_slow_wall';
    env.advanceTime(45000);
    videoEl.currentTime = 2.8;
    videoEl.dispatchEvent('timeupdate');
    env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    env.advanceTime(320);
    env.runTimersMatching((t) => !t.repeat && t.ms === 320);
    await flushMicrotasks(12);
    for (let i = 0; i < 6; i += 1) {
      env.advanceTime(CONTROLLER_INTERVAL_MS);
      env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    }
    assert.equal(
      runtime.getState().selectedProfileId,
      'light_30',
      'Zero-duration responseEnd===responseStart must not fabricate 6ms/45Mbps when wall-clock took 190ms'
    );
  });

  it('P09: Incomplete or absent ResourceTiming degrades predictably', async () => {
    // Subcase A: Incomplete ResourceTiming entry (responseEnd: 0, transferSize: 0 while entry is unfinalized)
    // with genuinely healthy wall-clock delivery (14ms TTFB + 20ms body = ~19.6 Mbps)
    {
      const { env, runtime } = mountWithEnv({
        connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false },
        fetchImpl: async (_url, init) => {
          env.advanceTime(14);
          return createControlled206Response({
            chunks: [POSTER_PROBE_RANGE_BYTES],
            signal: init.signal,
            onBodyChunk: () => env.advanceTime(20)
          });
        },
        probeTimingImpl: (href, now) => [{
          name: href,
          transferSize: 0, // W3C ResourceTiming reports transferSize=0 while responseEnd===0
          encodedBodySize: 0,
          startTime: now - 34,
          requestStart: now - 32,
          responseStart: now - 20,
          responseEnd: 0
        }]
      });
      const { videoEl } = env.elements;

      await bootToPlayingLight30(env);
      enterStalledPosterFromLight30(env);
      videoEl.readyState = 4;
      videoEl._setBuffered([[0, 14.0]]);
      videoEl._resetMetrics();

      // Probe 1 -> must NOT falsely reject responseEnd=0/transferSize=0 as CACHED; must fall back to wall-clock and schedule 950ms confirm
      env.advanceTime(POSTER_PROBE_BACKOFF_SCHEDULE_MS[0]);
      env.runTimersMatching((t) => !t.repeat && t.ms === POSTER_PROBE_BACKOFF_SCHEDULE_MS[0]);
      await flushMicrotasks(12);
      assert.equal(
        env.hasTimerMatching((t) => !t.repeat && t.ms === POSTER_PROBE_CONFIRM_DELAY_MS),
        true,
        'Incomplete ResourceTiming (responseEnd=0) must fall back to wall-clock rather than throwing PROBE_CACHED_REJECT'
      );

      // Probe 2 (950ms confirmation) recovers playback
      env.advanceTime(POSTER_PROBE_CONFIRM_DELAY_MS);
      env.runTimersMatching((t) => !t.repeat && t.ms === POSTER_PROBE_CONFIRM_DELAY_MS);
      await flushMicrotasks(14);
      assert.equal(runtime.getState().playbackState, 'ACTIVE');
      assert.equal(runtime.getState().fallbackState, 'NONE');

      activeCleanup();
      activeCleanup = null;
    }

    // Subcase B: Completely absent ResourceTiming (empty entries + missing getEntriesByName) degrades cleanly to wall-clock
    {
      let slowWall = true;
      const { env, runtime } = mountWithEnv({
        connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false },
        fetchImpl: async (_url, init) => {
          if (slowWall) {
            env.advanceTime(60);
            return createControlled206Response({
              chunks: [POSTER_PROBE_RANGE_BYTES],
              signal: init.signal,
              onBodyChunk: () => env.advanceTime(420) // ~0.82 Mbps wall-clock
            });
          }
          env.advanceTime(15);
          return createControlled206Response({
            chunks: [POSTER_PROBE_RANGE_BYTES],
            signal: init.signal,
            onBodyChunk: () => env.advanceTime(22) // ~17.8 Mbps wall-clock
          });
        },
        probeTimingImpl: () => []
      });
      const { videoEl } = env.elements;

      await bootToPlayingLight30(env);
      enterStalledPosterFromLight30(env);
      videoEl.readyState = 4;
      videoEl._setBuffered([[0, 14.0]]);

      // Slow wall-clock probe without ResourceTiming -> stays in STALLED_POSTER and backs off (5200ms)
      env.advanceTime(POSTER_PROBE_BACKOFF_SCHEDULE_MS[0]);
      env.runTimersMatching((t) => !t.repeat && t.ms === POSTER_PROBE_BACKOFF_SCHEDULE_MS[0]);
      await flushMicrotasks(6);
      env.advanceTime(15);
      env.runTimersMatching((t) => !t.repeat && t.ms === 15);
      await flushMicrotasks(12);
      assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');
      assert.equal(env.hasTimerMatching((t) => !t.repeat && t.ms === POSTER_PROBE_BACKOFF_SCHEDULE_MS[1]), true);

      // Healthy wall-clock probes without ResourceTiming -> Probe 1 (5200ms) + Probe 2 (950ms) -> recovers!
      slowWall = false;
      env.advanceTime(POSTER_PROBE_BACKOFF_SCHEDULE_MS[1]);
      env.runTimersMatching((t) => !t.repeat && t.ms === POSTER_PROBE_BACKOFF_SCHEDULE_MS[1]);
      await flushMicrotasks(6);
      env.advanceTime(15);
      env.runTimersMatching((t) => !t.repeat && t.ms === 15);
      await flushMicrotasks(12);
      assert.equal(env.hasTimerMatching((t) => !t.repeat && t.ms === POSTER_PROBE_CONFIRM_DELAY_MS), true);

      env.advanceTime(POSTER_PROBE_CONFIRM_DELAY_MS);
      env.runTimersMatching((t) => !t.repeat && t.ms === POSTER_PROBE_CONFIRM_DELAY_MS);
      await flushMicrotasks(6);
      env.advanceTime(15);
      env.runTimersMatching((t) => !t.repeat && t.ms === 15);
      await flushMicrotasks(14);
      assert.equal(runtime.getState().playbackState, 'ACTIVE');
      assert.equal(runtime.getState().fallbackState, 'NONE');
    }
  });

  it('P10: HTTP 206 and Range validation remains intact', async () => {
    let cancelCount = 0;
    const invalidResponses = [
      // 1. HTTP 200 (server ignored Range header and tried returning full MP4)
      (init) => createControlled206Response({
        status: 200,
        contentRange: null,
        contentLength: '2822812',
        chunks: [2822812],
        signal: init.signal,
        onCancel: () => { cancelCount += 1; }
      }),
      // 2. HTTP 206 with non-zero start offset Content-Range
      (init) => createControlled206Response({
        status: 206,
        contentRange: 'bytes 1024-50175/2822812',
        contentLength: '49152',
        chunks: [49152],
        signal: init.signal,
        onCancel: () => { cancelCount += 1; }
      }),
      // 3. HTTP 206 with mismatched Content-Length vs Content-Range
      (init) => createControlled206Response({
        status: 206,
        contentRange: 'bytes 0-49151/2822812',
        contentLength: '32768',
        chunks: [49152],
        signal: init.signal,
        onCancel: () => { cancelCount += 1; }
      }),
      // 4. HTTP 206 streaming body exceeding maxAllowed bytes despite valid header
      (init) => createControlled206Response({
        status: 206,
        contentRange: 'bytes 0-49151/2822812',
        contentLength: '49152',
        chunks: [32768, 24576], // 57,344 B > 49,152 B -> aborted mid-stream!
        signal: init.signal,
        onCancel: () => { cancelCount += 1; }
      }),
      // 5. HTTP 206 truncated body (< span)
      (init) => createControlled206Response({
        status: 206,
        contentRange: 'bytes 0-49151/2822812',
        contentLength: '49152',
        chunks: [8192],
        signal: init.signal
      })
    ];

    let callIdx = 0;
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false },
      fetchImpl: async (_url, init) => {
        env.advanceTime(15);
        const factory = invalidResponses[Math.min(callIdx++, invalidResponses.length - 1)];
        return factory(init);
      }
    });
    const { videoEl } = env.elements;

    await bootToPlayingLight30(env);
    enterStalledPosterFromLight30(env);
    videoEl.readyState = 4;
    videoEl._setBuffered([[0, 14.0]]);
    videoEl._resetMetrics();

    // Episode 1 tests the first 4 invalid response modes up to POSTER_PROBE_MAX_CONSECUTIVE (4)
    for (let step = 0; step < POSTER_PROBE_MAX_CONSECUTIVE; step += 1) {
      const expectedBackoff = POSTER_PROBE_BACKOFF_SCHEDULE_MS[step];
      env.advanceTime(expectedBackoff);
      env.runTimersMatching((t) => !t.repeat && t.ms === expectedBackoff);
      await flushMicrotasks(12);
      assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER', `Invalid response #${step + 1} must be rejected`);
      assert.equal(videoEl._metrics.playCalls, 0);
    }

    // Recover manually and test the 5th invalid response mode (TRUNCATED_BODY) in Episode 2
    await env.elements.resilienceBtn.dispatchEvent({ type: 'click' });
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(6);
    env.advanceTime(20000);
    enterStalledPosterFromLight30(env);
    videoEl.readyState = 4;
    videoEl._setBuffered([[0, 14.0]]);
    videoEl._resetMetrics();

    env.advanceTime(POSTER_PROBE_BACKOFF_SCHEDULE_MS[0]);
    env.runTimersMatching((t) => !t.repeat && t.ms === POSTER_PROBE_BACKOFF_SCHEDULE_MS[0]);
    await flushMicrotasks(12);
    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER', 'Truncated HTTP 206 body must be rejected');
    assert.equal(videoEl._metrics.playCalls, 0);

    const calls = env.getFetchCalls();
    assert.equal(calls.length, 5);
    for (const c of calls) {
      assert.equal(c.rangeHeader, `bytes=0-${POSTER_PROBE_RANGE_BYTES - 1}`, 'Probe must send bounded Range header');
      assert.equal(c.cacheMode, 'no-store', 'Probe must enforce cache: no-store');
    }
    assert.ok(cancelCount >= 4, 'Invalid/oversized Range streams must be cancelled immediately');
  });

  it('P11: Network restoration during a pending probe does not create overlapping work', async () => {
    // Subcase A: conn.change restoration during an in-flight probe does not start a 2nd probe or duplicate timer
    {
      const probe1Deferred = createDeferred();
      let inFlight = 0;
      let maxInFlight = 0;

      const { env, runtime } = mountWithEnv({
        connection: { effectiveType: '3g', downlink: 1.5, rtt: 140, saveData: false },
        fetchImpl: async (_url, init) => {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          try {
            await probe1Deferred.promise;
            env.advanceTime(20);
            return createControlled206Response({ chunks: [POSTER_PROBE_RANGE_BYTES], signal: init.signal });
          } finally {
            inFlight -= 1;
          }
        }
      });

      await bootToPlayingLight30(env);
      enterStalledPosterFromLight30(env);

      // Start Probe 1 and hold in flight
      env.advanceTime(POSTER_PROBE_BACKOFF_SCHEDULE_MS[0]);
      env.runTimersMatching((t) => !t.repeat && t.ms === POSTER_PROBE_BACKOFF_SCHEDULE_MS[0]);
      await flushMicrotasks(4);
      assert.equal(inFlight, 1);

      // Network improves mid-probe (3g -> 4g, 2.4 Mbps) + controller ticks while Probe 1 is 35ms in flight
      env.advanceTime(35);
      env.dispatchConnectionChange({ effectiveType: '4g', downlink: 2.4, rtt: 60, saveData: false });
      env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);

      assert.equal(maxInFlight, 1);
      assert.equal(env.getFetchCount(), 1);

      probe1Deferred.resolve();
      await flushMicrotasks(12);

      assert.equal(inFlight, 0);
      assert.equal(
        env.countTimersMatching((t) => !t.repeat && t.ms === POSTER_PROBE_CONFIRM_DELAY_MS),
        1,
        'Completing Probe 1 must leave strictly one 950ms confirmation timer'
      );

      activeCleanup();
      activeCleanup = null;
    }

    // Subcase B: window "online" event during an in-flight recovery probe aborts probe and executes single recovery
    {
      const probeDeferred = createDeferred();
      const playDeferred = createDeferred();
      let probeSignal = null;

      const { env, runtime } = mountWithEnv({
        connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false },
        fetchImpl: async (_url, init) => {
          probeSignal = init.signal;
          await probeDeferred.promise;
          if (init.signal?.aborted) throw makeAbortError(init.signal.reason);
          env.advanceTime(20);
          return createControlled206Response({ chunks: [POSTER_PROBE_RANGE_BYTES], signal: init.signal });
        }
      });
      const { videoEl } = env.elements;

      await bootToPlayingLight30(env);
      enterStalledPosterFromLight30(env);
      videoEl.readyState = 4;
      videoEl._setBuffered([[0, 14.0]]);
      videoEl._resetMetrics();
      videoEl._setPlayBehavior(async () => {
        await playDeferred.promise;
        videoEl.paused = false;
      });

      // Probe 1 starts and is pending
      env.advanceTime(POSTER_PROBE_BACKOFF_SCHEDULE_MS[0]);
      env.runTimersMatching((t) => !t.repeat && t.ms === POSTER_PROBE_BACKOFF_SCHEDULE_MS[0]);
      await flushMicrotasks(4);
      assert.equal(env.getFetchCount(), 1);

      // Network "online" restoration fires while Probe 1 is still pending
      env.setOnline(true);
      env.window.dispatchEvent('online');
      await flushMicrotasks(6);

      assert.equal(probeSignal?.aborted, true, 'Online recovery must abort in-flight recovery probe');
      assert.equal(videoEl._metrics.playCalls, 1, 'Online recovery must start exactly one playback recovery');

      // Settle aborted probe + play()
      probeDeferred.resolve();
      playDeferred.resolve();
      await flushMicrotasks(14);

      assert.equal(videoEl._metrics.playCalls, 1, 'Aborted probe settlement must not create duplicate play()');
      assert.equal(env.getFetchCount(), 1, 'No follow-up probe may run after online recovery');
      assert.equal(runtime.getState().playbackState, 'ACTIVE');
      assert.equal(runtime.getState().fallbackState, 'NONE');
    }
  });

  it('P12: Probe session and backoff limits remain correctly enforced', async () => {
    // Subcase A: 5 consecutive failed probes enforce exact backoff schedule and stop at POSTER_PROBE_MAX_CONSECUTIVE
    {
      const { env, runtime } = mountWithEnv({
        connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false },
        fetchImpl: async () => ({ status: 503, headers: { get: () => null }, body: null })
      });

      await bootToPlayingLight30(env);
      enterStalledPosterFromLight30(env);

      for (let i = 0; i < POSTER_PROBE_MAX_CONSECUTIVE; i += 1) {
        const expectedDelay = POSTER_PROBE_BACKOFF_SCHEDULE_MS[i];
        assert.equal(
          env.hasTimerMatching((t) => !t.repeat && t.ms === expectedDelay),
          true,
          `Attempt ${i + 1} must be scheduled with ${expectedDelay}ms backoff`
        );
        env.advanceTime(expectedDelay);
        env.runTimersMatching((t) => !t.repeat && t.ms === expectedDelay);
        await flushMicrotasks(12);
      }

      assert.equal(env.getFetchCount(), POSTER_PROBE_MAX_CONSECUTIVE);
      // After 5 consecutive failures, neither cleanup nor subsequent controller ticks may schedule a 6th probe
      for (let tick = 0; tick < 10; tick += 1) {
        env.advanceTime(CONTROLLER_INTERVAL_MS);
        env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
      }
      assert.equal(env.getFetchCount(), POSTER_PROBE_MAX_CONSECUTIVE);
      assert.equal(
        env.countTimersMatching((t) => !t.repeat && !t.isRaf),
        0,
        'Zero recovery timers may be scheduled once POSTER_PROBE_MAX_CONSECUTIVE (5) is reached'
      );
      assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');

      activeCleanup();
      activeCleanup = null;
    }

    // Subcase B: Session total cap POSTER_PROBE_MAX_SESSION_TOTAL (8) stops automatic probing across episodes
    {
      const { env, runtime } = mountWithEnv({
        connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false },
        fetchImpl: async () => ({ status: 503, headers: { get: () => null }, body: null })
      });
      const { videoEl, resilienceBtn } = env.elements;

      await bootToPlayingLight30(env);

      // Episode 1: POSTER_PROBE_MAX_CONSECUTIVE (4) failed probes
      enterStalledPosterFromLight30(env);
      for (let i = 0; i < POSTER_PROBE_MAX_CONSECUTIVE; i += 1) {
        const delay = POSTER_PROBE_BACKOFF_SCHEDULE_MS[i];
        env.advanceTime(delay);
        env.runTimersMatching((t) => !t.repeat && t.ms === delay);
        await flushMicrotasks(12);
      }
      assert.equal(env.getFetchCount(), POSTER_PROBE_MAX_CONSECUTIVE);

      // Manual Retry Film recovers Episode 1 (resetting episode counter, while session probe count stays at 4)
      videoEl.readyState = 4;
      videoEl._setBuffered([[0, 14.0]]);
      await resilienceBtn.dispatchEvent({ type: 'click' });
      videoEl.dispatchEvent('playing');
      await flushMicrotasks(6);
      assert.equal(runtime.getState().playbackState, 'ACTIVE');

      // Episode 2 (>14s later): 4 more failed probes reach session cap POSTER_PROBE_MAX_SESSION_TOTAL (8)
      env.advanceTime(20000);
      enterStalledPosterFromLight30(env);
      for (let i = 0; i < POSTER_PROBE_MAX_CONSECUTIVE; i += 1) {
        const delay = POSTER_PROBE_BACKOFF_SCHEDULE_MS[i];
        env.advanceTime(delay);
        env.runTimersMatching((t) => !t.repeat && t.ms === delay);
        await flushMicrotasks(12);
      }
      assert.equal(env.getFetchCount(), POSTER_PROBE_MAX_SESSION_TOTAL);

      // Manual Retry Film + Episode 3: session cap (8) is exhausted -> 0 automatic probes allowed!
      videoEl.readyState = 4;
      videoEl._setBuffered([[0, 14.0]]);
      await resilienceBtn.dispatchEvent({ type: 'click' });
      videoEl.dispatchEvent('playing');
      await flushMicrotasks(6);

      env.advanceTime(20000);
      enterStalledPosterFromLight30(env);
      for (let tick = 0; tick < 10; tick += 1) {
        env.advanceTime(CONTROLLER_INTERVAL_MS);
        env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
      }
      assert.equal(
        env.getFetchCount(),
        POSTER_PROBE_MAX_SESSION_TOTAL,
        'Session cap must strictly prevent automatic probes in subsequent episodes'
      );
      assert.equal(env.countTimersMatching((t) => !t.repeat && !t.isRaf), 0);
    }
  });

  it('P13: Existing adaptive quality behavior is unchanged outside the confirmed fixes', async () => {
    // Subcase A: Constrained 3g startup on light_30 upgrades cleanly to high_60 when a genuinely fast,
    // low-latency 48 KiB HTTP 206 capacity probe (15ms TTFB + 15ms body) confirms headroom
    {
      const { env, runtime } = mountWithEnv({
        connection: { effectiveType: '3g', downlink: 1.8, rtt: 130, saveData: false },
        fetchImpl: async (_url, init) => {
          env.advanceTime(15);
          return createControlled206Response({
            chunks: [POSTER_PROBE_RANGE_BYTES],
            signal: init.signal,
            onBodyChunk: () => env.advanceTime(15)
          });
        },
        probeTimingImpl: (href, now) => [{
          name: href,
          transferSize: POSTER_PROBE_RANGE_BYTES,
          encodedBodySize: POSTER_PROBE_RANGE_BYTES,
          startTime: now - 30,
          requestStart: now - 30,
          responseStart: now - 15,
          responseEnd: now
        }]
      });
      const { videoEl } = env.elements;

      await bootToPlayingLight30(env);
      assert.equal(runtime.getState().selectedProfileId, 'light_30');

      // Loop fully buffered at chapter safe-cut window (2.8s) after warmup; NQE still says stale 3g/1.8Mbps!
      videoEl.currentTime = 2.8;
      videoEl.dispatchEvent('timeupdate');
      videoEl._setBuffered([[0, 22.95]]);
      env.advanceTime(CAPACITY_PROBE_WARMUP_MS + 600);

      // Controller schedules & executes capacity probe (320ms) -> empirical override promotes to high_60!
      env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
      env.advanceTime(320);
      env.runTimersMatching((t) => !t.repeat && t.ms === 320);
      await flushMicrotasks(12);

      for (let i = 0; i < UPGRADE_STABLE_SAMPLES_REQUIRED; i += 1) {
        env.advanceTime(CONTROLLER_INTERVAL_MS);
        env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
      }
      await flushMicrotasks(6);
      assert.equal(runtime.getState().selectedProfileId, 'high_60');
      assert.equal(runtime.getState().isSwitchingQuality, true);

      videoEl.dispatchEvent('loadedmetadata');
      videoEl.dispatchEvent('playing');
      await flushMicrotasks(6);

      assert.equal(runtime.getState().selectedProfileId, 'high_60');
      assert.equal(runtime.getState().isSwitchingQuality, false);
      assert.equal(runtime.getState().playbackState, 'ACTIVE');

      // Prolonged stall on high_60 still downgrades cleanly to high_30 preserving timestamp
      env.advanceTime(2500);
      videoEl.currentTime = 7.5;
      videoEl.dispatchEvent('timeupdate');
      videoEl.dispatchEvent('waiting');
      env.advanceTime(2200);
      env.runTimersMatching((t) => !t.repeat && t.ms === 2200);
      await flushMicrotasks(6);
      videoEl.dispatchEvent('loadedmetadata');
      videoEl.dispatchEvent('playing');
      await flushMicrotasks(6);

      assert.equal(runtime.getState().selectedProfileId, 'high_30');
      assert.equal(videoEl.currentTime, 7.5);
    }
  });

  it('P14: Batch 03-A poster-first monitoring remains functional after recovery', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '2g', downlink: 0.35, rtt: 900, saveData: false }
    });
    const { videoEl } = env.elements;

    await flushMicrotasks(12);
    assert.equal(runtime.getState().fallbackState, 'LOW_BANDWIDTH_POSTER');
    assert.equal(runtime.getState().selectedProfileId, null);
    assert.equal(env.getRepeatingTimerCount(CONTROLLER_INTERVAL_MS), 1);
    assert.equal(env.getRepeatingTimerCount(BUFFER_SAMPLE_INTERVAL_MS), 0);
    assert.equal(env.getFetchCount(), 0, 'LOW_BANDWIDTH_POSTER must not issue probes or media downloads while constrained');

    // Network improves -> NetInfo promotes LOW_BANDWIDTH_POSTER -> ACTIVE light_30 with both 350ms and 600ms loops
    env.setConnection({ effectiveType: '4g', downlink: 4.5, rtt: 60, saveData: false });
    for (let i = 0; i < UPGRADE_STABLE_SAMPLES_REQUIRED; i += 1) {
      env.advanceTime(CONTROLLER_INTERVAL_MS);
      env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    }
    await flushMicrotasks(10);
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);

    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(runtime.getState().fallbackState, 'NONE');
    assert.equal(runtime.getState().selectedProfileId, 'light_30');
    assert.equal(env.getRepeatingTimerCount(BUFFER_SAMPLE_INTERVAL_MS), 1);
    assert.equal(env.getRepeatingTimerCount(CONTROLLER_INTERVAL_MS), 1);

    // Subsequent stall into STALLED_POSTER recovers via 2600ms Probe 1 + 950ms Probe 2 confirmation
    env.setConnection({ effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false });
    env.advanceTime(1500);
    enterStalledPosterFromLight30(env, { time: 3.1, buffered: [[0, 3.4]] });
    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');

    videoEl.readyState = 4;
    videoEl._setBuffered([[0, 22.95]]);

    env.advanceTime(POSTER_PROBE_BACKOFF_SCHEDULE_MS[0]);
    env.runTimersMatching((t) => !t.repeat && t.ms === POSTER_PROBE_BACKOFF_SCHEDULE_MS[0]);
    await flushMicrotasks(12);

    env.advanceTime(POSTER_PROBE_CONFIRM_DELAY_MS);
    env.runTimersMatching((t) => !t.repeat && t.ms === POSTER_PROBE_CONFIRM_DELAY_MS);
    await flushMicrotasks(14);

    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(runtime.getState().fallbackState, 'NONE');
    assert.equal(runtime.getState().selectedProfileId, 'light_30');

    // Monitoring remains active and upgrades light_30 -> high_60 once capacity probe confirms fast headroom
    videoEl.currentTime = 2.8;
    videoEl.dispatchEvent('timeupdate');
    videoEl._setBuffered([[0, 22.95]]);
    env.advanceTime(CAPACITY_PROBE_WARMUP_MS + 600);
    env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    env.advanceTime(320);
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
    assert.equal(runtime.getState().playbackState, 'ACTIVE');
  });

  it('P15: Probe timeout (6500ms) and Save-Data restoration reschedule deterministically without orphaned timers', async () => {
    let shouldHangFetch = true;
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false },
      fetchImpl: async (_url, init) => {
        if (shouldHangFetch) {
          return new Promise((_res, rej) => {
            init.signal?.addEventListener('abort', () => {
              rej(makeAbortError(init.signal.reason));
            }, { once: true });
          });
        }
        env.advanceTime(14);
        return createControlled206Response({
          chunks: [POSTER_PROBE_RANGE_BYTES],
          signal: init.signal,
          onBodyChunk: () => env.advanceTime(16)
        });
      }
    });
    const { videoEl } = env.elements;

    await bootToPlayingLight30(env);
    enterStalledPosterFromLight30(env);
    videoEl.readyState = 4;
    videoEl._setBuffered([[0, 14.0]]);

    // Fire Probe 1 -> hangs until 6500ms timeout fires
    env.advanceTime(POSTER_PROBE_BACKOFF_SCHEDULE_MS[0]);
    env.runTimersMatching((t) => !t.repeat && t.ms === POSTER_PROBE_BACKOFF_SCHEDULE_MS[0]);
    await flushMicrotasks(4);
    assert.equal(env.hasTimerMatching((t) => !t.repeat && t.ms === 6500), true, '6500ms probe timeout must be armed');

    // Trigger 6500ms timeout -> must abort probe, count as 1 failure, and schedule 4200ms backoff directly!
    env.advanceTime(6500);
    env.runTimersMatching((t) => !t.repeat && t.ms === 6500);
    await flushMicrotasks(12);

    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');
    assert.equal(
      env.hasTimerMatching((t) => !t.repeat && t.ms === POSTER_PROBE_BACKOFF_SCHEDULE_MS[1]),
      true,
      `Timed-out recovery probe must directly schedule ${POSTER_PROBE_BACKOFF_SCHEDULE_MS[1]}ms backoff`
    );

    // Toggle Save-Data ON (cancels pending 4200ms timer) -> then Save-Data OFF (immediately reschedules without 600ms poll lag!)
    env.dispatchConnectionChange({ effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: true });
    assert.equal(env.countTimersMatching((t) => !t.repeat && !t.isRaf), 0, 'Save-Data ON must clear pending recovery probe timer');

    shouldHangFetch = false;
    env.dispatchConnectionChange({ effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false });
    assert.equal(
      env.hasTimerMatching((t) => !t.repeat && t.ms === POSTER_PROBE_BACKOFF_SCHEDULE_MS[1]),
      true,
      'Save-Data OFF must immediately re-arm recovery probe timer without waiting for controller poll'
    );

    // Execute two healthy probes (4200ms + 950ms confirmation) -> playback recovers cleanly
    env.advanceTime(POSTER_PROBE_BACKOFF_SCHEDULE_MS[1]);
    env.runTimersMatching((t) => !t.repeat && t.ms === POSTER_PROBE_BACKOFF_SCHEDULE_MS[1]);
    await flushMicrotasks(12);
    env.advanceTime(POSTER_PROBE_CONFIRM_DELAY_MS);
    env.runTimersMatching((t) => !t.repeat && t.ms === POSTER_PROBE_CONFIRM_DELAY_MS);
    await flushMicrotasks(14);

    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(runtime.getState().fallbackState, 'NONE');
  });
});
