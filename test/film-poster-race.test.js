/**
 * MONDO — UAT-R2-B Behavioral Regression Suite: Poster State Race Remediation (BUG-UAT-02)
 *
 * Exercises `createCleanMorphRuntime` across late `loadeddata` events, stale `playing` events,
 * R2-A hung-recovery timeout expiry, manual Retry recovery, OFFLINE/SAVE_DATA/REDUCED_MOTION
 * boundaries, visibility changes, quality switch rollback, resource zero-duplication, and destroy().
 */

import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { createCleanMorphRuntime } from '../public/js/features/film/film-playback-engine.js';
import {
  QUALITY_PROFILES,
  SOUND_PREF_KEY,
  BASE_SOUND_VOLUME,
  POSTER_PROBE_BACKOFF_SCHEDULE_MS,
  POSTER_PROBE_CONFIRM_DELAY_MS,
  POSTER_MAX_AUTO_RESTARTS_EPISODE,
  CONTROLLER_INTERVAL_MS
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

function makeAbortError(msg = 'Aborted') {
  const err = new Error(String(msg));
  err.name = 'AbortError';
  return err;
}

function createControlled206Response({ byteCount = 49152, totalBytes = 2822812, signal = null } = {}) {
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
            if (signal?.aborted) throw makeAbortError(signal.reason);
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

function createStatusResponse(status = 503) {
  return {
    status,
    headers: {
      get() { return null; }
    },
    body: null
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
      const evObj = typeof evt === 'string' ? { type: evt } : evt;
      const list = listeners.get(evObj.type);
      if (!list || !list.length) return true;
      for (const entry of [...list]) {
        if (entry.once) {
          const cur = listeners.get(evObj.type) || [];
          listeners.set(evObj.type, cur.filter((x) => x !== entry));
        }
        entry.fn(evObj);
      }
      return true;
    },
    _listenerCount(type) {
      return (listeners.get(type) || []).length;
    },
    _totalListenerCount() {
      let sum = 0;
      for (const list of listeners.values()) sum += list.length;
      return sum;
    }
  };
}

function createMockElement(tag, id = '', initialRect = { left: 0, top: 0, width: 1440, height: 900 }) {
  const attrs = new Map();
  const classSet = new Set();
  const dataset = {};
  const styleProps = new Map();
  const children = [];
  let rect = { ...initialRect };
  const evtMixin = createEventTargetMixin();

  const style = {
    opacity: '',
    setProperty(k, v) {
      styleProps.set(k, String(v));
    },
    removeProperty(k) {
      styleProps.delete(k);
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
  let _seeking = false;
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
  const rvfcQueue = new Map();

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
      get() { return _seeking; },
      set(val) { _seeking = Boolean(val); }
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
    if (name === 'src') _src = '';
  };

  el.canPlayType = () => 'probably';
  el.getVideoPlaybackQuality = () => ({ totalVideoFrames: 120, droppedVideoFrames: 0 });
  el.requestVideoFrameCallback = (cb) => {
    metrics.rvfcCalls += 1;
    const id = nextRvfcId++;
    if (typeof cb === 'function') rvfcQueue.set(id, cb);
    return id;
  };
  el.cancelVideoFrameCallback = (id) => {
    rvfcQueue.delete(id);
  };
  el._flushRvfcFrame = (ts = performance.now()) => {
    const first = rvfcQueue.entries().next();
    if (first.done) return false;
    const [id, cb] = first.value;
    rvfcQueue.delete(id);
    cb(ts);
    return true;
  };
  el._getActiveRvfcCount = () => rvfcQueue.size;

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

  el.play = () => {
    metrics.playCalls += 1;
    return Promise.resolve().then(() => playBehavior(el));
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

function setupFilmEnv({
  reducedMotion = false,
  hidden = false,
  onLine = true,
  connection = { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false },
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
  let clockMs = 1000;
  performance.now = () => clockMs;

  performance.getEntriesByName = (href) => {
    if (String(href).includes('cmfl_probe=') || String(href).includes('cmfl_cap_probe=')) {
      return [{
        name: String(href),
        transferSize: 49152,
        encodedBodySize: 49152,
        requestStart: Math.max(1, clockMs - 25),
        responseStart: Math.max(2, clockMs - 15),
        responseEnd: Math.max(5, clockMs)
      }];
    }
    return [];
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
    location: { href: 'https://mondo.local/', origin: 'https://mondo.local', hash: '' },
    scrollTo() {},
    matchMedia(q) {
      return {
        matches: String(q).includes('prefers-reduced-motion') ? Boolean(reducedMotion) : false,
        media: q,
        addEventListener: mqEvents.addEventListener.bind(mqEvents),
        removeEventListener: mqEvents.removeEventListener.bind(mqEvents)
      };
    },
    setTimeout(fn, ms = 0) {
      const id = nextTimerId++;
      const delay = Math.max(0, Number(ms) || 0);
      timers.set(id, { id, fn, ms: delay, repeat: false, nextRunAt: clockMs + delay });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    setInterval(fn, ms = 0) {
      const id = nextTimerId++;
      const delay = Math.max(1, Number(ms) || 1);
      timers.set(id, { id, fn, ms: delay, repeat: true, nextRunAt: clockMs + delay });
      return id;
    },
    clearInterval(id) { timers.delete(id); },
    requestAnimationFrame(cb) {
      const id = nextTimerId++;
      timers.set(id, { id, fn: () => cb(clockMs), ms: 16, repeat: false, isRaf: true, nextRunAt: clockMs + 16 });
      return id;
    },
    cancelAnimationFrame(id) { timers.delete(id); },
    getComputedStyle() { return { position: 'sticky' }; },
    ...winEvents
  };

  const mockDocument = {
    documentElement: docEl,
    body: bodyEl,
    get hidden() { return _hidden; },
    fonts: { ready: Promise.resolve() },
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
    connObj = {
      effectiveType: connection.effectiveType ?? '4g',
      downlink: connection.downlink ?? 10,
      rtt: connection.rtt ?? 30,
      saveData: Boolean(connection.saveData),
      ...connListeners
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
    observe() {}
    disconnect() {}
  }

  const fetchCalls = [];
  let currentFetchImpl = fetchImpl;
  const wrappedFetch = async (url, init = {}) => {
    const rec = { url: String(url), init, startedAtMs: clockMs };
    fetchCalls.push(rec);
    if (init?.signal?.aborted) throw makeAbortError(init.signal.reason);
    if (currentFetchImpl) return currentFetchImpl(url, init, rec);
    clockMs += 15;
    return createControlled206Response({ signal: init.signal });
  };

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

  const unhandledRejections = [];
  const onUnhandledRejection = (reason) => {
    unhandledRejections.push(reason);
  };
  process.on('unhandledRejection', onUnhandledRejection);

  async function stepClock(durationMs) {
    const targetMs = clockMs + durationMs;
    let safety = 0;
    while (safety < 1000) {
      safety += 1;
      let earliest = null;
      for (const entry of timers.values()) {
        if (entry.nextRunAt <= targetMs) {
          if (!earliest || entry.nextRunAt < earliest.nextRunAt || (entry.nextRunAt === earliest.nextRunAt && entry.id < earliest.id)) {
            earliest = entry;
          }
        }
      }
      if (!earliest) break;
      clockMs = earliest.nextRunAt;
      if (earliest.repeat) {
        earliest.nextRunAt = clockMs + earliest.ms;
      } else {
        timers.delete(earliest.id);
      }
      earliest.fn();
      await flushMicrotasks(6);
    }
    clockMs = targetMs;
    await flushMicrotasks(6);
  }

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
    now() { return clockMs; },
    advanceTime(ms) { clockMs += ms; },
    stepClock,
    setFetchImpl(fn) { currentFetchImpl = fn; },
    setOnScreen(val) { stickyEl._setRect({ top: val ? 0 : -2000 }); },
    setHidden(val) { _hidden = Boolean(val); },
    setOnline(val) { _onLine = Boolean(val); },
    setConnection(next) { if (connObj) Object.assign(connObj, next); },
    dispatchConnectionChange(next = null) {
      if (next && connObj) Object.assign(connObj, next);
      connListeners?.dispatchEvent({ type: 'change' });
    },
    triggerIo() {
      for (const io of ioInstances) {
        if (!io.disconnected) io.cb([]);
      }
    },
    getFetchCalls() { return [...fetchCalls]; },
    getRecProbeCalls() { return fetchCalls.filter((c) => c.url.includes('cmfl_probe=')); },
    getTimerCount() { return timers.size; },
    getUnhandledRejections() { return [...unhandledRejections]; },
    getListenerTotals() {
      return {
        window: winEvents._totalListenerCount(),
        document: docEvents._totalListenerCount(),
        video: videoEl._totalListenerCount(),
        conn: connListeners ? connListeners._totalListenerCount() : 0
      };
    },
    cleanup() {
      process.off('unhandledRejection', onUnhandledRejection);
      for (const id of [...timers.keys()]) timers.delete(id);
      performance.now = origPerfNow;
      if (origGetEntriesByName) performance.getEntriesByName = origGetEntriesByName;
      for (const [key, desc] of prevDescriptors.entries()) {
        if (desc) Object.defineProperty(globalThis, key, desc);
        else delete globalThis[key];
      }
    }
  };
}

let activeCleanup = null;
afterEach(() => {
  if (typeof activeCleanup === 'function') {
    activeCleanup();
    activeCleanup = null;
  }
});

function mountRuntime(opts = {}) {
  const env = setupFilmEnv(opts);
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
  videoEl.dispatchEvent('loadeddata');
  videoEl.dispatchEvent('playing');
  await flushMicrotasks(6);
}

async function enterStalledPosterViaWaiting(env, { time = 3.2, buffered = [[0, 3.25]] } = {}) {
  const { videoEl } = env.elements;
  videoEl.currentTime = time;
  videoEl.dispatchEvent('timeupdate');
  videoEl.readyState = 1;
  videoEl._setBuffered(buffered);
  videoEl.dispatchEvent('waiting');
  await env.stepClock(3300);
}

describe('MONDO UAT-R2-B — Poster State Race Remediation (BUG-UAT-02)', () => {
  it('R2B-01: Late loadeddata while STALLED_POSTER is active does not dismiss the poster', async () => {
    const { env, runtime } = mountRuntime({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false },
      fetchImpl: async () => createStatusResponse(503)
    });
    const { videoEl, posterUnderlayEl, sceneEl } = env.elements;

    // Boot light_30 where initial metadata loads (readyState=1) then stalls before first decoded frame, hitting startup watchdog -> STALLED_POSTER
    videoEl._setLoadBehavior((el) => {
      el.currentSrc = el.src;
      el.readyState = 1;
      el.networkState = 2;
      el.duration = 22.95;
      el._setBuffered([[0, 0.2]]);
    });
    await flushMicrotasks(10);
    await env.stepClock(6600);

    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');
    assert.equal(runtime.getState().playbackState, 'STALLED');
    assert.equal(videoEl.paused, true);

    // Late loadeddata arrives while still paused and stalled in STALLED_POSTER
    videoEl.readyState = 4;
    videoEl._setBuffered([[0, 22.95]]);
    videoEl.dispatchEvent('loadeddata');
    await flushMicrotasks(6);

    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER', 'STALLED_POSTER must survive late loadeddata while paused');
    assert.equal(runtime.getState().playbackState, 'STALLED');
    assert.equal(posterUnderlayEl.style.opacity, '1', 'Poster opacity must remain 1');
    assert.equal(sceneEl.classList.contains('is-poster-fallback'), true);
  });

  it('R2B-02: Video remains paused with readyState >= 2 while Retry Film stays visible', async () => {
    const { env, runtime } = mountRuntime({
      connection: { effectiveType: '4g', downlink: 12, rtt: 30, saveData: false },
      fetchImpl: async () => createStatusResponse(503)
    });
    const { videoEl, posterUnderlayEl, resilienceWrap, resilienceLabel } = env.elements;

    await flushMicrotasks(12);
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);
    assert.equal(runtime.getState().selectedProfileId, 'high_60');

    // Downgrade via stall where light_30 target fails to reach readyState >= 2 before armStartupWatchdog(6500ms) -> 'Play / Retry Film'
    const pendingSwitchPlay = createDeferred();
    videoEl._setLoadBehavior((el) => {
      el.currentSrc = el.src;
      el.readyState = 1;
      el.networkState = 2;
      el._setBuffered([[0, 0.2]]);
    });
    videoEl._setPlayBehavior(async (el) => {
      el.paused = false;
      await pendingSwitchPlay.promise;
    });
    env.setConnection({ effectiveType: '2g', downlink: 0.35, rtt: 600, saveData: false });
    videoEl.currentTime = 2.5;
    videoEl.dispatchEvent('waiting');
    await env.stepClock(2200);
    assert.equal(runtime.getState().selectedProfileId, 'light_30');

    // Startup watchdog fires at 6500ms -> STALLED_POSTER ('Play / Retry Film'), paused = true
    await env.stepClock(6600);

    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');
    assert.equal(runtime.getState().playbackState, 'STALLED');
    assert.equal(videoEl.paused, true);
    assert.equal(resilienceWrap.hidden, false);

    // Queued media frames arrive afterward -> readyState = 4 + loadeddata + canplay
    videoEl.readyState = 4;
    videoEl._setBuffered([[0, 12]]);
    videoEl.dispatchEvent('loadedmetadata');
    videoEl.dispatchEvent('loadeddata');
    videoEl.dispatchEvent('canplay');
    await flushMicrotasks(8);
    pendingSwitchPlay.resolve();
    await flushMicrotasks(6);

    assert.equal(videoEl.paused, true, 'Video must stay paused until valid recovery');
    assert.equal(videoEl.readyState, 4);
    assert.equal(resilienceWrap.hidden, false, 'Retry Film button must stay visible');
    assert.ok(String(resilienceLabel.textContent).includes('Retry'));
    assert.equal(posterUnderlayEl.style.opacity, '1');
    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');
  });

  it('R2B-03: Normal initial video playback still dismisses initial poster after valid confirmation', async () => {
    const { env, runtime } = mountRuntime({
      connection: { effectiveType: '4g', downlink: 15, rtt: 20, saveData: false }
    });
    const { videoEl, posterUnderlayEl, switchBridgeCanvas, resilienceWrap, sceneEl } = env.elements;

    await flushMicrotasks(12);
    assert.equal(runtime.getState().selectedProfileId, 'high_60');
    assert.equal(runtime.getState().fallbackState, 'NONE');
    assert.equal(runtime.getState().playbackState, 'ACTIVE');

    videoEl.dispatchEvent('loadeddata');
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);

    assert.equal(posterUnderlayEl.style.opacity, '0', 'Initial poster must clear once frame decoded on normal playback');
    assert.equal(switchBridgeCanvas.hidden, true);
    assert.equal(resilienceWrap.hidden, true);
    assert.equal(sceneEl.classList.contains('is-poster-fallback'), false);
    assert.equal(videoEl.paused, false);
  });

  it('R2B-04: Successful recovery does not clear STALLED_POSTER prematurely on loadeddata, and clears it cleanly on play confirmation', async () => {
    const { env, runtime } = mountRuntime({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false }
    });
    const { videoEl, posterUnderlayEl, resilienceWrap, resilienceBtn } = env.elements;

    await bootToPlayingLight30(env);
    await enterStalledPosterViaWaiting(env, { time: 5.5, buffered: [[0, 5.55]] });
    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');

    const playDeferred = createDeferred();
    videoEl._setLoadBehavior((el) => {
      el.currentSrc = el.src;
      el.readyState = 3;
      el.networkState = 1;
      el.duration = 22.95;
      el._setBuffered([[0, 22.95]]);
      // Simulate synchronous/early loadeddata while play() has not settled yet
      el.dispatchEvent('loadeddata');
    });
    videoEl._setPlayBehavior(async (el) => {
      el.paused = false;
      await playDeferred.promise;
    });

    resilienceBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks(6);

    assert.equal(runtime.getState().recoveryInFlight, true);
    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER', 'loadeddata before play() settles must NOT clear STALLED_POSTER early');
    assert.equal(resilienceWrap.hidden, false);
    assert.equal(posterUnderlayEl.style.opacity, '1');

    // Resolve play() and confirm valid playback
    playDeferred.resolve();
    await flushMicrotasks(10);

    assert.equal(runtime.getState().recoveryInFlight, false);
    assert.equal(runtime.getState().fallbackState, 'NONE');
    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(resilienceWrap.hidden, true);
    assert.equal(posterUnderlayEl.style.opacity, '0');
  });

  it('R2B-05: Late loadeddata from an abandoned recovery cannot overwrite newer fallback state', async () => {
    const { env, runtime } = mountRuntime({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false },
      fetchImpl: async () => createStatusResponse(503)
    });
    const { videoEl, posterUnderlayEl, resilienceBtn, resilienceWrap } = env.elements;

    await bootToPlayingLight30(env);
    await enterStalledPosterViaWaiting(env, { time: 3.0, buffered: [[0, 3.05]] });

    const pendingPlay = createDeferred();
    videoEl._setLoadBehavior((el) => {
      el.currentSrc = el.src;
      el.readyState = 1;
      el.networkState = 2;
      el.duration = 22.95;
      el._setBuffered([[0, 3.05]]);
    });
    videoEl._setPlayBehavior(async (el) => {
      el.paused = false;
      await pendingPlay.promise;
    });

    resilienceBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks(6);
    assert.equal(runtime.getState().recoveryInFlight, true);

    // Recovery is abandoned by confirmed 503 outage error -> MEDIA_ERROR_POSTER
    videoEl.error = { code: 2, message: 'MEDIA_ERR_NETWORK' };
    videoEl.dispatchEvent('error');
    await flushMicrotasks(12);
    assert.equal(runtime.getState().fallbackState, 'MEDIA_ERROR_POSTER');
    assert.equal(runtime.getState().recoveryInFlight, false);

    // Late loadeddata from the abandoned load arrives along with late play resolution
    videoEl.error = null;
    videoEl.readyState = 4;
    videoEl.dispatchEvent('loadeddata');
    pendingPlay.resolve();
    await flushMicrotasks(8);

    assert.equal(runtime.getState().fallbackState, 'MEDIA_ERROR_POSTER');
    assert.equal(posterUnderlayEl.style.opacity, '1');
    assert.equal(resilienceWrap.hidden, false);
    assert.equal(videoEl.paused, true);
  });

  it('R2B-06: Late playing events from superseded work cannot clear the current poster', async () => {
    const { env, runtime } = mountRuntime({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false }
    });
    const { videoEl, posterUnderlayEl, resilienceWrap, resilienceBtn } = env.elements;

    await bootToPlayingLight30(env);
    await enterStalledPosterViaWaiting(env, { time: 2.8, buffered: [[0, 2.82]] });
    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');
    assert.equal(runtime.getState().playbackState, 'STALLED');

    // Subcase A: Stray late native 'playing' while STALLED_POSTER has NO active recovery (even if videoEl.paused momentarily false)
    videoEl.readyState = 4;
    videoEl.paused = false;
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(6);

    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER', 'Stale playing without active recovery must never clear STALLED_POSTER');
    assert.equal(runtime.getState().playbackState, 'STALLED');
    assert.equal(videoEl.paused, true, 'Engine must re-pause stale playing element while stalled poster active');
    assert.equal(resilienceWrap.hidden, false);
    assert.equal(posterUnderlayEl.style.opacity, '1');

    // Subcase B: New recovery started (waiting in load before invoking play()) -> stale 'playing' from prior work must not prematurely dismiss poster
    videoEl._setLoadBehavior((el) => {
      el.currentSrc = el.src;
      el.readyState = 2;
      el.paused = false;
      // Dispatch playing synchronously inside load() before current recovery calls play()!
      el.dispatchEvent('playing');
    });
    const playGate = createDeferred();
    videoEl._setPlayBehavior(async (el) => {
      el.paused = false;
      await playGate.promise;
    });

    resilienceBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks(2);
    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER', 'Playing event prior to current transaction play() must not dismiss poster');

    playGate.resolve();
    await flushMicrotasks(10);
    assert.equal(runtime.getState().fallbackState, 'NONE');
    assert.equal(runtime.getState().playbackState, 'ACTIVE');
  });

  it('R2B-07: R2-A recovery watchdog expiry keeps Retry Film visible across subsequent loadeddata and playing events', async () => {
    const { env, runtime } = mountRuntime({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false },
      fetchImpl: async () => createStatusResponse(503)
    });
    const { videoEl, posterUnderlayEl, resilienceWrap, resilienceBtn } = env.elements;

    await bootToPlayingLight30(env);
    await enterStalledPosterViaWaiting(env, { time: 2.98, buffered: [[0, 3.0]] });

    const hungPlay = createDeferred();
    videoEl._setLoadBehavior((el) => {
      el.currentSrc = el.src;
      el.readyState = 1;
      el.networkState = 2;
      el._setBuffered([[0, 3.0]]);
    });
    videoEl._setPlayBehavior(async (el) => {
      el.paused = false;
      await hungPlay.promise;
    });

    resilienceBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks(6);

    // R2-A watchdog expires after 6500ms without buffer progress
    await env.stepClock(6600);
    assert.equal(runtime.getState().recoveryInFlight, false);
    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');
    assert.equal(resilienceWrap.hidden, false);

    // Late frames + stray playing arrive after expiry while paused/awaiting retry
    videoEl.readyState = 4;
    videoEl._setBuffered([[0, 22.95]]);
    videoEl.dispatchEvent('loadeddata');
    videoEl.paused = false;
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(6);

    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');
    assert.equal(posterUnderlayEl.style.opacity, '1');
    assert.equal(resilienceWrap.hidden, false);
    assert.equal(videoEl.paused, true);
    assert.equal(env.getUnhandledRejections().length, 0);
  });

  it('R2B-08: Manual Retry after R2-A hung-play timeout recovers cleanly and dismisses the poster', async () => {
    const { env, runtime } = mountRuntime({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false },
      fetchImpl: async () => createStatusResponse(503)
    });
    const { videoEl, posterUnderlayEl, resilienceWrap, resilienceBtn } = env.elements;

    await bootToPlayingLight30(env);
    await enterStalledPosterViaWaiting(env, { time: 6.2, buffered: [[0, 6.22]] });

    const hungPlay = createDeferred();
    videoEl._setLoadBehavior((el) => {
      el.currentSrc = el.src;
      el.readyState = 1;
      el._setBuffered([[0, 6.22]]);
    });
    videoEl._setPlayBehavior(async (el) => {
      el.paused = false;
      await hungPlay.promise;
    });

    resilienceBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks(6);
    await env.stepClock(6600);
    assert.equal(runtime.getState().recoveryInFlight, false);
    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');

    // Network restored: late frames + manual Retry click
    videoEl._setLoadBehavior(null);
    videoEl._setPlayBehavior(async (el) => { el.paused = false; });
    resilienceBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks(10);
    videoEl.dispatchEvent('loadeddata');
    videoEl.dispatchEvent('playing');
    hungPlay.resolve();
    await flushMicrotasks(6);

    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(runtime.getState().fallbackState, 'NONE');
    assert.equal(resilienceWrap.hidden, true);
    assert.equal(posterUnderlayEl.style.opacity, '0');
    assert.equal(videoEl.paused, false);
    assert.equal(env.getUnhandledRejections().length, 0);
  });

  it('R2B-09: Visibility hide, offscreen state, and Reduced Motion remain respected against late media events', async () => {
    // 1. Tab hidden during STALLED_POSTER
    {
      const { env, runtime } = mountRuntime({
        connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false }
      });
      const { videoEl, posterUnderlayEl } = env.elements;
      await bootToPlayingLight30(env);
      await enterStalledPosterViaWaiting(env, { time: 4.0, buffered: [[0, 4.05]] });

      env.setHidden(true);
      env.document.dispatchEvent('visibilitychange');
      videoEl.readyState = 4;
      videoEl.paused = false;
      videoEl.dispatchEvent('loadeddata');
      videoEl.dispatchEvent('playing');
      await flushMicrotasks(6);

      assert.equal(videoEl.paused, true);
      assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');
      assert.equal(posterUnderlayEl.style.opacity, '1');
    }

    // 2. Offscreen state
    {
      const { env, runtime } = mountRuntime({
        connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false }
      });
      const { videoEl } = env.elements;
      await bootToPlayingLight30(env);
      await enterStalledPosterViaWaiting(env, { time: 4.0, buffered: [[0, 4.05]] });

      env.setOnScreen(false);
      env.triggerIo();
      videoEl.readyState = 4;
      videoEl.paused = false;
      videoEl.dispatchEvent('loadeddata');
      videoEl.dispatchEvent('playing');
      await flushMicrotasks(6);

      assert.equal(videoEl.paused, true);
      assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');
    }

    // 3. Reduced Motion
    {
      const { env, runtime } = mountRuntime({
        reducedMotion: true,
        connection: { effectiveType: '4g', downlink: 12, rtt: 20, saveData: false }
      });
      const { videoEl, posterUnderlayEl } = env.elements;
      await flushMicrotasks(10);
      videoEl.readyState = 4;
      videoEl.paused = false;
      videoEl.dispatchEvent('loadeddata');
      videoEl.dispatchEvent('playing');
      await flushMicrotasks(6);

      assert.equal(videoEl.paused, true);
      assert.equal(runtime.getState().playbackState, 'REDUCED_MOTION_PAUSED');
      assert.notEqual(posterUnderlayEl.style.opacity, '0');
    }
  });

  it('R2B-10: OFFLINE_POSTER and SAVE_DATA_POSTER cannot be cleared by stale loadeddata, playing, or rVFC events', async () => {
    // 1. OFFLINE_POSTER
    {
      const { env, runtime } = mountRuntime({
        onLine: false,
        connection: { effectiveType: 'none', downlink: 0, rtt: 0, saveData: false }
      });
      const { videoEl, posterUnderlayEl, resilienceWrap } = env.elements;
      await flushMicrotasks(10);
      assert.equal(runtime.getState().fallbackState, 'OFFLINE_POSTER');

      videoEl.readyState = 4;
      videoEl.paused = false;
      videoEl.dispatchEvent('loadeddata');
      videoEl.dispatchEvent('playing');
      videoEl._flushRvfcFrame();
      await flushMicrotasks(6);

      assert.equal(runtime.getState().fallbackState, 'OFFLINE_POSTER');
      assert.equal(videoEl.paused, true);
      assert.equal(posterUnderlayEl.style.opacity, '1');
      assert.equal(resilienceWrap.hidden, false);
    }

    // 2. SAVE_DATA_POSTER
    {
      const { env, runtime } = mountRuntime({
        connection: { effectiveType: '4g', downlink: 10, rtt: 20, saveData: true }
      });
      const { videoEl, posterUnderlayEl, resilienceWrap } = env.elements;
      await flushMicrotasks(10);
      assert.equal(runtime.getState().fallbackState, 'SAVE_DATA_POSTER');

      videoEl.readyState = 4;
      videoEl.paused = false;
      videoEl.dispatchEvent('loadeddata');
      videoEl.dispatchEvent('playing');
      videoEl._flushRvfcFrame();
      await flushMicrotasks(6);

      assert.equal(runtime.getState().fallbackState, 'SAVE_DATA_POSTER');
      assert.equal(videoEl.paused, true);
      assert.equal(posterUnderlayEl.style.opacity, '1');
      assert.equal(resilienceWrap.hidden, false);
    }
  });

  it('R2B-11: Quality switch rollback and bridge-frame continuity remain intact even when delayed rollback hits STALLED_POSTER', async () => {
    const { env, runtime } = mountRuntime({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false }
    });
    const { videoEl, switchBridgeCanvas, posterUnderlayEl, resilienceWrap } = env.elements;

    await bootToPlayingLight30(env);
    videoEl.currentTime = 6.0;
    videoEl.dispatchEvent('timeupdate');
    videoEl._setBuffered([[0, 22.95]]);
    env.advanceTime(3000);

    // Promote to high_60 via NetInfo + Cap Probe, with delayed loading so bridge frame stays visible
    env.setConnection({ effectiveType: '4g', downlink: 12, rtt: 25, saveData: false });
    await env.stepClock(CONTROLLER_INTERVAL_MS);
    await env.stepClock(350);

    videoEl._setLoadBehavior((el) => {
      el.currentSrc = el.src;
      el.readyState = 0;
      el.networkState = 2;
      el.duration = NaN;
      el._setBuffered([]);
    });
    for (let i = 0; i < 5; i += 1) {
      await env.stepClock(CONTROLLER_INTERVAL_MS);
    }
    assert.equal(runtime.getState().selectedProfileId, 'high_60');
    assert.equal(switchBridgeCanvas.hidden, false, 'Bridge frame must protect transition during switch');

    // Deteriorate NQE to 2g and trigger 2800ms upgrade timeout rollback -> light_30 still unready -> 6500ms armStartupWatchdog -> STALLED_POSTER
    env.setConnection({ effectiveType: '2g', downlink: 0.35, rtt: 600, saveData: false });
    await env.stepClock(2800);
    assert.equal(runtime.getState().selectedProfileId, 'light_30');
    assert.equal(switchBridgeCanvas.hidden, false, 'Bridge frame must remain across rollback until light_30 paints');

    await env.stepClock(6600);
    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');
    assert.equal(resilienceWrap.hidden, false);

    // Delayed loadeddata from rollback load arrives while paused in STALLED_POSTER -> poster stays intact!
    videoEl.readyState = 4;
    videoEl._setBuffered([[0, 12]]);
    videoEl.dispatchEvent('loadeddata');
    await flushMicrotasks(6);

    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');
    assert.equal(posterUnderlayEl.style.opacity, '1');
    assert.equal(resilienceWrap.hidden, false);
    assert.equal(videoEl.paused, true);
  });

  it('R2B-12: Repeated loadeddata, playing, and waiting events do not cause duplicate transitions or loads', async () => {
    const { env, runtime } = mountRuntime({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false },
      fetchImpl: async () => createStatusResponse(503)
    });
    const { videoEl, resilienceWrap, posterUnderlayEl } = env.elements;

    await bootToPlayingLight30(env);
    await enterStalledPosterViaWaiting(env, { time: 3.1, buffered: [[0, 3.12]] });

    videoEl._resetMetrics();
    for (let i = 0; i < 6; i += 1) {
      videoEl.readyState = 4;
      videoEl.dispatchEvent('loadeddata');
      videoEl.dispatchEvent('playing');
      videoEl.dispatchEvent('waiting');
    }
    await flushMicrotasks(8);

    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');
    assert.equal(runtime.getState().playbackState, 'STALLED');
    assert.equal(resilienceWrap.hidden, false);
    assert.equal(posterUnderlayEl.style.opacity, '1');
    assert.equal(videoEl._metrics.loadCalls, 0);
    assert.equal(videoEl._metrics.playCalls, 0);
  });

  it('R2B-13: Audio, custom volume, loop, and preserved timestamp survive late loadeddata and successful recovery', async () => {
    const { env, runtime } = mountRuntime({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false },
      fetchImpl: async () => createStatusResponse(503)
    });
    const { videoEl, soundBtn, resilienceBtn } = env.elements;

    await bootToPlayingLight30(env);
    await soundBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks(4);
    videoEl.volume = 0.61;
    videoEl.dispatchEvent('volumechange');

    videoEl._setLoadBehavior((el) => {
      el.currentSrc = el.src;
      el.readyState = 1;
      el._setBuffered([[0, 1.0]]);
    });
    await enterStalledPosterViaWaiting(env, { time: 7.45, buffered: [[0, 7.48]] });
    assert.equal(runtime.getState().lastPreservedTimestamp, 7.45);

    // Spurious loadeddata while stalled
    videoEl.readyState = 4;
    videoEl._setBuffered([[0, 22.95]]);
    videoEl.dispatchEvent('loadeddata');
    await flushMicrotasks(6);
    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');
    assert.equal(videoEl.volume, 0.61);
    assert.equal(videoEl.muted, false);
    assert.equal(runtime.getState().lastPreservedTimestamp, 7.45);

    // Manual Retry recovers with full audio/volume/loop/timestamp fidelity
    videoEl._setLoadBehavior(null);
    await resilienceBtn.dispatchEvent({ type: 'click' });
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(6);

    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(runtime.getState().fallbackState, 'NONE');
    assert.equal(videoEl.muted, false);
    assert.equal(videoEl.volume, 0.61);
    assert.equal(videoEl.loop, true);
    assert.equal(videoEl.currentTime, 7.45);
  });

  it('R2B-14: Stale loadeddata during STALLED_POSTER triggers zero extra video.load() calls or HTTP fetches', async () => {
    const { env, runtime } = mountRuntime({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false }
    });
    const { videoEl } = env.elements;

    await bootToPlayingLight30(env);
    await enterStalledPosterViaWaiting(env, { time: 2.0, buffered: [[0, 2.05]] });
    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');

    videoEl._resetMetrics();
    const fetchesBefore = env.getFetchCalls().length;

    videoEl.readyState = 4;
    videoEl.dispatchEvent('loadeddata');
    videoEl.dispatchEvent('canplay');
    await flushMicrotasks(8);

    assert.equal(videoEl._metrics.loadCalls, 0);
    assert.equal(env.getFetchCalls().length, fetchesBefore);
    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');
  });

  it('R2B-15: destroy() prevents stale loadeddata, playing, and rVFC callbacks and leaves zero timers/listeners', async () => {
    const { env, runtime } = mountRuntime({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false }
    });
    const { videoEl, posterUnderlayEl } = env.elements;

    await bootToPlayingLight30(env);
    await enterStalledPosterViaWaiting(env, { time: 3.3, buffered: [[0, 3.35]] });

    runtime.destroy();
    videoEl._resetMetrics();

    videoEl.readyState = 4;
    videoEl.paused = false;
    videoEl.dispatchEvent('loadeddata');
    videoEl.dispatchEvent('playing');
    videoEl._flushRvfcFrame();
    await flushMicrotasks(6);

    assert.equal(env.getTimerCount(), 0);
    const l = env.getListenerTotals();
    assert.deepEqual(l, { window: 0, document: 0, video: 0, conn: 0 });
    assert.equal(posterUnderlayEl.style.opacity, '1');
    assert.equal(runtime.getState().destroyed, true);
    assert.equal(videoEl._metrics.loadCalls, 0);
    assert.equal(videoEl._metrics.playCalls, 0);
  });

  it('R2B-16: Recovery episode limits and 950ms probe confirmation remain intact across late loadeddata events', async () => {
    const { env, runtime } = mountRuntime({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false }
    });
    const { videoEl, resilienceWrap } = env.elements;

    await bootToPlayingLight30(env);

    // Exhaust 2 automatic restarts, firing late loadeddata while stalled BEFORE probes run!
    for (let attempt = 0; attempt < POSTER_MAX_AUTO_RESTARTS_EPISODE; attempt += 1) {
      env.advanceTime(800);
      await enterStalledPosterViaWaiting(env, { time: 4.0 + attempt * 0.5, buffered: [] });
      assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');

      // Late loadeddata arrives while stalled -> must NOT cancel probes or exit STALLED_POSTER
      videoEl.readyState = 4;
      videoEl._setBuffered([[0, 15.0]]);
      videoEl.dispatchEvent('loadeddata');
      await flushMicrotasks(4);
      assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER', 'Late loadeddata must not abort recovery probe schedule');

      const delay = attempt === 0 ? POSTER_PROBE_BACKOFF_SCHEDULE_MS[0] : POSTER_PROBE_BACKOFF_SCHEDULE_MS[1] * 2;
      await env.stepClock(delay);
      // After 1st healthy probe, 950ms confirm delay must still hold
      assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');
      await env.stepClock(POSTER_PROBE_CONFIRM_DELAY_MS);
      videoEl.dispatchEvent('playing');
      await flushMicrotasks(6);
      assert.equal(runtime.getState().fallbackState, 'NONE');
      assert.equal(runtime.getState().playbackState, 'ACTIVE');
    }

    // 3rd stall hits episode cap -> late loadeddata must still leave cap intact and poster visible!
    env.advanceTime(800);
    await enterStalledPosterViaWaiting(env, { time: 5.5, buffered: [] });
    videoEl.readyState = 4;
    videoEl._setBuffered([[0, 15.0]]);
    videoEl.dispatchEvent('loadeddata');
    await flushMicrotasks(6);

    videoEl._resetMetrics();
    const probesAtCap = env.getRecProbeCalls().length;
    await env.stepClock(20000);

    assert.equal(videoEl._metrics.loadCalls, 0);
    assert.equal(env.getRecProbeCalls().length, probesAtCap);
    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');
    assert.equal(resilienceWrap.hidden, false);
  });
});
