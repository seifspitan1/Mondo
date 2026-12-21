/**
 * MONDO — Batch 04-A Behavioral Reproduction & Regression Suite:
 * Idle Runtime Efficiency & Media Monitoring (Architecture Audit D-04)
 *
 * Covers required behavioral scenarios E01–E14 using deterministic clocks,
 * tracked ResourceTiming/TimeRanges scans, tracked repeating timers,
 * tracked EventTarget listeners, and controllable requestVideoFrameCallback queues.
 */

import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { createCleanMorphRuntime } from '../public/js/features/film/film-playback-engine.js';
import {
  QUALITY_PROFILES,
  BUFFER_SAMPLE_INTERVAL_MS,
  CONTROLLER_INTERVAL_MS,
  POSTER_PROBE_CONFIRM_DELAY_MS,
  POSTER_PROBE_BACKOFF_SCHEDULE_MS,
  POSTER_PROBE_RANGE_BYTES,
  UPGRADE_STABLE_SAMPLES_REQUIRED,
  HEALTH_WINDOW_MS,
  WARMUP_MS,
  DOWNGRADE_COOLDOWN_MS,
  POSTER_MAX_AUTO_RESTARTS_EPISODE,
  SOUND_PREF_KEY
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

function createTrackedEventTarget() {
  const listeners = new Map();
  let totalRegistered = 0;

  return {
    addEventListener(type, fn, opts) {
      if (typeof fn !== 'function') return;
      const cap = typeof opts === 'boolean' ? opts : Boolean(opts && opts.capture);
      const once = Boolean(opts && typeof opts === 'object' && opts.once);
      if (!listeners.has(type)) listeners.set(type, []);
      const list = listeners.get(type);
      if (!list.some((e) => e.fn === fn && e.cap === cap)) {
        list.push({ fn, cap, once });
        totalRegistered += 1;
      }
    },
    removeEventListener(type, fn, opts) {
      const cap = typeof opts === 'boolean' ? opts : Boolean(opts && opts.capture);
      const list = listeners.get(type);
      if (!list) return;
      const idx = list.findIndex((e) => e.fn === fn && e.cap === cap);
      if (idx >= 0) {
        list.splice(idx, 1);
        totalRegistered -= 1;
      }
    },
    dispatchEvent(evt) {
      const event = typeof evt === 'string' ? { type: evt } : { ...evt };
      const list = listeners.get(event.type);
      if (!list || !list.length) return true;
      for (const entry of [...list]) {
        if (entry.once) this.removeEventListener(event.type, entry.fn, entry.cap);
        entry.fn.call(this, event);
      }
      return true;
    },
    getListenerCount(type = null) {
      if (type) return (listeners.get(type) || []).length;
      return totalRegistered;
    }
  };
}

function createMockElement(tag = 'div', id = '') {
  const et = createTrackedEventTarget();
  const attrs = new Map();
  const classes = new Set();
  const dataset = {};
  const styleProps = new Map();
  let rect = { left: 0, top: 0, width: 1440, height: 900, right: 1440, bottom: 900 };

  return {
    tagName: tag.toUpperCase(),
    id,
    hidden: false,
    disabled: false,
    tabIndex: 0,
    textContent: '',
    innerHTML: '',
    style: {
      setProperty(k, v) { styleProps.set(k, String(v)); },
      getPropertyValue(k) { return styleProps.get(k) || ''; },
      removeProperty(k) { styleProps.delete(k); }
    },
    dataset,
    offsetWidth: 1440,
    offsetHeight: 2400,
    get parentElement() { return null; },
    getBoundingClientRect() { return { ...rect }; },
    _setRect(next) {
      rect = { ...rect, ...next };
      rect.right = rect.left + rect.width;
      rect.bottom = rect.top + rect.height;
    },
    getAttribute(name) { return attrs.has(name) ? attrs.get(name) : null; },
    setAttribute(name, val) { attrs.set(name, String(val)); },
    removeAttribute(name) { attrs.delete(name); },
    hasAttribute(name) { return attrs.has(name); },
    contains() { return false; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    classList: {
      add(...names) { names.forEach((n) => classes.add(n)); },
      remove(...names) { names.forEach((n) => classes.delete(n)); },
      toggle(name, force) {
        if (typeof force === 'boolean') {
          if (force) classes.add(name);
          else classes.delete(name);
          return force;
        }
        if (classes.has(name)) { classes.delete(name); return false; }
        classes.add(name);
        return true;
      },
      contains(name) { return classes.has(name); }
    },
    ...et
  };
}

function createMockVideo(getClockMs) {
  const el = createMockElement('video', 'mondo-film-video');
  let _src = '';
  let _currentSrc = '';
  let _paused = true;
  let _muted = true;
  let _volume = 0.88;
  let _loop = true;
  let _currentTime = 0;
  let _duration = 22.95;
  let _readyState = 4;
  let _networkState = 1;
  let _videoWidth = 1920;
  let _videoHeight = 1080;
  let _error = null;
  let _buffered = [[0, 12]];
  let _quality = { totalVideoFrames: 120, droppedVideoFrames: 0 };
  let _deferFirstFrame = false;

  const rvfcQueue = new Map();
  let nextRvfcId = 1;
  let loadBehavior = null;
  let playBehavior = async () => {
    _paused = false;
    return undefined;
  };

  const metrics = {
    srcAssignments: [],
    loadCalls: 0,
    playCalls: 0,
    pauseCalls: 0,
    seekCalls: [],
    bufferedReads: 0,
    rvfcCalls: 0,
    rvfcCancels: 0
  };

  Object.defineProperties(el, {
    src: {
      get() { return _src; },
      set(val) {
        _src = val ? String(val) : '';
        metrics.srcAssignments.push(_src);
        if (_src) {
          el.setAttribute('src', _src);
          _currentSrc = _src;
        } else {
          el.removeAttribute('src');
        }
      }
    },
    currentSrc: {
      get() { return _currentSrc; },
      set(val) { _currentSrc = val ? String(val) : ''; }
    },
    paused: { get() { return _paused; }, set(v) { _paused = Boolean(v); } },
    muted: { get() { return _muted; }, set(v) { _muted = Boolean(v); } },
    volume: { get() { return _volume; }, set(v) { _volume = Number(v); } },
    loop: { get() { return _loop; }, set(v) { _loop = Boolean(v); } },
    preload: { get() { return 'auto'; }, set() {} },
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
    buffered: {
      get() {
        metrics.bufferedReads += 1;
        return makeTimeRanges(_buffered);
      }
    }
  });

  const baseRemoveAttr = el.removeAttribute.bind(el);
  el.removeAttribute = (name) => {
    baseRemoveAttr(name);
    if (name === 'src') _src = '';
  };

  el.canPlayType = () => 'probably';
  el.getVideoPlaybackQuality = () => ({ ..._quality });

  el.requestVideoFrameCallback = (cb) => {
    metrics.rvfcCalls += 1;
    const id = nextRvfcId++;
    rvfcQueue.set(id, cb);
    return id;
  };
  el.cancelVideoFrameCallback = (id) => {
    if (rvfcQueue.delete(id)) {
      metrics.rvfcCancels += 1;
    }
  };

  el._getActiveRvfcCount = () => rvfcQueue.size;
  el._flushRvfcFrame = (nowOverride = null) => {
    const next = rvfcQueue.entries().next();
    if (next.done) return false;
    const [id, cb] = next.value;
    rvfcQueue.delete(id);
    const ts = nowOverride === null ? getClockMs() : nowOverride;
    cb(ts, { presentationTime: ts, expectedDisplayTime: ts });
    return true;
  };

  el.load = () => {
    metrics.loadCalls += 1;
    _error = null;
    _paused = true;
    if (typeof loadBehavior === 'function') {
      loadBehavior(el);
    } else if (_src) {
      _currentSrc = _src;
      _readyState = _deferFirstFrame ? 1 : 4;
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

  el.play = async () => { metrics.playCalls += 1; return playBehavior(el); };
  el.pause = () => { metrics.pauseCalls += 1; _paused = true; };

  el._metrics = metrics;
  el._setBuffered = (pairs) => { _buffered = pairs.map((r) => [...r]); };
  el._setQuality = (q) => { _quality = { ..._quality, ...q }; };
  el._setDeferFirstFrame = (val) => { _deferFirstFrame = Boolean(val); };
  el._setPlayBehavior = (fn) => { playBehavior = fn; };
  el._setLoadBehavior = (fn) => { loadBehavior = fn; };
  el._resetMetrics = () => {
    metrics.srcAssignments.length = 0;
    metrics.loadCalls = 0;
    metrics.playCalls = 0;
    metrics.pauseCalls = 0;
    metrics.seekCalls.length = 0;
    metrics.bufferedReads = 0;
    metrics.rvfcCalls = 0;
    metrics.rvfcCancels = 0;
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

function setupFilmEnv({
  reducedMotion = false,
  hidden = false,
  onLine = true,
  connection = { effectiveType: '4g', downlink: 12, rtt: 30, saveData: false },
  savedSoundPref = null,
  onScreen = true,
  fetchImpl = null,
  decodingInfoImpl = null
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
  let resourceScanCalls = 0;
  let resourceEntries = [];

  performance.now = () => clockMs;
  performance.getEntriesByName = (href) => resourceEntries.filter((e) => e.name === href);
  performance.getEntriesByType = (type) => {
    if (type === 'resource') {
      resourceScanCalls += 1;
      return resourceEntries;
    }
    return [];
  };

  function setGlobal(key, val) {
    Object.defineProperty(globalThis, key, { value: val, configurable: true, writable: true });
  }

  let _hidden = Boolean(hidden);
  let _onLine = Boolean(onLine);

  const sceneEl = createMockElement('section', 'top');
  sceneEl.classList.add('lcm-scene');
  sceneEl.offsetHeight = 2400;

  const stickyEl = createMockElement('div', 'lcm-sticky');
  stickyEl.offsetHeight = 900;
  stickyEl._setRect({ top: onScreen ? 0 : -2000, height: 900 });

  const heroStageEl = createMockElement('div', 'lcm-hero-stage');
  const heroCopyEl = createMockElement('div', 'lcm-hero-copy');
  const bgMarkEl = createMockElement('div', 'lcm-bg-mark');
  const slotEl = createMockElement('div', 'lcm-film-slot');
  const discWrap = createMockElement('div', 'lcm-disc-wrap');
  const clipEl = createMockElement('div', 'lcm-film-clip');
  const frameEl = createMockElement('div', 'lcm-film-frame');
  const posterUnderlayEl = createMockElement('div', 'lcm-poster-underlay');
  const videoEl = createMockVideo(() => clockMs);
  const switchBridgeCanvas = createMockElement('canvas', 'lcm-switch-bridge');
  switchBridgeCanvas.getContext = () => ({ drawImage() {} });
  const soundBtn = createMockElement('button', 'lcm-sound-btn');
  const fallbackWrap = createMockElement('div', 'film-autoplay-fallback');
  fallbackWrap.hidden = true;
  const fallbackBtn = createMockElement('button', 'film-autoplay-btn');
  const resilienceWrap = createMockElement('div', 'lcm-resilience-wrap');
  resilienceWrap.hidden = true;
  const resilienceBtn = createMockElement('button', 'lcm-resilience-btn');
  const resilienceLabel = createMockElement('span', 'lcm-resilience-label');
  const headerEl = createMockElement('header', 'site-header');

  const elementsById = new Map([
    ['top', sceneEl],
    ['lcm-sticky', stickyEl],
    ['lcm-hero-stage', heroStageEl],
    ['lcm-hero-copy', heroCopyEl],
    ['lcm-bg-mark', bgMarkEl],
    ['lcm-film-slot', slotEl],
    ['lcm-disc-wrap', discWrap],
    ['lcm-film-clip', clipEl],
    ['lcm-film-frame', frameEl],
    ['lcm-poster-underlay', posterUnderlayEl],
    ['mondo-film-video', videoEl],
    ['lcm-switch-bridge', switchBridgeCanvas],
    ['lcm-sound-btn', soundBtn],
    ['film-autoplay-fallback', fallbackWrap],
    ['film-autoplay-btn', fallbackBtn],
    ['lcm-resilience-wrap', resilienceWrap],
    ['lcm-resilience-btn', resilienceBtn],
    ['lcm-resilience-label', resilienceLabel],
    ['site-header', headerEl]
  ]);

  const docEt = createTrackedEventTarget();
  const docEl = createMockElement('html');
  const mockDocument = {
    readyState: 'complete',
    documentElement: docEl,
    body: createMockElement('body'),
    get hidden() { return _hidden; },
    get visibilityState() { return _hidden ? 'hidden' : 'visible'; },
    getElementById(id) { return elementsById.get(id) || null; },
    querySelector(sel) {
      if (sel === '.site-header') return headerEl;
      if (sel?.startsWith('#')) return elementsById.get(sel.slice(1)) || null;
      return null;
    },
    querySelectorAll() { return []; },
    ...docEt
  };

  let nextTimerId = 1;
  const timers = new Map();
  const timerInvocations = new Map();

  function scheduleTimer(fn, ms = 0, repeat = false) {
    const id = nextTimerId++;
    timers.set(id, { id, fn, ms: Number(ms) || 0, repeat });
    return id;
  }
  function cancelTimer(id) {
    timers.delete(id);
  }

  const winEt = createTrackedEventTarget();
  const mockWindow = {
    location: { href: 'http://127.0.0.1:3000/', origin: 'http://127.0.0.1:3000', hash: '' },
    innerWidth: 1440,
    innerHeight: 900,
    scrollY: 0,
    setTimeout: (fn, ms) => scheduleTimer(fn, ms, false),
    clearTimeout: cancelTimer,
    setInterval: (fn, ms) => scheduleTimer(fn, ms, true),
    clearInterval: cancelTimer,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    matchMedia: () => ({ matches: Boolean(reducedMotion) }),
    ...winEt
  };

  const localStoreMap = new Map();
  if (savedSoundPref !== null) localStoreMap.set(SOUND_PREF_KEY, savedSoundPref);
  const localStore = {
    getItem(k) { return localStoreMap.has(k) ? localStoreMap.get(k) : null; },
    setItem(k, v) { localStoreMap.set(k, String(v)); },
    removeItem(k) { localStoreMap.delete(k); }
  };
  const sessionStoreMap = new Map();
  const sessionStore = {
    getItem(k) { return sessionStoreMap.has(k) ? sessionStoreMap.get(k) : null; },
    setItem(k, v) { sessionStoreMap.set(k, String(v)); },
    removeItem(k) { sessionStoreMap.delete(k); }
  };

  const connListeners = createTrackedEventTarget();
  let connObj = null;
  if (connection !== null) {
    connObj = {
      effectiveType: connection.effectiveType ?? '4g',
      downlink: connection.downlink ?? 12,
      rtt: connection.rtt ?? 30,
      saveData: Boolean(connection.saveData),
      addEventListener: connListeners.addEventListener.bind(connListeners),
      removeEventListener: connListeners.removeEventListener.bind(connListeners)
    };
  }

  const mockNavigator = {
    get onLine() { return _onLine; },
    set onLine(v) { _onLine = Boolean(v); },
    get connection() { return connObj; },
    userActivation: { hasBeenActive: false },
    mediaCapabilities: {
      decodingInfo: decodingInfoImpl || (async () => ({ supported: true, smooth: true, powerEfficient: true }))
    }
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
    clockMs += 15;
    return createProbe206Response(POSTER_PROBE_RANGE_BYTES, init.signal, () => { clockMs += 18; });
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
    localStorage: localStore,
    elements: {
      videoEl, sceneEl, stickyEl, soundBtn,
      fallbackWrap, fallbackBtn, resilienceWrap, resilienceBtn, posterUnderlayEl
    },
    advanceTime(ms) { clockMs += ms; },
    setOnScreen(val) { stickyEl._setRect({ top: val ? 0 : -2000 }); },
    setHidden(val) { _hidden = Boolean(val); },
    setOnline(val) { _onLine = Boolean(val); },
    setConnection(next) { if (connObj) Object.assign(connObj, next); },
    setResourceEntries(list) { resourceEntries = list; },
    getResourceScanCalls() { return resourceScanCalls; },
    resetResourceScanCalls() { resourceScanCalls = 0; },
    getTimerInvocations(ms) { return timerInvocations.get(ms) || 0; },
    resetTimerInvocations() { timerInvocations.clear(); },
    dispatchConnectionChange(next) {
      if (connObj) Object.assign(connObj, next);
      connListeners.dispatchEvent({ type: 'change' });
    },
    triggerIo() {
      for (const io of ioInstances) if (!io.disconnected) io.cb([]);
    },
    runTimersMatching(pred) {
      let ran = 0;
      for (const [id, entry] of [...timers.entries()]) {
        if (pred(entry)) {
          if (!entry.repeat) timers.delete(id);
          timerInvocations.set(entry.ms, (timerInvocations.get(entry.ms) || 0) + 1);
          entry.fn();
          ran += 1;
        }
      }
      return ran;
    },
    tickRepeatingMonitoring(cycles = 1, stepMs = 600) {
      for (let i = 0; i < cycles; i += 1) {
        clockMs += stepMs;
        this.runTimersMatching((t) => t.repeat && t.ms === BUFFER_SAMPLE_INTERVAL_MS);
        this.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
      }
    },
    getRepeatingTimerCount(ms = null) {
      let count = 0;
      for (const entry of timers.values()) {
        if (entry.repeat && (ms === null || entry.ms === ms)) count += 1;
      }
      return count;
    },
    getTimerCount() { return timers.size; },
    getFetchCount() { return fetchCalls.length; },
    getRecProbeCalls() { return fetchCalls.filter((c) => c.url.includes('cmfl_probe=')); },
    getListenerCounts() {
      return {
        window: winEt.getListenerCount(),
        document: docEt.getListenerCount(),
        video: videoEl.getListenerCount(),
        connection: connListeners.getListenerCount()
      };
    },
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

describe('MONDO Batch 04-A — Idle Runtime Efficiency & Media Monitoring (D-04)', () => {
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

  async function bootToPlayingProfile(profileOpts = {}, { deferFirstFrame = false } = {}) {
    const env = setupFilmEnv(profileOpts);
    const { videoEl } = env.elements;
    videoEl._setDeferFirstFrame(deferFirstFrame);
    const runtime = createCleanMorphRuntime({ root: env.root });
    activeCleanup = () => {
      runtime.destroy();
      env.cleanup();
    };
    await flushMicrotasks(12);
    if (deferFirstFrame) {
      // Simulate play() confirming while readyState < 2 so rVFC handles first decoded frame
      videoEl.readyState = 1;
    }
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);
    return { env, runtime };
  }

  it('E01: Normal playback monitoring remains functional with single 350ms + 600ms intervals', async () => {
    const { env, runtime } = await bootToPlayingProfile({
      connection: { effectiveType: '4g', downlink: 12, rtt: 30, saveData: false }
    });
    const { videoEl } = env.elements;

    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(runtime.getState().selectedProfileId, 'high_60');
    assert.equal(env.getRepeatingTimerCount(BUFFER_SAMPLE_INTERVAL_MS), 1);
    assert.equal(env.getRepeatingTimerCount(CONTROLLER_INTERVAL_MS), 1);

    env.resetResourceScanCalls();
    videoEl._resetMetrics();
    videoEl.currentTime = 2.0;
    videoEl._setBuffered([[0, 14.5]]);

    env.advanceTime(BUFFER_SAMPLE_INTERVAL_MS);
    env.runTimersMatching((t) => t.repeat && t.ms === BUFFER_SAMPLE_INTERVAL_MS);
    env.advanceTime(CONTROLLER_INTERVAL_MS);
    env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);

    assert.ok(videoEl._metrics.bufferedReads >= 1, 'Active playback must continue sampling TimeRanges');
    assert.equal(env.getResourceScanCalls(), 1, 'Controller tick during active play reads passive ResourceTiming once per cycle');
  });

  it('E02: Offscreen state stops idle polling timers, avoids ResourceTiming/buffer telemetry, and cancels rVFC', async () => {
    const { env, runtime } = await bootToPlayingProfile({
      connection: { effectiveType: '4g', downlink: 12, rtt: 30, saveData: false }
    });
    const { videoEl } = env.elements;

    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(env.getRepeatingTimerCount(BUFFER_SAMPLE_INTERVAL_MS), 1);
    assert.equal(env.getRepeatingTimerCount(CONTROLLER_INTERVAL_MS), 1);
    assert.ok(videoEl._getActiveRvfcCount() >= 1, 'high_60 should have active rVFC handle before going offscreen');

    // Scroll hero film offscreen
    env.setOnScreen(false);
    env.triggerIo();
    await flushMicrotasks(4);

    assert.equal(runtime.getState().playbackState, 'HIDDEN_PAUSED');
    assert.equal(videoEl.paused, true);
    assert.equal(videoEl._getActiveRvfcCount(), 0, 'Queued rVFC handle must be cancelled when paused offscreen');
    assert.equal(env.getRepeatingTimerCount(BUFFER_SAMPLE_INTERVAL_MS), 0, 'Offscreen film must stop 350ms sampler interval');
    assert.equal(env.getRepeatingTimerCount(CONTROLLER_INTERVAL_MS), 0, 'Offscreen film must stop 600ms controller interval');

    env.resetResourceScanCalls();
    env.resetTimerInvocations();
    videoEl._resetMetrics();

    // Advance several seconds offscreen
    env.tickRepeatingMonitoring(6, 600);
    assert.equal(env.getTimerInvocations(BUFFER_SAMPLE_INTERVAL_MS), 0);
    assert.equal(env.getTimerInvocations(CONTROLLER_INTERVAL_MS), 0);
    assert.equal(env.getResourceScanCalls(), 0, 'Offscreen state must perform zero ResourceTiming scans');
    assert.equal(videoEl._metrics.bufferedReads, 0, 'Offscreen state must perform zero buffered TimeRanges reads');
  });

  it('E03: Hidden tab stops idle polling timers, avoids ResourceTiming/buffer telemetry, and cancels rVFC', async () => {
    const { env, runtime } = await bootToPlayingProfile({
      connection: { effectiveType: '4g', downlink: 12, rtt: 30, saveData: false }
    });
    const { videoEl } = env.elements;

    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.ok(videoEl._getActiveRvfcCount() >= 1);

    env.setHidden(true);
    env.document.dispatchEvent('visibilitychange');
    await flushMicrotasks(4);

    assert.equal(runtime.getState().playbackState, 'TAB_PAUSED');
    assert.equal(videoEl.paused, true);
    assert.equal(videoEl._getActiveRvfcCount(), 0, 'Queued rVFC handle must be cancelled when tab hides');
    assert.equal(env.getRepeatingTimerCount(BUFFER_SAMPLE_INTERVAL_MS), 0, 'Hidden tab must stop 350ms sampler interval');
    assert.equal(env.getRepeatingTimerCount(CONTROLLER_INTERVAL_MS), 0, 'Hidden tab must stop 600ms controller interval');

    env.resetResourceScanCalls();
    env.resetTimerInvocations();
    videoEl._resetMetrics();

    env.tickRepeatingMonitoring(6, 600);
    assert.equal(env.getTimerInvocations(BUFFER_SAMPLE_INTERVAL_MS), 0);
    assert.equal(env.getTimerInvocations(CONTROLLER_INTERVAL_MS), 0);
    assert.equal(env.getResourceScanCalls(), 0, 'Hidden tab must perform zero ResourceTiming scans');
    assert.equal(videoEl._metrics.bufferedReads, 0, 'Hidden tab must perform zero buffered TimeRanges reads');
  });

  it('E04: Visibility return restores required monitoring and continuous rVFC only when profile needs it', async () => {
    const { env, runtime } = await bootToPlayingProfile({
      connection: { effectiveType: '4g', downlink: 12, rtt: 30, saveData: false }
    });
    const { videoEl } = env.elements;

    // 1. Offscreen -> Onscreen restoration
    env.setOnScreen(false);
    env.triggerIo();
    assert.equal(env.getRepeatingTimerCount(), 0);

    env.setOnScreen(true);
    env.triggerIo();
    await flushMicrotasks(8);
    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(env.getRepeatingTimerCount(BUFFER_SAMPLE_INTERVAL_MS), 1);
    assert.equal(env.getRepeatingTimerCount(CONTROLLER_INTERVAL_MS), 1);
    assert.ok(videoEl._getActiveRvfcCount() >= 1, 'high_60 rVFC must resume when scrolled back on screen');

    // 2. Hidden -> Visible restoration
    env.setHidden(true);
    env.document.dispatchEvent('visibilitychange');
    assert.equal(env.getRepeatingTimerCount(), 0);

    env.setHidden(false);
    env.document.dispatchEvent('visibilitychange');
    await flushMicrotasks(8);
    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(env.getRepeatingTimerCount(BUFFER_SAMPLE_INTERVAL_MS), 1);
    assert.equal(env.getRepeatingTimerCount(CONTROLLER_INTERVAL_MS), 1);
    assert.ok(videoEl._getActiveRvfcCount() >= 1, 'high_60 rVFC must resume when tab becomes visible');
  });

  it('E05: LOW_BANDWIDTH_POSTER pauses polling while hidden/offscreen and promotes when visibility & network improve', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '2g', downlink: 0.35, rtt: 420, saveData: false }
    });
    const { videoEl } = env.elements;

    await flushMicrotasks(12);
    assert.equal(runtime.getState().fallbackState, 'LOW_BANDWIDTH_POSTER');
    assert.equal(env.getRepeatingTimerCount(CONTROLLER_INTERVAL_MS), 1);
    assert.equal(env.getRepeatingTimerCount(BUFFER_SAMPLE_INTERVAL_MS), 0);

    // Even in LOW_BANDWIDTH_POSTER watch mode, ticking controller avoids useless ResourceTiming/buffer scans
    env.resetResourceScanCalls();
    videoEl._resetMetrics();
    env.tickRepeatingMonitoring(3, CONTROLLER_INTERVAL_MS);
    assert.equal(env.getResourceScanCalls(), 0, 'LOW_BANDWIDTH_POSTER watch should not scan ResourceTiming');
    assert.equal(videoEl._metrics.bufferedReads, 0, 'LOW_BANDWIDTH_POSTER watch should not scan TimeRanges');

    // Tab hides -> poster watch stops completely
    env.setHidden(true);
    env.document.dispatchEvent('visibilitychange');
    assert.equal(env.getRepeatingTimerCount(), 0);

    // Network improves while hidden -> does NOT promote while hidden
    env.dispatchConnectionChange({ effectiveType: '4g', downlink: 12, rtt: 28, saveData: false });
    env.tickRepeatingMonitoring(6, CONTROLLER_INTERVAL_MS);
    assert.equal(runtime.getState().fallbackState, 'LOW_BANDWIDTH_POSTER');
    assert.equal(videoEl._metrics.loadCalls, 0);

    // Tab returns visible -> poster watch resumes & promotes after required stable 4G samples
    env.setHidden(false);
    env.document.dispatchEvent('visibilitychange');
    await flushMicrotasks(4);
    assert.equal(env.getRepeatingTimerCount(CONTROLLER_INTERVAL_MS), 1);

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
  });

  it('E06: OFFLINE_POSTER stops active polling while offline and online recovery remains functional', async () => {
    const { env, runtime } = mountWithEnv({
      onLine: false,
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 120, saveData: false }
    });
    const { videoEl } = env.elements;

    await flushMicrotasks(12);
    assert.equal(runtime.getState().fallbackState, 'OFFLINE_POSTER');
    assert.equal(env.getRepeatingTimerCount(), 0);

    env.resetResourceScanCalls();
    videoEl._resetMetrics();
    env.tickRepeatingMonitoring(5, 600);
    assert.equal(env.getResourceScanCalls(), 0);
    assert.equal(videoEl._metrics.loadCalls, 0);

    // Recover online -> light_30 plays and both monitoring timers start
    env.setOnline(true);
    env.window.dispatchEvent('online');
    await flushMicrotasks(12);
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);

    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(runtime.getState().fallbackState, 'NONE');
    assert.equal(runtime.getState().selectedProfileId, 'light_30');
    assert.equal(env.getRepeatingTimerCount(BUFFER_SAMPLE_INTERVAL_MS), 1);
    assert.equal(env.getRepeatingTimerCount(CONTROLLER_INTERVAL_MS), 1);

    // Going offline while unbuffered stops idle active polling
    videoEl.readyState = 0;
    videoEl.pause();
    env.setOnline(false);
    env.window.dispatchEvent('offline');
    await flushMicrotasks(4);

    assert.equal(runtime.getState().fallbackState, 'OFFLINE_POSTER');
    assert.equal(env.getRepeatingTimerCount(), 0, 'Transition to OFFLINE_POSTER must clear active intervals');
  });

  it('E07: Recovery probe 950ms confirmation timers remain accurate while sampler timer is suspended in poster mode', async () => {
    const { env, runtime } = await bootToPlayingProfile({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false },
      fetchImpl: async (_url, init) => {
        env.advanceTime(18);
        return createProbe206Response(POSTER_PROBE_RANGE_BYTES, init.signal, () => { env.advanceTime(25); });
      }
    });
    const { videoEl } = env.elements;

    assert.equal(runtime.getState().selectedProfileId, 'light_30');

    // Prolonged stall transitions into STALLED_POSTER: stops 350ms sampler & rVFC, keeps 600ms poster controller & recovery backoff timer
    videoEl.currentTime = 5.0;
    videoEl.readyState = 1;
    videoEl.dispatchEvent('waiting');
    env.advanceTime(3200);
    env.runTimersMatching((t) => !t.repeat && t.ms === 3200);
    await flushMicrotasks(6);

    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');
    assert.equal(env.getRepeatingTimerCount(BUFFER_SAMPLE_INTERVAL_MS), 0, 'STALLED_POSTER should not run 350ms buffer sampler');
    assert.equal(env.getRepeatingTimerCount(CONTROLLER_INTERVAL_MS), 1, 'STALLED_POSTER retains recovery controller while visible & online');

    // Probe 1 -> schedules 950ms confirmation timer
    env.advanceTime(POSTER_PROBE_BACKOFF_SCHEDULE_MS[0]);
    const ranBackoff = env.runTimersMatching((t) => !t.repeat && t.ms === POSTER_PROBE_BACKOFF_SCHEDULE_MS[0]);
    assert.equal(ranBackoff, 1);
    await flushMicrotasks(12);
    env.advanceTime(15);
    env.runTimersMatching((t) => !t.repeat && t.ms === 15);
    await flushMicrotasks(12);

    assert.equal(env.getRecProbeCalls().length, 1);

    // Wait 950ms and fire Probe 2 confirmation
    env.advanceTime(POSTER_PROBE_CONFIRM_DELAY_MS);
    const ranConfirm = env.runTimersMatching((t) => !t.repeat && t.ms === POSTER_PROBE_CONFIRM_DELAY_MS);
    assert.equal(ranConfirm, 1, 'First healthy probe must schedule 950ms confirmation timer');
    await flushMicrotasks(12);
    env.advanceTime(15);
    env.runTimersMatching((t) => !t.repeat && t.ms === 15);
    await flushMicrotasks(12);

    assert.equal(env.getRecProbeCalls().length, 2);
    videoEl.readyState = 4;
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);

    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(runtime.getState().fallbackState, 'NONE');
    assert.equal(env.getRepeatingTimerCount(BUFFER_SAMPLE_INTERVAL_MS), 1);
  });

  it('E08: high_60 continuous rVFC frame sampling detects sustained low-fps decoder degradation', async () => {
    const { env, runtime } = await bootToPlayingProfile({
      connection: { effectiveType: '4g', downlink: 15, rtt: 25, saveData: false }
    });
    const { videoEl } = env.elements;

    assert.equal(runtime.getState().selectedProfileId, 'high_60');
    assert.equal(videoEl._getActiveRvfcCount(), 1);

    // Feed 20 slow rVFC frames (~33fps cadence: 30ms spacing -> below MIN_60FPS_ACHIEVED = 46fps)
    for (let i = 0; i < 20; i += 1) {
      env.advanceTime(30);
      assert.equal(videoEl._flushRvfcFrame(), true, 'high_60 must keep rescheduling rVFC continuously');
    }

    // Complete 1500ms warmup + 2 consecutive 3500ms HEALTH_WINDOW_MS intervals with dTot >= 45 and 0 buffer starvation
    env.advanceTime(WARMUP_MS + 100);
    videoEl._setQuality({ totalVideoFrames: 120, droppedVideoFrames: 0 });
    env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);

    // Window 1
    env.advanceTime(HEALTH_WINDOW_MS);
    videoEl._setQuality({ totalVideoFrames: 185, droppedVideoFrames: 1 });
    for (let i = 0; i < 15; i += 1) {
      env.advanceTime(30);
      videoEl._flushRvfcFrame();
    }
    env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    assert.equal(runtime.getState().healthState, 'WATCH', 'First low-fps window should warn (decoderWarning)');

    // Window 2 -> triggers high_60 -> high_30 CPU downgrade
    env.advanceTime(HEALTH_WINDOW_MS);
    videoEl._setQuality({ totalVideoFrames: 255, droppedVideoFrames: 2 });
    for (let i = 0; i < 15; i += 1) {
      env.advanceTime(30);
      videoEl._flushRvfcFrame();
    }
    env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    await flushMicrotasks(8);

    assert.equal(runtime.getState().selectedProfileId, 'high_30');
    assert.equal(runtime.getState().decoderCap, 'high_30');
  });

  it('E09: 30fps tiers avoid continuous per-frame rVFC polling without losing first decoded-frame confirmation', async () => {
    // Subcase A: First decoded frame deferred until first rVFC fires on light_30
    {
      const env = setupFilmEnv({
        connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false }
      });
      const { videoEl, posterUnderlayEl } = env.elements;
      videoEl._setLoadBehavior(() => {
        videoEl.currentSrc = videoEl.src;
        videoEl.readyState = 1; // Not yet >= 2 when load() synchronously returns
        videoEl.networkState = 1;
        videoEl.duration = 22.95;
        videoEl._setBuffered([[0, 10]]);
      });

      const runtime = createCleanMorphRuntime({ root: env.root });
      activeCleanup = () => { runtime.destroy(); env.cleanup(); };
      await flushMicrotasks(12);

      assert.equal(runtime.getState().selectedProfileId, 'light_30');
      assert.equal(runtime.getState().playbackState, 'ACTIVE');
      assert.equal(posterUnderlayEl.style.opacity, '1', 'Poster must stay visible before first decoded frame');
      assert.equal(videoEl._metrics.rvfcCalls, 1, 'Should schedule single rVFC to confirm first decoded frame');

      // Fire that 1 rVFC callback -> marks first decoded frame & hides poster, then STOPS continuous rVFC!
      assert.equal(videoEl._flushRvfcFrame(), true);
      assert.equal(posterUnderlayEl.style.opacity, '0', 'Poster must reveal video once first rVFC frame fires');
      assert.equal(videoEl._getActiveRvfcCount(), 0, '30fps tier must NOT reschedule rVFC after first frame confirmation');
      assert.equal(videoEl._metrics.rvfcCalls, 1);

      activeCleanup();
      activeCleanup = null;
    }

    // Subcase B: Standard 30fps playback when readyState >= 2 already confirmed on loadeddata/playing -> 0 per-frame rVFC churn
    {
      const { env, runtime } = await bootToPlayingProfile({
        connection: { effectiveType: '4g', downlink: 2.8, rtt: 60, saveData: false }
      });
      const { videoEl } = env.elements;

      assert.equal(runtime.getState().selectedProfileId, 'balanced_30');
      assert.equal(runtime.getState().playbackState, 'ACTIVE');
      assert.equal(videoEl._getActiveRvfcCount(), 0, '30fps tier with confirmed first frame must queue zero rVFC callbacks');
      assert.equal(videoEl._metrics.rvfcCalls, 0);

      // Even if playing event re-fires later, 30fps tier remains at zero rVFC churn
      videoEl.dispatchEvent('playing');
      assert.equal(videoEl._getActiveRvfcCount(), 0);
      assert.equal(videoEl._metrics.rvfcCalls, 0);
    }
  });

  it('E10: Quality switches reset frame telemetry safely without losing high_60 rVFC or leaking 30fps rVFC', async () => {
    const env = setupFilmEnv({
      connection: { effectiveType: '4g', downlink: 15, rtt: 30, saveData: false },
      fetchImpl: async (_url, init) => {
        env.advanceTime(12);
        return createProbe206Response(POSTER_PROBE_RANGE_BYTES, init.signal, () => { env.advanceTime(12); });
      }
    });
    const { videoEl } = env.elements;
    const runtime = createCleanMorphRuntime({ root: env.root });
    activeCleanup = () => { runtime.destroy(); env.cleanup(); };

    // Start at high_60 on fast connection -> build rVFC samples, then downgrade via stall -> high_30, then upgrade back -> high_60
    await flushMicrotasks(12);
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);
    assert.equal(runtime.getState().selectedProfileId, 'high_60');
    assert.equal(videoEl._getActiveRvfcCount(), 1);

    for (let i = 0; i < 14; i += 1) {
      env.advanceTime(17);
      videoEl._flushRvfcFrame();
    }
    assert.equal(videoEl._getActiveRvfcCount(), 1);

    // Trigger prolonged stall downgrade high_60 -> high_30
    env.advanceTime(600);
    videoEl.currentTime = 4.0;
    videoEl.readyState = 1;
    videoEl.dispatchEvent('waiting');
    env.advanceTime(2200);
    env.runTimersMatching((t) => !t.repeat && t.ms === 2200);
    await flushMicrotasks(8);
    videoEl.dispatchEvent('loadedmetadata');
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);

    assert.equal(runtime.getState().selectedProfileId, 'high_30');
    assert.equal(videoEl._getActiveRvfcCount(), 0, 'Downgrading high_60 -> high_30 must leave 0 continuous rVFC handles');

    // Now set strong passive speed & advance cooldown to upgrade high_30 -> high_60 (past throughputEpochTs)
    env.advanceTime(DOWNGRADE_COOLDOWN_MS + 14_000);
    videoEl.currentTime = 0.2;
    env.setConnection({ effectiveType: '4g', downlink: 20, rtt: 20, saveData: false });
    videoEl._setBuffered([[0, 22.95]]);
    env.setResourceEntries([{
      name: `http://127.0.0.1:3000${QUALITY_PROFILES.high_30.src}`,
      startTime: 22000,
      requestStart: 22005,
      responseStart: 22015,
      responseEnd: 22300,
      transferSize: 1_200_000,
      encodedBodySize: 1_200_000
    }]);
    videoEl._resetMetrics();

    for (let i = 0; i < UPGRADE_STABLE_SAMPLES_REQUIRED + 1; i += 1) {
      env.advanceTime(CONTROLLER_INTERVAL_MS);
      env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    }
    await flushMicrotasks(10);
    videoEl.dispatchEvent('loadedmetadata');
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(6);

    assert.equal(runtime.getState().selectedProfileId, 'high_60');
    assert.equal(runtime.getState().isSwitchingQuality, false);
    assert.equal(
      videoEl._getActiveRvfcCount(),
      1,
      'Upgrading 30fps -> high_60 must have an active rVFC handle after switch resetHealthWindow()'
    );
  });

  it('E11: Repeated visibility, offscreen, and online changes create zero duplicate timers or listeners', async () => {
    const { env, runtime } = await bootToPlayingProfile({
      connection: { effectiveType: '4g', downlink: 12, rtt: 30, saveData: false }
    });
    const baseListeners = env.getListenerCounts();

    for (let i = 0; i < 6; i += 1) {
      env.setOnScreen(false);
      env.triggerIo();
      env.setHidden(true);
      env.document.dispatchEvent('visibilitychange');
      await flushMicrotasks(4);

      assert.equal(env.getRepeatingTimerCount(), 0);

      env.setHidden(false);
      env.document.dispatchEvent('visibilitychange');
      env.setOnScreen(true);
      env.triggerIo();
      env.window.dispatchEvent('online');
      await flushMicrotasks(6);

      assert.equal(env.getRepeatingTimerCount(BUFFER_SAMPLE_INTERVAL_MS), 1);
      assert.equal(env.getRepeatingTimerCount(CONTROLLER_INTERVAL_MS), 1);
    }

    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.deepEqual(env.getListenerCounts(), baseListeners, 'Listener counts must remain strictly bounded');
  });

  it('E12: destroy() cleans all monitoring timers, rVFC callbacks, and listeners completely', async () => {
    const { env, runtime } = await bootToPlayingProfile({
      connection: { effectiveType: '4g', downlink: 12, rtt: 30, saveData: false }
    });
    const { videoEl } = env.elements;

    assert.ok(env.getRepeatingTimerCount() === 2);
    assert.equal(videoEl._getActiveRvfcCount(), 1);

    runtime.destroy();
    activeCleanup = () => env.cleanup();

    assert.equal(runtime.getState().destroyed, true);
    assert.equal(env.getTimerCount(), 0, 'destroy() must clear all repeating & one-shot timers');
    assert.equal(videoEl._getActiveRvfcCount(), 0, 'destroy() must cancel active rVFC callback');
    assert.deepEqual(env.getListenerCounts(), {
      window: 0,
      document: 0,
      video: 0,
      connection: 0
    }, 'destroy() must unregister all window/document/video/connection listeners');

    // Subsequent events post-destroy must not re-arm monitoring or rVFC
    env.setHidden(false);
    env.document.dispatchEvent('visibilitychange');
    env.setOnScreen(true);
    env.triggerIo();
    env.window.dispatchEvent('online');
    await flushMicrotasks(6);
    assert.equal(env.getTimerCount(), 0);
    assert.equal(videoEl._getActiveRvfcCount(), 0);
  });

  it('E13: Existing Batch 03-C recovery episode limits remain intact alongside idle optimizations', async () => {
    const { env, runtime } = await bootToPlayingProfile({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false },
      fetchImpl: async (_url, init) => {
        env.advanceTime(12);
        return createProbe206Response(POSTER_PROBE_RANGE_BYTES, init.signal, () => { env.advanceTime(12); });
      }
    });
    const { videoEl } = env.elements;

    // Stall -> STALLED_POSTER -> toggle visibility -> ensure healthy recovery streak does NOT artificially graduate
    videoEl.currentTime = 4.0;
    videoEl.readyState = 1;
    videoEl.dispatchEvent('waiting');
    env.advanceTime(3200);
    env.runTimersMatching((t) => !t.repeat && t.ms === 3200);
    await flushMicrotasks(6);

    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');

    // Run POSTER_MAX_AUTO_RESTARTS_EPISODE automatic stall->recover cycles via recovery probes (no sustained healthy play)
    for (let ep = 0; ep < POSTER_MAX_AUTO_RESTARTS_EPISODE; ep += 1) {
      const failIdx = Math.min(ep, POSTER_PROBE_BACKOFF_SCHEDULE_MS.length - 1);
      const backoffMs = Math.min(18000, POSTER_PROBE_BACKOFF_SCHEDULE_MS[failIdx] * (ep > 0 ? Math.pow(2, ep) : 1));
      env.advanceTime(backoffMs);
      env.runTimersMatching((t) => !t.repeat && t.ms === backoffMs);
      await flushMicrotasks(10);
      env.advanceTime(15);
      env.runTimersMatching((t) => !t.repeat && t.ms === 15);
      await flushMicrotasks(10);

      env.advanceTime(POSTER_PROBE_CONFIRM_DELAY_MS);
      env.runTimersMatching((t) => !t.repeat && t.ms === POSTER_PROBE_CONFIRM_DELAY_MS);
      await flushMicrotasks(10);
      env.advanceTime(15);
      env.runTimersMatching((t) => !t.repeat && t.ms === 15);
      await flushMicrotasks(10);

      videoEl.readyState = 4;
      videoEl.dispatchEvent('playing');
      await flushMicrotasks(4);

      // Fail again immediately before RECOVERY_EPISODE_GRADUATE_PLAY_MS (past 1100ms initial range fill)
      env.advanceTime(1200);
      videoEl.currentTime = 4.0;
      videoEl.readyState = 1;
      videoEl.dispatchEvent('waiting');
      env.advanceTime(3200);
      env.runTimersMatching((t) => !t.repeat && t.ms === 3200);
      await flushMicrotasks(6);
    }
    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');

    // Even after advancing >18s while hidden/re-shown, exhausted episode blocks further automatic probe recovery
    env.setHidden(true);
    env.document.dispatchEvent('visibilitychange');
    env.advanceTime(20000);
    env.setHidden(false);
    env.document.dispatchEvent('visibilitychange');
    await flushMicrotasks(6);

    videoEl._resetMetrics();
    const probesBefore = env.getRecProbeCalls().length;
    env.tickRepeatingMonitoring(6, CONTROLLER_INTERVAL_MS);
    env.runTimersMatching((t) => !t.repeat);
    await flushMicrotasks(8);

    assert.equal(env.getRecProbeCalls().length, probesBefore, 'Exhausted episode cap must remain enforced');
    assert.equal(videoEl._metrics.loadCalls, 0);
  });

  it('E14: Offscreen/tab-hidden pauses produce zero false quality downgrades or upgrades on return', async () => {
    const { env, runtime } = await bootToPlayingProfile({
      connection: { effectiveType: '4g', downlink: 12, rtt: 30, saveData: false }
    });
    const { videoEl } = env.elements;

    assert.equal(runtime.getState().selectedProfileId, 'high_60');
    assert.equal(runtime.getState().totalSwitchCount, 0);

    // Healthy play with plenty of buffer -> hide tab for 8s -> unhide -> must stay high_60 with 0 switches
    videoEl.currentTime = 3.0;
    videoEl._setBuffered([[0, 18]]);
    env.setHidden(true);
    env.document.dispatchEvent('visibilitychange');
    env.advanceTime(8000);
    env.tickRepeatingMonitoring(5, 600);
    env.setHidden(false);
    env.document.dispatchEvent('visibilitychange');
    await flushMicrotasks(8);

    assert.equal(runtime.getState().selectedProfileId, 'high_60');
    assert.equal(runtime.getState().totalSwitchCount, 0);
    assert.equal(runtime.getState().healthState, 'HEALTHY');

    // Offscreen for 8s -> back onscreen -> must stay high_60 with 0 switches
    env.setOnScreen(false);
    env.triggerIo();
    env.advanceTime(8000);
    env.tickRepeatingMonitoring(5, 600);
    env.setOnScreen(true);
    env.triggerIo();
    await flushMicrotasks(8);

    assert.equal(runtime.getState().selectedProfileId, 'high_60');
    assert.equal(runtime.getState().totalSwitchCount, 0);
    assert.equal(runtime.getState().healthState, 'HEALTHY');
  });
});
