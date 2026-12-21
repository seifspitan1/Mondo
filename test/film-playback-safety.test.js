/**
 * MONDO — Batch 03-D Behavioral Reproduction & Regression Suite:
 * Playback Safety & Async Consistency (D-03 & R12)
 *
 * Covers required behavioral scenarios D01–D16 with deterministic clocks,
 * controlled play()/load() promises, and explicit state assertions.
 */

import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { createCleanMorphRuntime } from '../public/js/features/film/film-playback-engine.js';
import {
  QUALITY_PROFILES,
  SOUND_PREF_KEY,
  BASE_SOUND_VOLUME,
  BUFFER_SAMPLE_INTERVAL_MS,
  CONTROLLER_INTERVAL_MS,
  PROLONGED_STALL_MS,
  POSTER_PROBE_CONFIRM_DELAY_MS,
  POSTER_PROBE_BACKOFF_SCHEDULE_MS,
  POSTER_PROBE_RANGE_BYTES,
  POSTER_MAX_AUTO_RESTARTS_EPISODE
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
    buffered: { get() { return makeTimeRanges(_buffered); } }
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

  el.play = async () => { metrics.playCalls += 1; return playBehavior(el); };
  el.pause = () => { metrics.pauseCalls += 1; _paused = true; };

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
  const manualControlsWrap = reg(createMockElement('div', 'lcm-manual-controls'));
  manualControlsWrap.hidden = true;
  const manualPlayBtn = reg(createMockElement('button', 'lcm-manual-play-btn'));
  const manualPlayIcon = reg(createMockElement('svg', 'lcm-manual-play-icon'));
  const manualPlayLabel = reg(createMockElement('span', 'lcm-manual-play-label'));
  const manualStatusEl = reg(createMockElement('p', 'lcm-manual-status'));
  manualControlsWrap.appendChild(manualStatusEl);
  manualControlsWrap.appendChild(manualPlayBtn);
  manualPlayBtn.appendChild(manualPlayIcon);
  manualPlayBtn.appendChild(manualPlayLabel);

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
  stickyEl.appendChild(manualControlsWrap);
  fallbackWrap.appendChild(fallbackBtn);
  resilienceWrap.appendChild(resilienceBtn);
  resilienceBtn.appendChild(resilienceLabel);
  sceneEl.appendChild(stickyEl);
  bodyEl.appendChild(headerEl);
  bodyEl.appendChild(sceneEl);

  let _hidden = Boolean(hidden);
  let _onLine = Boolean(onLine);
  let _reducedMotion = Boolean(reducedMotion);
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
        get matches() { return String(q).includes('prefers-reduced-motion') ? _reducedMotion : false; },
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
  const wrappedFetch = async (url, init = {}) => {
    const rec = { url: String(url), init };
    fetchCalls.push(rec);
    if (fetchImpl) return fetchImpl(url, init, rec);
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
    localStorage: localStore,
    sessionStorage: sessionStore,
    elements: {
      videoEl, sceneEl, stickyEl, soundBtn,
      fallbackWrap, fallbackBtn, resilienceWrap, resilienceBtn, resilienceLabel, posterUnderlayEl,
      manualControlsWrap, manualPlayBtn, manualPlayIcon, manualPlayLabel, manualStatusEl
    },
    setReducedMotion(val) {
      _reducedMotion = Boolean(val);
      mqEvents.dispatchEvent({ type: 'change', matches: _reducedMotion });
    },
    advanceTime(ms) { clockMs += ms; },
    getRecProbeCalls() { return fetchCalls.filter((c) => c.url.includes('cmfl_probe=')); },
    setOnScreen(val) { stickyEl._setRect({ top: val ? 0 : -2000 }); },
    setHidden(val) { _hidden = Boolean(val); },
    setOnline(val) { _onLine = Boolean(val); },
    setConnection(next) { if (connObj) Object.assign(connObj, next); },
    triggerIo() {
      for (const io of ioInstances) if (!io.disconnected) io.cb([]);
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

describe('MONDO Batch 03-D — Playback Safety & Async Consistency (D-03 & R12)', () => {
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

  async function bootBlockedOnAutoplay({
    connection = { effectiveType: '4g', downlink: 10, rtt: 30, saveData: false },
    savedSoundPref = null,
    initialVolume = null
  } = {}) {
    const env = setupFilmEnv({ connection, savedSoundPref });
    const { videoEl } = env.elements;
    if (initialVolume !== null) videoEl.volume = initialVolume;

    videoEl._setPlayBehavior(async () => {
      const err = new Error('Autoplay policy blocked');
      err.name = 'NotAllowedError';
      throw err;
    });

    const runtime = createCleanMorphRuntime({ root: env.root });
    activeCleanup = () => {
      runtime.destroy();
      env.cleanup();
    };
    await flushMicrotasks(12);
    return { env, runtime };
  }

  it('D01: Normal fallback Play click succeeds and dismisses fallback overlay only after confirmation', async () => {
    const { env, runtime } = await bootBlockedOnAutoplay();
    const { videoEl, fallbackWrap, fallbackBtn, soundBtn } = env.elements;

    assert.equal(runtime.getState().playbackState, 'AUTOPLAY_BLOCKED');
    assert.equal(fallbackWrap.hidden, false);

    const deferredPlay = createDeferred();
    videoEl._setPlayBehavior(async () => {
      await deferredPlay.promise;
      videoEl.paused = false;
    });
    videoEl._resetMetrics();

    const clickPromise = fallbackBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks(4);

    // Fallback overlay MUST remain visible while play() is still pending
    assert.equal(fallbackWrap.hidden, false);
    assert.notEqual(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(videoEl._metrics.loadCalls, 0, 'Fallback click with loaded source must NOT trigger reload');

    deferredPlay.resolve();
    await clickPromise;
    await flushMicrotasks(6);

    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(runtime.getState().fallbackState, 'NONE');
    assert.equal(fallbackWrap.hidden, true);
    assert.equal(videoEl.muted, false);
    assert.equal(soundBtn.getAttribute('data-sound-state'), 'on');
    assert.equal(videoEl._metrics.playCalls, 1);
  });

  it('D02: NotAllowedError on fallback Play follows guarded audio fallback policy without unbounded retries', async () => {
    // Subcase A: unmuted NotAllowedError falls back once to muted play() and succeeds
    {
      const { env, runtime } = await bootBlockedOnAutoplay();
      const { videoEl, fallbackBtn, fallbackWrap } = env.elements;

      videoEl._setPlayBehavior(async (el) => {
        if (!el.muted) {
          const err = new Error('Unmuted blocked');
          err.name = 'NotAllowedError';
          throw err;
        }
        el.paused = false;
      });
      videoEl._resetMetrics();

      await fallbackBtn.dispatchEvent({ type: 'click' });
      await flushMicrotasks(6);

      assert.equal(videoEl._metrics.playCalls, 2, 'Should try unmuted once then muted once');
      assert.equal(videoEl.muted, true);
      assert.equal(runtime.getState().playbackState, 'ACTIVE');
      assert.equal(fallbackWrap.hidden, true);
      activeCleanup();
      activeCleanup = null;
    }

    // Subcase B: both unmuted & muted throw NotAllowedError -> remains AUTOPLAY_BLOCKED with fallback UI visible
    {
      const { env, runtime } = await bootBlockedOnAutoplay();
      const { videoEl, fallbackBtn, fallbackWrap } = env.elements;

      videoEl._resetMetrics();
      await fallbackBtn.dispatchEvent({ type: 'click' });
      await flushMicrotasks(6);

      assert.equal(videoEl._metrics.playCalls, 2, 'Must stop after 2 blocked attempts (no unbounded retry loop)');
      assert.equal(runtime.getState().playbackState, 'AUTOPLAY_BLOCKED');
      assert.equal(fallbackWrap.hidden, false);
    }
  });

  it('D03: Generic play rejection on fallback click displays recoverable Retry Film UI without false ACTIVE state', async () => {
    const { env, runtime } = await bootBlockedOnAutoplay();
    const { videoEl, fallbackBtn, fallbackWrap, resilienceWrap, resilienceLabel, sceneEl } = env.elements;

    videoEl._setPlayBehavior(async () => {
      const err = new Error('Media playback failed');
      err.name = 'NotSupportedError';
      throw err;
    });
    videoEl._resetMetrics();

    await fallbackBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks(8);

    assert.equal(videoEl._metrics.playCalls, 1, 'Non-NotAllowedError rejection must not blindly retry muted play()');
    assert.notEqual(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');
    assert.equal(sceneEl.classList.contains('is-poster-fallback'), true);
    assert.equal(resilienceWrap.hidden, false);
    assert.equal(resilienceLabel.textContent, 'Retry Film');
    assert.equal(fallbackWrap.hidden, true);
  });

  it('D04: Tab hidden while fallback play() is pending invalidates activation and pauses media', async () => {
    const { env, runtime } = await bootBlockedOnAutoplay();
    const { videoEl, fallbackBtn, fallbackWrap } = env.elements;

    const deferredPlay = createDeferred();
    videoEl._setPlayBehavior(async () => {
      await deferredPlay.promise;
      videoEl.paused = false;
    });

    const clickPromise = fallbackBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks(4);

    env.setHidden(true);
    env.document.dispatchEvent('visibilitychange');

    deferredPlay.resolve();
    await clickPromise;
    await flushMicrotasks(8);

    assert.notEqual(runtime.getState().playbackState, 'ACTIVE', 'Hidden tab must prevent ACTIVE state on stale play() resolve');
    assert.equal(videoEl.paused, true, 'Media must stay paused when tab hid during pending play()');
    assert.equal(fallbackWrap.hidden, false);
  });

  it('D05: Film scrolled offscreen while fallback play() is pending prevents activation and pauses media', async () => {
    const { env, runtime } = await bootBlockedOnAutoplay();
    const { videoEl, fallbackBtn, fallbackWrap } = env.elements;

    const deferredPlay = createDeferred();
    videoEl._setPlayBehavior(async () => {
      await deferredPlay.promise;
      videoEl.paused = false;
    });

    const clickPromise = fallbackBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks(4);

    env.setOnScreen(false);
    env.triggerIo();

    deferredPlay.resolve();
    await clickPromise;
    await flushMicrotasks(8);

    assert.notEqual(runtime.getState().playbackState, 'ACTIVE', 'Offscreen viewport must prevent ACTIVE transition');
    assert.equal(videoEl.paused, true, 'Media must pause when scrolled offscreen mid-play()');
    assert.equal(fallbackWrap.hidden, false);
  });

  it('D06: destroy() during pending fallback play() prevents any DOM, storage, or state mutation', async () => {
    const { env, runtime } = await bootBlockedOnAutoplay();
    const { videoEl, fallbackBtn, fallbackWrap } = env.elements;

    const deferredPlay = createDeferred();
    videoEl._setPlayBehavior(async () => {
      await deferredPlay.promise;
      videoEl.paused = false;
    });

    const clickPromise = fallbackBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks(4);

    runtime.destroy();
    const hiddenBefore = fallbackWrap.hidden;
    const prefBefore = env.localStorage.getItem(SOUND_PREF_KEY);
    videoEl._resetMetrics();

    deferredPlay.resolve();
    await clickPromise;
    await flushMicrotasks(8);

    assert.equal(runtime.getState().destroyed, true);
    assert.notEqual(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(fallbackWrap.hidden, hiddenBefore);
    assert.equal(env.localStorage.getItem(SOUND_PREF_KEY), prefBefore);
    assert.equal(videoEl._metrics.playCalls, 0);
  });

  it('D07: Quality switch supersedes pending fallback play() without stale rejection or confirmation corruption', async () => {
    const { env, runtime } = await bootBlockedOnAutoplay({
      connection: { effectiveType: '4g', downlink: 10, rtt: 30, saveData: false }
    });
    const { videoEl, fallbackBtn } = env.elements;
    videoEl.readyState = 1; // Pending initial metadata/frame before startup watchdog fires

    const staleClickPlay = createDeferred();
    let callNum = 0;
    videoEl._setPlayBehavior(async () => {
      callNum += 1;
      if (callNum === 1) {
        await staleClickPlay.promise;
        const err = new Error('Superseded unmuted block');
        err.name = 'NotAllowedError';
        throw err;
      }
      videoEl.paused = false;
    });
    videoEl._resetMetrics();

    // Start fallbackBtn click (awaiting staleClickPlay)
    const staleClickPromise = fallbackBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks(4);
    assert.equal(videoEl._metrics.playCalls, 1);

    // Startup watchdog fires while still waiting for first frame -> downgrades to sustainable lower tier (high_30)
    env.advanceTime(2500);
    env.runTimersMatching((t) => !t.repeat && t.ms === 2500);
    await flushMicrotasks(6);
    assert.equal(runtime.getState().selectedProfileId, 'high_30');
    assert.equal(videoEl._metrics.srcAssignments[0], QUALITY_PROFILES.high_30.src);

    // Settle stale NotAllowedError rejection from superseded fallback click:
    // MUST NOT retry muted play() or stomp switchProfile!
    const callsBeforeStaleReject = videoEl._metrics.playCalls;
    staleClickPlay.resolve();
    await staleClickPromise;
    await flushMicrotasks(6);

    assert.equal(
      videoEl._metrics.playCalls,
      callsBeforeStaleReject,
      'Stale rejected fallback play() after quality switch must NOT trigger muted retry'
    );
    assert.equal(runtime.getState().selectedProfileId, 'high_30');
  });

  it('D08: Recovery cancellation invalidates stale fallback play() completion', async () => {
    const { env, runtime } = await bootBlockedOnAutoplay();
    const { videoEl, fallbackBtn, resilienceWrap } = env.elements;
    videoEl.readyState = 2; // < 3 when connection drops offline

    const deferredPlay = createDeferred();
    videoEl._setPlayBehavior(async () => {
      await deferredPlay.promise;
      videoEl.paused = false;
    });

    const staleClickPromise = fallbackBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks(4);

    // Trigger recovery cancellation via offline state while fallback play() is still pending
    env.setOnline(false);
    env.window.dispatchEvent('offline');
    await flushMicrotasks(4);
    assert.equal(runtime.getState().fallbackState, 'OFFLINE_POSTER');

    // Stale fallback play() resolves after cancellation -> must NOT overwrite poster/OFFLINE_POSTER!
    deferredPlay.resolve();
    await staleClickPromise;
    await flushMicrotasks(8);

    assert.notEqual(runtime.getState().playbackState, 'ACTIVE', 'Cancelled fallback play() must NOT become ACTIVE');
    assert.equal(runtime.getState().fallbackState, 'OFFLINE_POSTER');
    assert.equal(resilienceWrap.hidden, false);
    assert.equal(videoEl.paused, true);
  });

  it('D09: Rapid repeated fallback and Retry clicks coalesce without duplicate playback calls', async () => {
    const { env, runtime } = await bootBlockedOnAutoplay();
    const { videoEl, fallbackBtn, resilienceBtn, fallbackWrap } = env.elements;

    const deferredPlay = createDeferred();
    videoEl._setPlayBehavior(async () => {
      await deferredPlay.promise;
      videoEl.paused = false;
    });
    videoEl._resetMetrics();

    const p1 = fallbackBtn.dispatchEvent({ type: 'click' });
    const p2 = fallbackBtn.dispatchEvent({ type: 'click' });
    const p3 = fallbackBtn.dispatchEvent({ type: 'click' });
    const p4 = resilienceBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks(6);

    assert.equal(videoEl._metrics.playCalls, 1, 'Rapid repeated clicks must coalesce onto a single play() attempt');
    assert.equal(videoEl._metrics.loadCalls, 0);

    deferredPlay.resolve();
    await Promise.all([p1, p2, p3, p4]);
    await flushMicrotasks(6);

    assert.equal(videoEl._metrics.playCalls, 1);
    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(fallbackWrap.hidden, true);
  });

  it('D10: Audio preference, custom volume, loop, and preserved timestamp remain accurate through fallback click', async () => {
    // Subcase A: Explicit savedSoundPref='muted' + custom volume 0.64 + preserved timestamp 7.4s
    {
      const { env, runtime } = await bootBlockedOnAutoplay({
        savedSoundPref: 'muted',
        initialVolume: 0.64
      });
      const { videoEl, fallbackBtn } = env.elements;

      // Advance clock & set preserved timestamp on paused video
      videoEl.currentTime = 7.4;
      videoEl.dispatchEvent('timeupdate');
      videoEl.loop = false;
      videoEl.volume = 0.64;

      videoEl._setPlayBehavior(async (el) => { el.paused = false; });
      videoEl._resetMetrics();

      await fallbackBtn.dispatchEvent({ type: 'click' });
      await flushMicrotasks(6);

      assert.equal(runtime.getState().playbackState, 'ACTIVE');
      assert.equal(videoEl.muted, true, 'Explicit savedSoundPref="muted" must stay muted on fallback click');
      assert.equal(videoEl.volume, 0.64, 'Custom volume 0.64 must not be overwritten by default 0.88');
      assert.equal(videoEl.loop, true, 'Loop must be enforced true');
      assert.equal(videoEl.currentTime, 7.4, 'Preserved timestamp must stay accurate');
      assert.equal(env.localStorage.getItem(SOUND_PREF_KEY), 'muted');

      activeCleanup();
      activeCleanup = null;
    }

    // Subcase B: savedSoundPref='on' + custom volume 0.52 -> preserves 0.52 (does NOT reset to 0.88)
    {
      const { env, runtime } = await bootBlockedOnAutoplay({
        savedSoundPref: 'on',
        initialVolume: 0.52
      });
      const { videoEl, fallbackBtn } = env.elements;
      videoEl.volume = 0.52;
      videoEl._setPlayBehavior(async (el) => { el.paused = false; });

      await fallbackBtn.dispatchEvent({ type: 'click' });
      await flushMicrotasks(6);

      assert.equal(runtime.getState().playbackState, 'ACTIVE');
      assert.equal(videoEl.muted, false);
      assert.equal(videoEl.volume, 0.52, 'Saved volume 0.52 must be preserved instead of reset to BASE_SOUND_VOLUME (0.88)');
      assert.equal(BASE_SOUND_VOLUME, 0.88);
    }
  });

  it('D11: Initial metadata seek (applyInitSeek) updates lastSeekTs so transient seek waiting is protected', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '4g', downlink: 10, rtt: 30, saveData: false },
      fetchImpl: async () => createProbe206Response()
    });
    const { videoEl, resilienceBtn } = env.elements;

    await flushMicrotasks(12);
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);
    assert.equal(runtime.getState().selectedProfileId, 'high_60');

    // Force an unbuffered reload recovery at t=8.5s (triggering applyInitSeek on loadedmetadata)
    videoEl.currentTime = 8.5;
    videoEl.dispatchEvent('timeupdate');
    env.setOnline(false);
    videoEl.readyState = 1;
    videoEl._setBuffered([]);
    env.window.dispatchEvent('offline');
    await flushMicrotasks(4);

    // Return online and trigger Retry Film reload with metadata loaded + delayed seek waiting!
    env.setOnline(true);
    env.advanceTime(1000);
    await resilienceBtn.dispatchEvent({ type: 'click' });
    videoEl.dispatchEvent('loadedmetadata'); // applyInitSeek seeks to 8.5s and must set lastSeekTs = now!
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);

    assert.equal(videoEl.currentTime, 8.5);
    assert.equal(runtime.getState().selectedProfileId, 'high_60');

    // Dispatch transient seek-induced 'waiting' 200ms (< 450ms) after applyInitSeek, then advance 2200ms:
    // Because lastSeekTs recorded the legitimate init seek, this transient waiting must NOT arm prolonged-stall downgrade!
    env.advanceTime(200);
    videoEl._resetMetrics();
    videoEl.dispatchEvent('waiting');
    env.advanceTime(PROLONGED_STALL_MS + 100);
    env.runTimersMatching((t) => !t.repeat && t.ms === PROLONGED_STALL_MS);
    await flushMicrotasks(6);

    assert.equal(
      runtime.getState().selectedProfileId,
      'high_60',
      'Transient waiting 200ms after applyInitSeek must be protected by lastSeekTs without downgrading'
    );
    assert.equal(videoEl._metrics.loadCalls, 0);
  });

  it('D12: Quality switch and rollback seeks preserve exact timestamp safeguards', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false }
    });
    const { videoEl } = env.elements;

    await flushMicrotasks(12);
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);
    assert.equal(runtime.getState().selectedProfileId, 'light_30');

    // Prepare upgrade light_30 -> high_60 at t = 8.35s that stalls metadata and rolls back
    videoEl.currentTime = 8.35;
    videoEl.dispatchEvent('timeupdate');
    videoEl._setBuffered([[0, 22.95]]);
    env.advanceTime(3000);

    env.setConnection({ effectiveType: '4g', downlink: 12, rtt: 30, saveData: false });
    env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
    env.advanceTime(320);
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

    // Timeout rolls back to light_30; metadata fires seek to 8.35s + sets lastSeekTs
    videoEl._setLoadBehavior(null);
    env.advanceTime(2800);
    env.runTimersMatching((t) => !t.repeat && t.ms === 2800);
    await flushMicrotasks(6);
    assert.equal(runtime.getState().selectedProfileId, 'light_30');

    videoEl.dispatchEvent('loadedmetadata');
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(6);
    assert.equal(videoEl.currentTime, 8.35);

    // Waiting 200ms after rollback seek must NOT falsely trigger STALLED_POSTER via seek safeguard!
    env.advanceTime(200);
    videoEl.dispatchEvent('waiting');
    env.advanceTime(3200);
    env.runTimersMatching((t) => !t.repeat && t.ms === 3200);
    assert.equal(runtime.getState().fallbackState, 'NONE');
    assert.equal(runtime.getState().playbackState, 'ACTIVE');
  });

  it('D13: Seek-induced buffer changes during init/resume seek do not cause false network downgrades', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '4g', downlink: 10, rtt: 30, saveData: false }
    });
    const { videoEl } = env.elements;

    await flushMicrotasks(12);
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);
    assert.equal(runtime.getState().selectedProfileId, 'high_60');

    // Simulate healthy playback with large buffered-ahead (~18s at ct=1.0s)
    videoEl.currentTime = 1.0;
    videoEl._setBuffered([[0, 19.0]]);
    env.advanceTime(BUFFER_SAMPLE_INTERVAL_MS);
    env.runTimersMatching((t) => t.repeat && t.ms === BUFFER_SAMPLE_INTERVAL_MS);
    env.advanceTime(BUFFER_SAMPLE_INTERVAL_MS);
    env.runTimersMatching((t) => t.repeat && t.ms === BUFFER_SAMPLE_INTERVAL_MS);

    // Pause in background tab while preserved timestamp drifted slightly by 1.2s (<= 2.2s jump threshold!),
    // so only lastSeekTs (< 550ms) protects sampleBufferDynamics when resuming with smaller post-seek buffer ahead!
    env.setHidden(true);
    env.document.dispatchEvent('visibilitychange');
    env.advanceTime(1000);
    // Simulate currentTime reset to 0 while paused, with preserved target 1.2s and newly allocated range [0, 3.0]
    videoEl.currentTime = 0;
    videoEl._setBuffered([[0, 3.0]]);
    env.setHidden(false);
    env.document.dispatchEvent('visibilitychange');
    await flushMicrotasks(6);
    assert.equal(videoEl.currentTime, 1.0);

    // Buffer sampler runs at +300ms (< 550ms seek window) while ct shifted 1.0->2.0 (diff < 2.2s) and bufAhead is 1.0s << prev 18s:
    // MUST treat as seek re-baseline, NOT negative buffer slope -> healthState stays HEALTHY!
    env.advanceTime(300);
    videoEl.currentTime = 2.0;
    env.runTimersMatching((t) => t.repeat && t.ms === BUFFER_SAMPLE_INTERVAL_MS);
    env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);

    assert.equal(runtime.getState().healthState, 'HEALTHY', 'Seek-induced buffer delta within 550ms must not mark unhealthy');
    assert.equal(runtime.getState().selectedProfileId, 'high_60');
  });

  it('D14: Real stalls remain detectable once the legitimate seek guard expires', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '4g', downlink: 10, rtt: 30, saveData: false }
    });
    const { videoEl, resilienceBtn } = env.elements;

    await flushMicrotasks(12);
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);

    // Reload recovery at 8.5s triggering applyInitSeek
    videoEl.currentTime = 8.5;
    videoEl.dispatchEvent('timeupdate');
    env.setOnline(false);
    videoEl.readyState = 1;
    videoEl._setBuffered([]);
    env.window.dispatchEvent('offline');
    await flushMicrotasks(4);

    env.setOnline(true);
    await resilienceBtn.dispatchEvent({ type: 'click' });
    videoEl.dispatchEvent('loadedmetadata');
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);

    // Advance past BOTH seek guard windows (450ms waiting / 550ms buffer sampler)
    env.advanceTime(800);
    videoEl._resetMetrics();
    videoEl.dispatchEvent('waiting');
    env.advanceTime(PROLONGED_STALL_MS);
    env.runTimersMatching((t) => !t.repeat && t.ms === PROLONGED_STALL_MS);
    await flushMicrotasks(6);

    assert.equal(
      runtime.getState().selectedProfileId,
      'high_30',
      'Real prolonged stall after seek guard expiration MUST downgrade normally'
    );
    assert.equal(videoEl._metrics.loadCalls, 1);
  });

  it('D15: Batch 01 buffer preservation remains intact alongside Batch 03-D guards', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false }
    });
    const { videoEl, resilienceBtn } = env.elements;

    await flushMicrotasks(12);
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);

    videoEl.currentTime = 6.5;
    videoEl.dispatchEvent('timeupdate');
    videoEl._setBuffered([[0, 6.7]]);
    videoEl.dispatchEvent('waiting');
    env.advanceTime(3200);
    env.runTimersMatching((t) => !t.repeat && t.ms === 3200);
    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');

    videoEl.readyState = 4;
    videoEl._setBuffered([[0, 14.0]]);
    videoEl._resetMetrics();
    await resilienceBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks(6);

    assert.equal(videoEl._metrics.loadCalls, 0);
    assert.equal(videoEl._metrics.playCalls, 1);
    assert.equal(runtime.getState().playbackState, 'ACTIVE');
    assert.equal(videoEl.currentTime, 6.5);
  });

  it('D16: Batch 03-C recovery episode caps remain enforced alongside Batch 03-D fixes', async () => {
    const { env, runtime } = mountWithEnv({
      connection: { effectiveType: '3g', downlink: 1.8, rtt: 110, saveData: false }
    });
    const { videoEl } = env.elements;

    await flushMicrotasks(12);
    videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);

    for (let attempt = 0; attempt < POSTER_MAX_AUTO_RESTARTS_EPISODE; attempt += 1) {
      env.advanceTime(900);
      videoEl.currentTime = 4.0 + attempt * 0.4;
      videoEl.dispatchEvent('timeupdate');
      videoEl._setBuffered([]);
      videoEl.dispatchEvent('waiting');
      env.advanceTime(3200);
      env.runTimersMatching((t) => !t.repeat && t.ms === 3200);

      const firstDelay = attempt === 0 ? POSTER_PROBE_BACKOFF_SCHEDULE_MS[0] : POSTER_PROBE_BACKOFF_SCHEDULE_MS[1] * 2;
      env.advanceTime(firstDelay);
      env.runTimersMatching((t) => !t.repeat && !t.isRaf && t.ms !== 6500);
      await flushMicrotasks(12);
      env.advanceTime(POSTER_PROBE_CONFIRM_DELAY_MS);
      env.runTimersMatching((t) => !t.repeat && t.ms === POSTER_PROBE_CONFIRM_DELAY_MS);
      await flushMicrotasks(12);
      videoEl.dispatchEvent('loadedmetadata');
      videoEl.dispatchEvent('playing');
      await flushMicrotasks(6);
    }

    env.advanceTime(700);
    videoEl._setBuffered([]);
    videoEl.dispatchEvent('waiting');
    env.advanceTime(3200);
    env.runTimersMatching((t) => !t.repeat && t.ms === 3200);
    videoEl._resetMetrics();
    const probesAtCap = env.getRecProbeCalls().length;

    for (let i = 0; i < 10; i += 1) {
      env.advanceTime(1500);
      env.runTimersMatching((t) => t.repeat && t.ms === CONTROLLER_INTERVAL_MS);
      env.runTimersMatching((t) => !t.repeat && !t.isRaf && t.ms !== 6500);
      await flushMicrotasks(6);
    }

    assert.equal(videoEl._metrics.loadCalls, 0);
    assert.equal(env.getRecProbeCalls().length, probesAtCap);
    assert.equal(runtime.getState().fallbackState, 'STALLED_POSTER');
  });

  // P09-FIX-B: Reduced-Motion Manual Video Playback Contract
  it('RM-01: starts IDLE with zero media requests, static poster, and manual control visible', async () => {
    const { env, runtime } = mountWithEnv({
      reducedMotion: true,
      connection: { effectiveType: '3g', downlink: 1.35, rtt: 150, saveData: false }
    });
    await flushMicrotasks(8);
    const st = runtime.getState();
    assert.equal(st.reducedMotion, true);
    assert.equal(st.manualPlaybackState, 'IDLE');
    assert.equal(env.elements.videoEl._metrics.loadCalls, 0);
    assert.equal(env.elements.videoEl._metrics.playCalls, 0);
    assert.equal(env.elements.videoEl.hasAttribute('src'), false);
    assert.equal(env.elements.manualControlsWrap.hidden, false);
    assert.equal(env.elements.manualPlayLabel.textContent, 'Play showreel');
    assert.equal(env.elements.soundBtn.classList.contains('is-hidden'), true);
    assert.equal(env.getRecProbeCalls().length, 0);
  });

  it('RM-02: explicit activation transitions IDLE -> LOADING -> PLAYING muted and ignores rapid duplicate clicks', async () => {
    const deferredPlay = createDeferred();
    const { env, runtime } = mountWithEnv({
      reducedMotion: true,
      connection: { effectiveType: '4g', downlink: 10, rtt: 30, saveData: false }
    });
    env.elements.videoEl.play = () => {
      env.elements.videoEl._metrics.playCalls += 1;
      env.elements.videoEl.paused = false;
      return deferredPlay.promise;
    };
    await flushMicrotasks(6);

    const p1 = env.elements.manualPlayBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks(6);
    assert.equal(runtime.getState().manualPlaybackState, 'LOADING');
    assert.equal(env.elements.manualPlayBtn.getAttribute('aria-busy'), 'true');
    assert.equal(env.elements.manualPlayBtn.getAttribute('aria-disabled'), 'true');
    assert.equal(env.elements.videoEl._metrics.loadCalls, 1);

    // Rapid duplicate click while LOADING must be ignored (no duplicate download/play)
    env.elements.manualPlayBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks(4);
    assert.equal(env.elements.videoEl._metrics.loadCalls, 1);
    assert.equal(env.elements.videoEl._metrics.playCalls, 1);

    deferredPlay.resolve();
    await flushMicrotasks(8);
    void p1;
    assert.equal(runtime.getState().manualPlaybackState, 'PLAYING');
    assert.equal(env.elements.videoEl.muted, true);
    assert.equal(env.elements.manualPlayLabel.textContent, 'Pause');
    assert.equal(env.elements.soundBtn.classList.contains('is-manual-visible'), true);
    assert.equal(env.localStorage.getItem(SOUND_PREF_KEY), null);
    assert.equal(env.sessionStorage.getItem(SOUND_PREF_KEY), null);
    assert.equal(env.getRecProbeCalls().length, 0);
  });

  it('RM-03: 3G connection (1.35 Mbps) selects LIGHT_30 on manual activation with zero probes', async () => {
    const { env, runtime } = mountWithEnv({
      reducedMotion: true,
      connection: { effectiveType: '3g', downlink: 1.35, rtt: 150, saveData: false }
    });
    await flushMicrotasks(6);
    env.elements.manualPlayBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks(12);
    assert.equal(runtime.getState().manualPlaybackState, 'PLAYING');
    assert.equal(runtime.getState().selectedProfileId, 'light_30');
    assert.equal(env.elements.videoEl.src, QUALITY_PROFILES.light_30.src);
    assert.equal(env.getRecProbeCalls().length, 0);
  });

  it('RM-04: Save-Data warns on first click with zero downloads and streams LIGHT_30 on explicit second click', async () => {
    const { env, runtime } = mountWithEnv({
      reducedMotion: true,
      connection: { effectiveType: '4g', downlink: 10, rtt: 30, saveData: true }
    });
    await flushMicrotasks(6);
    env.elements.manualPlayBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks(8);
    assert.equal(runtime.getState().manualPlaybackState, 'FAILED');
    assert.equal(runtime.getState().manualFailureReason, 'SAVE_DATA');
    assert.equal(env.elements.videoEl._metrics.loadCalls, 0);
    assert.equal(env.elements.manualPlayLabel.textContent, 'Play (2.7 MiB)');

    env.elements.manualPlayBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks(12);
    assert.equal(runtime.getState().manualPlaybackState, 'PLAYING');
    assert.equal(runtime.getState().selectedProfileId, 'light_30');
    assert.equal(env.elements.videoEl._metrics.loadCalls, 1);
  });

  it('RM-05: PAUSE resists visibility/online callbacks and RESUME does not reload source', async () => {
    const { env, runtime } = mountWithEnv({ reducedMotion: true });
    await flushMicrotasks(6);
    env.elements.manualPlayBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks(12);
    assert.equal(runtime.getState().manualPlaybackState, 'PLAYING');

    env.elements.videoEl.currentTime = 4.2;
    env.elements.manualPlayBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks(4);
    assert.equal(runtime.getState().manualPlaybackState, 'PAUSED');
    assert.equal(env.elements.manualPlayLabel.textContent, 'Resume');
    assert.equal(env.elements.videoEl.paused, true);

    env.setHidden(true);
    env.document.dispatchEvent('visibilitychange');
    env.setHidden(false);
    env.document.dispatchEvent('visibilitychange');
    env.window.dispatchEvent('online');
    await flushMicrotasks(6);
    assert.equal(runtime.getState().manualPlaybackState, 'PAUSED');
    assert.equal(env.elements.videoEl.paused, true);

    const loadsBeforeResume = env.elements.videoEl._metrics.loadCalls;
    env.elements.manualPlayBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks(8);
    assert.equal(runtime.getState().manualPlaybackState, 'PLAYING');
    assert.equal(env.elements.videoEl._metrics.loadCalls, loadsBeforeResume);
  });

  it('RM-06: play rejection, offline, and media error transition to FAILED with poster restored and explicit retry', async () => {
    const { env, runtime } = mountWithEnv({ reducedMotion: true });
    await flushMicrotasks(6);

    // NotAllowedError rejection
    const origPlay = env.elements.videoEl.play;
    env.elements.videoEl.play = async () => {
      const err = new Error('Blocked');
      err.name = 'NotAllowedError';
      throw err;
    };
    env.elements.manualPlayBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks(10);
    assert.equal(runtime.getState().manualPlaybackState, 'FAILED');
    assert.equal(runtime.getState().manualFailureReason, 'NOT_ALLOWED');
    assert.equal(env.elements.manualPlayLabel.textContent, 'Retry showreel');
    assert.equal(env.elements.posterUnderlayEl.style.opacity, '1');

    // Retry succeeds
    env.elements.videoEl.play = origPlay;
    env.elements.manualPlayBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks(12);
    assert.equal(runtime.getState().manualPlaybackState, 'PLAYING');

    // Media error restores poster and clears source
    env.elements.videoEl.dispatchEvent('error');
    await flushMicrotasks(4);
    assert.equal(runtime.getState().manualPlaybackState, 'FAILED');
    assert.equal(env.elements.videoEl.hasAttribute('src'), false);
    assert.equal(env.elements.posterUnderlayEl.style.opacity, '1');

    // Offline click refuses video load
    env.setOnline(false);
    const loadsBeforeOffline = env.elements.videoEl._metrics.loadCalls;
    env.elements.manualPlayBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks(8);
    assert.equal(runtime.getState().manualFailureReason, 'OFFLINE');
    assert.equal(env.elements.videoEl._metrics.loadCalls, loadsBeforeOffline);
  });

  it('RM-07: live prefers-reduced-motion switch stops automatic motion and clears source', async () => {
    const { env, runtime } = mountWithEnv({ reducedMotion: false });
    await flushMicrotasks(12);
    env.elements.videoEl.dispatchEvent('playing');
    await flushMicrotasks(4);
    assert.equal(runtime.getState().playbackState, 'ACTIVE');

    env.setReducedMotion(true);
    await flushMicrotasks(6);
    assert.equal(runtime.getState().reducedMotion, true);
    assert.equal(runtime.getState().manualPlaybackState, 'IDLE');
    assert.equal(env.elements.videoEl.hasAttribute('src'), false);
    assert.equal(env.elements.videoEl.paused, true);
    assert.equal(env.elements.manualControlsWrap.hidden, false);
    assert.equal(env.elements.soundBtn.classList.contains('is-hidden'), true);
  });

  it('RM-08: destroy() during LOADING cancels cleanly and ignores stale play resolution', async () => {
    const deferredPlay = createDeferred();
    const { env, runtime } = mountWithEnv({ reducedMotion: true });
    env.elements.videoEl.play = () => {
      env.elements.videoEl._metrics.playCalls += 1;
      env.elements.videoEl.paused = false;
      return deferredPlay.promise;
    };
    await flushMicrotasks(6);

    env.elements.manualPlayBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks(6);
    assert.equal(runtime.getState().manualPlaybackState, 'LOADING');

    runtime.destroy();
    deferredPlay.resolve();
    await flushMicrotasks(8);
    assert.equal(runtime.getState().destroyed, true);
    assert.equal(env.elements.videoEl.paused, true);
    assert.equal(env.elements.videoEl.hasAttribute('src'), false);
  });
});
