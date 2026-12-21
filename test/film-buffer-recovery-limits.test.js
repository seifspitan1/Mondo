/**
 * MONDO — Batch 03-C Behavioral Reproduction & Regression Suite:
 * Buffer Integrity & Recovery Episode Limits (R02 & R05)
 *
 * Covers required behavioral scenarios B01–B18 with deterministic clocks,
 * controlled TimeRanges fixtures, and explicit state/network assertions.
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
  UPGRADE_COOLDOWN_AFTER_DOWNGRADE_MS,
  POSTER_PROBE_CONFIRM_DELAY_MS,
  POSTER_PROBE_BACKOFF_SCHEDULE_MS,
  POSTER_PROBE_RANGE_BYTES,
  POSTER_MAX_AUTO_RESTARTS_EPISODE
} from '../public/js/features/film/film-profiles.js';

function flushMicrotasks(ticks = 12) {
  let p = Promise.resolve();
  for (let i = 0; i < ticks; i += 1) p = p.then(() => undefined);
  return p;
}

function makeAbortError(reason = 'The operation was aborted.') {
  const err = new Error(typeof reason === 'string' ? reason : 'The operation was aborted.');
  err.name = 'AbortError';
  return err;
}

function makeTimeRanges(pairs) {
  if (typeof pairs === 'function') return pairs();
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
  let _customBufferedFactory = null;
  let _error = null;
  let _loop = true;
  let _preload = 'none';
  let _poster = '/assets/film/a-r5/poster-frame0-1080p.v5.webp';

  const metrics = { srcAssignments: [], loadCalls: 0, playCalls: 0, pauseCalls: 0, seekCalls: [] };
  let playBehavior = async () => { _paused = false; };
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
    buffered: {
      get() {
        return _customBufferedFactory ? _customBufferedFactory() : makeTimeRanges(_buffered);
      }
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
    _customBufferedFactory = null;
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

  el.play = async () => { metrics.playCalls += 1; return playBehavior(el); };
  el.pause = () => { metrics.pauseCalls += 1; _paused = true; };

  el._metrics = metrics;
  el._setBuffered = (pairs) => {
    _customBufferedFactory = null;
    _buffered = pairs.map((r) => [...r]);
  };
  el._setCustomBufferedFactory = (fn) => { _customBufferedFactory = fn; };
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
            if (signal?.aborted) throw makeAbortError(signal.reason);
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
  connection = undefined,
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
  const origGetEntriesByType = performance.getEntriesByType?.bind(performance);

  let clockMs = 1000;
  performance.now = () => clockMs;
  performance.getEntriesByName = (href) => {
    const str = String(href);
    if (str.includes('cmfl_probe=') || str.includes('cmfl_cap_probe=') || str.includes('cmfl_outage_probe=')) {
      return [{
        name: str,
        transferSize: POSTER_PROBE_RANGE_BYTES,
        encodedBodySize: POSTER_PROBE_RANGE_BYTES,
        startTime: clockMs - 30,
        requestStart: clockMs - 28,
        responseStart: clockMs - 16,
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
  const stickyRect = onScreen ? { left: 0, top: 0, width: 1440, height: 900 } : { left: 0, top: -2000, width: 1440, height: 900 };

  const docEl = reg(createMockElement('html', ''));
  const bodyEl = reg(createMockElement('body', ''));
  const headerEl = reg(createMockElement('header', 'site-header', { left: 0, top: 0, width: 1440, height: 87 }));
  headerEl.classList.add('site-header');
  const sceneEl = reg(createMockElement('section', 'top', { left: 0, top: 0, width: 1440, height: 2200 }));
  sceneEl.classList.add('lcm-scene');
  const stickyEl = reg(createMockElement('div', 'lcm-sticky', stickyRect));
  const heroStageEl = reg(createMockElement('div', 'lcm-hero-stage', stickyRect));
  const heroCopyEl = reg(createMockElement('div', 'lcm-hero-copy', { left: 80, top: 200, width: 520, height: 420 }));
  const bgMarkEl = reg(createMockElement('div', 'lcm-bg-mark'));
  const slotEl = reg(createMockElement('div', 'lcm-film-slot', { left: 680, top: 200, width: 640, height: 360 }));
  const discWrap = reg(createMockElement('div', 'lcm-disc-wrap', { left: 0, top: 800, width: 1440, height: 76 }));
  const clipEl = reg(createMockElement('div', 'lcm-film-clip', stickyRect));
  const frameEl = reg(createMockElement('div', 'lcm-film-frame', stickyRect));
  const posterUnderlayEl = reg(createMockElement('img', 'lcm-poster-underlay', stickyRect));
  const videoEl = reg(createMockVideoElement());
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
    innerWidth: 1440,
    innerHeight: 900,
    devicePixelRatio: 1,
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

  const mockNavigator = {
    get onLine() { return _onLine; },
    set onLine(v) { _onLine = Boolean(v); },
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
    const rec = { url: String(url), init };
    fetchCalls.push(rec);
    if (init?.signal?.aborted) throw makeAbortError(init.signal.reason);
    if (currentFetchImpl) return currentFetchImpl(url, init, rec);
    clockMs += 12;
    return createProbe206Response(POSTER_PROBE_RANGE_BYTES, init.signal, () => { clockMs += 16; });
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
    elements: { videoEl, sceneEl, stickyEl, resilienceWrap, resilienceBtn, resilienceLabel, posterUnderlayEl },
    advanceTime(ms) { clockMs += ms; },
    setFetchImpl(fn) { currentFetchImpl = fn; },
    getFetchCalls() { return [...fetchCalls]; },
    getCapProbeCalls() { return fetchCalls.filter((c) => c.url.includes('cmfl_cap_probe=')); },
    getRecProbeCalls() { return fetchCalls.filter((c) => c.url.includes('cmfl_probe=')); },
    setOnScreen(val) { stickyEl._setRect({ top: val ? 0 : -2000 }); },
    setHidden(val) { _hidden = Boolean(val); },
    setOnline(val) { _onLine = Boolean(val); },
    setConnection(next) { if (connObj) Object.assign(connObj, next); },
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
    hasTimerMatching(pred) {
      for (const entry of timers.values()) if (pred(entry)) return true;
      return false;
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

describe('MONDO Batch 03-C — Buffer Integrity & Recovery Episode Limits (R02 & R05)', () => {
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

  async function bootLight30(env) {
    const { videoEl } = env.elements;
    await flushMicrotasks(12);
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);
    env.advanceTime(CAPACITY_PROBE_WARMUP_MS + 600);
  }

  function enterStalledPoster(env, { time = 5.0, buffered = [[0, 5.2]] } = {}) {
    const { videoEl } = env.elements;
    videoEl.currentTime = time;
    videoEl.dispatchEvent('timeupdate');
    videoEl._setBuffered(buffered);
    videoEl.dispatchEvent('waiting');
    env.advanceTime(3200);
    env.runTimersMatching((t) => !t.repeat && t.ms === 3200);
  }

  async function runTwoHealthyRecoveryProbes(env, firstDelayMs = POSTER_PROBE_BACKOFF_SCHEDULE_MS[0]) {
    env.advanceTime(firstDelayMs);
    env.runTimersMatching((t) => !t.repeat && !t.isRaf && t.ms !== 6500);
    await flushMicrotasks(12);
    env.advanceTime(POSTER_PROBE_CONFIRM_DELAY_MS);
    env.runTimersMatching((t) => !t.repeat && t.ms === POSTER_PROBE_CONFIRM_DELAY_MS);
    await flushMicrotasks(14);
  }

  // =========================================================================
  // 02 — R02: FULL-BUFFER DETECTION (B01–B10)
  // =========================================================================

  it('B01: One genuinely contiguous full buffered range permits capacity probe and upgrade', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false }
    });
    const { videoEl } = env.elements;

    await bootLight30(env);
    videoEl.currentTime = 2.8;
    videoEl.dispatchEvent('timeupdate');
    videoEl._setBuffered([[0, 22.95]]);

    env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    env.advanceTime(320);
    env.runTimersMatching((t) => !t.repeat && t.ms === 320);
    await flushMicrotasks(12);

    assert.equal(env.getCapProbeCalls().length, 1, 'Contiguous full buffer must allow capacity probe');

    for (let i = 0; i < UPGRADE_STABLE_SAMPLES_REQUIRED; i += 1) {
      env.advanceTime(CONTROLLER_INTERVAL_MS);
      env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    }
    await flushMicrotasks(6);
    assert.equal(runtime.getState().selectedProfileId, 'high_60');
  });

  it('B02: Tail-only buffered range near duration is NOT misclassified as full-loop buffered', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false }
    });
    const { videoEl } = env.elements;

    await bootLight30(env);
    // [0, 18.0] is unbuffered; only tail [18.0, 22.95] is present!
    videoEl.currentTime = 18.6;
    videoEl.dispatchEvent('timeupdate');
    videoEl._setBuffered([[18.0, 22.95]]);

    env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    env.advanceTime(320);
    env.runTimersMatching((t) => !t.repeat && t.ms === 320);
    await flushMicrotasks(10);

    assert.equal(env.getCapProbeCalls().length, 0, 'Tail-only buffer [[18.0, 22.95]] must NOT trigger capacity probe');

    // Even under 4g NetInfo with low ahead buffer near tail (ct=22.7, bufAhead=0.25s < 2.4s), must NOT upgrade!
    env.setConnection({ effectiveType: '4g', downlink: 12, rtt: 25, saveData: false });
    videoEl.currentTime = 22.7;
    videoEl.dispatchEvent('timeupdate');
    for (let i = 0; i < 6; i += 1) {
      env.advanceTime(CONTROLLER_INTERVAL_MS);
      env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    }
    await flushMicrotasks(6);
    assert.equal(runtime.getState().selectedProfileId, 'light_30', 'Tail-only partial buffer must block low-headroom upgrade');
  });

  it('B03: Two disjoint ranges with a central gap keep full-buffer false and preserve depletion monitoring', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false }
    });
    const { videoEl } = env.elements;

    await bootLight30(env);
    // Central gap [6.2, 14.0] is unbuffered despite final range ending at 22.95!
    videoEl.currentTime = 5.4;
    videoEl.dispatchEvent('timeupdate');
    videoEl._setBuffered([[0, 6.2], [14.0, 22.95]]);

    env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    env.advanceTime(320);
    env.runTimersMatching((t) => !t.repeat && t.ms === 320);
    await flushMicrotasks(10);

    assert.equal(env.getCapProbeCalls().length, 0, 'Disjoint buffer with central gap must NOT schedule capacity probe');

    // Draining toward the central gap (bufAhead = 0.8s -> 0.4s -> 0.2s) must trigger health warning, NOT stay suppressed!
    videoEl.currentTime = 5.4;
    env.runTimersMatching((t) => t.repeat && t.ms === BUFFER_SAMPLE_INTERVAL_MS);
    env.advanceTime(400);
    videoEl.currentTime = 5.8;
    env.runTimersMatching((t) => t.repeat && t.ms === BUFFER_SAMPLE_INTERVAL_MS);
    env.advanceTime(400);
    videoEl.currentTime = 6.0;
    env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);

    assert.notEqual(
      runtime.getState().healthState,
      'HEALTHY',
      'Depletion toward a central unbuffered gap must NOT be suppressed by false isLoopFullyBuffered'
    );
  });

  it('B04: Multiple adjacent ranges with negligible browser timestamp rounding differences coalesce cleanly', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false }
    });
    const { videoEl } = env.elements;

    await bootLight30(env);
    // Micro-seams of 30ms and 40ms (<= 50ms browser PTS/audio-frame rounding) across [0, 22.90]
    videoEl._setBuffered([[0, 7.50], [7.53, 15.10], [15.14, 22.90]]);
    // Position playhead 0.6s before the first micro-seam (5.25s..7.50s -> ct=6.9s, inside safe cut or bounded defer)
    videoEl.currentTime = 5.5;
    videoEl.dispatchEvent('timeupdate');

    env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    env.advanceTime(320);
    env.runTimersMatching((t) => !t.repeat && t.ms === 320);
    await flushMicrotasks(12);

    assert.equal(env.getCapProbeCalls().length, 1, 'Adjacent ranges with <=50ms rounding seams must qualify as full buffer');

    // Even when currentTime is 0.4s before the 7.50/7.53 micro-seam (ct = 7.1s -> bounded defer upgrade),
    // getBufferedAheadSec() must see across the coalesced seam (15.8s ahead, not 0.4s!) and stay HEALTHY
    videoEl.currentTime = 7.1;
    videoEl.dispatchEvent('timeupdate');
    env.advanceTime(400);
    env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    assert.equal(runtime.getState().healthState, 'HEALTHY');
  });

  it('B05: Small missing segment at loop start prevents full-buffer classification', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false }
    });
    const { videoEl } = env.elements;

    await bootLight30(env);
    // Missing initial 0.45s segment at loop start ([0, 0.45] unbuffered)
    videoEl.currentTime = 2.8;
    videoEl.dispatchEvent('timeupdate');
    videoEl._setBuffered([[0.45, 22.95]]);

    env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    env.advanceTime(320);
    env.runTimersMatching((t) => !t.repeat && t.ms === 320);
    await flushMicrotasks(10);

    assert.equal(env.getCapProbeCalls().length, 0, 'Missing 0.45s segment at loop start must block capacity probe');
    assert.equal(runtime.getState().selectedProfileId, 'light_30');
  });

  it('B06: Small missing segment at loop end prevents full-buffer classification', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false }
    });
    const { videoEl } = env.elements;

    await bootLight30(env);
    // Missing final 0.55s at loop end ([22.40, 22.95] unbuffered on 22.95s duration)
    videoEl.currentTime = 21.2;
    videoEl.dispatchEvent('timeupdate');
    videoEl._setBuffered([[0, 22.40]]);

    env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    env.advanceTime(320);
    env.runTimersMatching((t) => !t.repeat && t.ms === 320);
    await flushMicrotasks(10);

    assert.equal(env.getCapProbeCalls().length, 0, 'Missing 0.55s segment at loop end must NOT be treated as full buffer');

    // With only 1.2s buffered ahead (22.40 - 21.20 < 2.4s), upgrade must NOT proceed on partial tail
    env.setConnection({ effectiveType: '4g', downlink: 12, rtt: 25, saveData: false });
    for (let i = 0; i < 8; i += 1) {
      env.advanceTime(CONTROLLER_INTERVAL_MS);
      env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    }
    await flushMicrotasks(6);
    assert.equal(runtime.getState().selectedProfileId, 'light_30');
  });

  it('B07: TimeRanges with nonzero initial start from media edit-list offsets are accepted without unnecessary load()', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false }
    });
    const { videoEl, resilienceBtn } = env.elements;

    await bootLight30(env);
    // Typical H.264 B-frame CTS / AAC edit-list offset: start=0.067s, end=22.91s on duration=22.95s
    videoEl._setBuffered([[0.067, 22.91]]);
    videoEl.currentTime = 2.8;
    videoEl.dispatchEvent('timeupdate');

    // 1. Accepted as full-loop buffered for legitimate capacity probe
    env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    env.advanceTime(320);
    env.runTimersMatching((t) => !t.repeat && t.ms === 320);
    await flushMicrotasks(12);
    assert.equal(env.getCapProbeCalls().length, 1, '67ms edit-list offset on complete file must allow capacity probe');

    // 2. Recovering from STALLED_POSTER at t=0.02s (or near loop wrap t=22.5s) reuses buffer without videoEl.load()!
    enterStalledPoster(env, { time: 0.02, buffered: [[0.067, 0.4]] });
    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');
    videoEl.readyState = 4;
    videoEl._setBuffered([[0.067, 22.91]]);
    videoEl._resetMetrics();

    await resilienceBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks(8);
    assert.equal(videoEl._metrics.loadCalls, 0, 'Complete file with 67ms edit-list offset must reuse buffer without load()');
    assert.equal(runtime.getState().playbackState, 'ACTIVE');
  });

  it('B08: Invalid, empty, or shifting TimeRanges clear full-buffer status safely without throwing', async () => {
    const { env, runtime } = mountWithEnv({
      connection: null // Without NQE, getEffectiveObservedThroughputMbps relies on isLoopFullyBuffered for freshCapMbps
    });
    const { videoEl } = env.elements;

    await flushMicrotasks(12);
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);
    env.advanceTime(CAPACITY_PROBE_WARMUP_MS + 600);

    // Ensure we are on light_30 and first mark buffer genuinely full so freshCapMbps is recorded
    while (runtime.getState().selectedProfileId !== 'light_30') {
      env.advanceTime(5000);
      videoEl.dispatchEvent('waiting');
      env.advanceTime(2200);
      env.runTimersMatching((t) => !t.repeat && t.ms === 2200);
      await flushMicrotasks(6);
      videoEl.dispatchEvent('loadedmetadata');
      videoEl.dispatchEvent('playing');
      await flushMicrotasks(6);
    }

    env.advanceTime(12000);
    videoEl.currentTime = 2.8;
    videoEl.dispatchEvent('timeupdate');
    videoEl._setBuffered([[0, 22.95]]);
    env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    env.advanceTime(320);
    env.runTimersMatching((t) => !t.repeat && t.ms === 320);
    await flushMicrotasks(12);
    assert.equal(env.getCapProbeCalls().length, 1);

    // Now simulate shifting live TimeRanges that throws IndexSizeError mid-read, NaN duration, and empty [] buffer:
    // Pre-fix sampleBufferDynamics throws on shifting TimeRanges or leaves stale isLoopFullyBuffered=true on []!
    videoEl.duration = NaN;
    videoEl._setCustomBufferedFactory(() => ({
      get length() { return 2; },
      start(i) {
        if (i === 1) throw new RangeError('IndexSizeError: TimeRanges shifted');
        return 0;
      },
      end(i) {
        if (i === 1) throw new RangeError('IndexSizeError: TimeRanges shifted');
        return 22.95;
      }
    }));

    assert.doesNotThrow(() => {
      env.advanceTime(CONTROLLER_INTERVAL_MS);
      env.runTimersMatching((t) => t.repeat && t.ms === BUFFER_SAMPLE_INTERVAL_MS);
      env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    }, 'Shifting live TimeRanges must not throw unhandled IndexSizeError in buffer sampler or controller');

    videoEl.duration = 22.95;
    videoEl._setBuffered([]); // Empty buffer!
    for (let i = 0; i < 6; i += 1) {
      env.advanceTime(CONTROLLER_INTERVAL_MS);
      env.runTimersMatching((t) => t.repeat && t.ms === BUFFER_SAMPLE_INTERVAL_MS);
      env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    }
    await flushMicrotasks(6);

    assert.equal(
      runtime.getState().selectedProfileId,
      'light_30',
      'Evicted/empty/invalid TimeRanges must clear isLoopFullyBuffered and prevent stale upgrade'
    );
  });

  it('B09: Buffer state changing during a quality switch resets full-buffer status immediately', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '4g', downlink: 10, rtt: 30, saveData: false }
    });
    const { videoEl } = env.elements;

    // Boot high_60 and mark fully buffered [[0, 22.95]]
    await flushMicrotasks(12);
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);
    assert.equal(runtime.getState().selectedProfileId, 'high_60');
    videoEl._setBuffered([[0, 22.95]]);
    env.advanceTime(2500);
    env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);

    // Downgrade high_60 -> high_30 where new high_30 load starts with empty/tiny buffer [[4.0, 4.4]] (0.4s ahead < 2.4s)
    videoEl.currentTime = 4.0;
    videoEl.dispatchEvent('timeupdate');
    videoEl._setLoadBehavior((el) => {
      el.currentSrc = el.src;
      el.readyState = 3;
      el.duration = 22.95;
      el.videoWidth = 1920;
      el.videoHeight = 1080;
      el._setBuffered([[4.0, 5.1], [22.6, 22.95]]); // Browser header+tail Range probe on new rendition (gap [5.1, 22.6]!)
    });

    videoEl.dispatchEvent('waiting');
    env.advanceTime(2200);
    env.runTimersMatching((t) => !t.repeat && t.ms === 2200);
    await flushMicrotasks(6);
    assert.equal(runtime.getState().selectedProfileId, 'high_30');

    videoEl.dispatchEvent('loadedmetadata');
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(6);

    // Advance past upgrade cooldown while high_30 buffer is STILL empty [] (or 0.3s ahead):
    // If isLoopFullyBuffered stayed stale true from high_60, high_30 would falsely schedule capacity probe & upgrade!
    env.setConnection({ effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false });
    env.advanceTime(UPGRADE_COOLDOWN_AFTER_DOWNGRADE_MS + CAPACITY_PROBE_WARMUP_MS + 1000);
    videoEl.currentTime = 2.8;
    videoEl.dispatchEvent('timeupdate');
    env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    env.advanceTime(320);
    env.runTimersMatching((t) => !t.repeat && t.ms === 320);
    await flushMicrotasks(10);

    assert.equal(
      env.getCapProbeCalls().length,
      0,
      'Quality switch must clear isLoopFullyBuffered so unbuffered new rendition cannot trigger capacity probe'
    );
  });

  it('B10: Loop wrap with a genuine unbuffered gap blocks low-buffer wrap upgrade and forces reload on stall', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false }
    });
    const { videoEl, resilienceBtn } = env.elements;

    await bootLight30(env);

    // Playhead at loop-wrap window (ct = 22.65s on dur = 22.95s, only 0.30s left before wrap to 0.0s),
    // while [0.0, 16.0] is genuinely unbuffered (only [[16.0, 22.95]] is buffered)!
    videoEl.currentTime = 22.65;
    videoEl.dispatchEvent('timeupdate');
    videoEl._setBuffered([[16.0, 22.95]]);
    env.setConnection({ effectiveType: '4g', downlink: 12, rtt: 25, saveData: false });

    for (let i = 0; i < 6; i += 1) {
      env.advanceTime(CONTROLLER_INTERVAL_MS);
      env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    }
    await flushMicrotasks(6);
    assert.equal(
      runtime.getState().selectedProfileId,
      'light_30',
      'Loop wrap with unbuffered [0, 16.0] gap must NOT upgrade with only 0.30s ahead'
    );

    // If light_30 stalls at ct = 22.40s (0.55s before wrapping into unbuffered [0, 16.0]), recovery MUST reload!
    videoEl._setLoadBehavior(null);
    enterStalledPoster(env, { time: 22.40, buffered: [[16.0, 22.95]] });
    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');
    videoEl.readyState = 4;
    videoEl._setBuffered([[16.0, 22.95]]);
    videoEl._resetMetrics();

    await resilienceBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks(8);
    assert.equal(
      videoEl._metrics.loadCalls,
      1,
      'Recovery 0.55s from loop wrap with unbuffered [0, 16.0] loop start must reload instead of reusing into a gap'
    );
  });

  // =========================================================================
  // 03 — R05: RECOVERY EPISODE LIMITS (B11–B18)
  // =========================================================================

  it('B11: One short recoverable stall recovers cleanly via confirmation probes without unnecessary reload', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false }
    });
    const { videoEl } = env.elements;

    await bootLight30(env);
    enterStalledPoster(env, { time: 6.1, buffered: [[0, 6.4]] });
    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');

    videoEl.readyState = 4;
    videoEl._setBuffered([[0, 15.0]]);
    videoEl._resetMetrics();

    await runTwoHealthyRecoveryProbes(env, POSTER_PROBE_BACKOFF_SCHEDULE_MS[0]);

    assert.equal(env.getRecProbeCalls().length, 2);
    assert.equal(videoEl._metrics.loadCalls, 0);
    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(runtime.getState().fallbackState, 'NONE');
    assert.equal(videoEl.currentTime, 6.1);
  });

  it('B12: Repeated stalls without sustained playback cap automatic restarts and prevent infinite downloads', async () => {
    // Subcase A: 4G NetInfo reported while media stream persistently stalls after 1.5s without sustained playback
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false }
    });
    const { videoEl } = env.elements;

    await bootLight30(env);
    // Network reports 4g, yet video persistently stalls with unbuffered [] (requiring load() on every restart)
    env.setConnection({ effectiveType: '4g', downlink: 6.5, rtt: 40, saveData: false });

    videoEl._resetMetrics();

    for (let cycle = 0; cycle < POSTER_MAX_AUTO_RESTARTS_EPISODE; cycle += 1) {
      enterStalledPoster(env, { time: 4.0, buffered: [] });
      assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');

      for (let i = 0; i < UPGRADE_STABLE_SAMPLES_REQUIRED; i += 1) {
        env.advanceTime(CONTROLLER_INTERVAL_MS);
        env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
      }
      await flushMicrotasks(10);
      videoEl.dispatchEvent('loadedmetadata');
      videoEl.dispatchEvent('playing');
      await flushMicrotasks(6);
      assert.equal(runtime.getState().playbackState, 'ACTIVE');
      // Only 1.5s of playback before stalling again (NOT sustained healthy playback!)
      env.advanceTime(1500);
      videoEl.currentTime = 5.5;
      videoEl.dispatchEvent('timeupdate');
    }

    assert.equal(videoEl._metrics.loadCalls, POSTER_MAX_AUTO_RESTARTS_EPISODE);

    // 3rd stall in the same unrecovered episode: MUST stop automatic restarts (both NetInfo and probes)!
    enterStalledPoster(env, { time: 5.5, buffered: [] });
    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');
    videoEl._resetMetrics();

    for (let tick = 0; tick < 15; tick += 1) {
      env.advanceTime(CONTROLLER_INTERVAL_MS);
      env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
      env.runTimersMatching((t) => !t.repeat && !t.isRaf && t.ms !== 6500);
      await flushMicrotasks(6);
    }

    assert.equal(
      videoEl._metrics.loadCalls,
      0,
      `Must NOT exceed POSTER_MAX_AUTO_RESTARTS_EPISODE (${POSTER_MAX_AUTO_RESTARTS_EPISODE}) automatic restarts during persistent failure`
    );
    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');
  });

  it('B13: Repeated stalls spanning >14s wall-clock threshold without sustained healthy playback do NOT reset episode cap', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false }
    });
    const { videoEl } = env.elements;

    await bootLight30(env);
    videoEl._resetMetrics();

    // Auto-Restart #1 from STALLED_POSTER
    enterStalledPoster(env, { time: 4.0, buffered: [] });
    await runTwoHealthyRecoveryProbes(env, POSTER_PROBE_BACKOFF_SCHEDULE_MS[0]);
    videoEl.dispatchEvent('loadedmetadata');
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(6);
    assert.equal(videoEl._metrics.loadCalls, 1);

    // 19,000ms (> 14,000ms threshold!) of wall-clock elapses, but video only moved 1.2s before freezing/rebuffering!
    videoEl.currentTime = 5.2;
    videoEl.dispatchEvent('timeupdate');
    env.advanceTime(19000);

    // Stalls again -> Auto-Restart #2 (backoff = 4200 * 2 = 8400ms + 950ms)
    enterStalledPoster(env, { time: 5.2, buffered: [] });
    await runTwoHealthyRecoveryProbes(env, POSTER_PROBE_BACKOFF_SCHEDULE_MS[1] * 2);
    videoEl.dispatchEvent('loadedmetadata');
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(6);
    assert.equal(videoEl._metrics.loadCalls, 2);

    // Another 20,000ms (> 14,000ms!) of wall-clock elapses with only 0.8s media movement -> stalls a 3rd time!
    videoEl.currentTime = 6.0;
    videoEl.dispatchEvent('timeupdate');
    env.advanceTime(20000);
    enterStalledPoster(env, { time: 6.0, buffered: [] });

    const probesBeforeCap = env.getRecProbeCalls().length;
    videoEl._resetMetrics();

    // Run 20 controller ticks + any non-repeating timers across 30s: episode cap (2) MUST block 3rd restart!
    for (let i = 0; i < 20; i += 1) {
      env.advanceTime(1500);
      env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
      env.runTimersMatching((t) => !t.repeat && !t.isRaf && t.ms !== 6500);
      await flushMicrotasks(6);
    }

    assert.equal(
      env.getRecProbeCalls().length,
      probesBeforeCap,
      'Wall-clock >14s without sustained healthy playback must NOT reset episode restart counter'
    );
    assert.equal(videoEl._metrics.loadCalls, 0);
    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');
  });

  it('B14: Genuine sustained healthy playback graduates episode and permits recovery on a new independent stall', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false }
    });
    const { videoEl } = env.elements;

    await bootLight30(env);

    // Exhaust both auto-restarts in Episode 1 (4 probes total out of 8 session max), with 2nd restart succeeding!
    enterStalledPoster(env, { time: 4.0, buffered: [] });
    await runTwoHealthyRecoveryProbes(env, POSTER_PROBE_BACKOFF_SCHEDULE_MS[0]);
    videoEl.dispatchEvent('loadedmetadata');
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(6);

    // Immediate re-stall after 1s -> Auto-Restart #2
    env.advanceTime(1000);
    enterStalledPoster(env, { time: 4.5, buffered: [] });
    await runTwoHealthyRecoveryProbes(env, POSTER_PROBE_BACKOFF_SCHEDULE_MS[1] * 2);
    videoEl.dispatchEvent('loadedmetadata');
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(6);
    assert.equal(runtime.getState().playbackState, 'ACTIVE');

    // Simulate 16 seconds of genuine continuous, stall-free 1.0x playback advancing currentTime across loop wrap!
    videoEl.readyState = 4;
    videoEl._setBuffered([[0, 22.95]]);
    let ct = 14.0;
    videoEl.currentTime = ct;
    videoEl.dispatchEvent('timeupdate');
    for (let step = 0; step < 32; step += 1) {
      env.advanceTime(500);
      ct += 0.5;
      if (ct >= 22.95) ct -= 22.95;
      videoEl.currentTime = Number(ct.toFixed(2));
      videoEl.dispatchEvent('timeupdate');
      env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    }

    // Now a brand-new independent stall occurs -> Episode 1 graduated, so automatic probe recovery MUST run!
    enterStalledPoster(env, { time: 7.2, buffered: [[0, 7.5]] });
    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');
    videoEl.readyState = 4;
    videoEl._setBuffered([[0, 16.0]]);

    await runTwoHealthyRecoveryProbes(env, POSTER_PROBE_BACKOFF_SCHEDULE_MS[0]);
    assert.equal(
      runtime.getState().playbackState,
      'ACTIVE',
      'New independent stall after genuine sustained healthy playback must recover automatically'
    );
    assert.equal(runtime.getState().fallbackState, 'NONE');
  });

  it('B15: Manual Retry Film after automatic cap resets episode and recovers playback', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false }
    });
    const { videoEl, resilienceBtn, resilienceWrap } = env.elements;

    await bootLight30(env);

    // Exhaust 2 automatic restarts without sustained playback
    enterStalledPoster(env, { time: 3.0, buffered: [] });
    await runTwoHealthyRecoveryProbes(env, POSTER_PROBE_BACKOFF_SCHEDULE_MS[0]);
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);
    env.advanceTime(800);

    enterStalledPoster(env, { time: 3.4, buffered: [] });
    await runTwoHealthyRecoveryProbes(env, POSTER_PROBE_BACKOFF_SCHEDULE_MS[1] * 2);
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);
    env.advanceTime(800);

    enterStalledPoster(env, { time: 3.8, buffered: [] });
    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');
    assert.equal(resilienceWrap.hidden, false);

    // Manual Retry Film click recovers immediately
    videoEl.readyState = 4;
    videoEl._setBuffered([[0, 15.0]]);
    await resilienceBtn.dispatchEvent({ type: 'click' });
    videoEl.dispatchEvent('loadedmetadata');
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(6);

    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(runtime.getState().fallbackState, 'NONE');
    assert.equal(resilienceWrap.hidden, true);
  });

  it('B16: Network offline/online transitions during an exhausted episode do NOT bypass cap or trigger repeated downloads', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false }
    });
    const { videoEl, resilienceBtn, resilienceLabel } = env.elements;

    await bootLight30(env);

    // Exhaust 2 automatic restarts
    enterStalledPoster(env, { time: 4.0, buffered: [] });
    await runTwoHealthyRecoveryProbes(env, POSTER_PROBE_BACKOFF_SCHEDULE_MS[0]);
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);
    env.advanceTime(700);

    enterStalledPoster(env, { time: 4.3, buffered: [] });
    await runTwoHealthyRecoveryProbes(env, POSTER_PROBE_BACKOFF_SCHEDULE_MS[1] * 2);
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);
    env.advanceTime(700);

    enterStalledPoster(env, { time: 4.6, buffered: [] });
    videoEl.readyState = 1;
    videoEl._resetMetrics();
    const probeCountAtExhaustion = env.getRecProbeCalls().length;

    // Flaky network flaps offline -> online twice during the exhausted episode
    for (let flap = 0; flap < 2; flap += 1) {
      env.setOnline(false);
      env.window.dispatchEvent('offline');
      env.advanceTime(2000);
      env.setOnline(true);
      env.window.dispatchEvent('online');
      await flushMicrotasks(10);
      env.advanceTime(3000);
      env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
      env.runTimersMatching((t) => !t.repeat && !t.isRaf && t.ms !== 6500);
      await flushMicrotasks(8);
    }

    assert.equal(
      videoEl._metrics.loadCalls,
      0,
      'Offline/online flaps during an exhausted episode must NOT trigger automatic video reloads'
    );
    assert.equal(videoEl._metrics.playCalls, 0);
    assert.equal(env.getRecProbeCalls().length, probeCountAtExhaustion);
    assert.notEqual(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(resilienceLabel.textContent, 'Retry Film', 'Returning online must clear stale Offline pill prefix');

    // Manual Retry Film still works cleanly
    videoEl.readyState = 4;
    videoEl._setBuffered([[0, 15.0]]);
    await resilienceBtn.dispatchEvent({ type: 'click' });
    videoEl.dispatchEvent('loadedmetadata');
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(6);
    assert.equal(runtime.getState().playbackState, 'ACTIVE');
  });

  it('B17: Recovery success followed by immediate failure counts toward episode cap across outage and stall paths', async () => {
    let serverOutage = true;
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '4g', downlink: 10, rtt: 30, saveData: false },
      fetchImpl: async (_url, init) => {
        if (serverOutage) return { status: 503, headers: { get: () => null }, body: null };
        env.advanceTime(12);
        return createProbe206Response(POSTER_PROBE_RANGE_BYTES, init.signal, () => env.advanceTime(16));
      }
    });
    const { videoEl } = env.elements;

    await flushMicrotasks(12);
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);

    // 1. Outage #1 -> MEDIA_ERROR_POSTER (outageConfirmed: true)
    serverOutage = true;
    videoEl.error = { code: 2, message: 'MEDIA_ERR_NETWORK' };
    videoEl.dispatchEvent('error');
    await flushMicrotasks(14);
    assert.equal(runtime.getState().fallbackState, 'MEDIA_ERROR_POSTER');

    // Probes succeed -> Auto-Restart #1 reaches ACTIVE, then immediately fails 800ms later with 503 outage!
    serverOutage = false;
    await runTwoHealthyRecoveryProbes(env, POSTER_PROBE_BACKOFF_SCHEDULE_MS[0]);
    videoEl.dispatchEvent('loadedmetadata');
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(6);
    assert.equal(runtime.getState().playbackState, 'ACTIVE');

    env.advanceTime(800);
    serverOutage = true;
    videoEl.error = { code: 2, message: 'MEDIA_ERR_NETWORK' };
    videoEl.dispatchEvent('error');
    await flushMicrotasks(14);
    assert.equal(runtime.getState().fallbackState, 'MEDIA_ERROR_POSTER');

    // Probes succeed again -> Auto-Restart #2 reaches ACTIVE, then immediately fails 900ms later with 503 outage!
    serverOutage = false;
    await runTwoHealthyRecoveryProbes(env, POSTER_PROBE_BACKOFF_SCHEDULE_MS[1] * 2);
    videoEl.dispatchEvent('loadedmetadata');
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(6);
    assert.equal(runtime.getState().playbackState, 'ACTIVE');

    env.advanceTime(900);
    serverOutage = true;
    videoEl.error = { code: 2, message: 'MEDIA_ERR_NETWORK' };
    videoEl.dispatchEvent('error');
    await flushMicrotasks(14);
    assert.equal(runtime.getState().fallbackState, 'MEDIA_ERROR_POSTER');

    // Even when probes become healthy again, episode cap (2) is reached -> NO 3rd automatic outage restart!
    serverOutage = false;
    videoEl._resetMetrics();
    const recProbesAtCap = env.getRecProbeCalls().length;
    for (let i = 0; i < 12; i += 1) {
      env.advanceTime(2000);
      env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
      env.runTimersMatching((t) => !t.repeat && !t.isRaf && t.ms !== 6500);
      await flushMicrotasks(8);
    }

    assert.equal(
      videoEl._metrics.loadCalls,
      0,
      'Confirmed 503 outage re-entry after immediate post-recovery failure must NOT reset posterRestartAttemptsEpisode'
    );
    assert.equal(env.getRecProbeCalls().length, recProbesAtCap);
  });

  it('B18: Hidden tab, offscreen pause, and destroy() cancel probes and do not accrue fake healthy playback time', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false }
    });
    const { videoEl } = env.elements;

    await bootLight30(env);

    // Auto-Restart #1
    enterStalledPoster(env, { time: 4.0, buffered: [] });
    await runTwoHealthyRecoveryProbes(env, POSTER_PROBE_BACKOFF_SCHEDULE_MS[0]);
    videoEl.dispatchEvent('loadedmetadata');
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(6);

    // Tab hidden for 25 seconds (> 14s!) + offscreen for 10 seconds -> must NOT count as healthy playback!
    env.setHidden(true);
    env.document.dispatchEvent('visibilitychange');
    env.advanceTime(25000);
    env.setHidden(false);
    env.setOnScreen(false);
    env.document.dispatchEvent('visibilitychange');
    runtime.refresh();
    env.advanceTime(10000);
    env.setOnScreen(true);
    runtime.refresh();
    await flushMicrotasks(6);

    // Stalls immediately on resume -> Auto-Restart #2
    enterStalledPoster(env, { time: 4.2, buffered: [] });
    await runTwoHealthyRecoveryProbes(env, POSTER_PROBE_BACKOFF_SCHEDULE_MS[1] * 2);
    videoEl.dispatchEvent('loadedmetadata');
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(6);

    // Stalls immediately again -> Episode MUST be capped at 2 (hidden/offscreen time did NOT graduate Episode 1!)
    env.advanceTime(500);
    enterStalledPoster(env, { time: 4.4, buffered: [] });
    videoEl._resetMetrics();
    for (let i = 0; i < 8; i += 1) {
      env.advanceTime(1500);
      env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
      env.runTimersMatching((t) => !t.repeat && !t.isRaf && t.ms !== 6500);
      await flushMicrotasks(6);
    }
    assert.equal(videoEl._metrics.loadCalls, 0, 'Hidden/offscreen duration must NOT graduate an unconfirmed recovery episode');

    // destroy() clears every remaining timer synchronously
    runtime.destroy();
    assert.equal(env.getTimerCount(), 0);
    assert.equal(runtime.getState().destroyed, true);
  });
});
