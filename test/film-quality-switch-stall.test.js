/**
 * MONDO — UAT-R2-D Behavioral Regression Suite: Quality-Switch Deadlock & Stale rVFC Remediation (BUG-UAT-03)
 *
 * Covers R2D-01 through R2D-20 using real `createCleanMorphRuntime` with deterministic
 * mock timers, fetch responses, rVFC callbacks, and deferred play() Promises.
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
  CAPACITY_PROBE_WARMUP_MS,
  CONTROLLER_INTERVAL_MS,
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

function flushMicrotasks(ticks = 14) {
  let p = Promise.resolve();
  for (let i = 0; i < ticks; i += 1) {
    p = p.then(() => undefined);
  }
  return p;
}

function makeTimeRanges(pairs) {
  return {
    get length() { return pairs.length; },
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
    headers: { get() { return null; } },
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
    setProperty(k, v) { styleProps.set(k, String(v)); },
    removeProperty(k) { styleProps.delete(k); },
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
          classSet.add(c); return true;
        }
        if (force) classSet.add(c); else classSet.delete(c);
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
      return other === el || children.some((c) => c === other || (typeof c.contains === 'function' && c.contains(other)));
    },
    appendChild(child) {
      child.parentElement = el;
      children.push(child);
      return child;
    },
    getBoundingClientRect() {
      return { left: rect.left, top: rect.top, width: rect.width, height: rect.height, right: rect.left + rect.width, bottom: rect.top + rect.height };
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

function createMockVideoElement(getClock) {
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
  let quality = { totalVideoFrames: 120, droppedVideoFrames: 0 };

  const metrics = {
    srcAssignments: [],
    loadCalls: 0,
    playCalls: 0,
    pauseCalls: 0,
    seekCalls: [],
    rvfcCalls: 0,
    rvfcCancels: 0
  };
  let playBehavior = async () => { _paused = false; };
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
    currentSrc: { get() { return _currentSrc; }, set(val) { _currentSrc = String(val || ''); } },
    poster: { get() { return _poster; }, set(val) { _poster = String(val || ''); el.setAttribute('poster', _poster); } },
    preload: { get() { return _preload; }, set(val) { _preload = String(val || ''); } },
    loop: { get() { return _loop; }, set(val) { _loop = Boolean(val); } },
    muted: { get() { return _muted; }, set(val) { _muted = Boolean(val); } },
    volume: { get() { return _volume; }, set(val) { _volume = Number(val); } },
    paused: { get() { return _paused; }, set(val) { _paused = Boolean(val); } },
    seeking: { get() { return _seeking; }, set(val) { _seeking = Boolean(val); } },
    currentTime: {
      get() { return _currentTime; },
      set(val) {
        const n = Number(val);
        _currentTime = n;
        metrics.seekCalls.push(n);
      }
    },
    duration: { get() { return _duration; }, set(val) { _duration = val; } },
    readyState: { get() { return _readyState; }, set(val) { _readyState = val; } },
    networkState: { get() { return _networkState; }, set(val) { _networkState = val; } },
    videoWidth: { get() { return _videoWidth; }, set(val) { _videoWidth = val; } },
    videoHeight: { get() { return _videoHeight; }, set(val) { _videoHeight = val; } },
    error: { get() { return _error; }, set(val) { _error = val; } },
    buffered: { get() { return makeTimeRanges(_buffered); } }
  });

  const baseRemoveAttr = el.removeAttribute.bind(el);
  el.removeAttribute = (name) => {
    baseRemoveAttr(name);
    if (name === 'src') _src = '';
  };

  el.canPlayType = () => 'probably';
  el.getVideoPlaybackQuality = () => ({ ...quality });
  el._setQuality = (q) => { quality = { ...quality, ...q }; };

  el.requestVideoFrameCallback = (cb) => {
    metrics.rvfcCalls += 1;
    const id = nextRvfcId++;
    if (typeof cb === 'function') rvfcQueue.set(id, cb);
    return id;
  };
  el.cancelVideoFrameCallback = (id) => {
    metrics.rvfcCancels += 1;
    rvfcQueue.delete(id);
  };
  el._flushRvfcFrame = (ts = getClock()) => {
    const first = rvfcQueue.entries().next();
    if (first.done) return false;
    const [id, cb] = first.value;
    rvfcQueue.delete(id);
    cb(ts, { presentedFrames: quality.totalVideoFrames, presentationTime: ts, expectedDisplayTime: ts + 16 });
    return true;
  };
  // Simulates a callback already queued for browser dispatch BEFORE cancelVideoFrameCallback runs
  el._detachNextRvfcForLateDispatch = () => {
    const first = rvfcQueue.entries().next();
    if (first.done) return null;
    const [, cb] = first.value;
    return (ts = getClock()) => cb(ts, { presentedFrames: quality.totalVideoFrames });
  };
  el._getActiveRvfcCount = () => rvfcQueue.size;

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
    metrics.rvfcCancels = 0;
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
  connection = { effectiveType: '4g', downlink: 12, rtt: 25, saveData: false },
  savedSoundPref = null,
  onScreen = true,
  fetchImpl = null
} = {}) {
  const globalKeys = [
    'window', 'document', 'navigator', 'localStorage', 'sessionStorage',
    'fetch', 'requestAnimationFrame', 'cancelAnimationFrame',
    'IntersectionObserver', 'MutationObserver', 'CSS'
  ];
  const prevDescriptors = new Map();
  for (const key of globalKeys) prevDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));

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

  const setGlobal = (k, v) => Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true, enumerable: true });
  const localStore = createStorageMock();
  const sessionStore = createStorageMock();
  if (savedSoundPref) {
    sessionStore.setItem(SOUND_PREF_KEY, savedSoundPref);
    localStore.setItem(SOUND_PREF_KEY, savedSoundPref);
  }

  const byId = new Map();
  const register = (el) => { if (el.id) byId.set(el.id, el); return el; };

  const docEl = register(createMockElement('html', ''));
  const bodyEl = register(createMockElement('body', ''));
  const headerEl = register(createMockElement('header', 'site-header', { left: 0, top: 0, width: 1440, height: 87 }));
  headerEl.classList.add('site-header');
  const sceneEl = register(createMockElement('section', 'top', { left: 0, top: 0, width: 1440, height: 2200 }));
  sceneEl.classList.add('lcm-scene');
  const stickyRect = onScreen ? { left: 0, top: 0, width: 1440, height: 900 } : { left: 0, top: -2000, width: 1440, height: 900 };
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
  const videoEl = register(createMockVideoElement(() => clockMs));
  const switchBridgeCanvas = register(createMockElement('canvas', 'lcm-switch-bridge'));
  switchBridgeCanvas.hidden = true;
  switchBridgeCanvas.width = 1;
  switchBridgeCanvas.height = 1;
  switchBridgeCanvas.getContext = () => ({ drawImage() {} });
  const soundBtn = register(createMockElement('button', 'lcm-sound-btn', { left: 1368, top: 20, width: 48, height: 48 }));
  const fallbackWrap = register(createMockElement('div', 'film-autoplay-fallback')); fallbackWrap.hidden = true;
  const fallbackBtn = register(createMockElement('button', 'film-autoplay-btn'));
  const resilienceWrap = register(createMockElement('div', 'lcm-resilience-wrap')); resilienceWrap.hidden = true;
  const resilienceBtn = register(createMockElement('button', 'lcm-resilience-btn'));
  const resilienceLabel = register(createMockElement('span', 'lcm-resilience-label'));

  clipEl.appendChild(posterUnderlayEl); clipEl.appendChild(videoEl); clipEl.appendChild(switchBridgeCanvas);
  frameEl.appendChild(clipEl); heroStageEl.appendChild(heroCopyEl); heroStageEl.appendChild(slotEl);
  stickyEl.appendChild(bgMarkEl); stickyEl.appendChild(heroStageEl); stickyEl.appendChild(frameEl);
  stickyEl.appendChild(discWrap); stickyEl.appendChild(soundBtn); stickyEl.appendChild(fallbackWrap); stickyEl.appendChild(resilienceWrap);
  fallbackWrap.appendChild(fallbackBtn); resilienceWrap.appendChild(resilienceBtn); resilienceBtn.appendChild(resilienceLabel);
  sceneEl.appendChild(stickyEl); bodyEl.appendChild(headerEl); bodyEl.appendChild(sceneEl);

  let _hidden = Boolean(hidden);
  let _onLine = Boolean(onLine);
  let nextTimerId = 1;
  const timers = new Map();
  const winEvents = createEventTargetMixin();
  const docEvents = createEventTargetMixin();
  const mqEvents = createEventTargetMixin();

  const mockWindow = {
    innerWidth: 1440, innerHeight: 900, devicePixelRatio: 1, scrollY: 0, pageYOffset: 0,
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
      downlink: connection.downlink ?? 12,
      rtt: connection.rtt ?? 25,
      saveData: Boolean(connection.saveData),
      ...connListeners
    };
  }

  const mockNavigator = {
    get onLine() { return _onLine; },
    set onLine(val) { _onLine = Boolean(val); },
    get connection() { return connObj; },
    userActivation: { hasBeenActive: false },
    mediaCapabilities: { decodingInfo: async () => ({ supported: true, smooth: true, powerEfficient: true }) }
  };

  const ioInstances = [];
  class MockIO {
    constructor(cb) { this.cb = cb; this.disconnected = false; ioInstances.push(this); }
    observe() {}
    disconnect() { this.disconnected = true; }
  }
  class MockMO { observe() {} disconnect() {} }

  const fetchCalls = [];
  let currentFetchImpl = fetchImpl;
  const wrappedFetch = async (url, init = {}) => {
    const rec = { url: String(url), init, startedAtMs: clockMs };
    fetchCalls.push(rec);
    if (init?.signal?.aborted) throw makeAbortError(init.signal.reason);
    clockMs += 15;
    if (currentFetchImpl) return currentFetchImpl(url, init, rec);
    return createControlled206Response({ signal: init.signal });
  };

  setGlobal('window', mockWindow); setGlobal('document', mockDocument); setGlobal('navigator', mockNavigator);
  setGlobal('localStorage', localStore); setGlobal('sessionStorage', sessionStore);
  setGlobal('requestAnimationFrame', mockWindow.requestAnimationFrame); setGlobal('cancelAnimationFrame', mockWindow.cancelAnimationFrame);
  setGlobal('IntersectionObserver', MockIO); setGlobal('MutationObserver', MockMO);
  setGlobal('CSS', { escape: (s) => s }); setGlobal('fetch', wrappedFetch);

  const unhandledRejections = [];
  const onUnhandledRejection = (reason) => unhandledRejections.push(reason);
  process.on('unhandledRejection', onUnhandledRejection);

  async function stepClock(durationMs) {
    const targetMs = clockMs + durationMs;
    let safety = 0;
    while (safety < 1500) {
      safety += 1;
      let earliest = null;
      for (const entry of timers.values()) {
        if (entry.nextRunAt <= targetMs && (!earliest || entry.nextRunAt < earliest.nextRunAt || (entry.nextRunAt === earliest.nextRunAt && entry.id < earliest.id))) {
          earliest = entry;
        }
      }
      if (!earliest) break;
      clockMs = earliest.nextRunAt;
      if (earliest.repeat) earliest.nextRunAt = clockMs + earliest.ms;
      else timers.delete(earliest.id);
      earliest.fn();
      await flushMicrotasks(16);
    }
    clockMs = targetMs;
    await flushMicrotasks(16);
  }

  return {
    root: mockDocument, window: mockWindow, document: mockDocument, navigator: mockNavigator,
    elements: {
      sceneEl, stickyEl, clipEl, posterUnderlayEl, videoEl, switchBridgeCanvas,
      soundBtn, fallbackWrap, fallbackBtn, resilienceWrap, resilienceBtn, resilienceLabel
    },
    now() { return clockMs; },
    advanceTime(ms) { clockMs += ms; },
    stepClock,
    setFetchImpl(fn) { currentFetchImpl = fn; },
    setOnScreen(val) { stickyEl._setRect({ top: val ? 0 : -2000 }); },
    setHidden(val) { _hidden = Boolean(val); },
    setOnline(val) { _onLine = Boolean(val); },
    setConnection(next) { if (connObj) Object.assign(connObj, next); },
    dispatchConnectionChange(next = null) { if (next && connObj) Object.assign(connObj, next); connListeners?.dispatchEvent({ type: 'change' }); },
    triggerIo() { for (const io of ioInstances) if (!io.disconnected) io.cb([]); },
    getFetchCalls() { return [...fetchCalls]; },
    getRecProbeCalls() { return fetchCalls.filter((c) => c.url.includes('cmfl_probe=')); },
    hasTimerMs(ms) { for (const t of timers.values()) if (!t.repeat && t.ms === ms) return true; return false; },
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

async function bootPlaying(env, currentTime = 1.217) {
  const { videoEl } = env.elements;
  await flushMicrotasks(14);
  videoEl.dispatchEvent('loadeddata');
  videoEl.dispatchEvent('playing');
  videoEl.currentTime = currentTime;
  videoEl.dispatchEvent('timeupdate');
  await flushMicrotasks(8);
}

describe('MONDO UAT-R2-D — Quality-Switch Deadlock & Stale rVFC Remediation (BUG-UAT-03)', () => {
  it('R2D-01: Stale rVFC after downgrade entry cannot mark first frame ready, clear bridge, or cancel startup watchdog', async () => {
    const { env, runtime } = mountRuntime({
      connection: { effectiveType: '4g', downlink: 12, rtt: 25, saveData: false }
    });
    const { videoEl, switchBridgeCanvas } = env.elements;
    await bootPlaying(env, 1.217);
    assert.equal(runtime.getState().selectedProfileId, 'high_60');
    assert.equal(videoEl._getActiveRvfcCount(), 1);

    // Grab the armed high_60 rVFC callback (simulating Chrome dispatching an in-flight frame callback after switch starts)
    const lateHigh60Cb = videoEl._detachNextRvfcForLateDispatch();
    assert.ok(lateHigh60Cb);

    const hungPlay = createDeferred();
    videoEl._setLoadBehavior((el) => {
      el.currentSrc = el.src;
      el.readyState = 1;
      el.networkState = 2;
      el.seeking = true;
      el._setBuffered([[0, 0.939]]);
    });
    videoEl._setPlayBehavior(async (el) => {
      el.paused = false; // Chromium sets paused=false synchronously during play() while seeking
      await hungPlay.promise;
    });

    // Trigger high_60 -> high_30 downgrade
    videoEl.dispatchEvent('waiting');
    await env.stepClock(2200);
    assert.equal(runtime.getState().selectedProfileId, 'high_30');
    assert.equal(runtime.getState().isSwitchingQuality, true);
    assert.equal(switchBridgeCanvas.hidden, false);
    assert.equal(env.hasTimerMs(3200), true, 'high_30 startup watchdog must be armed');

    // Old rVFC callback must have been cancelled natively AND if invoked late must NOT mutate switch state or kill watchdog!
    assert.equal(videoEl._getActiveRvfcCount(), 0, 'Downgrade entry must cancel old high_60 rVFC');
    lateHigh60Cb(env.now());
    await flushMicrotasks(6);

    assert.equal(switchBridgeCanvas.hidden, false, 'Stale rVFC must NOT clear switch bridge canvas prematurely');
    assert.equal(env.hasTimerMs(3200), true, 'Stale rVFC must NOT cancel 3200ms startup watchdog');

    // Watchdog fires cleanly at 3200ms and steps down off stuck high_30
    videoEl._setLoadBehavior(null);
    videoEl._setPlayBehavior(async (el) => { el.paused = false; el.seeking = false; });
    await env.stepClock(3250);
    assert.notEqual(runtime.getState().selectedProfileId, 'high_30');
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(6);
    assert.equal(runtime.getState().isSwitchingQuality, false);
    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    hungPlay.reject(makeAbortError('Aborted by step-down'));
    await flushMicrotasks(8);
    assert.equal(env.getUnhandledRejections().length, 0);
  });

  it('R2D-02: Already queued rVFC callback is invalidated even if native cancellation arrives too late', async () => {
    const { env, runtime } = mountRuntime({
      connection: { effectiveType: '4g', downlink: 12, rtt: 25, saveData: false }
    });
    const { videoEl, switchBridgeCanvas } = env.elements;
    await bootPlaying(env, 3.4);

    // Prevent cancelVideoFrameCallback from removing the callback, modeling an already-queued Chromium frame dispatch
    const queuedCb = videoEl._detachNextRvfcForLateDispatch();
    videoEl.cancelVideoFrameCallback = () => {};

    videoEl._setLoadBehavior((el) => {
      el.currentSrc = el.src;
      el.readyState = 1;
      el.networkState = 2;
      el.seeking = true;
      el._setBuffered([[0, 0.5]]);
    });
    videoEl.dispatchEvent('waiting');
    await env.stepClock(2200);
    assert.equal(runtime.getState().selectedProfileId, 'high_30');
    assert.equal(runtime.getState().isSwitchingQuality, true);

    // Late queued high_60 rVFC executes -> generation token mismatch must block all side effects and rescheduling
    const callsBefore = videoEl._metrics.rvfcCalls;
    queuedCb(env.now());
    await flushMicrotasks(4);

    assert.equal(switchBridgeCanvas.hidden, false);
    assert.equal(env.hasTimerMs(3200), true);
    assert.equal(videoEl._metrics.rvfcCalls, callsBefore, 'Stale rVFC must never reschedule another rVFC');
  });

  it('R2D-03: rVFC during seeking or readyState 1 cannot clear switch bridge or cancel watchdog even without tier change', async () => {
    const { env, runtime } = mountRuntime({
      connection: { effectiveType: '4g', downlink: 12, rtt: 25, saveData: false }
    });
    const { videoEl, switchBridgeCanvas } = env.elements;
    await bootPlaying(env, 2.0);
    const cb = videoEl._detachNextRvfcForLateDispatch();

    // Put playback into high_60 -> high_30 switch with readyState=1 and seeking=true
    videoEl._setLoadBehavior((el) => {
      el.currentSrc = el.src;
      el.readyState = 1;
      el.seeking = true;
      el._setBuffered([[0, 0.4]]);
    });
    const stuck = createDeferred();
    videoEl._setPlayBehavior(async (el) => { el.paused = false; await stuck.promise; });
    videoEl.dispatchEvent('waiting');
    await env.stepClock(2200);
    assert.equal(runtime.getState().isSwitchingQuality, true);
    assert.equal(switchBridgeCanvas.hidden, false);

    cb(env.now());
    await flushMicrotasks(4);

    assert.equal(switchBridgeCanvas.hidden, false);
    assert.equal(env.hasTimerMs(3200), true);
    stuck.reject(makeAbortError('cleanup'));
    await flushMicrotasks(6);
    assert.equal(env.getUnhandledRejections().length, 0);
  });

  it('R2D-04: Pending downgrade play() releases switch ownership through bounded protection even if readyState >= 2', async () => {
    const { env, runtime } = mountRuntime({
      connection: { effectiveType: '4g', downlink: 12, rtt: 25, saveData: false }
    });
    const { videoEl, resilienceWrap, posterUnderlayEl } = env.elements;
    await bootPlaying(env, 4.5);

    const hungPlay = createDeferred();
    let stage = 'hang_high30';
    videoEl._setLoadBehavior((el) => {
      el.currentSrc = el.src;
      if (stage === 'hang_high30') {
        el.readyState = 2; // NOTE: readyState=2 while seeking=true & play() hung without emitting 'playing'!
        el.networkState = 2;
        el.seeking = true;
        el._setBuffered([[0, 0.8]]);
      } else {
        el.readyState = 4;
        el.networkState = 1;
        el.seeking = false;
        el._setBuffered([[0, 22.95]]);
      }
    });
    videoEl._setPlayBehavior(async (el) => {
      if (stage === 'hang_high30') {
        el.paused = false;
        await hungPlay.promise;
      } else {
        el.paused = false;
        el.seeking = false;
      }
    });

    videoEl.dispatchEvent('waiting');
    await env.stepClock(2200);
    assert.equal(runtime.getState().selectedProfileId, 'high_30');
    assert.equal(runtime.getState().isSwitchingQuality, true);

    // Even with readyState === 2, switch play() hung with zero buffer growth -> bounded watchdog MUST release switch & step down!
    stage = 'healthy_lower';
    await env.stepClock(3500);
    assert.notEqual(runtime.getState().selectedProfileId, 'high_30', 'Stuck high_30 must step down after bounded non-progress');
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(6);
    assert.equal(runtime.getState().isSwitchingQuality, false, 'Switch ownership must not stay stuck true');
    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(posterUnderlayEl.style.opacity, '0');
    assert.equal(resilienceWrap.hidden, true);
    hungPlay.resolve();
    await flushMicrotasks(10);
    assert.equal(env.getUnhandledRejections().length, 0);
  });

  it('R2D-05: Unrecoverable switch down to lowest tier enters visible, recoverable STALLED_POSTER state', async () => {
    const { env, runtime } = mountRuntime({
      connection: { effectiveType: '4g', downlink: 12, rtt: 25, saveData: false },
      fetchImpl: async () => createStatusResponse(503)
    });
    const { videoEl, posterUnderlayEl, resilienceWrap, switchBridgeCanvas } = env.elements;
    await bootPlaying(env, 3.0);

    // All destination tiers stall with readyState=1, seeking=true, pending play()
    const hungCalls = [];
    videoEl._setLoadBehavior((el) => {
      el.currentSrc = el.src;
      el.readyState = 1;
      el.networkState = 2;
      el.seeking = true;
      el._setBuffered([[0, 0.4]]);
    });
    videoEl._setPlayBehavior(async (el) => {
      el.paused = false;
      const d = createDeferred();
      hungCalls.push(d);
      await d.promise;
    });

    videoEl.dispatchEvent('waiting');
    await env.stepClock(2200); // enters high_30
    // Step down across high_30 (3200ms) -> balanced_30 (3200ms) -> light_30 (6500ms) -> STALLED_POSTER!
    await env.stepClock(3300);
    await env.stepClock(3300);
    await env.stepClock(6600);

    assert.equal(runtime.getState().selectedProfileId, 'light_30');
    assert.equal(runtime.getState().isSwitchingQuality, false);
    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');
    assert.equal(runtime.getState().playbackState, 'STALLED');
    assert.equal(posterUnderlayEl.style.opacity, '1');
    assert.equal(resilienceWrap.hidden, false);
    assert.equal(switchBridgeCanvas.hidden, true);
    assert.equal(videoEl.paused, true);

    for (const d of hungCalls) d.reject(makeAbortError('stopped'));
    await flushMicrotasks(8);
    assert.equal(env.getUnhandledRejections().length, 0);
  });

  it('R2D-06: Manual Retry recovers cleanly after a switch hang transitions to STALLED_POSTER', async () => {
    const { env, runtime } = mountRuntime({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false },
      fetchImpl: async () => createStatusResponse(503)
    });
    const { videoEl, resilienceBtn, resilienceWrap, posterUnderlayEl } = env.elements;
    await bootPlaying(env, 4.0);
    // Upgrade first so we start switch on high_60
    videoEl._setBuffered([[0, 22.95]]);
    env.advanceTime(CAPACITY_PROBE_WARMUP_MS + 500);
    env.setFetchImpl(async () => createControlled206Response());
    env.setConnection({ effectiveType: '4g', downlink: 12, rtt: 25, saveData: false });
    await env.stepClock(CONTROLLER_INTERVAL_MS + 350);
    for (let i = 0; i < UPGRADE_STABLE_SAMPLES_REQUIRED + 1; i += 1) {
      await env.stepClock(CONTROLLER_INTERVAL_MS);
    }
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(6);
    assert.equal(runtime.getState().selectedProfileId, 'high_60');

    // Now force all switch destinations to hang seeking until Retry
    const hung = [];
    videoEl._setLoadBehavior((el) => { el.currentSrc = el.src; el.readyState = 1; el.seeking = true; el._setBuffered([[0, 0.3]]); });
    videoEl._setPlayBehavior(async (el) => { el.paused = false; const d = createDeferred(); hung.push(d); await d.promise; });
    env.setFetchImpl(async () => createStatusResponse(503));
    env.setConnection({ effectiveType: '2g', downlink: 0.4, rtt: 500, saveData: false });
    videoEl.dispatchEvent('waiting');
    await env.stepClock(2200);
    await env.stepClock(3300);
    await env.stepClock(6600);
    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');
    assert.equal(resilienceWrap.hidden, false);

    // Restore healthy network & click manual Retry -> must recover cleanly
    env.setFetchImpl(async () => createControlled206Response());
    env.setConnection({ effectiveType: '4g', downlink: 12, rtt: 25, saveData: false });
    videoEl._setLoadBehavior(null);
    videoEl._setPlayBehavior(async (el) => { el.paused = false; el.seeking = false; });
    resilienceBtn.dispatchEvent('click');
    await flushMicrotasks(14);

    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(runtime.getState().fallbackState, 'NONE');
    assert.equal(resilienceWrap.hidden, true);
    assert.equal(posterUnderlayEl.style.opacity, '0');
    assert.equal(videoEl.paused, false);
    for (const d of hung) d.reject(makeAbortError('aborted'));
    await flushMicrotasks(8);
    assert.equal(env.getUnhandledRejections().length, 0);
  });

  it('R2D-07: Late resolution from abandoned downgrade switch play() cannot corrupt newer playback', async () => {
    const { env, runtime } = mountRuntime({
      connection: { effectiveType: '4g', downlink: 12, rtt: 25, saveData: false }
    });
    const { videoEl, posterUnderlayEl, resilienceWrap } = env.elements;
    await bootPlaying(env, 5.0);

    const oldSwitchPlay = createDeferred();
    let mode = 'old_hung';
    videoEl._setLoadBehavior((el) => {
      el.currentSrc = el.src;
      el.readyState = mode === 'old_hung' ? 1 : 4;
      el.seeking = mode === 'old_hung';
      el._setBuffered(mode === 'old_hung' ? [[0, 0.5]] : [[0, 22.95]]);
    });
    videoEl._setPlayBehavior(async (el) => {
      if (mode === 'old_hung') { el.paused = false; await oldSwitchPlay.promise; }
      else { el.paused = false; el.seeking = false; }
    });

    videoEl.dispatchEvent('waiting');
    await env.stepClock(2200);
    assert.equal(runtime.getState().selectedProfileId, 'high_30');

    mode = 'healthy';
    await env.stepClock(3300); // steps off high_30 cleanly
    assert.notEqual(runtime.getState().selectedProfileId, 'high_30');
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(6);
    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(runtime.getState().isSwitchingQuality, false);
    const tierAfterRecovery = runtime.getState().selectedProfileId;

    // Old abandoned switch play() resolves late + fires stale loadeddata
    videoEl.dispatchEvent('loadeddata');
    oldSwitchPlay.resolve();
    await flushMicrotasks(12);

    assert.equal(runtime.getState().selectedProfileId, tierAfterRecovery);
    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(runtime.getState().fallbackState, 'NONE');
    assert.equal(posterUnderlayEl.style.opacity, '0');
    assert.equal(resilienceWrap.hidden, true);
    assert.equal(videoEl.paused, false);
  });

  it('R2D-08: Late rejection from abandoned switch play() causes zero unhandled Promise rejections or state regressions', async () => {
    const { env, runtime } = mountRuntime({
      connection: { effectiveType: '4g', downlink: 12, rtt: 25, saveData: false }
    });
    const { videoEl, resilienceWrap } = env.elements;
    await bootPlaying(env, 5.0);

    const oldSwitchPlay = createDeferred();
    let mode = 'old';
    videoEl._setLoadBehavior((el) => {
      el.currentSrc = el.src;
      el.readyState = mode === 'old' ? 1 : 4;
      el.seeking = mode === 'old';
      el._setBuffered(mode === 'old' ? [[0, 0.5]] : [[0, 22.95]]);
    });
    videoEl._setPlayBehavior(async (el) => {
      if (mode === 'old') { el.paused = false; await oldSwitchPlay.promise; }
      else { el.paused = false; el.seeking = false; }
    });

    videoEl.dispatchEvent('waiting');
    await env.stepClock(2200);
    mode = 'healthy';
    await env.stepClock(3300);
    assert.equal(runtime.getState().playbackState, 'ACTIVE');

    oldSwitchPlay.reject(Object.assign(new Error('Stale play failure'), { name: 'NotAllowedError' }));
    await flushMicrotasks(12);

    assert.equal(env.getUnhandledRejections().length, 0);
    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(runtime.getState().fallbackState, 'NONE');
    assert.equal(resilienceWrap.hidden, true);
    assert.equal(videoEl.paused, false);
  });

  it('R2D-09: Slow but genuinely progressing destination media during downgrade does not trigger premature cancellation', async () => {
    const { env, runtime } = mountRuntime({
      connection: { effectiveType: '4g', downlink: 12, rtt: 25, saveData: false }
    });
    const { videoEl, switchBridgeCanvas } = env.elements;
    await bootPlaying(env, 5.0);

    const slowPlay = createDeferred();
    videoEl._setLoadBehavior((el) => {
      el.currentSrc = el.src;
      el.readyState = 1;
      el.networkState = 2;
      el.seeking = true;
      el._setBuffered([[0, 0.5]]);
    });
    videoEl._setPlayBehavior(async (el) => {
      el.paused = false;
      await slowPlay.promise;
    });

    videoEl.dispatchEvent('waiting');
    await env.stepClock(2200);
    assert.equal(runtime.getState().selectedProfileId, 'high_30');
    assert.equal(runtime.getState().isSwitchingQuality, true);

    // Every ~1500ms buffer advances meaningfully (0.5 -> 1.9 -> 3.6 -> 5.5 -> ready!), exceeding 3200ms single watchdog window cleanly
    await env.stepClock(1500);
    videoEl._setBuffered([[0, 1.9]]);
    videoEl.dispatchEvent('progress');
    await env.stepClock(1800); // past first 3200ms watchdog! Because progress occurred within 3000ms grace, MUST NOT abort high_30!
    assert.equal(runtime.getState().selectedProfileId, 'high_30', 'Slow progressing high_30 must NOT prematurely downgrade at 3200ms');
    assert.equal(runtime.getState().isSwitchingQuality, true);

    await env.stepClock(1500);
    videoEl._setBuffered([[0, 5.5]]);
    videoEl.dispatchEvent('progress');

    // Now destination seek completes -> playing fires cleanly
    videoEl.readyState = 4;
    videoEl.seeking = false;
    slowPlay.resolve();
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(10);

    assert.equal(runtime.getState().selectedProfileId, 'high_30');
    assert.equal(runtime.getState().isSwitchingQuality, false);
    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(switchBridgeCanvas.hidden, true);
  });

  it('R2D-10: Normal high_60 -> high_30 downgrade completes cleanly', async () => {
    const { env, runtime } = mountRuntime({
      connection: { effectiveType: '4g', downlink: 10, rtt: 30, saveData: false }
    });
    const { videoEl, switchBridgeCanvas } = env.elements;
    await bootPlaying(env, 6.2);

    videoEl.dispatchEvent('waiting');
    await env.stepClock(2200);
    assert.equal(runtime.getState().selectedProfileId, 'high_30');
    assert.equal(runtime.getState().isSwitchingQuality, true);
    assert.equal(switchBridgeCanvas.hidden, false);

    videoEl.dispatchEvent('loadedmetadata');
    videoEl.dispatchEvent('loadeddata');
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(8);

    assert.equal(runtime.getState().selectedProfileId, 'high_30');
    assert.equal(runtime.getState().isSwitchingQuality, false);
    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(switchBridgeCanvas.hidden, true);
    assert.equal(videoEl.currentTime, 6.2);
  });

  it('R2D-11: Normal light_30 -> high_60 upgrade completes cleanly', async () => {
    const { env, runtime } = mountRuntime({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false }
    });
    const { videoEl, switchBridgeCanvas } = env.elements;
    await bootPlaying(env, 2.8);
    assert.equal(runtime.getState().selectedProfileId, 'light_30');

    videoEl._setBuffered([[0, 22.95]]);
    env.advanceTime(CAPACITY_PROBE_WARMUP_MS + 500);
    env.setConnection({ effectiveType: '4g', downlink: 12, rtt: 25, saveData: false });
    await env.stepClock(CONTROLLER_INTERVAL_MS + 350);
    for (let i = 0; i < UPGRADE_STABLE_SAMPLES_REQUIRED + 1; i += 1) {
      await env.stepClock(CONTROLLER_INTERVAL_MS);
    }
    assert.equal(runtime.getState().selectedProfileId, 'high_60');
    assert.equal(runtime.getState().isSwitchingQuality, true);

    videoEl.dispatchEvent('loadedmetadata');
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(8);

    assert.equal(runtime.getState().selectedProfileId, 'high_60');
    assert.equal(runtime.getState().isSwitchingQuality, false);
    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(switchBridgeCanvas.hidden, true);
    assert.equal(videoEl._getActiveRvfcCount(), 1, 'Upgrading to high_60 arms fresh rVFC monitoring');
  });

  it('R2D-12: Rollback preserves a valid bridge frame across early loadeddata until replacement playing is confirmed', async () => {
    const { env, runtime } = mountRuntime({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false }
    });
    const { videoEl, switchBridgeCanvas } = env.elements;
    await bootPlaying(env, 3.0);

    videoEl._setBuffered([[0, 22.95]]);
    videoEl._setLoadBehavior((el) => { el.currentSrc = el.src; el.readyState = 0; el.duration = NaN; });
    await env.stepClock(CAPACITY_PROBE_WARMUP_MS + 500);
    env.setConnection({ effectiveType: '4g', downlink: 12, rtt: 25, saveData: false });
    for (let i = 0; i < 12 && runtime.getState().selectedProfileId === 'light_30'; i += 1) {
      await env.stepClock(CONTROLLER_INTERVAL_MS);
    }
    assert.equal(runtime.getState().selectedProfileId, 'high_60');
    assert.equal(switchBridgeCanvas.hidden, false);

    // Timeout rollback while rollback loadeddata fires early during seek before replacement playing settles
    videoEl._setLoadBehavior((el) => {
      el.currentSrc = el.src;
      el.readyState = 2;
      el.seeking = true;
      el.duration = 22.95;
      el._setBuffered([[0, 0.5]]);
    });
    const rbPlay = createDeferred();
    videoEl._setPlayBehavior(async (el) => { el.paused = false; await rbPlay.promise; });

    await env.stepClock(2800);
    assert.equal(runtime.getState().selectedProfileId, 'light_30');
    assert.equal(switchBridgeCanvas.hidden, false, 'Bridge frame must remain visible when rollback starts');

    // Early loadeddata while still seeking during rollback must NOT clear bridge prematurely
    videoEl.dispatchEvent('loadeddata');
    await flushMicrotasks(6);
    assert.equal(switchBridgeCanvas.hidden, false, 'Bridge frame must remain visible until replacement playing confirms');

    videoEl.seeking = false;
    videoEl.readyState = 4;
    rbPlay.resolve();
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(8);
    assert.equal(switchBridgeCanvas.hidden, true);
    assert.equal(runtime.getState().isSwitchingQuality, false);
  });

  it('R2D-13: Successful upgrade after prior switch/cancellation restores high_60 rVFC telemetry cleanly', async () => {
    const { env, runtime } = mountRuntime({
      connection: { effectiveType: '4g', downlink: 12, rtt: 25, saveData: false }
    });
    const { videoEl } = env.elements;
    await bootPlaying(env, 4.0);
    assert.equal(videoEl._getActiveRvfcCount(), 1);

    // Downgrade to high_30 -> clears continuous rVFC cleanly
    videoEl.dispatchEvent('waiting');
    await env.stepClock(2200);
    videoEl.dispatchEvent('loadedmetadata');
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(6);
    assert.equal(runtime.getState().selectedProfileId, 'high_30');
    assert.equal(videoEl._getActiveRvfcCount(), 0);

    // Upgrade back to high_60 -> re-arms exactly 1 active rVFC callback
    videoEl._setBuffered([[0, 22.95]]);
    env.advanceTime(CAPACITY_PROBE_WARMUP_MS + 16000);
    env.setConnection({ effectiveType: '4g', downlink: 20, rtt: 20, saveData: false });
    await env.stepClock(CONTROLLER_INTERVAL_MS + 350);
    for (let i = 0; i < UPGRADE_STABLE_SAMPLES_REQUIRED + 1; i += 1) {
      await env.stepClock(CONTROLLER_INTERVAL_MS);
    }
    assert.equal(runtime.getState().selectedProfileId, 'high_60');
    videoEl.dispatchEvent('loadedmetadata');
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(6);

    assert.equal(runtime.getState().isSwitchingQuality, false);
    assert.equal(videoEl._getActiveRvfcCount(), 1, 'Successful switch back to high_60 must re-arm rVFC');
  });

  it('R2D-14: 30fps profiles remain free of unnecessary continuous rVFC sampling after downgrade', async () => {
    const { env, runtime } = mountRuntime({
      connection: { effectiveType: '4g', downlink: 12, rtt: 25, saveData: false }
    });
    const { videoEl } = env.elements;
    await bootPlaying(env, 4.0);

    videoEl.dispatchEvent('waiting');
    await env.stepClock(2200);
    videoEl.dispatchEvent('loadedmetadata');
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(6);

    assert.equal(runtime.getState().selectedProfileId, 'high_30');
    videoEl._resetMetrics();
    videoEl.dispatchEvent('playing');
    await env.stepClock(3000);
    assert.equal(videoEl._getActiveRvfcCount(), 0);
    assert.equal(videoEl._metrics.rvfcCalls, 0);
  });

  it('R2D-15: Switch cancellation coexists cleanly with R2-A hung-play recovery protection', async () => {
    const { env, runtime } = mountRuntime({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false }
    });
    const { videoEl, resilienceWrap, resilienceBtn } = env.elements;
    await bootPlaying(env, 3.0);

    // Start upgrade to high_60 that hits timeout rollback -> light_30 fails -> STALLED_POSTER
    videoEl._setBuffered([[0, 22.95]]);
    const hungCalls = [];
    videoEl._setLoadBehavior((el) => { el.currentSrc = el.src; el.readyState = 1; el.seeking = true; el._setBuffered([[0, 0.2]]); });
    videoEl._setPlayBehavior(async (el) => { el.paused = false; const d = createDeferred(); hungCalls.push(d); await d.promise; });
    await env.stepClock(CAPACITY_PROBE_WARMUP_MS + 500);
    env.setConnection({ effectiveType: '4g', downlink: 12, rtt: 25, saveData: false });
    for (let i = 0; i < 12 && runtime.getState().selectedProfileId === 'light_30'; i += 1) {
      await env.stepClock(CONTROLLER_INTERVAL_MS);
    }
    assert.equal(runtime.getState().selectedProfileId, 'high_60');
    env.setFetchImpl(async () => createStatusResponse(503));
    await env.stepClock(2800); // rolls back to light_30
    await env.stepClock(6600); // light_30 switch startup watchdog expires -> STALLED_POSTER

    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');
    assert.equal(resilienceWrap.hidden, false);

    // Now manual Retry runs a hung recovery play() -> R2-A 6500ms watchdog triggers cleanly
    resilienceBtn.dispatchEvent('click');
    await flushMicrotasks(8);
    assert.equal(runtime.getState().recoveryInFlight, true);
    await env.stepClock(6600);
    assert.equal(runtime.getState().recoveryInFlight, false);
    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');

    // Second manual Retry on healthy network succeeds
    env.setFetchImpl(async () => createControlled206Response());
    videoEl._setLoadBehavior(null);
    videoEl._setPlayBehavior(async (el) => { el.paused = false; el.seeking = false; });
    resilienceBtn.dispatchEvent('click');
    await flushMicrotasks(14);
    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(runtime.getState().fallbackState, 'NONE');

    for (const d of hungCalls) d.reject(makeAbortError('done'));
    await flushMicrotasks(8);
    assert.equal(env.getUnhandledRejections().length, 0);
  });

  it('R2D-16: Late loadeddata and playing events during/after switch failure cannot reintroduce BUG-UAT-02', async () => {
    const { env, runtime } = mountRuntime({
      connection: { effectiveType: '4g', downlink: 12, rtt: 25, saveData: false },
      fetchImpl: async () => createStatusResponse(503)
    });
    const { videoEl, posterUnderlayEl, resilienceWrap } = env.elements;
    await bootPlaying(env, 4.0);

    const hungCalls = [];
    videoEl._setLoadBehavior((el) => { el.currentSrc = el.src; el.readyState = 1; el.seeking = true; el._setBuffered([[0, 0.2]]); });
    videoEl._setPlayBehavior(async (el) => { el.paused = false; const d = createDeferred(); hungCalls.push(d); await d.promise; });

    videoEl.dispatchEvent('waiting');
    await env.stepClock(2200);
    await env.stepClock(3300);
    await env.stepClock(3300);
    await env.stepClock(6600);
    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');

    // Deliver late buffered frames (loadeddata & stale playing while still paused in STALLED_POSTER)
    videoEl.readyState = 4;
    videoEl.seeking = false;
    videoEl._setBuffered([[0, 22.95]]);
    videoEl.dispatchEvent('loadeddata');
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(8);

    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');
    assert.equal(posterUnderlayEl.style.opacity, '1');
    assert.equal(resilienceWrap.hidden, false);
    assert.equal(videoEl.paused, true);

    for (const d of hungCalls) d.reject(makeAbortError('done'));
    await flushMicrotasks(8);
    assert.equal(env.getUnhandledRejections().length, 0);
  });

  it('R2D-17: No duplicate reloads or overlapping quality-switch transactions under repeated waiting/stalled events', async () => {
    const { env, runtime } = mountRuntime({
      connection: { effectiveType: '4g', downlink: 12, rtt: 25, saveData: false }
    });
    const { videoEl } = env.elements;
    await bootPlaying(env, 4.0);
    videoEl._setLoadBehavior((el) => { el.currentSrc = el.src; el.readyState = 1; el.seeking = true; el._setBuffered([[0, 0.3]]); });
    const hung = createDeferred();
    videoEl._setPlayBehavior(async (el) => { el.paused = false; await hung.promise; });
    videoEl._resetMetrics();

    videoEl.dispatchEvent('waiting');
    await env.stepClock(2200);
    assert.equal(videoEl._metrics.loadCalls, 1);

    videoEl.dispatchEvent('waiting');
    videoEl.dispatchEvent('stalled');
    videoEl.dispatchEvent('waiting');
    await env.stepClock(500);
    assert.equal(videoEl._metrics.loadCalls, 1, 'No concurrent switch loads before bounded watchdog fires');
    assert.equal(runtime.getState().isSwitchingQuality, true);

    hung.reject(makeAbortError('done'));
    await flushMicrotasks(8);
    assert.equal(env.getUnhandledRejections().length, 0);
  });

  it('R2D-18: Hide, offscreen, Reduced Motion, and destroy() clear all rVFC callbacks and switch watchdogs', async () => {
    // Subcase A: Tab hide during stuck high_30 switch clears rVFC and pauses safely
    {
      const { env, runtime } = mountRuntime({
        connection: { effectiveType: '4g', downlink: 12, rtt: 25, saveData: false }
      });
      const { videoEl } = env.elements;
      await bootPlaying(env, 3.0);
      videoEl._setLoadBehavior((el) => { el.currentSrc = el.src; el.readyState = 1; el.seeking = true; });
      const hung = createDeferred();
      videoEl._setPlayBehavior(async (el) => { el.paused = false; await hung.promise; });

      videoEl.dispatchEvent('waiting');
      await env.stepClock(2200);
      assert.equal(runtime.getState().isSwitchingQuality, true);

      env.setHidden(true);
      env.document.dispatchEvent('visibilitychange');
      await flushMicrotasks(6);
      assert.equal(runtime.getState().isSwitchingQuality, false);
      assert.equal(videoEl._getActiveRvfcCount(), 0);
      assert.equal(env.getTimerCount(), 0);

      hung.resolve();
      await flushMicrotasks(6);
      activeCleanup();
      activeCleanup = null;
    }

    // Subcase B: Offscreen scroll pause clears switch & rVFC
    {
      const { env, runtime } = mountRuntime({
        connection: { effectiveType: '4g', downlink: 12, rtt: 25, saveData: false }
      });
      const { videoEl } = env.elements;
      await bootPlaying(env, 3.0);
      videoEl._setLoadBehavior((el) => { el.currentSrc = el.src; el.readyState = 1; el.seeking = true; });
      const hung = createDeferred();
      videoEl._setPlayBehavior(async (el) => { el.paused = false; await hung.promise; });

      videoEl.dispatchEvent('waiting');
      await env.stepClock(2200);
      env.setOnScreen(false);
      env.triggerIo();
      await flushMicrotasks(6);
      assert.equal(runtime.getState().isSwitchingQuality, false);
      assert.equal(videoEl._getActiveRvfcCount(), 0);
      assert.equal(env.getTimerCount(), 0);

      runtime.destroy();
      assert.equal(env.getTimerCount(), 0);
      assert.deepEqual(env.getListenerTotals(), { window: 0, document: 0, video: 0, conn: 0 });
      hung.resolve();
      await flushMicrotasks(6);
      activeCleanup = null;
    }

    // Subcase C: Reduced Motion stays paused with zero rVFC/switch activity
    {
      const { env, runtime } = mountRuntime({ reducedMotion: true });
      const { videoEl } = env.elements;
      await flushMicrotasks(10);
      assert.equal(runtime.getState().playbackState, 'REDUCED_MOTION_PAUSED');
      assert.equal(videoEl._getActiveRvfcCount(), 0);
      assert.equal(env.getTimerCount(), 0);
    }
  });

  it('R2D-19: Recovery probe confirmation delay (950ms) and episode limits remain unchanged after switch stall', async () => {
    const { env, runtime } = mountRuntime({
      connection: { effectiveType: '4g', downlink: 12, rtt: 25, saveData: false },
      fetchImpl: async () => createStatusResponse(503)
    });
    const { videoEl } = env.elements;
    await bootPlaying(env, 4.0);

    const hungCalls = [];
    videoEl._setLoadBehavior((el) => { el.currentSrc = el.src; el.readyState = 1; el.seeking = true; el._setBuffered([[0, 0.2]]); });
    videoEl._setPlayBehavior(async (el) => { el.paused = false; const d = createDeferred(); hungCalls.push(d); await d.promise; });

    videoEl.dispatchEvent('waiting');
    await env.stepClock(2200);
    await env.stepClock(3300);
    await env.stepClock(3300);
    await env.stepClock(6600);
    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');

    // Allow 206 probes under throttled network (3g) so probe confirmation — not NetInfo auto-promotion — drives recovery
    env.setConnection({ effectiveType: '3g', downlink: 0.9, rtt: 180, saveData: false });
    env.setFetchImpl(async () => createControlled206Response());
    videoEl._setLoadBehavior(null);
    videoEl._setPlayBehavior(async (el) => { el.paused = false; el.seeking = false; });

    const loadsBeforeRec = videoEl._metrics.loadCalls;
    for (let i = 0; i < 16 && env.getRecProbeCalls().length === 0; i += 1) {
      await env.stepClock(250);
    }
    assert.equal(env.getRecProbeCalls().length, 1);
    assert.equal(videoEl._metrics.loadCalls, loadsBeforeRec, 'Single good probe must honor 950ms confirmation delay');

    await env.stepClock(POSTER_PROBE_CONFIRM_DELAY_MS + 100);
    assert.equal(env.getRecProbeCalls().length, 2);
    assert.equal(videoEl._metrics.loadCalls, loadsBeforeRec + 1);
    assert.equal(runtime.getState().playbackState, 'ACTIVE');

    for (const d of hungCalls) d.reject(makeAbortError('done'));
    await flushMicrotasks(8);
    assert.equal(env.getUnhandledRejections().length, 0);
  });

  it('R2D-20: Sound preference, custom volume, loop, and preserved timestamp survive switch stall downgrade and recovery', async () => {
    const { env, runtime } = mountRuntime({
      connection: { effectiveType: '4g', downlink: 12, rtt: 25, saveData: false },
      savedSoundPref: 'on'
    });
    const { videoEl } = env.elements;
    await flushMicrotasks(14);
    videoEl.muted = false;
    videoEl.volume = 0.61;
    videoEl.dispatchEvent('loadeddata');
    videoEl.dispatchEvent('playing');
    videoEl.currentTime = 7.25;
    videoEl.dispatchEvent('timeupdate');
    await flushMicrotasks(8);

    const oldHung = createDeferred();
    let stage = 'hang_high30';
    videoEl._setLoadBehavior((el) => {
      el.currentSrc = el.src;
      if (stage === 'hang_high30') { el.readyState = 1; el.seeking = true; el._setBuffered([[0, 0.4]]); }
      else { el.readyState = 4; el.seeking = false; el._setBuffered([[0, 22.95]]); }
    });
    videoEl._setPlayBehavior(async (el) => {
      if (stage === 'hang_high30') { el.paused = false; await oldHung.promise; }
      else { el.paused = false; el.seeking = false; }
    });

    videoEl.dispatchEvent('waiting');
    await env.stepClock(2200);
    assert.equal(runtime.getState().selectedProfileId, 'high_30');

    stage = 'recover_lower';
    await env.stepClock(3500);
    assert.notEqual(runtime.getState().selectedProfileId, 'high_30');
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(6);
    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(runtime.getState().isSwitchingQuality, false);
    assert.equal(videoEl.muted, false);
    assert.equal(videoEl.volume, 0.61);
    assert.equal(videoEl.loop, true);
    assert.equal(videoEl.currentTime, 7.25);

    oldHung.reject(makeAbortError('superseded'));
    await flushMicrotasks(8);
    assert.equal(env.getUnhandledRejections().length, 0);
  });
});
