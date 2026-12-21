/**
 * MONDO — UAT-R2-A Behavioral Regression Suite: Recovery Deadlock Remediation (BUG-UAT-01)
 *
 * Pure behavioral suite exercising `createCleanMorphRuntime` across stalled play() promises,
 * recovery ownership expiration, manual Retry Film supersession, late promise resolution/rejection
 * safety, slow-but-progressing controls, episode limits, and quality-switch cancellation.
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

const REAL_SET_TIMEOUT = globalThis.setTimeout;
const REAL_CLEAR_TIMEOUT = globalThis.clearTimeout;
function settleWithin(promise, ms = 300, label = 'operation') {
  return new Promise((resolve, reject) => {
    const id = REAL_SET_TIMEOUT(() => reject(new Error(`Timed out after ${ms}ms waiting for ${label}`)), ms);
    Promise.resolve(promise).then(
      (v) => { REAL_CLEAR_TIMEOUT(id); resolve(v); },
      (e) => { REAL_CLEAR_TIMEOUT(id); reject(e); }
    );
  });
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
        const out = entry.fn.call(this, event);
        if (out && typeof out.then === 'function') {
          this._lastHandlerPromise = out;
        }
      }
      return true;
    },
    _listenerCount(type) {
      return (listeners.get(type) || []).length;
    },
    _totalListenerCount() {
      let n = 0;
      for (const list of listeners.values()) n += list.length;
      return n;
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

  let resourceEntries = [];
  performance.getEntriesByName = (href) => {
    if (String(href).includes('cmfl_probe=')) {
      return [{
        name: String(href),
        transferSize: 49152,
        encodedBodySize: 49152,
        requestStart: Math.max(1, clockMs - 30),
        responseStart: Math.max(2, clockMs - 20),
        responseEnd: Math.max(5, clockMs)
      }];
    }
    return resourceEntries;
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
    const rec = {
      url: String(url),
      init,
      startedAtMs: clockMs
    };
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

  /**
   * Advances virtual time chronologically, firing due timers/intervals in exact timestamp order.
   */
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

async function enterStalledPosterViaWaiting(env, { time = 2.98, buffered = [[0, 3.01]] } = {}) {
  const { videoEl } = env.elements;
  videoEl.currentTime = time;
  videoEl.dispatchEvent('timeupdate');
  videoEl.readyState = 1;
  videoEl._setBuffered(buffered);
  videoEl.dispatchEvent('waiting');
  await env.stepClock(3300);
}

/**
 * Recreates the exact Chromium BUG-UAT-01 seek-stall load() behavior where metadata loads,
 * seek to lastPreservedTimestamp initiates (`seeking = true`, `readyState = 1`),
 * only insufficient prefix bytes are buffered, and `play()` never resolves.
 */
function installSeekingStallMock(videoEl, { stallAtBuf = [[0, 3.008]] } = {}) {
  const pendingPlayDeferreds = [];
  videoEl._setLoadBehavior((el) => {
    el.currentSrc = el.src;
    el.readyState = 1;
    el.networkState = 2;
    el.duration = 22.976;
    el.videoWidth = 960;
    el.videoHeight = 540;
    el._setBuffered(stallAtBuf);
    el.dispatchEvent('durationchange');
    el.dispatchEvent('loadedmetadata');
    el.dispatchEvent('progress');
    el.seeking = el.currentTime > 0.05;
  });
  videoEl._setPlayBehavior(async (el) => {
    el.paused = false;
    const d = createDeferred();
    pendingPlayDeferreds.push(d);
    await d.promise;
  });
  return pendingPlayDeferreds;
}

