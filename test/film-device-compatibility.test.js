/**
 * MONDO — Batch 04-C Behavioral Reproduction & Regression Suite:
 * Device Capability & Adaptive Quality Compatibility (C01–C16 + Policy Consistency)
 *
 * Covers MediaCapabilities fallback, partial codec support, MEDIA_ERR_DECODE
 * decoder capping, display/DPR ceiling updates, missing/misleading NetInfo,
 * CPU/frame-drop degradation, visibility/destroy races during async capability
 * checks, Save-Data mid-upgrade preemption, Reduced Motion, and autoplay policies.
 */

import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { createCleanMorphRuntime } from '../public/js/features/film/film-playback-engine.js';
import {
  QUALITY_PROFILES,
  SOUND_PREF_KEY,
  CONTROLLER_INTERVAL_MS,
  BUFFER_SAMPLE_INTERVAL_MS,
  WARMUP_MS,
  HEALTH_WINDOW_MS,
  DOWNGRADE_COOLDOWN_MS,
  CAPACITY_PROBE_WARMUP_MS,
  UPGRADE_STABLE_SAMPLES_REQUIRED,
  POSTER_PROBE_RANGE_BYTES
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
  for (let i = 0; i < ticks; i += 1) p = p.then(() => undefined);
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
        if (entry.once) this.removeEventListener(event.type, entry.fn);
        entry.fn.call(this, event);
      }
      return true;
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

  const el = {
    tagName: tag.toUpperCase(),
    id,
    dataset,
    style: {
      setProperty(k, v) { styleProps.set(k, String(v)); },
      getPropertyValue(k) { return styleProps.get(k) || ''; }
    },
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
        const next = force === undefined ? !classSet.has(c) : Boolean(force);
        if (next) classSet.add(c);
        else classSet.delete(c);
        return next;
      }
    },
    getAttribute(name) {
      if (name === 'id') return el.id || null;
      if (name === 'class') return Array.from(classSet).join(' ');
      return attrs.has(name) ? attrs.get(name) : null;
    },
    setAttribute(name, val) {
      const s = String(val);
      if (name === 'id') el.id = s;
      else if (name === 'class') {
        classSet.clear();
        s.split(/\s+/).filter(Boolean).forEach((c) => classSet.add(c));
      } else if (name.startsWith('data-')) {
        dataset[name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())] = s;
      }
      attrs.set(name, s);
    },
    hasAttribute(name) { return attrs.has(name); },
    removeAttribute(name) { attrs.delete(name); },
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

function createMockVideoElement(canPlayTypeImpl = null) {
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
  let playbackQuality = { totalVideoFrames: 120, droppedVideoFrames: 0 };

  const metrics = { srcAssignments: [], loadCalls: 0, playCalls: 0, pauseCalls: 0, seekCalls: [] };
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
    currentSrc: { get() { return _currentSrc; }, set(v) { _currentSrc = String(v || ''); } },
    poster: { get() { return _poster; }, set(v) { _poster = String(v || ''); el.setAttribute('poster', _poster); } },
    preload: { get() { return _preload; }, set(v) { _preload = String(v || ''); } },
    loop: { get() { return _loop; }, set(v) { _loop = Boolean(v); } },
    muted: { get() { return _muted; }, set(v) { _muted = Boolean(v); } },
    volume: { get() { return _volume; }, set(v) { _volume = Number(v); } },
    paused: { get() { return _paused; }, set(v) { _paused = Boolean(v); } },
    seeking: { get() { return false; } },
    currentTime: {
      get() { return _currentTime; },
      set(v) { const n = Number(v); _currentTime = n; metrics.seekCalls.push(n); }
    },
    duration: { get() { return _duration; }, set(v) { _duration = v; } },
    readyState: { get() { return _readyState; }, set(v) { _readyState = v; } },
    networkState: { get() { return _networkState; }, set(v) { _networkState = v; } },
    videoWidth: { get() { return _videoWidth; }, set(v) { _videoWidth = v; } },
    videoHeight: { get() { return _videoHeight; }, set(v) { _videoHeight = v; } },
    error: { get() { return _error; }, set(v) { _error = v; } },
    buffered: { get() { return makeTimeRanges(_buffered); } }
  });

  const baseRemoveAttr = el.removeAttribute.bind(el);
  el.removeAttribute = (name) => {
    baseRemoveAttr(name);
    if (name === 'src') _src = '';
  };

  el.canPlayType = (type) => (typeof canPlayTypeImpl === 'function' ? canPlayTypeImpl(type) : 'probably');
  el.getVideoPlaybackQuality = () => ({ ...playbackQuality });
  el.requestVideoFrameCallback = (cb) => {
    const id = nextRvfcId++;
    rvfcQueue.set(id, cb);
    return id;
  };
  el.cancelVideoFrameCallback = (id) => {
    rvfcQueue.delete(id);
  };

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
      _videoWidth = _src.includes('light') ? 960 : _src.includes('balanced') ? 1280 : 1920;
      _videoHeight = _src.includes('light') ? 540 : _src.includes('balanced') ? 720 : 1080;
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

  el.play = async () => { metrics.playCalls += 1; return playBehavior(el); };
  el.pause = () => { metrics.pauseCalls += 1; _paused = true; };

  el._metrics = metrics;
  el._setBuffered = (pairs) => { _buffered = pairs.map((r) => [...r]); };
  el._setPlayBehavior = (fn) => { playBehavior = fn; };
  el._setLoadBehavior = (fn) => { loadBehavior = fn; };
  el._setVideoQuality = (q) => { playbackQuality = { ...playbackQuality, ...q }; };
  el._stepRvfc = (nowMs) => {
    const entries = [...rvfcQueue.entries()];
    rvfcQueue.clear();
    for (const [, cb] of entries) {
      cb(nowMs, { presentedFrames: playbackQuality.totalVideoFrames, presentationTime: nowMs, expectedDisplayTime: nowMs + 16 });
    }
    return entries.length;
  };
  el._resetMetrics = () => {
    metrics.srcAssignments.length = 0;
    metrics.loadCalls = 0;
    metrics.playCalls = 0;
    metrics.pauseCalls = 0;
    metrics.seekCalls.length = 0;
  };
  return el;
}