describe('MONDO UAT-R2-A — Recovery Deadlock Remediation (BUG-UAT-01)', () => {
  it('R2A-01: Never-resolving play() during unbuffered seeking recovery expires boundedly and releases recovery ownership', async () => {
    const { env, runtime } = mountRuntime({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false }
    });
    const { videoEl, resilienceBtn, resilienceWrap, resilienceLabel } = env.elements;
    await bootToPlayingLight30(env);
    await enterStalledPosterViaWaiting(env, { time: 2.98, buffered: [[0, 3.008]] });

    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');
    assert.equal(runtime.getState().lastPreservedTimestamp, 2.98);

    const pendingPlays = installSeekingStallMock(videoEl);
    videoEl._resetMetrics();

    // Probe 1 -> Probe 2 pass -> unbuffered reload enters seeking=true, readyState=1, hung play()
    await env.stepClock(POSTER_PROBE_BACKOFF_SCHEDULE_MS[0] + 50);
    await env.stepClock(POSTER_PROBE_CONFIRM_DELAY_MS + CONTROLLER_INTERVAL_MS);

    assert.equal(videoEl.seeking, true, 'Must enter seek to lastPreservedTimestamp');
    assert.equal(videoEl.readyState, 1, 'Must remain HAVE_METADATA on stalled seek target');
    assert.equal(videoEl._metrics.loadCalls, 1);
    assert.equal(videoEl._metrics.playCalls, 1);
    assert.equal(pendingPlays.length, 1);
    assert.equal(runtime.getState().recoveryInFlight, true);

    // Advance past bounded recovery watchdog with ZERO media progress (8000ms > 6500ms watchdog)
    await env.stepClock(8000);

    assert.equal(runtime.getState().recoveryInFlight, false, 'Expired recovery must release recoveryInFlight lock');
    assert.equal(runtime.getState().playbackState, 'STALLED', 'Must transition cleanly back to STALLED');
    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER', 'Must preserve STALLED_POSTER');
    assert.equal(resilienceWrap.hidden, false, 'Retry Film button must stay visible');
    assert.equal(resilienceLabel.textContent, 'Retry Film');
    assert.equal(videoEl.paused, true, 'Paused state must be cleanly restored');
    assert.equal(videoEl._metrics.loadCalls, 1, 'Must NOT trigger unprompted extra load() on expiry');

    // Verify manual Retry now works cleanly when network restores
    videoEl._setLoadBehavior(null);
    videoEl._setPlayBehavior(async (el) => {
      el.seeking = false;
      el.readyState = 4;
      el.paused = false;
    });
    resilienceBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks(12);

    assert.equal(videoEl._metrics.loadCalls, 2);
    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(runtime.getState().fallbackState, 'NONE');
    assert.equal(resilienceWrap.hidden, true);
    assert.equal(env.getUnhandledRejections().length, 0);
  });

  it('R2A-02: Manual Retry Film supersedes a demonstrably stuck in-flight recovery once network is restored', async () => {
    const { env, runtime } = mountRuntime({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false }
    });
    const { videoEl, resilienceBtn, resilienceWrap } = env.elements;
    await bootToPlayingLight30(env);
    await enterStalledPosterViaWaiting(env, { time: 4.1, buffered: [[0, 4.2]] });

    const pendingPlays = installSeekingStallMock(videoEl, { stallAtBuf: [[0, 4.15]] });
    videoEl._resetMetrics();

    // Auto probes start stalled recovery at T+1200+950
    await env.stepClock(POSTER_PROBE_BACKOFF_SCHEDULE_MS[0] + 50);
    await env.stepClock(POSTER_PROBE_CONFIRM_DELAY_MS + CONTROLLER_INTERVAL_MS);
    assert.equal(runtime.getState().recoveryInFlight, true);
    assert.equal(videoEl.seeking, true);
    assert.equal(videoEl.readyState, 1);

    // Wait 3200ms (still < 6500ms auto-timeout, so recovery is actively wedged in flight with 0 progress)
    await env.stepClock(3200);
    assert.equal(runtime.getState().recoveryInFlight, true);

    // Network restores and user clicks Retry Film -> must supersede stuck recovery rather than coalesce!
    videoEl._setLoadBehavior(null);
    videoEl._setPlayBehavior(async (el) => {
      el.seeking = false;
      el.readyState = 4;
      el.paused = false;
    });

    resilienceBtn.dispatchEvent({ type: 'click' });
    const result = await settleWithin(resilienceBtn._lastHandlerPromise, 300, 'manual Retry supersession');
    await flushMicrotasks(8);

    assert.equal(result, true);
    assert.equal(videoEl._metrics.loadCalls, 2, 'Manual Retry must issue a fresh reload rather than coalescing');
    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(runtime.getState().fallbackState, 'NONE');
    assert.equal(runtime.getState().recoveryInFlight, false);
    assert.equal(resilienceWrap.hidden, true);
    assert.equal(pendingPlays.length, 1);
  });

  it('R2A-03: Late resolution from stale play() promise cannot corrupt newer active playback or quality tier', async () => {
    const { env, runtime } = mountRuntime({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false }
    });
    const { videoEl, resilienceBtn, resilienceWrap, posterUnderlayEl } = env.elements;
    await bootToPlayingLight30(env);
    await enterStalledPosterViaWaiting(env, { time: 2.98, buffered: [[0, 3.0]] });

    const oldPlayDeferreds = installSeekingStallMock(videoEl);
    resilienceBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks(8);
    assert.equal(oldPlayDeferreds.length, 1);

    // Let old recovery sit stuck past watchdog expiry (8000ms) -> then recover cleanly onto high_60 after upgrade
    await env.stepClock(8000);
    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');
    assert.equal(runtime.getState().recoveryInFlight, false);

    // Scenario A: While new recovery T2 is IN FLIGHT, old play1 resolves late -> must not clear activeRecoveryPromise or corrupt
    const newPlayDeferred = createDeferred();
    videoEl._setLoadBehavior(null);
    videoEl._setPlayBehavior(async (el) => {
      await newPlayDeferred.promise;
      el.seeking = false;
      el.paused = false;
    });
    resilienceBtn.dispatchEvent({ type: 'click' });
    const secondRetry = resilienceBtn._lastHandlerPromise;
    await flushMicrotasks(8);
    assert.equal(runtime.getState().recoveryInFlight, true);

    oldPlayDeferreds[0].resolve();
    await flushMicrotasks(10);
    assert.equal(runtime.getState().recoveryInFlight, true, 'Stale play1 resolution must NOT clear newer activeRecoveryPromise');
    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER', 'Stale play1 resolution must NOT dismiss poster early');
    assert.notEqual(runtime.getState().playbackState, 'ACTIVE');

    // Complete T2 cleanly, then trigger another hung stale recovery on paused tab or offline -> online upgrade to high_60
    newPlayDeferred.resolve();
    await secondRetry;
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(6);
    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(runtime.getState().fallbackState, 'NONE');
    assert.equal(videoEl.paused, false);
    assert.equal(resilienceWrap.hidden, true);
    assert.equal(posterUnderlayEl.style.opacity, '0');

    // Scenario B: Start a hung recovery T3, supersede -> switch/upgrade to high_60 -> resolve hung play3 late!
    await enterStalledPosterViaWaiting(env, { time: 2.98, buffered: [[0, 3.0]] });
    const latePlay3 = installSeekingStallMock(videoEl);
    resilienceBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks(8);
    await env.stepClock(8000);
    videoEl._setLoadBehavior(null);
    videoEl._setPlayBehavior(async (el) => {
      el.seeking = false;
      el.readyState = 4;
      el.paused = false;
    });
    await settleWithin(
      (resilienceBtn.dispatchEvent({ type: 'click' }), resilienceBtn._lastHandlerPromise),
      300,
      'recovery before upgrade'
    );
    videoEl.dispatchEvent('playing');
    videoEl._setBuffered([[0, 22.95]]);
    env.dispatchConnectionChange({ effectiveType: '4g', downlink: 10, rtt: 20, saveData: false });
    await env.stepClock(14000);
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(6);
    assert.equal(runtime.getState().selectedProfileId, 'high_60');

    latePlay3[0].resolve();
    await flushMicrotasks(10);
    assert.equal(videoEl.paused, false, 'Stale play3 resolution must NOT pause newer active high_60 playback');
    assert.equal(runtime.getState().selectedProfileId, 'high_60', 'Stale play3 resolution must NOT overwrite selected quality');
    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(env.getUnhandledRejections().length, 0);
  });

  it('R2A-04: Late rejection from abandoned play() creates zero unhandled rejections and does not overwrite newer ACTIVE playback', async () => {
    const { env, runtime } = mountRuntime({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false }
    });
    const { videoEl, resilienceBtn, resilienceWrap } = env.elements;
    await bootToPlayingLight30(env);
    await enterStalledPosterViaWaiting(env, { time: 3.2, buffered: [[0, 3.25]] });

    const stalePlay = installSeekingStallMock(videoEl);
    resilienceBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks(8);
    await env.stepClock(8000);

    // Recover successfully on new transaction
    videoEl._setLoadBehavior(null);
    videoEl._setPlayBehavior(async (el) => {
      el.seeking = false;
      el.paused = false;
    });
    await resilienceBtn.dispatchEvent({ type: 'click' });
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(6);
    assert.equal(runtime.getState().playbackState, 'ACTIVE');

    // Now reject old play() promise with non-AbortError (e.g. NotAllowedError / NotSupportedError)
    const lateErr = new Error('Stale decode aborted');
    lateErr.name = 'NotSupportedError';
    stalePlay[0].reject(lateErr);
    await flushMicrotasks(12);

    assert.equal(env.getUnhandledRejections().length, 0, 'Must never emit unhandledRejection');
    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(runtime.getState().fallbackState, 'NONE');
    assert.equal(resilienceWrap.hidden, true);
    assert.equal(videoEl.paused, false);
  });

  it('R2A-05: Automatic recovery probes resume when eligible after bounded recovery expiration', async () => {
    const { env, runtime } = mountRuntime({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false }
    });
    const { videoEl, resilienceWrap } = env.elements;
    await bootToPlayingLight30(env);
    await enterStalledPosterViaWaiting(env, { time: 2.5, buffered: [[0, 2.55]] });

    installSeekingStallMock(videoEl, { stallAtBuf: [[0, 2.55]] });
    videoEl._resetMetrics();

    // First auto-restart attempt stalls on seek -> expires after 6500ms -> schedules probes again
    await env.stepClock(POSTER_PROBE_BACKOFF_SCHEDULE_MS[0] + 50);
    await env.stepClock(POSTER_PROBE_CONFIRM_DELAY_MS + CONTROLLER_INTERVAL_MS);
    assert.equal(videoEl._metrics.loadCalls, 1);

    await env.stepClock(8000);
    assert.equal(runtime.getState().recoveryInFlight, false);
    const probesAfterExpiry = env.getRecProbeCalls().length;

    // Network becomes healthy: subsequent automatic probes must run, pass 2x confirm, and auto-restart cleanly!
    videoEl._setLoadBehavior(null);
    videoEl._setPlayBehavior(async (el) => {
      el.seeking = false;
      el.readyState = 4;
      el.paused = false;
    });

    await env.stepClock(POSTER_PROBE_BACKOFF_SCHEDULE_MS[1] * 2 + POSTER_PROBE_CONFIRM_DELAY_MS + 1500);
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(8);

    assert.ok(env.getRecProbeCalls().length > probesAfterExpiry, 'Recovery probes must resume automatically after expiry');
    assert.equal(videoEl._metrics.loadCalls, 2);
    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(runtime.getState().fallbackState, 'NONE');
    assert.equal(resilienceWrap.hidden, true);
  });

  it('R2A-06: No overlapping automatic reloads occur while recovery is running or cooling down', async () => {
    const { env, runtime } = mountRuntime({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false }
    });
    const { videoEl } = env.elements;
    await bootToPlayingLight30(env);
    await enterStalledPosterViaWaiting(env, { time: 3.5, buffered: [[0, 3.6]] });

    let loadCountDuringActive = 0;
    const d = createDeferred();
    videoEl._setLoadBehavior((el) => {
      el.currentSrc = el.src;
      el.readyState = 1;
      el.networkState = 2;
      el.duration = 22.95;
      el._setBuffered([[0, 3.6]]);
      el.seeking = true;
    });
    videoEl._setPlayBehavior(async (el) => {
      el.paused = false;
      await d.promise;
    });

    videoEl._resetMetrics();
    await env.stepClock(POSTER_PROBE_BACKOFF_SCHEDULE_MS[0] + POSTER_PROBE_CONFIRM_DELAY_MS + 1200);
    assert.equal(videoEl._metrics.loadCalls, 1);
    assert.equal(runtime.getState().recoveryInFlight, true);

    // Trigger repeated online / NetInfo events + controller ticks BEFORE expiry while buffer progresses slightly
    for (let i = 0; i < 4; i += 1) {
      videoEl._setBuffered([[0, 3.7 + i * 0.25]]);
      videoEl.dispatchEvent('progress');
      env.window.dispatchEvent('online');
      env.dispatchConnectionChange({ effectiveType: '4g', downlink: 6.0, rtt: 40, saveData: false });
      await env.stepClock(600);
      loadCountDuringActive = Math.max(loadCountDuringActive, videoEl._metrics.loadCalls);
    }

    assert.equal(loadCountDuringActive, 1, 'Must never overlap reloads while active recovery is running');
    d.resolve();
    await flushMicrotasks(8);
  });

  it('R2A-07: Existing episode auto-restart limits remain strictly enforced across stuck-recovery timeouts', async () => {
    const { env, runtime } = mountRuntime({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false }
    });
    const { videoEl, resilienceBtn, resilienceWrap } = env.elements;
    await bootToPlayingLight30(env);
    await enterStalledPosterViaWaiting(env, { time: 3.1, buffered: [[0, 3.15]] });

    installSeekingStallMock(videoEl, { stallAtBuf: [[0, 3.15]] });
    videoEl._resetMetrics();

    // Let automatic episode restarts burn all POSTER_MAX_AUTO_RESTARTS_EPISODE (2) attempts via hung seek timeouts
    await env.stepClock(90000);

    const loadsAtCap = videoEl._metrics.loadCalls;
    const probesAtCap = env.getRecProbeCalls().length;
    assert.equal(loadsAtCap, POSTER_MAX_AUTO_RESTARTS_EPISODE, 'Auto restarts must stop strictly at episode cap');
    assert.equal(runtime.getState().recoveryInFlight, false);
    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');
    assert.equal(resilienceWrap.hidden, false);

    // Extra 45s wait + NetInfo 4G signals must produce ZERO more automatic reloads or probes
    env.dispatchConnectionChange({ effectiveType: '4g', downlink: 10, rtt: 20, saveData: false });
    await env.stepClock(45000);
    assert.equal(videoEl._metrics.loadCalls, loadsAtCap, 'Episode cap must prevent additional automatic reloads');
    assert.equal(env.getRecProbeCalls().length, probesAtCap, 'Episode cap must stop probes once exhausted');

    // Manual Retry Film still works and recovers cleanly
    videoEl._setLoadBehavior(null);
    videoEl._setPlayBehavior(async (el) => {
      el.seeking = false;
      el.readyState = 4;
      el.paused = false;
    });
    await resilienceBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks(8);
    assert.equal(videoEl._metrics.loadCalls, loadsAtCap + 1);
    assert.equal(runtime.getState().playbackState, 'ACTIVE');
  });

  it('R2A-08: Slow-but-progressing media does not trigger premature recovery cancellation', async () => {
    const { env, runtime } = mountRuntime({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false }
    });
    const { videoEl, resilienceBtn, resilienceWrap } = env.elements;
    await bootToPlayingLight30(env);
    await enterStalledPosterViaWaiting(env, { time: 6.5, buffered: [[0, 6.6]] });

    const slowPlay = createDeferred();
    videoEl._setLoadBehavior((el) => {
      el.currentSrc = el.src;
      el.readyState = 1;
      el.networkState = 2;
      el.duration = 22.95;
      el.videoWidth = 960;
      el.videoHeight = 540;
      el._setBuffered([[0, 1.0]]);
      el.seeking = true;
    });
    videoEl._setPlayBehavior(async (el) => {
      el.paused = false;
      await slowPlay.promise;
    });

    videoEl._resetMetrics();
    resilienceBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks(8);
    assert.equal(runtime.getState().recoveryInFlight, true);

    // Advance 9,600ms (> 6,500ms stall watchdog) in 1,200ms steps with steady buffer growth!
    for (let step = 1; step <= 8; step += 1) {
      videoEl._setBuffered([[0, 1.0 + step * 0.7]]);
      videoEl.dispatchEvent('progress');
      await env.stepClock(1200);
      assert.equal(
        runtime.getState().recoveryInFlight,
        true,
        `Slow-progressing recovery at step ${step} (${step * 1200}ms) must NOT be prematurely cancelled`
      );
    }

    // Buffer reaches seek target (6.6s) and decode resolves cleanly -> becomes ACTIVE without extra load()
    videoEl.readyState = 4;
    videoEl.seeking = false;
    slowPlay.resolve();
    await flushMicrotasks(8);
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(6);

    assert.equal(videoEl._metrics.loadCalls, 1, 'Must complete on original reload without premature restart');
    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(runtime.getState().fallbackState, 'NONE');
    assert.equal(resilienceWrap.hidden, true);
  });

  it('R2A-09: Tab hide, offscreen scroll, Save-Data, and Reduced Motion cancel pending recovery cleanly', async () => {
    // Subcase A: Tab hide during pending play()
    {
      const { env, runtime } = mountRuntime();
      const { videoEl } = env.elements;
      await bootToPlayingLight30(env);
      await enterStalledPosterViaWaiting(env, { time: 3.0, buffered: [[0, 3.05]] });

      installSeekingStallMock(videoEl);
      env.elements.resilienceBtn.dispatchEvent({ type: 'click' });
      const pendingHide = env.elements.resilienceBtn._lastHandlerPromise;
      await flushMicrotasks(6);
      assert.equal(runtime.getState().recoveryInFlight, true);

      env.setHidden(true);
      env.root.dispatchEvent('visibilitychange');
      const res = await settleWithin(pendingHide, 300, 'tab hide cancellation');

      assert.equal(res, false);
      assert.equal(runtime.getState().recoveryInFlight, false);
      assert.equal(videoEl.paused, true);
      activeCleanup();
      activeCleanup = null;
    }

    // Subcase B: Offscreen scroll during pending play()
    {
      const { env, runtime } = mountRuntime();
      const { videoEl } = env.elements;
      await bootToPlayingLight30(env);
      await enterStalledPosterViaWaiting(env, { time: 3.0, buffered: [[0, 3.05]] });

      installSeekingStallMock(videoEl);
      env.elements.resilienceBtn.dispatchEvent({ type: 'click' });
      const pendingOffscreen = env.elements.resilienceBtn._lastHandlerPromise;
      await flushMicrotasks(6);
      assert.equal(runtime.getState().recoveryInFlight, true);

      env.setOnScreen(false);
      env.triggerIo();
      const res = await settleWithin(pendingOffscreen, 300, 'offscreen scroll cancellation');

      assert.equal(res, false);
      assert.equal(runtime.getState().recoveryInFlight, false);
      assert.equal(videoEl.paused, true);
      activeCleanup();
      activeCleanup = null;
    }

    // Subcase C: Save-Data prevents recovery probes after expiry
    {
      const { env, runtime } = mountRuntime({
        connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false }
      });
      const { videoEl } = env.elements;
      await bootToPlayingLight30(env);
      await enterStalledPosterViaWaiting(env, { time: 3.0, buffered: [[0, 3.05]] });

      installSeekingStallMock(videoEl);
      await env.elements.resilienceBtn.dispatchEvent({ type: 'click' });
      await flushMicrotasks(4);

      env.dispatchConnectionChange({ effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: true });
      const probesBefore = env.getRecProbeCalls().length;
      await env.stepClock(20000);

      assert.equal(env.getRecProbeCalls().length, probesBefore, 'Save-Data must suppress recovery probes');
      assert.equal(runtime.getState().recoveryInFlight, false);
      activeCleanup();
      activeCleanup = null;
    }

    // Subcase D: Reduced Motion starts inactive with 0 play/load/probes
    {
      const { env, runtime } = mountRuntime({ reducedMotion: true });
      const { videoEl } = env.elements;
      await env.stepClock(10000);
      assert.equal(runtime.getState().playbackState, 'REDUCED_MOTION_PAUSED');
      assert.equal(videoEl._metrics.loadCalls, 0);
      assert.equal(videoEl._metrics.playCalls, 0);
      assert.equal(env.getRecProbeCalls().length, 0);
    }
  });

  it('R2A-10: destroy() during hung recovery leaves zero orphaned timers, listeners, or late mutations', async () => {
    const { env, runtime } = mountRuntime();
    const { videoEl, resilienceBtn, resilienceWrap } = env.elements;
    await bootToPlayingLight30(env);
    await enterStalledPosterViaWaiting(env, { time: 2.8, buffered: [[0, 2.85]] });

    const deferreds = installSeekingStallMock(videoEl);
    resilienceBtn.dispatchEvent({ type: 'click' });
    const pendingDestroy = resilienceBtn._lastHandlerPromise;
    await flushMicrotasks(6);
    assert.equal(runtime.getState().recoveryInFlight, true);

    runtime.destroy();
    const res = await settleWithin(pendingDestroy, 300, 'destroy() cancellation');
    assert.equal(res, false);
    assert.equal(env.getTimerCount(), 0, 'destroy() must leave zero timers');
    assert.deepEqual(env.getListenerTotals(), { window: 0, document: 0, video: 0, conn: 0 }, 'destroy() must remove all listeners');

    const postDestroyHidden = resilienceWrap.hidden;
    deferreds[0].resolve();
    await flushMicrotasks(8);
    assert.equal(resilienceWrap.hidden, postDestroyHidden);
    assert.equal(env.getUnhandledRejections().length, 0);
  });

  it('R2A-11: Buffered recovery still avoids unnecessary video.load() and src reassignment, yet expires if play() hangs', async () => {
    const { env, runtime } = mountRuntime();
    const { videoEl, resilienceBtn, fallbackBtn, fallbackWrap } = env.elements;
    await bootToPlayingLight30(env);
    await enterStalledPosterViaWaiting(env, { time: 4.0, buffered: [[0, 4.1]] });

    // Healthy buffered reuse -> 0 loads, 0 src assignments
    videoEl.readyState = 4;
    videoEl._setBuffered([[0, 12.0]]);
    videoEl._resetMetrics();

    await resilienceBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks(8);

    assert.equal(videoEl._metrics.loadCalls, 0, 'Buffered recovery must NOT call video.load()');
    assert.equal(videoEl._metrics.srcAssignments.length, 0, 'Buffered recovery must NOT reassign video.src');
    assert.equal(runtime.getState().playbackState, 'ACTIVE');

    // Also test hung play() on buffered fallback button (`onFallbackBtnClick`) expires boundedly instead of deadlocking
    fallbackWrap.hidden = false;
    videoEl.pause();
    const hungFallback = createDeferred();
    videoEl._setPlayBehavior(async (el) => {
      el.paused = false;
      await hungFallback.promise;
    });
    fallbackBtn.dispatchEvent({ type: 'click' });
    const fbPending = fallbackBtn._lastHandlerPromise;
    await flushMicrotasks(6);
    assert.equal(runtime.getState().recoveryInFlight, true);

    await env.stepClock(8000);
    const fbRes = await settleWithin(fbPending, 300, 'fallback hung play expiration');
    assert.equal(fbRes, false);
    assert.equal(runtime.getState().recoveryInFlight, false);
  });

  it('R2A-12: Manual Retry retains audio, custom volume, loop, and preserved timestamp after supersession', async () => {
    const { env, runtime } = mountRuntime({ savedSoundPref: 'on' });
    const { videoEl, resilienceBtn } = env.elements;
    await bootToPlayingLight30(env);

    videoEl.muted = false;
    videoEl.volume = 0.63;
    videoEl.loop = false;
    await enterStalledPosterViaWaiting(env, { time: 7.8, buffered: [[0, 7.85]] });

    // Stuck recovery stalls on seek at 7.8s
    installSeekingStallMock(videoEl, { stallAtBuf: [[0, 7.85]] });
    await env.stepClock(POSTER_PROBE_BACKOFF_SCHEDULE_MS[0] + POSTER_PROBE_CONFIRM_DELAY_MS + 1000);
    await env.stepClock(8000); // expire

    // Restore network cleanly & click Retry Film
    videoEl._setLoadBehavior(null);
    videoEl._setPlayBehavior(async (el) => {
      el.seeking = false;
      el.readyState = 4;
      el.paused = false;
    });
    await resilienceBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks(8);

    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(videoEl.muted, false, 'Must retain unmuted sound');
    assert.equal(videoEl.volume, 0.63, 'Must retain custom volume');
    assert.equal(videoEl.loop, true, 'Must enforce loop=true');
    assert.ok(Math.abs(videoEl.currentTime - 7.8) < 0.05, `Expected preserved currentTime ~7.8, got ${videoEl.currentTime}`);
  });

  it('R2A-13: Rapid repeated Retry clicks do not create overlapping recovery transactions', async () => {
    const { env, runtime } = mountRuntime();
    const { videoEl, resilienceBtn } = env.elements;
    await bootToPlayingLight30(env);
    await enterStalledPosterViaWaiting(env, { time: 3.2, buffered: [[0, 3.25]] });

    videoEl._setBuffered([]); // reload path
    const d = createDeferred();
    videoEl._setPlayBehavior(async (el) => {
      el.paused = false;
      await d.promise;
    });
    videoEl._resetMetrics();

    const c1 = resilienceBtn.dispatchEvent({ type: 'click' });
    const c2 = resilienceBtn.dispatchEvent({ type: 'click' });
    const c3 = resilienceBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks(8);

    assert.equal(videoEl._metrics.loadCalls, 1, 'Rapid repeated clicks must share one recovery load');
    assert.equal(videoEl._metrics.playCalls, 1, 'Rapid repeated clicks must share one play()');

    d.resolve();
    await settleWithin(resilienceBtn._lastHandlerPromise, 300, 'coalesced retry completion');
    await Promise.all([c1, c2, c3]);
    await flushMicrotasks(6);
    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(runtime.getState().recoveryInFlight, false);
  });

  it('R2A-14: Quality switch supersession and rollback retain cancellation guarantees under stalled play()', async () => {
    // Subcase A: Tab hide during a downgrade switch whose play() is hung
    {
      const { env, runtime } = mountRuntime({
        connection: { effectiveType: '4g', downlink: 10, rtt: 30, saveData: false }
      });
      const { videoEl } = env.elements;
      await flushMicrotasks(12);
      videoEl.dispatchEvent('loadeddata');
      videoEl.dispatchEvent('playing');
      await flushMicrotasks(6);

      assert.equal(runtime.getState().selectedProfileId, 'high_60');

      const hungSwitchPlay = createDeferred();
      let switchPlayCalls = 0;
      videoEl._setLoadBehavior((el) => {
        el.currentSrc = el.src;
        el.readyState = 1;
        el.paused = true; // Force switch path to call play()
      });
      videoEl._setPlayBehavior(async (el) => {
        switchPlayCalls += 1;
        el.paused = false;
        await hungSwitchPlay.promise;
      });
      videoEl._setBuffered([[0, 0.2]]);
      videoEl.currentTime = 2.0;
      videoEl.dispatchEvent('waiting');
      await env.stepClock(2500);
      assert.equal(runtime.getState().isSwitchingQuality, true);
      assert.equal(switchPlayCalls, 1, 'Switch transaction must have entered hung play()');

      // Hide tab mid-switch -> must cancel switch cleanly and pause even though hungSwitchPlay never settled
      env.setHidden(true);
      env.root.dispatchEvent('visibilitychange');
      await flushMicrotasks(8);

      assert.equal(runtime.getState().isSwitchingQuality, false);
      assert.equal(runtime.getState().playbackState, 'TAB_PAUSED');
      assert.equal(videoEl.paused, true);

      // Return tab with healthy play() -> late rejection of hungSwitchPlay must not interfere or leak unhandledRejection
      videoEl._setLoadBehavior(null);
      videoEl._setPlayBehavior(async (el) => {
        el.paused = false;
      });
      env.setHidden(false);
      env.root.dispatchEvent('visibilitychange');
      await flushMicrotasks(8);
      hungSwitchPlay.reject(makeAbortError('superseded'));
      await flushMicrotasks(10);

      assert.equal(runtime.getState().playbackState, 'ACTIVE');
      assert.equal(videoEl.paused, false);
      assert.equal(env.getUnhandledRejections().length, 0);
      activeCleanup();
      activeCleanup = null;
    }

    // Subcase B: Upgrade rollback supersedes stalled upgrade play() cleanly at 2800ms
    {
      const { env, runtime } = mountRuntime({
        connection: { effectiveType: '3g', downlink: 1.8, rtt: 120, saveData: false }
      });
      const { videoEl } = env.elements;
      await bootToPlayingLight30(env);

      videoEl.currentTime = 2.8;
      videoEl.dispatchEvent('timeupdate');
      videoEl._setBuffered([[0, 22.95]]);
      // Advance just past warmup (3000ms): still on light_30 because 3g NQE hasn't promoted yet
      await env.stepClock(2500);
      assert.equal(runtime.getState().selectedProfileId, 'light_30');

      const hungUpgradePlay = createDeferred();
      let rollingBack = false;
      let upgradePlayCalls = 0;
      videoEl._setLoadBehavior((el) => {
        el.currentSrc = el.src;
        if (!rollingBack) {
          el.readyState = 1;
          el.paused = true;
        } else {
          el.readyState = 4;
          el.paused = true;
        }
      });
      videoEl._setPlayBehavior(async (el) => {
        if (!rollingBack) {
          upgradePlayCalls += 1;
          el.paused = false;
          await hungUpgradePlay.promise;
          return;
        }
        el.paused = false;
      });

      env.setConnection({ effectiveType: '4g', downlink: 12, rtt: 30, saveData: false });
      await env.stepClock(3100);
      assert.equal(runtime.getState().selectedProfileId, 'high_60');
      assert.equal(runtime.getState().isSwitchingQuality, true);
      assert.equal(upgradePlayCalls, 1, 'Upgrade must enter hungUpgradePlay');

      // Rollback timer fires at 2800ms -> allow rollback load/play cleanly
      rollingBack = true;
      await env.stepClock(3000);
      videoEl.dispatchEvent('loadedmetadata');
      videoEl.dispatchEvent('playing');
      await flushMicrotasks(8);

      assert.equal(runtime.getState().selectedProfileId, 'light_30');
      assert.equal(runtime.getState().isSwitchingQuality, false);
      assert.equal(runtime.getState().playbackState, 'ACTIVE');

      // Late rejection from abandoned upgrade play() produces zero unhandled rejections and preserves rollback
      hungUpgradePlay.reject(makeAbortError('superseded by rollback'));
      await flushMicrotasks(10);
      assert.equal(runtime.getState().selectedProfileId, 'light_30');
      assert.equal(runtime.getState().playbackState, 'ACTIVE');
      assert.equal(videoEl.paused, false);
      assert.equal(env.getUnhandledRejections().length, 0);
    }
  });
});