function createProbe206Response(byteCount = POSTER_PROBE_RANGE_BYTES, signal = null, onChunk = null) {
  let doneRead = false;
  return {
    status: 206,
    headers: {
      get(name) {
        const k = String(name).toLowerCase();
        if (k === 'content-range') return `bytes 0-${byteCount - 1}/2822812`;
        if (k === 'content-length') return String(byteCount);
        return null;
      }
    },
    body: {
      getReader() {
        return {
          async read() {
            if (signal?.aborted) {
              const err = new Error('Aborted');
              err.name = 'AbortError';
              throw err;
            }
            if (!doneRead) {
              doneRead = true;
              if (onChunk) onChunk();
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

function setupCompatEnv({
  width = 1440,
  height = 900,
  dpr = 1,
  reducedMotion = false,
  hidden = false,
  onLine = true,
  connection = undefined,
  mediaCapabilities = undefined,
  canPlayTypeImpl = null,
  savedSoundPref = null,
  onScreen = true,
  fetchImpl = null,
  probeLatencyMs = 6,
  probeTransferMs = 14,
  probeBytes = POSTER_PROBE_RANGE_BYTES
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
  const origGetEntriesByType = performance.getEntriesByType?.bind(performance);

  let clockMs = 1000;
  let curWidth = width;
  let curHeight = height;
  let curDpr = dpr;
  performance.now = () => clockMs;
  performance.getEntriesByName = (href) => {
    const str = String(href);
    if (str.includes('cmfl_probe=') || str.includes('cmfl_cap_probe=') || str.includes('cmfl_outage_probe=')) {
      const start = clockMs - (probeLatencyMs + probeTransferMs);
      const reqStart = start + 1;
      const respStart = reqStart + probeLatencyMs;
      return [{
        name: str,
        transferSize: probeBytes,
        encodedBodySize: probeBytes,
        startTime: start,
        requestStart: reqStart,
        responseStart: respStart,
        responseEnd: clockMs
      }];
    }
    return origGetEntriesByName ? origGetEntriesByName(href) : [];
  };
  performance.getEntriesByType = (type) => (type === 'resource' ? [] : (origGetEntriesByType ? origGetEntriesByType(type) : []));

  const setGlobal = (k, v) => Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true, enumerable: true });
  const makeStore = () => {
    const m = new Map();
    return {
      getItem: (k) => (m.has(k) ? m.get(k) : null),
      setItem: (k, v) => m.set(k, String(v)),
      removeItem: (k) => m.delete(k),
      clear: () => m.clear()
    };
  };
  const localStore = makeStore();
  const sessionStore = makeStore();
  if (savedSoundPref) {
    localStore.setItem(SOUND_PREF_KEY, savedSoundPref);
    sessionStore.setItem(SOUND_PREF_KEY, savedSoundPref);
  }

  const byId = new Map();
  const reg = (el) => { if (el.id) byId.set(el.id, el); return el; };
  const stickyRect = onScreen
    ? { left: 0, top: 0, width: curWidth, height: curHeight }
    : { left: 0, top: -2000, width: curWidth, height: curHeight };

  const docEl = reg(createMockElement('html', ''));
  const bodyEl = reg(createMockElement('body', ''));
  const headerEl = reg(createMockElement('header', 'site-header', { left: 0, top: 0, width: curWidth, height: 87 }));
  headerEl.classList.add('site-header');
  const sceneEl = reg(createMockElement('section', 'top', { left: 0, top: 0, width: curWidth, height: 2200 }));
  sceneEl.classList.add('lcm-scene');
  const stickyEl = reg(createMockElement('div', 'lcm-sticky', stickyRect));
  const heroStageEl = reg(createMockElement('div', 'lcm-hero-stage', stickyRect));
  const heroCopyEl = reg(createMockElement('div', 'lcm-hero-copy', { left: 40, top: 200, width: Math.min(520, curWidth), height: 420 }));
  const bgMarkEl = reg(createMockElement('div', 'lcm-bg-mark'));
  const slotEl = reg(createMockElement('div', 'lcm-film-slot', { left: 40, top: 200, width: Math.min(640, curWidth), height: 360 }));
  const discWrap = reg(createMockElement('div', 'lcm-disc-wrap', { left: 0, top: 800, width: curWidth, height: 76 }));
  const clipEl = reg(createMockElement('div', 'lcm-film-clip', stickyRect));
  const frameEl = reg(createMockElement('div', 'lcm-film-frame', stickyRect));
  const posterUnderlayEl = reg(createMockElement('img', 'lcm-poster-underlay', stickyRect));
  const videoEl = reg(createMockVideoElement(canPlayTypeImpl));
  const switchBridgeCanvas = reg(createMockElement('canvas', 'lcm-switch-bridge'));
  switchBridgeCanvas.hidden = true;
  switchBridgeCanvas.getContext = () => ({ drawImage() {} });
  const soundBtn = reg(createMockElement('button', 'lcm-sound-btn'));
  const fallbackWrap = reg(createMockElement('div', 'film-autoplay-fallback'));
  fallbackWrap.hidden = true;
  const fallbackBtn = reg(createMockElement('button', 'film-autoplay-btn'));
  const resilienceWrap = reg(createMockElement('div', 'lcm-resilience-wrap'));
  resilienceWrap.hidden = true;
  const resilienceBtn = reg(createMockElement('button', 'lcm-resilience-btn'));
  const resilienceLabel = reg(createMockElement('span', 'lcm-resilience-label'));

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
    get innerWidth() { return curWidth; },
    get innerHeight() { return curHeight; },
    get devicePixelRatio() { return curDpr; },
    scrollY: 0,
    pageYOffset: 0,
    location: { href: 'https://mondo.local/', origin: 'https://mondo.local', hash: '' },
    matchMedia(q) {
      return {
        matches: String(q).includes('prefers-reduced-motion') ? Boolean(reducedMotion) : false,
        media: q,
        addEventListener: mqEvents.addEventListener.bind(mqEvents),
        removeEventListener: mqEvents.removeEventListener.bind(mqEvents)
      };
    },
    requestAnimationFrame(cb) {
      const id = nextTimerId++;
      timers.set(id, { id, fn: () => cb(performance.now()), ms: 16, repeat: false, isRaf: true });
      return id;
    },
    cancelAnimationFrame(id) { timers.delete(id); },
    setTimeout(fn, ms = 0) {
      const id = nextTimerId++;
      timers.set(id, { id, fn, ms: Number(ms) || 0, repeat: false });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    setInterval(fn, ms = 0) {
      const id = nextTimerId++;
      timers.set(id, { id, fn, ms: Number(ms) || 0, repeat: true });
      return id;
    },
    clearInterval(id) { timers.delete(id); },
    getComputedStyle() { return { position: 'sticky' }; },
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
    const initC = connection !== undefined ? connection : { effectiveType: '4g', downlink: 10, rtt: 30, saveData: false };
    connObj = {
      effectiveType: initC.effectiveType ?? '4g',
      downlink: initC.downlink ?? 10,
      rtt: initC.rtt ?? 30,
      saveData: Boolean(initC.saveData),
      addEventListener: connListeners.addEventListener.bind(connListeners),
      removeEventListener: connListeners.removeEventListener.bind(connListeners)
    };
  }

  let mcObj = undefined;
  const mcQueries = [];
  if (mediaCapabilities === null) {
    mcObj = undefined;
  } else if (typeof mediaCapabilities === 'function') {
    mcObj = {
      decodingInfo: (cfg) => {
        mcQueries.push(cfg);
        return mediaCapabilities(cfg);
      }
    };
  } else {
    mcObj = {
      decodingInfo: async (cfg) => {
        mcQueries.push(cfg);
        return { supported: true, smooth: true, powerEfficient: true };
      }
    };
  }

  const mockNavigator = {
    get onLine() { return _onLine; },
    set onLine(v) { _onLine = Boolean(v); },
    get connection() { return connObj; },
    userActivation: { hasBeenActive: false },
    mediaCapabilities: mcObj
  };

  const ioInstances = [];
  class MockIO {
    constructor(cb) { this.cb = cb; this.disconnected = false; ioInstances.push(this); }
    observe() {}
    disconnect() { this.disconnected = true; }
  }
  class MockMO { observe() {} disconnect() {} }

  const fetchCalls = [];
  const wrappedFetch = async (url, init = {}) => {
    const rec = { url: String(url), init };
    fetchCalls.push(rec);
    if (fetchImpl) return fetchImpl(url, init, rec);
    clockMs += probeLatencyMs;
    return createProbe206Response(probeBytes, init.signal, () => { clockMs += probeTransferMs; });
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

  return {
    root: mockDocument,
    window: mockWindow,
    document: mockDocument,
    mcQueries,
    elements: {
      videoEl, sceneEl, stickyEl, soundBtn,
      fallbackWrap, fallbackBtn, resilienceWrap, resilienceBtn, resilienceLabel, posterUnderlayEl, switchBridgeCanvas
    },
    advanceTime(ms) { clockMs += ms; },
    now() { return clockMs; },
    getCapProbeCalls() { return fetchCalls.filter((c) => c.url.includes('cmfl_cap_probe=')); },
    setViewport({ width: w, height: h, dpr: nextDpr } = {}) {
      if (w !== undefined) curWidth = w;
      if (h !== undefined) curHeight = h;
      if (nextDpr !== undefined) curDpr = nextDpr;
      stickyEl._setRect({ width: curWidth, height: curHeight });
    },
    triggerResize() {
      mockWindow.dispatchEvent('resize');
    },
    setOnScreen(val) {
      stickyEl._setRect({ top: val ? 0 : -2000 });
    },
    setHidden(val) { _hidden = Boolean(val); },
    setOnline(val) { _onLine = Boolean(val); },
    setConnection(next) { if (connObj) Object.assign(connObj, next); },
    dispatchConnectionChange(next) {
      if (connObj) {
        if (next) Object.assign(connObj, next);
        connListeners.dispatchEvent({ type: 'change' });
      }
    },
    runTimersMatching(pred) {
      let ran = 0;
      for (const [id, entry] of [...timers.entries()]) {
        if (pred(entry)) {
          if (!entry.repeat) timers.delete(id);
          entry.fn();
          ran += 1;
        }
      }
      return ran;
    },
    getTimerCount() { return timers.size; },
    cleanup() {
      timers.clear();
      performance.now = origPerfNow;
      if (origGetEntriesByName) performance.getEntriesByName = origGetEntriesByName;
      if (origGetEntriesByType) performance.getEntriesByType = origGetEntriesByType;
      for (const [k, d] of prevDescriptors.entries()) {
        if (d) Object.defineProperty(globalThis, k, d);
        else delete globalThis[k];
      }
    }
  };
}

async function driveUpgradeFromLight(env, { ticks = UPGRADE_STABLE_SAMPLES_REQUIRED + 1, loadBehavior = null } = {}) {
  const { videoEl } = env.elements;
  videoEl.currentTime = 2.8;
  videoEl.dispatchEvent('timeupdate');
  videoEl._setBuffered([[0, 22.95]]);
  env.advanceTime(CAPACITY_PROBE_WARMUP_MS + 500);
  env.setConnection({ effectiveType: '4g', downlink: 14, rtt: 25, saveData: false });
  env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
  env.runTimersMatching((t) => !t.repeat && t.ms === 320);
  await flushMicrotasks(12);

  if (loadBehavior) videoEl._setLoadBehavior(loadBehavior);
  for (let i = 0; i < ticks; i += 1) {
    env.advanceTime(CONTROLLER_INTERVAL_MS);
    env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    await flushMicrotasks(4);
  }
}

describe('MONDO Batch 04-C — Device Capability & Adaptive Quality Compatibility', () => {
  let activeCleanup = null;

  afterEach(() => {
    if (typeof activeCleanup === 'function') {
      activeCleanup();
      activeCleanup = null;
    }
  });

  function mountWithEnv(options = {}) {
    const env = setupCompatEnv(options);
    const runtime = createCleanMorphRuntime({ root: env.root });
    activeCleanup = () => {
      runtime.destroy();
      env.cleanup();
    };
    return { env, runtime };
  }

  it('C01: MediaCapabilities supported & smooth permits high_60 startup and upgrade without artificial caps', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '4g', downlink: 10, rtt: 30, saveData: false },
      mediaCapabilities: async () => ({ supported: true, smooth: true, powerEfficient: true })
    });

    await flushMicrotasks(14);
    assert.equal(runtime.getState().selectedProfileId, 'high_60');
    assert.equal(runtime.getState().decoderCap, null);
    assert.equal(env.mcQueries.length >= 2, true);
  });

  it('C02: Missing MediaCapabilities API degrades gracefully via codec support and network hints', async () => {
    const { env, runtime } = mountWithEnv({
      mediaCapabilities: null,
      connection: { effectiveType: '4g', downlink: 3.0, rtt: 45, saveData: false }
    });

    await flushMicrotasks(14);
    assert.equal(runtime.getState().selectedProfileId, 'balanced_30');
    assert.equal(runtime.getState().decoderCap, null);
    assert.equal(env.elements.videoEl.paused, false);
  });

  it('C03a: Rejected high_60 decodingInfo must still honor high_30 smooth=false failure instead of clearing decoderCap', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '4g', downlink: 10, rtt: 30, saveData: false },
      mediaCapabilities: async (cfg) => {
        if (cfg.video.framerate === 60) throw new Error('decodingInfo 60fps unsupported');
        if (cfg.video.height === 1080) return { supported: true, smooth: false, powerEfficient: false };
        return { supported: true, smooth: true, powerEfficient: true };
      }
    });

    await flushMicrotasks(16);
    assert.equal(runtime.getState().decoderCap, 'balanced_30');
    assert.equal(runtime.getState().selectedProfileId, 'balanced_30');
    assert.equal(env.elements.videoEl.src, QUALITY_PROFILES.balanced_30.src);
  });

  it('C03b: When both 1080p60 and 1080p30 fail smooth/support and 720p30 also fails, decoderCap must clamp to light_30', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '4g', downlink: 10, rtt: 30, saveData: false },
      mediaCapabilities: async (cfg) => {
        if (cfg.video.height >= 720) return { supported: true, smooth: false, powerEfficient: false };
        return { supported: true, smooth: true, powerEfficient: false };
      }
    });

    await flushMicrotasks(16);
    assert.equal(runtime.getState().decoderCap, 'light_30');
    assert.equal(runtime.getState().selectedProfileId, 'light_30');
    assert.equal(env.elements.videoEl.src, QUALITY_PROFILES.light_30.src);
  });

  it('C03c: Incomplete decodingInfo object omitting smooth treats non-false capability safely without crashing', async () => {
    const { runtime } = mountWithEnv({
      connection: { effectiveType: '4g', downlink: 10, rtt: 30, saveData: false },
      mediaCapabilities: async () => ({ supported: true })
    });

    await flushMicrotasks(14);
    assert.equal(runtime.getState().selectedProfileId, 'high_60');
    assert.equal(runtime.getState().decoderCap, null);
  });

  it('C04: Unsmooth 60fps sets decoderCap=high_30 and prevents repeated failed upgrade attempts toward high_60', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '4g', downlink: 1.8, rtt: 60, saveData: false },
      mediaCapabilities: async (cfg) => (
        cfg.video.framerate === 60
          ? { supported: true, smooth: false, powerEfficient: false }
          : { supported: true, smooth: true, powerEfficient: true }
      )
    });
    const { videoEl } = env.elements;

    await flushMicrotasks(14);
    assert.equal(runtime.getState().selectedProfileId, 'light_30');
    assert.equal(runtime.getState().decoderCap, 'high_30');
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(6);

    await driveUpgradeFromLight(env);
    assert.equal(runtime.getState().selectedProfileId, 'high_30');
    assert.equal(runtime.getState().decoderCap, 'high_30');

    videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);
    videoEl._resetMetrics();
    env.advanceTime(12000);
    for (let i = 0; i < UPGRADE_STABLE_SAMPLES_REQUIRED + 2; i += 1) {
      env.advanceTime(CONTROLLER_INTERVAL_MS);
      env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
      await flushMicrotasks(4);
    }
    assert.equal(runtime.getState().selectedProfileId, 'high_30');
    assert.equal(videoEl._metrics.loadCalls, 0);
  });

  it('C05a: Device supporting Main@L3.1 (balanced_30/light_30) only must boot video instead of UNSUPPORTED_CODEC_POSTER', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '4g', downlink: 10, rtt: 30, saveData: false },
      mediaCapabilities: null,
      canPlayTypeImpl: (mime) => (mime.includes('avc1.4D401F') ? 'probably' : '')
    });

    await flushMicrotasks(16);
    assert.equal(runtime.getState().fallbackState, 'NONE');
    assert.equal(runtime.getState().decoderCap, 'balanced_30');
    assert.equal(runtime.getState().selectedProfileId, 'balanced_30');
    assert.equal(env.elements.videoEl.src, QUALITY_PROFILES.balanced_30.src);
  });

  it('C05b: Generic video/mp4="maybe" must NOT mask explicit rejection of avc1.64002A (high_60)', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '4g', downlink: 10, rtt: 30, saveData: false },
      mediaCapabilities: null,
      canPlayTypeImpl: (mime) => {
        if (mime === QUALITY_PROFILES.high_60.mimeCodec) return '';
        if (mime.includes('avc1.640028') || mime.includes('avc1.4D401F')) return 'probably';
        if (mime === 'video/mp4') return 'maybe';
        return '';
      }
    });

    await flushMicrotasks(16);
    assert.equal(runtime.getState().decoderCap, 'high_30');
    assert.equal(runtime.getState().selectedProfileId, 'high_30');
    assert.notEqual(runtime.getState().selectedProfileId, 'high_60');
  });

  it('C05c: Zero H.264/MP4 codec support enters UNSUPPORTED_CODEC_POSTER cleanly with zero media loads', async () => {
    const { env, runtime } = mountWithEnv({
      canPlayTypeImpl: () => ''
    });

    await flushMicrotasks(14);
    assert.equal(runtime.getState().fallbackState, 'UNSUPPORTED_CODEC_POSTER');
    assert.equal(runtime.getState().playbackState, 'POSTER_FALLBACK');
    assert.equal(env.elements.videoEl._metrics.loadCalls, 0);
  });

  it('C06 & C07: Narrow low-DPR viewport clamps to balanced_30 initially and on resize, while high-DPR 320px permits high_60', async () => {
    const m1 = mountWithEnv({
      width: 320,
      height: 568,
      dpr: 1,
      connection: { effectiveType: '4g', downlink: 12, rtt: 20, saveData: false }
    });
    await flushMicrotasks(14);
    assert.equal(m1.runtime.getState().selectedProfileId, 'balanced_30');
    activeCleanup();
    activeCleanup = null;

    const m2 = mountWithEnv({
      width: 320,
      height: 568,
      dpr: 2,
      connection: { effectiveType: '4g', downlink: 12, rtt: 20, saveData: false }
    });
    await flushMicrotasks(14);
    assert.equal(m2.runtime.getState().selectedProfileId, 'high_60');
    activeCleanup();
    activeCleanup = null;

    // C07: Start desktop (1440x900) on light_30, then shrink viewport to 320x568 DPR=1 before upgrade
    const m3 = mountWithEnv({
      width: 1440,
      height: 900,
      dpr: 1,
      connection: { effectiveType: '4g', downlink: 1.8, rtt: 50, saveData: false }
    });
    const v3 = m3.env.elements.videoEl;
    await flushMicrotasks(14);
    assert.equal(m3.runtime.getState().selectedProfileId, 'light_30');
    v3.dispatchEvent('playing');
    await flushMicrotasks(4);

    m3.env.setViewport({ width: 320, height: 568, dpr: 1 });
    m3.env.triggerResize();
    await flushMicrotasks(4);

    await driveUpgradeFromLight(m3.env);
    assert.equal(m3.runtime.getState().selectedProfileId, 'balanced_30');
  });

  it('C08 & C09: Missing NetInfo boots Quality-First safely and misleading high NetInfo never overrides empirical networkCap without fresh probe', async () => {
    const m1 = mountWithEnv({ connection: null });
    await flushMicrotasks(14);
    assert.equal(m1.runtime.getState().selectedProfileId, 'high_60');
    assert.equal(m1.env.elements.videoEl.paused, false);
    m1.env.elements.videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);

    // Past cooldown (4500ms) -> empirical buffer depletion without NetInfo downgrades safely
    const v1 = m1.env.elements.videoEl;
    v1.currentTime = 2.0;
    v1._setVideoQuality({ totalVideoFrames: 300, droppedVideoFrames: 0 });
    m1.env.advanceTime(DOWNGRADE_COOLDOWN_MS + 500);
    const ends = [2.95, 2.72, 2.48, 2.25];
    for (const endSec of ends) {
      v1._setBuffered([[2.0, endSec]]);
      m1.env.advanceTime(BUFFER_SAMPLE_INTERVAL_MS);
      m1.env.runTimersMatching((t) => t.repeat && t.ms === BUFFER_SAMPLE_INTERVAL_MS);
    }
    v1.readyState = 2;
    m1.env.advanceTime(CONTROLLER_INTERVAL_MS);
    m1.env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    await flushMicrotasks(8);
    assert.equal(m1.runtime.getState().decoderCap, null);
    assert.notEqual(m1.runtime.getState().selectedProfileId, 'high_60');
    activeCleanup();
    activeCleanup = null;

    // C09: Misleading NetInfo (downlink: 12Mbps) after empirical networkCap ('high_30' or lower) must not blindly upgrade
    const m2 = mountWithEnv({
      connection: { effectiveType: '4g', downlink: 12, rtt: 30, saveData: false },
      probeLatencyMs: 60,
      probeTransferMs: 420 // ~0.8 Mbps probe
    });
    const v2 = m2.env.elements.videoEl;
    await flushMicrotasks(14);
    assert.equal(m2.runtime.getState().selectedProfileId, 'high_60');
    v2.dispatchEvent('playing');
    await flushMicrotasks(4);

    // Past cooldown -> trigger genuine empirical network stall downgrade (not decode error -> decoderCap remains null)
    v2.currentTime = 1.0;
    v2._setBuffered([[1.0, 1.2]]);
    v2.readyState = 2;
    v2.dispatchEvent('waiting');
    m2.env.advanceTime(DOWNGRADE_COOLDOWN_MS + 500);
    m2.env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    await flushMicrotasks(8);
    const downgradedTier = m2.runtime.getState().selectedProfileId;
    assert.notEqual(downgradedTier, 'high_60');
    assert.equal(m2.runtime.getState().decoderCap, null);
    assert.equal(m2.runtime.getState().networkCapSource, 'empirical_stall');

    v2.readyState = 4;
    v2.dispatchEvent('playing');
    await flushMicrotasks(4);
    v2.currentTime = 3.0;
    v2.dispatchEvent('timeupdate');
    v2._setBuffered([[0, 22.95]]);
    m2.env.advanceTime(CAPACITY_PROBE_WARMUP_MS + 10000);
    // Probe measures only ~0.8 Mbps despite NetInfo still advertising 12 Mbps
    for (let i = 0; i < UPGRADE_STABLE_SAMPLES_REQUIRED + 2; i += 1) {
      m2.env.advanceTime(CONTROLLER_INTERVAL_MS);
      m2.env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
      m2.env.runTimersMatching((t) => !t.repeat && t.ms === 320);
      await flushMicrotasks(6);
    }
    assert.equal(m2.runtime.getState().selectedProfileId, downgradedTier);
  });

  it('C10a & C16: Sustained CPU/decoder drop on high_60 downgrades to high_30, sets decoderCap, and resists network re-upgrade', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '4g', downlink: 15, rtt: 20, saveData: false }
    });
    const { videoEl } = env.elements;

    await flushMicrotasks(14);
    assert.equal(runtime.getState().selectedProfileId, 'high_60');
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(6);
    videoEl._setBuffered([[0, 22.95]]);

    // Past warmup (1650ms) -> establish health window baseline
    env.advanceTime(WARMUP_MS + 100);
    env.runTimersMatching((t) => t.repeat && t.ms === BUFFER_SAMPLE_INTERVAL_MS);
    env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);

    // Window 1 (1800ms): >18% dropped frames with healthy buffer
    videoEl._setVideoQuality({ totalVideoFrames: 200, droppedVideoFrames: 25 });
    env.advanceTime(HEALTH_WINDOW_MS + 200);
    env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);

    // Window 2 (1800ms): sustained >18% dropped frames past downgrade cooldown
    videoEl._setVideoQuality({ totalVideoFrames: 280, droppedVideoFrames: 50 });
    env.advanceTime(Math.max(HEALTH_WINDOW_MS + 200, DOWNGRADE_COOLDOWN_MS));
    env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    await flushMicrotasks(8);

    assert.equal(runtime.getState().decoderCap, 'high_30');
    assert.equal(runtime.getState().selectedProfileId, 'high_30');

    // Even with healthy buffer + 15 Mbps network later, upgrade never bypasses decoderCap=high_30
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(6);
    videoEl._setVideoQuality({ totalVideoFrames: 400, droppedVideoFrames: 50 });
    videoEl._resetMetrics();
    env.advanceTime(25000);
    for (let i = 0; i < UPGRADE_STABLE_SAMPLES_REQUIRED + 2; i += 1) {
      env.advanceTime(CONTROLLER_INTERVAL_MS);
      env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
      await flushMicrotasks(4);
    }
    assert.equal(runtime.getState().selectedProfileId, 'high_30');
    assert.equal(videoEl._metrics.loadCalls, 0);
  });

  it('C10b: MEDIA_ERR_DECODE on high_60 must cap decoderCap=high_30 and prevent re-upgrading into undecodable 60fps tier', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '4g', downlink: 14, rtt: 20, saveData: false }
    });
    const { videoEl } = env.elements;

    await flushMicrotasks(14);
    assert.equal(runtime.getState().selectedProfileId, 'high_60');
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);

    videoEl.error = { code: 3 };
    videoEl.dispatchEvent('error');
    await flushMicrotasks(8);
    assert.equal(runtime.getState().selectedProfileId, 'high_30');
    assert.equal(runtime.getState().decoderCap, 'high_30');

    videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);
    videoEl.currentTime = 3.0;
    videoEl.dispatchEvent('timeupdate');
    videoEl._setBuffered([[0, 22.95]]);
    videoEl._resetMetrics();

    env.advanceTime(30000);
    for (let i = 0; i < UPGRADE_STABLE_SAMPLES_REQUIRED + 3; i += 1) {
      env.advanceTime(CONTROLLER_INTERVAL_MS);
      env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
      env.runTimersMatching((t) => !t.repeat && t.ms === 320);
      await flushMicrotasks(8);
    }
    assert.equal(runtime.getState().selectedProfileId, 'high_30');
    assert.equal(videoEl._metrics.loadCalls, 0);
  });

  it('C11: Visibility hide during async decodingInfo() pauses cleanly to TAB_PAUSED and resumes boot when tab becomes visible again', async () => {
    const pendingMc = createDeferred();
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '4g', downlink: 10, rtt: 30, saveData: false },
      mediaCapabilities: () => pendingMc.promise
    });
    const { videoEl } = env.elements;

    await flushMicrotasks(4);
    assert.equal(videoEl._metrics.loadCalls, 0);

    // Tab becomes hidden while decodingInfo() is still in flight
    env.setHidden(true);
    env.document.dispatchEvent('visibilitychange');

    pendingMc.resolve({ supported: true, smooth: true, powerEfficient: true });
    await flushMicrotasks(14);

    assert.equal(runtime.getState().playbackState, 'TAB_PAUSED');
    assert.equal(videoEl._metrics.loadCalls, 0);

    // User returns to the visible tab — engine must boot instead of staying stranded
    env.setHidden(false);
    env.document.dispatchEvent('visibilitychange');
    await flushMicrotasks(16);

    assert.equal(runtime.getState().selectedProfileId, 'high_60');
    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(videoEl._metrics.loadCalls, 1);
    assert.equal(videoEl.paused, false);
  });

  it('C12: destroy() while decodingInfo() is pending invalidates post-await startup and leaves zero timers', async () => {
    const pendingMc = createDeferred();
    const { env, runtime } = mountWithEnv({
      mediaCapabilities: () => pendingMc.promise
    });
    const { videoEl } = env.elements;

    await flushMicrotasks(4);
    runtime.destroy();

    pendingMc.resolve({ supported: true, smooth: true, powerEfficient: true });
    await flushMicrotasks(14);

    assert.equal(runtime.getState().destroyed, true);
    assert.equal(videoEl._metrics.loadCalls, 0);
    assert.equal(videoEl._metrics.playCalls, 0);
    assert.equal(env.getTimerCount(), 0);
  });

  it('C13: Save-Data activating mid-upgrade (even without conn.change event) aborts the pending upgrade safely', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '4g', downlink: 1.8, rtt: 50, saveData: false }
    });
    const { videoEl } = env.elements;

    await flushMicrotasks(14);
    assert.equal(runtime.getState().selectedProfileId, 'light_30');
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);

    // Initiate upgrade toward high_60 where new media stays in readyState=0
    await driveUpgradeFromLight(env, {
      ticks: UPGRADE_STABLE_SAMPLES_REQUIRED,
      loadBehavior: (el) => {
        el.currentSrc = el.src;
        el.readyState = 0;
        el.duration = NaN;
      }
    });
    assert.equal(runtime.getState().isSwitchingQuality, true);
    assert.equal(runtime.getState().selectedProfileId, 'high_60');

    // Save-Data flips silently (no change event emitted) -> controller tick must abort high_60 upgrade and roll back to light_30
    videoEl._setLoadBehavior(null);
    env.setConnection({ saveData: true });
    env.advanceTime(CONTROLLER_INTERVAL_MS);
    env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    await flushMicrotasks(10);

    assert.equal(runtime.getState().selectedProfileId, 'light_30');
    assert.equal(runtime.getState().latestSwitchDirection, 'rollback');
    assert.equal(videoEl.src, QUALITY_PROFILES.light_30.src);

    videoEl.dispatchEvent('playing');
    await flushMicrotasks(6);
    assert.equal(runtime.getState().isSwitchingQuality, false);
    assert.equal(runtime.getState().playbackState, 'ACTIVE');
  });

  it('C14: Reduced Motion prevents capability queries and video downloads cleanly', async () => {
    const { env, runtime } = mountWithEnv({
      reducedMotion: true,
      connection: { effectiveType: '4g', downlink: 20, rtt: 15, saveData: false }
    });

    await flushMicrotasks(14);
    assert.equal(runtime.getState().playbackState, 'REDUCED_MOTION_PAUSED');
    assert.equal(env.mcQueries.length, 0);
    assert.equal(env.elements.videoEl._metrics.loadCalls, 0);
  });

  it('C15 & P_CONS: Autoplay NotAllowedError falls back safely to muted playback and lowest supported tier remains playable', async () => {
    const { env, runtime } = mountWithEnv({
      savedSoundPref: 'on',
      connection: { effectiveType: '4g', downlink: 10, rtt: 30, saveData: false },
      mediaCapabilities: async (cfg) => (
        cfg.video.height >= 720
          ? { supported: false, smooth: false, powerEfficient: false }
          : { supported: true, smooth: true, powerEfficient: true }
      )
    });
    const { videoEl } = env.elements;

    let firstPlayAttempt = true;
    videoEl._setPlayBehavior(async (el) => {
      if (firstPlayAttempt && !el.muted) {
        firstPlayAttempt = false;
        const err = new Error('Autoplay blocked');
        err.name = 'NotAllowedError';
        throw err;
      }
      el.paused = false;
    });

    await flushMicrotasks(16);
    assert.equal(runtime.getState().decoderCap, 'light_30');
    assert.equal(runtime.getState().selectedProfileId, 'light_30');
    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(videoEl.paused, false);
    assert.equal(videoEl.muted, true);
  });
});
