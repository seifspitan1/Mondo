/**
 * MONDO — Clean Morph Production Adaptive Playback & Reliability Engine
 * Faithfully preserves Clean Morph — Final Reliability R1 runtime behavior
 * (Quality-First startup, capacity & decode adaptation, strict HTTP 206 Range
 * validation, bounded F-01-4 HTTP 503 outage confirmation, sound/timestamp
 * persistence, visibility & accessibility guards, and Decision D1 Intro gate).
 */

import {
  SOUND_PREF_KEY,
  POSTER_FRAME0_URL,
  POSTER_REDUCED_MOTION_URL,
  BASE_SOUND_VOLUME,
  BUFFER_SAMPLE_INTERVAL_MS,
  CONTROLLER_INTERVAL_MS,
  WARMUP_MS,
  HEALTH_WINDOW_MS,
  MIN_WINDOW_FRAMES,
  SUSTAINED_DROP_PCT,
  MIN_WINDOW_DROPPED,
  MIN_60FPS_ACHIEVED,
  DOWNGRADE_COOLDOWN_MS,
  UPGRADE_COOLDOWN_AFTER_DOWNGRADE_MS,
  UPGRADE_COOLDOWN_AFTER_UPGRADE_MS,
  FAILED_UPGRADE_BACKOFF_MS,
  REBUFFER_WINDOW_MS,
  POST_RECOVERY_STALL_LOCKOUT_MS,
  POST_RECOVERY_SETTLE_GRACE_MS,
  PRE_IMPROVEMENT_SETTLE_MS,
  PROLONGED_STALL_MS,
  UPGRADE_STABLE_SAMPLES_REQUIRED,
  UPGRADE_BITRATE_HEADROOM,
  MIN_BUFFER_FOR_UPGRADE_SEC,
  MAX_AUTO_SWITCHES_PER_SESSION,
  SAFEPOINT_MAX_DEFER_MS,
  LOOP_TAIL_DEFER_SEC,
  BALANCED_30_MIN_SUSTAIN_MBPS,
  BUF_VEL_WARMUP_MS,
  BUF_VEL_CONFIRMED_AGE_MS,
  BUF_VEL_CONFIRMED_SAMPLES,
  PROBE_MAX_BYTES,
  PROBE_MIN_VALID_BYTES,
  POSTER_PROBE_RANGE_BYTES,
  POSTER_PROBE_BACKOFF_SCHEDULE_MS,
  POSTER_PROBE_CONFIRM_DELAY_MS,
  POSTER_PROBE_MIN_MBPS,
  POSTER_PROBE_MAX_CONSECUTIVE,
  POSTER_PROBE_MAX_SESSION_TOTAL,
  POSTER_MAX_AUTO_RESTARTS_EPISODE,
  CAPACITY_PROBE_RANGE_BYTES,
  CAPACITY_PROBE_WARMUP_MS,
  CAPACITY_PROBE_TTL_MS,
  CAPACITY_PROBE_MAX_SESSION,
  CAPACITY_PROBE_BACKOFF_SCHEDULE_MS,
  OUTAGE_PROBE_RANGE_BYTES,
  OUTAGE_PROBE_TIMEOUT_MS,
  OUTAGE_CONFIRM_MIN_503_RENDITIONS,
  MIN_RES_BYTES_FOR_TP,
  MIN_RES_DUR_MS,
  SAFE_CUT_WINDOWS,
  HIGH_MOTION_HOLD,
  QUALITY_PROFILES,
  PROFILE_RANK,
  GLYPH_MUTED_SVG,
  GLYPH_ACTIVE_SVG,
  VIS_MIN_PX,
  VIS_MIN_AREA_RATIO,
  clamp,
  lerp,
  isReducedMotion,
  readSavedSoundPreference,
  saveSoundPreference,
  minTierId
} from './film-profiles.js';
import {
  resolveCleanMorphElements,
  createMorphAndVisibilityController
} from './film-morph-and-visibility.js';

class ProbeRejectError extends Error {
  constructor(code, detail, { httpStatus = null, observedBytes = 0 } = {}) {
    super(detail || code);
    this.name = 'ProbeRejectError';
    this.code = code;
    this.httpStatus = httpStatus;
    this.observedBytes = observedBytes;
  }
}

function parseContentRangeHeader(rawHeader) {
  if (!rawHeader || typeof rawHeader !== 'string') {
    return { valid: false, reason: 'MISSING_CONTENT_RANGE' };
  }
  const m = rawHeader.trim().match(/^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i);
  if (!m) {
    return { valid: false, reason: 'MALFORMED_CONTENT_RANGE' };
  }
  const start = Number(m[1]);
  const end = Number(m[2]);
  const total = m[3] === '*' ? null : Number(m[3]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start !== 0 || end < start) {
    return { valid: false, reason: 'INVALID_RANGE_OFFSETS' };
  }
  if (total !== null && (!Number.isSafeInteger(total) || total <= end)) {
    return { valid: false, reason: 'INVALID_RANGE_TOTAL' };
  }
  return { valid: true, start, end, total, span: (end - start) + 1 };
}

function validateRangeResponseHeaders(resp, expectedMaxBytes, minValidBytes) {
  if (!resp || resp.status !== 206) {
    const code = resp && resp.status === 200 ? 'HTTP_200_RANGE_IGNORED' : `HTTP_${resp ? resp.status : 'ERR'}`;
    return { ok: false, code, reason: `Expected HTTP 206 Partial Content, got HTTP ${resp ? resp.status : 'none'}` };
  }
  const crRaw = resp.headers ? resp.headers.get('content-range') : null;
  const cr = parseContentRangeHeader(crRaw);
  if (!cr.valid) {
    return { ok: false, code: cr.reason, reason: `Invalid Content-Range (${crRaw || 'missing'})` };
  }
  if (cr.span > expectedMaxBytes || cr.span < minValidBytes) {
    return {
      ok: false,
      code: cr.span > expectedMaxBytes ? 'OVERSIZED_CONTENT_RANGE' : 'UNDERSIZED_CONTENT_RANGE',
      reason: `Content-Range span ${cr.span} outside [${minValidBytes}, ${expectedMaxBytes}]`
    };
  }
  const clRaw = resp.headers ? resp.headers.get('content-length') : null;
  if (clRaw !== null && clRaw !== '') {
    if (!/^\d+$/.test(clRaw.trim())) {
      return { ok: false, code: 'MALFORMED_CONTENT_LENGTH', reason: `Invalid Content-Length (${clRaw})` };
    }
    const contentLength = Number(clRaw.trim());
    if (!Number.isSafeInteger(contentLength) || contentLength !== cr.span || contentLength > expectedMaxBytes) {
      return {
        ok: false,
        code: contentLength > expectedMaxBytes ? 'OVERSIZED_CONTENT_LENGTH' : 'MISMATCHED_CONTENT_LENGTH',
        reason: `Content-Length ${contentLength} != Content-Range span ${cr.span}`
      };
    }
  } else if (cr.total === null) {
    return { ok: false, code: 'UNBOUNDED_206_RESPONSE', reason: 'Content-Range total=* without Content-Length' };
  }
  return { ok: true, cr };
}

async function abortRangeResponseStream(resp, ctrl, abortReason) {
  try {
    if (resp && resp.body && typeof resp.body.cancel === 'function') {
      await resp.body.cancel(abortReason);
    }
  } catch { /* ignore */ }
  try {
    ctrl.abort(abortReason);
  } catch { /* ignore */ }
}

function measureRangeProbeTiming(probeUrl, t0, tHeaders, tStreamEnd) {
  const resolvedUrl = new URL(probeUrl, window.location.href);
  const isCrossOrigin = resolvedUrl.origin !== window.location.origin;
  const wallTotalMs = Math.max(0.5, tStreamEnd - t0);
  const wallBodyMs = Math.max(0.5, tStreamEnd - tHeaders);
  const headerLatencyMs = Math.max(0.5, tHeaders - t0);

  let latest = null;
  try {
    const entries = performance.getEntriesByName(resolvedUrl.href);
    latest = entries.length ? entries[entries.length - 1] : null;
  } catch { /* ignore */ }

  const transferSize = latest && typeof latest.transferSize === 'number' ? latest.transferSize : null;
  const encodedBodySize = latest && typeof latest.encodedBodySize === 'number' ? latest.encodedBodySize : null;
  const responseStart = latest && typeof latest.responseStart === 'number' ? latest.responseStart : 0;
  const requestStart = latest && typeof latest.requestStart === 'number' ? latest.requestStart : 0;
  const responseEnd = latest && typeof latest.responseEnd === 'number' ? latest.responseEnd : 0;
  const resBodyMs = (responseStart > 0 && responseEnd >= responseStart)
    ? Math.max(1, responseEnd - responseStart)
    : null;
  const measuredRttMs = (requestStart > 0 && responseStart >= requestStart)
    ? Math.max(0.5, responseStart - requestStart)
    : headerLatencyMs;

  const isSameOriginCacheHit = !isCrossOrigin && (transferSize === 0 || wallTotalMs < 1.2);
  const isCorsTaoCacheHit = isCrossOrigin && transferSize === 0 && (encodedBodySize || 0) > 0;
  if (isSameOriginCacheHit || isCorsTaoCacheHit || (isCrossOrigin && wallTotalMs < 0.6)) {
    return { cachedReject: true, timingSource: 'CACHED', effectiveMs: wallTotalMs, headerLatencyMs: measuredRttMs };
  }

  const corsTaoOmitted = isCrossOrigin && (!latest || (transferSize === 0 && responseStart === 0 && (encodedBodySize || 0) === 0));
  if (corsTaoOmitted) {
    return {
      cachedReject: false,
      timingSource: 'WALL_CLOCK_CORS',
      effectiveMs: Math.max(6, wallBodyMs),
      headerLatencyMs: measuredRttMs
    };
  }

  return {
    cachedReject: false,
    timingSource: resBodyMs !== null ? 'RESOURCE_TIMING' : 'WALL_CLOCK',
    effectiveMs: Math.max(6, resBodyMs ?? wallBodyMs),
    headerLatencyMs: measuredRttMs
  };
}

async function waitForResourceTimingEntry(href) {
  try {
    if (performance.getEntriesByName(href).length) return;
    await new Promise((resolve) => window.setTimeout(resolve, 15));
  } catch { /* ignore */ }
}

async function runBoundedRangeProbe({
  probeUrl,
  ctrl,
  expectedMaxBytes = PROBE_MAX_BYTES,
  minValidBytes = PROBE_MIN_VALID_BYTES,
  allowCachedTiming = false
}) {
  const resolved = new URL(probeUrl, window.location.href);
  const isCrossOrigin = resolved.origin !== window.location.origin;
  const t0 = performance.now();
  const resp = await fetch(resolved.href, {
    method: 'GET',
    mode: isCrossOrigin ? 'cors' : 'same-origin',
    credentials: 'omit',
    cache: 'no-store',
    headers: { Range: `bytes=0-${expectedMaxBytes - 1}` },
    signal: ctrl.signal
  });
  const tHeaders = performance.now();

  const headerCheck = validateRangeResponseHeaders(resp, expectedMaxBytes, minValidBytes);
  if (!headerCheck.ok) {
    await abortRangeResponseStream(resp, ctrl, headerCheck.code);
    throw new ProbeRejectError(headerCheck.code, headerCheck.reason, { httpStatus: resp.status });
  }

  if (!resp.body || typeof resp.body.getReader !== 'function') {
    await abortRangeResponseStream(resp, ctrl, 'READABLESTREAM_UNAVAILABLE');
    throw new ProbeRejectError('READABLESTREAM_UNAVAILABLE', 'ReadableStream reader unavailable; refused unbounded fallback', {
      httpStatus: resp.status
    });
  }

  const reader = resp.body.getReader();
  const maxAllowed = Math.min(expectedMaxBytes, headerCheck.cr.span);
  let receivedBytes = 0;
  let readerClosedCleanly = false;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        readerClosedCleanly = true;
        break;
      }
      const chunkLen = value ? value.byteLength : 0;
      receivedBytes += chunkLen;
      if (receivedBytes > maxAllowed) {
        try { await reader.cancel('OVERSIZED_BODY'); } catch { /* ignore */ }
        try { ctrl.abort('OVERSIZED_BODY'); } catch { /* ignore */ }
        throw new ProbeRejectError('OVERSIZED_BODY', `Stream exceeded ${maxAllowed}B limit at ${receivedBytes}B`, {
          httpStatus: resp.status,
          observedBytes: receivedBytes
        });
      }
    }
  } finally {
    if (!readerClosedCleanly) {
      try { await reader.cancel('STREAM_ABORTED'); } catch { /* ignore */ }
    }
    try { reader.releaseLock(); } catch { /* ignore */ }
  }

  const tStreamEnd = performance.now();
  if (receivedBytes < headerCheck.cr.span || receivedBytes < minValidBytes) {
    throw new ProbeRejectError('TRUNCATED_BODY', `Stream ended early (${receivedBytes}B < ${headerCheck.cr.span}B)`, {
      httpStatus: resp.status,
      observedBytes: receivedBytes
    });
  }

  await waitForResourceTimingEntry(resolved.href);
  const timing = measureRangeProbeTiming(resolved.href, t0, tHeaders, tStreamEnd);
  if (timing.cachedReject && !allowCachedTiming) {
    throw new ProbeRejectError('PROBE_CACHED_REJECT', 'Cached probe response rejected', {
      httpStatus: resp.status,
      observedBytes: receivedBytes
    });
  }

  const estMbps = Number(clamp((receivedBytes * 8) / (timing.effectiveMs / 1000) / 1_000_000, 0.05, 45).toFixed(2));
  return {
    httpStatus: resp.status,
    bytes: receivedBytes,
    estMbps,
    headerLatencyMs: Number(timing.headerLatencyMs.toFixed(1)),
    effectiveMs: Number(timing.effectiveMs.toFixed(1)),
    timingSource: timing.timingSource
  };
}

/**
 * Mounts the Clean Morph production runtime strictly when the full required Hero
 * film DOM exists in `root`. Returns an inactive handle when absent (Batch 02).
 *
 * @param {object} [options]
 * @param {Document|HTMLElement} [options.root=document]
 * @returns {object}
 */
export function createCleanMorphRuntime({ root = typeof document !== 'undefined' ? document : null } = {}) {
  const elements = resolveCleanMorphElements(root);
  if (!elements) {
    return {
      mounted: false,
      active: false,
      refresh() {},
      destroy() {}
    };
  }

  const {
    headerEl,
    sceneEl,
    stickyEl,
    slotEl,
    posterUnderlayEl,
    videoEl,
    switchBridgeCanvas,
    soundBtn,
    fallbackWrap,
    fallbackBtn,
    resilienceWrap,
    resilienceBtn,
    resilienceLabel
  } = elements;

  const RM = isReducedMotion();
  const docEl = root.documentElement || (typeof document !== 'undefined' ? document.documentElement : null);
  if (docEl && docEl.classList) {
    docEl.classList.toggle('is-reduced-motion', RM);
  }

  if (RM) {
    videoEl.poster = POSTER_REDUCED_MOTION_URL;
    if (posterUnderlayEl) posterUnderlayEl.src = POSTER_REDUCED_MOTION_URL;
  } else {
    if (!videoEl.getAttribute('poster')) videoEl.poster = POSTER_FRAME0_URL;
  }

  let destroyed = false;
  let bootInitiated = false;
  let pendingBootOnVisible = false;
  let awaitingDeepLinkScroll = false;
  let deepLinkSettleTimer = 0;
  let removeDeepLinkListeners = null;
  let introObserver = null;

  let savedSoundPref = readSavedSoundPreference();
  let playbackState = RM ? 'REDUCED_MOTION_PAUSED' : 'BOOTING';
  let fallbackState = 'NONE';
  let healthState = 'HEALTHY';

  let selectedProfileId = null;
  let targetCandidateId = null;
  let userPosterPreference = false;

  let networkCap = null;
  let decoderCap = null;
  let displayCeiling = 'high_60';
  let networkCapSource = 'none';
  let nqeAdvisoryOverridden = false;
  let mc60Result = null;
  let mc30Result = null;

  let totalSwitchCount = 0;
  let latestSwitchDirection = 'none';
  let lastSwitchTs = -UPGRADE_COOLDOWN_AFTER_UPGRADE_MS;
  let lastSwitchKind = 'none';
  let decoderDegradeStreak = 0;
  let warmupBaselined = false;
  let avgSwitchDelaySec = 0.75;
  let failedUpgradeBackoffUntil = {};

  let bootPerfNow = performance.now();
  let upgradeStableCount = 0;
  let posterRecoverStableCount = 0;
  let lastNetworkImproveTs = -1;
  let pendingUpgradeDeferredAt = 0;

  let prevSampledBufAhead = null;
  let prevSampledCt = 0;
  let prevSampleTs = 0;
  let bufferNetSlope = 0;
  let bufferDepletionRate = 0;
  let predictedTimeToEmptySec = null;
  let negativeSlopeStreak = 0;
  let isLoopFullyBuffered = false;

  let lastPreImprovementStallResolvedTs = -1;
  let lastPostImprovementStallTs = -1;
  let stallTimestamps = [];
  let activeWaitStartMs = null;
  let startupWaitConfirmTimer = 0;
  let rebufferCount = 0;

  let throughputEpochTs = 0;
  let observedResourceMbps = null;
  let observedBufferMbps = null;
  let bufferSampleCount = 0;
  let lastBufEnd = 0;
  let lastBufSampleTs = 0;
  let lastBufVelocityTs = 0;
  let bufVelWindowEnd = 0;
  let bufVelWindowTs = 0;
  let loadStartPerfMs = 0;
  let lastProgressPerfMs = 0;
  let lastBufGrowthPerfMs = 0;

  // STALLED_POSTER bounded recovery state
  let wasUnmutedBeforeStall = false;
  let recoveryProbeCount = 0;
  let recoveryProbeTimer = 0;
  let activeRecoveryAbortCtrl = null;
  let posterEpisodeProbeFailures = 0;
  let posterConsecutiveGoodProbes = 0;
  let posterRestartAttemptsEpisode = 0;
  let lastAutoRestartAtMs = 0;

  // Buffered capacity reassessment state
  let capacityProbeCount = 0;
  let lastCapacityProbeMbps = null;
  let lastCapacityProbeLatencyMs = null;
  let lastCapacityProbeAtMs = 0;
  let capacityProbeTimer = 0;
  let activeCapacityAbortCtrl = null;
  let capacityProbeBackoffUntil = 0;
  let capacityProbeConsecLow = 0;
  let capacityProbeState = 'IDLE';

  // F-01-4 HTTP 503 outage confirmation state
  let outageCheckInFlight = false;
  let outageCheckSeq = 0;
  let activeOutageAbortCtrl = null;
  let outageProbeTimer = 0;
  let outageProbeCount = 0;
  let originOutageRecoveryEligible = false;
  let deferredMediaErrorProfileId = null;

  let startupWatchdogTimer = 0;
  let rebufferWatchdogTimer = 0;
  let upgradeRollbackTimer = 0;
  let deferredEvalTimer = 0;
  let bufferSamplerTimer = 0;
  let controllerTimer = 0;

  // Visibility adapter state
  let isFilmOnScreen = !RM && !document.hidden;
  let pausedByScrollHide = false;
  let pausedByTabHide = false;
  let lastPreservedTimestamp = 0;

  let firstPlayingMs = null;
  let activePlayStartMs = 0;
  let hasDecodedFirstFrame = false;
  let isSwitchingQuality = false;
  let lastSwitchSeq = 0;
  let activeUpgradeAbortFn = null;
  let lastSeekTs = -1000;

  let winStartMs = 0;
  let winStartTotalFrames = 0;
  let winStartDroppedFrames = 0;
  let rvfcTimestamps = [];
  let rvfcHandle = 0;
  let liveMeasuredFps = null;

  function clearAllPendingTimeouts() {
    clearWatchdogs();
    if (upgradeRollbackTimer) { clearTimeout(upgradeRollbackTimer); upgradeRollbackTimer = 0; }
    if (startupWaitConfirmTimer) { clearTimeout(startupWaitConfirmTimer); startupWaitConfirmTimer = 0; }
    if (deferredEvalTimer) { clearTimeout(deferredEvalTimer); deferredEvalTimer = 0; }
    if (bufferSamplerTimer) { clearInterval(bufferSamplerTimer); bufferSamplerTimer = 0; }
    if (controllerTimer) { clearInterval(controllerTimer); controllerTimer = 0; }
    if (deepLinkSettleTimer) { clearTimeout(deepLinkSettleTimer); deepLinkSettleTimer = 0; }
    if (removeDeepLinkListeners) { removeDeepLinkListeners(); removeDeepLinkListeners = null; }
  }

  function clearDeepLinkDeferredGuard() {
    awaitingDeepLinkScroll = false;
    if (deepLinkSettleTimer) {
      clearTimeout(deepLinkSettleTimer);
      deepLinkSettleTimer = 0;
    }
    if (removeDeepLinkListeners) {
      removeDeepLinkListeners();
      removeDeepLinkListeners = null;
    }
  }

  function hasPendingDownstreamHashNavigation() {
    if (RM || typeof window === 'undefined' || !sceneEl || !stickyEl || !slotEl) return false;
    const rawHash = window.location?.hash || '';
    if (!rawHash || rawHash === '#') return false;

    let id = rawHash.slice(1);
    try {
      id = decodeURIComponent(id);
    } catch { /* keep raw slice if malformed */ }
    if (!id || id.toLowerCase() === 'top') return false;

    let targetEl = root.getElementById ? root.getElementById(id) : null;
    if (!targetEl && root.querySelector) {
      try {
        if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
          targetEl = root.querySelector(`#${CSS.escape(id)}`);
        }
      } catch { /* ignore invalid selector */ }
      if (!targetEl) {
        try {
          targetEl = root.querySelector(`[name="${id.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"]`);
        } catch { /* ignore invalid selector */ }
      }
    }
    if (!targetEl) return false;
    if (targetEl === sceneEl || (typeof sceneEl.contains === 'function' && sceneEl.contains(targetEl))) {
      return false;
    }

    const vw = window.innerWidth || docEl?.clientWidth || 1440;
    const vh = window.innerHeight || docEl?.clientHeight || 900;
    const curY = window.scrollY ?? window.pageYOffset ?? 0;
    const hdrH = headerEl
      ? (headerEl.offsetHeight || headerEl.getBoundingClientRect().height || (vw <= 820 ? 73 : 87))
      : (vw <= 820 ? 73 : 87);
    const clearance = vw <= 820 ? 20 : 28;
    const vis = (targetEl.querySelector && targetEl.querySelector('.eyebrow, .section-heading, h1, h2, h3')) || targetEl;
    const targetDocTop = vis.getBoundingClientRect().top + curY;
    const docScrollHeight = Math.max(docEl?.scrollHeight || 0, root.body?.scrollHeight || 0);
    const maxScrollY = Math.max(0, docScrollHeight - vh);
    const estDestY = clamp(Math.round(targetDocTop - hdrH - clearance), 0, maxScrollY);

    const sceneRect = sceneEl.getBoundingClientRect();
    const stickyRect = stickyEl.getBoundingClientRect();
    const slotRect = slotEl.getBoundingClientRect();
    const stickyH = stickyRect.height || vh;
    const sceneBottomDoc = sceneRect.top + curY + (sceneEl.offsetHeight || sceneRect.height || 0);
    const clampedStickyTop = Math.min(0, sceneBottomDoc - stickyH - estDestY);

    const slotW = slotRect.width;
    const slotH = (slotW * 9) / 16 || slotRect.height;
    const projLeft = stickyRect.left + (slotRect.left - stickyRect.left);
    const projTop = clampedStickyTop + (slotRect.top - stickyRect.top);
    const projVisW = Math.max(0, Math.min(projLeft + slotW, vw) - Math.max(projLeft, 0));
    const projVisH = Math.max(0, Math.min(projTop + slotH, vh) - Math.max(projTop, 0));
    const projRatio = (projVisW * projVisH) / Math.max(1, slotW * slotH);

    return !(projVisW >= VIS_MIN_PX && projVisH >= VIS_MIN_PX && projRatio >= VIS_MIN_AREA_RATIO);
  }

  function scheduleDeferredEvaluation() {
    if (destroyed || deferredEvalTimer) return;
    deferredEvalTimer = window.setTimeout(() => {
      deferredEvalTimer = 0;
      if (!destroyed) evaluateHealthAndAdaptation();
    }, 120);
  }

  function readNetworkHints() {
    const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection || null;
    if (!conn) {
      return {
        available: false,
        saveData: false,
        effectiveType: null,
        downlink: null,
        rtt: null,
        online: navigator.onLine !== false
      };
    }
    const saveData = Boolean(conn.saveData);
    const effectiveType = conn.effectiveType ? String(conn.effectiveType).toLowerCase() : null;
    const downlink = typeof conn.downlink === 'number' && conn.downlink > 0 ? conn.downlink : null;
    const rtt = typeof conn.rtt === 'number' && conn.rtt >= 0 ? conn.rtt : null;
    return {
      available: true,
      saveData,
      effectiveType,
      downlink,
      rtt,
      online: navigator.onLine !== false
    };
  }

  function updatePassiveResourceMbps() {
    try {
      const entries = performance.getEntriesByType('resource');
      const uncachedSamples = [];
      for (let i = Math.max(0, entries.length - 24); i < entries.length; i++) {
        const e = entries[i];
        if (!e || typeof e.name !== 'string') continue;
        if (!e.name.includes('/assets/film/') && !e.name.includes('.mp4')) continue;
        if (e.name.includes('cmfl_probe=') || e.name.includes('cmfl_cap_probe=') || e.name.includes('cmfl_outage_probe=')) continue;
        if (e.startTime < throughputEpochTs) continue;
        let isCrossOriginEntry = false;
        try {
          isCrossOriginEntry = new URL(e.name, window.location.href).origin !== window.location.origin;
        } catch { /* ignore */ }
        if (!isCrossOriginEntry && e.transferSize === 0 && e.encodedBodySize > 4096) {
          continue;
        }
        if (!e.responseStart || e.responseStart <= 0) continue;
        const durMs = (e.responseEnd || 0) - e.responseStart;
        if (e.transferSize >= MIN_RES_BYTES_FOR_TP && durMs >= MIN_RES_DUR_MS && durMs < 20000) {
          const rawMbps = (e.transferSize * 8) / (durMs / 1000) / 1_000_000;
          if (rawMbps > 0.08 && rawMbps < 250) {
            uncachedSamples.push(Math.min(rawMbps, 45.0));
          }
        }
      }
      if (uncachedSamples.length) {
        uncachedSamples.sort((a, b) => a - b);
        observedResourceMbps = Number(uncachedSamples[Math.floor(uncachedSamples.length * 0.35)].toFixed(2));
      } else {
        observedResourceMbps = null;
      }
    } catch { /* ignore */ }
    return observedResourceMbps;
  }

  function getBufferedAheadSec() {
    if (!videoEl.buffered || !videoEl.buffered.length) return 0;
    const ct = videoEl.currentTime || 0;
    for (let i = 0; i < videoEl.buffered.length; i++) {
      const s = videoEl.buffered.start(i);
      const e = videoEl.buffered.end(i);
      if (ct >= s - 0.15 && ct <= e + 0.1) {
        return Math.max(0, e - ct);
      }
    }
    return 0;
  }

  function sampleBufferDynamics() {
    if (destroyed || !selectedProfileId || videoEl.paused || !videoEl.buffered || !videoEl.buffered.length || isSwitchingQuality) return;
    const prof = QUALITY_PROFILES[selectedProfileId];
    if (!prof) return;
    const now = performance.now();
    const ct = videoEl.currentTime || 0;
    const dur = Number.isFinite(videoEl.duration) && videoEl.duration > 5 ? videoEl.duration : 22.95;
    const bufAhead = getBufferedAheadSec();
    const maxBufEnd = videoEl.buffered.end(videoEl.buffered.length - 1);
    isLoopFullyBuffered = maxBufEnd >= dur - 0.65;

    if (Math.abs(ct - prevSampledCt) > 2.2 || (lastSeekTs > 0 && now - lastSeekTs < 550)) {
      prevSampledBufAhead = bufAhead;
      prevSampledCt = ct;
      prevSampleTs = now;
      negativeSlopeStreak = 0;
      return;
    }

    if (prevSampleTs > 0 && prevSampledBufAhead !== null) {
      const dtSec = (now - prevSampleTs) / 1000;
      if (dtSec >= 0.22) {
        const slope = (bufAhead - prevSampledBufAhead) / dtSec;
        bufferNetSlope = Number(lerp(bufferNetSlope, clamp(slope, -1.5, 12.0), 0.45).toFixed(2));
        bufferDepletionRate = Number(Math.max(0, -bufferNetSlope).toFixed(2));

        if (!isLoopFullyBuffered && bufferNetSlope < -0.10) {
          negativeSlopeStreak += 1;
          predictedTimeToEmptySec = Number((bufAhead / Math.max(0.12, bufferDepletionRate)).toFixed(2));
        } else {
          negativeSlopeStreak = Math.max(0, negativeSlopeStreak - 1);
          predictedTimeToEmptySec = null;
        }
      }
    }

    if (maxBufEnd > lastBufEnd + 0.08) {
      lastBufGrowthPerfMs = now;
    }
    if (lastBufSampleTs > 0) {
      const dtTick = (now - lastBufSampleTs) / 1000;
      const dTick = maxBufEnd - lastBufEnd;
      const isInstantCacheJump = dTick >= 16.0 && dtTick < 0.35;
      if (isInstantCacheJump) {
        bufVelWindowEnd = maxBufEnd;
        bufVelWindowTs = now;
      } else if (bufVelWindowTs > 0) {
        const dtWin = (now - bufVelWindowTs) / 1000;
        const dWin = maxBufEnd - bufVelWindowEnd;
        const loadAgeMs = loadStartPerfMs > 0 ? now - loadStartPerfMs : 0;
        const isFastFill = dWin >= 1.20 && dtWin >= 0.35;
        const warmupReady = isFastFill || loadAgeMs >= BUF_VEL_WARMUP_MS;
        if (warmupReady && ((dWin >= 0.45 && dtWin >= 0.25) || (dtWin >= 0.95 && !isLoopFullyBuffered && maxBufEnd < dur - 0.8))) {
          const estMbps = (Math.max(0, dWin) * prof.bitratebps) / (dtWin * 1_000_000);
          const bounded = clamp(estMbps, 0.1, 45);
          observedBufferMbps = observedBufferMbps === null
            ? Number(bounded.toFixed(2))
            : Number(lerp(observedBufferMbps, bounded, 0.55).toFixed(2));
          bufferSampleCount += 1;
          lastBufVelocityTs = now;
          bufVelWindowEnd = maxBufEnd;
          bufVelWindowTs = now;
        }
      } else {
        bufVelWindowEnd = maxBufEnd;
        bufVelWindowTs = now;
      }
    } else {
      bufVelWindowEnd = maxBufEnd;
      bufVelWindowTs = now;
    }
    lastBufEnd = maxBufEnd;
    lastBufSampleTs = now;
    prevSampledBufAhead = bufAhead;
    prevSampledCt = ct;
    prevSampleTs = now;
  }

  function hasFreshCapacityProbe(now = performance.now()) {
    return lastCapacityProbeMbps !== null && lastCapacityProbeAtMs > 0 && (now - lastCapacityProbeAtMs) < CAPACITY_PROBE_TTL_MS;
  }

  function getEffectiveObservedThroughputMbps(hints) {
    updatePassiveResourceMbps();
    const now = performance.now();
    const bufFresh = lastBufVelocityTs > 0 && now - lastBufVelocityTs < 4000;
    const freshCapMbps = hasFreshCapacityProbe(now) ? lastCapacityProbeMbps : null;

    if (hints.available && hints.downlink !== null) {
      if (
        networkCapSource !== 'empirical_stall' &&
        freshCapMbps !== null &&
        (nqeAdvisoryOverridden || freshCapMbps > Math.max(hints.downlink * 1.45, 2.5))
      ) {
        return Number(freshCapMbps.toFixed(2));
      }
      if (
        networkCapSource !== 'empirical_stall' &&
        observedResourceMbps !== null &&
        observedResourceMbps > Math.max(hints.downlink * 1.85, 3.5) &&
        (!isLoopFullyBuffered || freshCapMbps === null)
      ) {
        return Number(observedResourceMbps.toFixed(2));
      }
      if (bufFresh && observedBufferMbps !== null && activePlayStartMs > 0 && now - activePlayStartMs > 1800 && observedBufferMbps < hints.downlink * 0.7) {
        return Number(((hints.downlink * 0.35) + (observedBufferMbps * 0.65)).toFixed(2));
      }
      if (networkCapSource === 'empirical_probe' && freshCapMbps !== null && freshCapMbps < hints.downlink) {
        return Number(freshCapMbps.toFixed(2));
      }
      return Number(hints.downlink.toFixed(2));
    }
    if (isLoopFullyBuffered && freshCapMbps !== null) {
      return Number(freshCapMbps.toFixed(2));
    }
    if (observedBufferMbps !== null && observedResourceMbps !== null) {
      return Number(Math.min(observedBufferMbps, observedResourceMbps).toFixed(2));
    }
    return observedBufferMbps ?? observedResourceMbps ?? freshCapMbps ?? null;
  }

  function checkCodecSupport(profile) {
    try {
      const exact = videoEl.canPlayType(profile.mimeCodec);
      if (exact === 'probably' || exact === 'maybe') return exact;
      const generic = videoEl.canPlayType('video/mp4');
      return generic === 'probably' || generic === 'maybe' ? generic : '';
    } catch {
      return 'maybe';
    }
  }

  async function queryMediaCapabilities(profile) {
    if (!navigator.mediaCapabilities || typeof navigator.mediaCapabilities.decodingInfo !== 'function') {
      return null;
    }
    try {
      return await navigator.mediaCapabilities.decodingInfo({
        type: 'file',
        video: {
          contentType: profile.mcVideoCodec,
          width: profile.width,
          height: profile.height,
          bitrate: profile.bitratebps,
          framerate: profile.fps
        }
      });
    } catch {
      return null;
    }
  }

  async function computeDecoderCapAndSignals() {
    const [r60, r30] = await Promise.all([
      queryMediaCapabilities(QUALITY_PROFILES.high_60),
      queryMediaCapabilities(QUALITY_PROFILES.high_30)
    ]);
    if (destroyed) return;
    mc60Result = r60;
    mc30Result = r30;

    if (!mc60Result) {
      decoderCap = null;
      return;
    }

    const explicitlyFailed60 = mc60Result.supported === false || mc60Result.smooth === false;
    if (explicitlyFailed60) {
      if (mc30Result && (mc30Result.supported === false || mc30Result.smooth === false)) {
        decoderCap = minTierId(decoderCap, 'balanced_30');
      } else {
        decoderCap = minTierId(decoderCap, 'high_30');
      }
    } else {
      decoderCap = null;
    }
  }

  async function selectInitialProfile() {
    const hints = readNetworkHints();
    if (RM) {
      return { mode: 'inactive', profileId: null, reason: 'Reduced-motion hero poster mode' };
    }

    await computeDecoderCapAndSignals();
    if (destroyed) {
      return { mode: 'inactive', profileId: null, reason: 'Destroyed' };
    }

    userPosterPreference = false;

    if (!hints.online) {
      return { mode: 'poster_offline', profileId: null, reason: 'Offline at startup (navigator.onLine=false)' };
    }

    if (hints.saveData) {
      return { mode: 'poster_savedata', profileId: null, reason: 'Save-Data enabled — poster-first (zero video downloads)' };
    }

    if (
      hints.available &&
      (hints.effectiveType === 'slow-2g' ||
        (hints.effectiveType === '2g' && (hints.downlink === null || hints.downlink <= 0.45)))
    ) {
      networkCap = 'light_30';
      networkCapSource = 'advisory_nqe';
      return { mode: 'poster_lowbw', profileId: null, reason: `Severe low bandwidth (${hints.effectiveType} ${hints.downlink ?? '?'}Mbps) — poster-first` };
    }

    const can60 = checkCodecSupport(QUALITY_PROFILES.high_60);
    const can30 = checkCodecSupport(QUALITY_PROFILES.high_30);
    if (!can60 && !can30) {
      return { mode: 'poster_unsupported', profileId: null, reason: 'No H.264/MP4 codec support' };
    }

    if (!hints.available) {
      let tier = 'high_60';
      if (decoderCap) tier = minTierId(tier, decoderCap);
      tier = minTierId(tier, displayCeiling);
      return {
        mode: 'video',
        profileId: tier,
        reason: `Quality-First startup: NetInfo unavailable -> ${QUALITY_PROFILES[tier].code}`
      };
    }

    if (
      hints.effectiveType === '2g' ||
      hints.effectiveType === '3g' ||
      (hints.downlink !== null && hints.downlink < 2.2) ||
      (hints.rtt !== null && hints.rtt > 260)
    ) {
      networkCap = 'light_30';
      networkCapSource = 'advisory_nqe';
      return {
        mode: 'video',
        profileId: 'light_30',
        reason: `Sustainable slow-network startup (${hints.effectiveType} ${hints.downlink ?? '?'}Mbps) -> LIGHT_30`
      };
    }

    if (hints.downlink !== null && hints.downlink < 3.4) {
      let tier = minTierId('balanced_30', minTierId(decoderCap, displayCeiling));
      networkCap = tier;
      networkCapSource = 'advisory_nqe';
      return {
        mode: 'video',
        profileId: tier,
        reason: `Moderate-low link (${hints.downlink}Mbps) -> ${QUALITY_PROFILES[tier].code}`
      };
    }

    let tier = 'high_60';
    if (decoderCap) tier = minTierId(tier, decoderCap);
    tier = minTierId(tier, displayCeiling);
    return {
      mode: 'video',
      profileId: tier,
      reason: `Quality-First startup -> ${QUALITY_PROFILES[tier].code}`
    };
  }

  function inferStartupBandwidthMbps(prof, now, { isStartupTimeout = false } = {}) {
    if (!prof || loadStartPerfMs <= 0) return null;
    const elapsedSec = (now - loadStartPerfMs) / 1000;
    if (elapsedSec < 0.85) return null;
    const maxBufEnd = videoEl.buffered && videoEl.buffered.length ? videoEl.buffered.end(videoEl.buffered.length - 1) : 0;
    const estMbps = (maxBufEnd * prof.bitratebps) / (elapsedSec * 1_000_000);

    let result = estMbps > 0 ? Number(estMbps.toFixed(2)) : null;
    if (isStartupTimeout && !hasDecodedFirstFrame && maxBufEnd < 0.75) {
      result = Number(Math.max(0.25, Math.min(estMbps, 1.15)).toFixed(2));
    } else if (maxBufEnd < 1.35 && elapsedSec >= 1.45 && (rebufferCount >= 1 || videoEl.readyState < 3 || isStartupTimeout)) {
      const ceiling = stallTimestamps.length >= 2 || maxBufEnd < 0.65 ? 1.30 : 2.15;
      result = Number(Math.max(0.25, Math.min(estMbps, ceiling)).toFixed(2));
    }
    return result;
  }

  function chooseNetworkDowngradeTarget(currentProf, hints, obsMbps, isCriticalStall, now = performance.now(), { isStartupTimeout = false, isCriticalBuffer = false } = {}) {
    let effectiveMbps = obsMbps ?? (hints.available && hints.downlink !== null ? hints.downlink : null);
    const needsColdArbitrage = isCriticalStall || isCriticalBuffer || isStartupTimeout;
    const inferred = needsColdArbitrage
      ? inferStartupBandwidthMbps(currentProf, now, { isStartupTimeout: isStartupTimeout || isCriticalBuffer })
      : null;
    const isColdStartupContext = loadStartPerfMs > 0 && (now - loadStartPerfMs) < 5200 && observedResourceMbps === null;

    if (effectiveMbps === null && inferred !== null) {
      effectiveMbps = inferred;
    } else if ((!hints.available || hints.downlink === null) && isColdStartupContext && inferred !== null) {
      effectiveMbps = Number(Math.min(effectiveMbps, inferred).toFixed(2));
    }
    const singleStep = currentProf.nextLowerNet || 'light_30';

    if (effectiveMbps === null) {
      return {
        targetId: singleStep,
        why: `Smallest single step -> ${QUALITY_PROFILES[singleStep].code}`
      };
    }

    const singleProf = QUALITY_PROFILES[singleStep];
    const singleBitrateMbps = singleProf.bitratebps / 1_000_000;

    if (!isCriticalStall && effectiveMbps >= singleBitrateMbps * 0.88) {
      return {
        targetId: singleStep,
        why: `Smallest single step ${currentProf.code} -> ${singleProf.code}`
      };
    }

    if (effectiveMbps >= 2.85 && PROFILE_RANK.high_30 < PROFILE_RANK[currentProf.id]) {
      return { targetId: 'high_30', why: `Smallest sustainable step -> HIGH_30 (${effectiveMbps}Mbps)` };
    }
    if (effectiveMbps >= BALANCED_30_MIN_SUSTAIN_MBPS && (!hints.available || hints.effectiveType !== '2g') && PROFILE_RANK.balanced_30 < PROFILE_RANK[currentProf.id]) {
      return { targetId: 'balanced_30', why: `Fallback to BALANCED_30 (${effectiveMbps}Mbps)` };
    }
    return { targetId: 'light_30', why: `Fallback to LIGHT_30 (${effectiveMbps}Mbps)` };
  }

  function isRecoverablePosterFallbackState(state) {
    return (
      state === 'STALLED_POSTER' ||
      (state === 'MEDIA_ERROR_POSTER' && originOutageRecoveryEligible)
    );
  }

  function isRecoverablePosterFallback() {
    return isRecoverablePosterFallbackState(fallbackState);
  }

  function cancelPendingOutageCheck(why = '') {
    outageCheckSeq += 1;
    if (outageProbeTimer) {
      clearTimeout(outageProbeTimer);
      outageProbeTimer = 0;
    }
    if (activeOutageAbortCtrl) {
      try { activeOutageAbortCtrl.abort(why || 'Cancelled'); } catch { /* ignore */ }
      activeOutageAbortCtrl = null;
    }
    if (outageCheckInFlight) {
      outageCheckInFlight = false;
    }
  }

  function cancelPendingRecoveryProbe(why = '') {
    if (recoveryProbeTimer) {
      clearTimeout(recoveryProbeTimer);
      recoveryProbeTimer = 0;
    }
    if (activeRecoveryAbortCtrl) {
      try { activeRecoveryAbortCtrl.abort(why || 'Cancelled'); } catch { /* ignore */ }
      activeRecoveryAbortCtrl = null;
    }
  }

  function cancelPendingCapacityProbe(why = '') {
    if (capacityProbeTimer) {
      clearTimeout(capacityProbeTimer);
      capacityProbeTimer = 0;
    }
    if (activeCapacityAbortCtrl) {
      try { activeCapacityAbortCtrl.abort(why || 'Cancelled'); } catch { /* ignore */ }
      activeCapacityAbortCtrl = null;
    }
  }

  function resetOutageSessionActiveFlags() {
    originOutageRecoveryEligible = false;
    deferredMediaErrorProfileId = null;
  }

  function clearWatchdogs() {
    if (startupWatchdogTimer) { clearTimeout(startupWatchdogTimer); startupWatchdogTimer = 0; }
    if (rebufferWatchdogTimer) { clearTimeout(rebufferWatchdogTimer); rebufferWatchdogTimer = 0; }
  }

  function resetHealthWindow() {
    winStartMs = performance.now();
    warmupBaselined = false;
    decoderDegradeStreak = 0;
    const q = typeof videoEl.getVideoPlaybackQuality === 'function' ? videoEl.getVideoPlaybackQuality() : null;
    winStartTotalFrames = q ? q.totalVideoFrames : 0;
    winStartDroppedFrames = q ? q.droppedVideoFrames : 0;
    if (rvfcHandle && typeof videoEl.cancelVideoFrameCallback === 'function') {
      try { videoEl.cancelVideoFrameCallback(rvfcHandle); } catch { /* ignore */ }
    }
    rvfcHandle = 0;
    rvfcTimestamps = [];
    liveMeasuredFps = null;
  }

  function setPosterFallbackMode(nextFallbackState, pillLabel = null) {
    fallbackState = nextFallbackState;
    const active = nextFallbackState !== 'NONE';
    sceneEl.classList.toggle('is-poster-fallback', active);
    if (posterUnderlayEl) {
      posterUnderlayEl.style.opacity = active || (!hasDecodedFirstFrame) ? '1' : '0';
    }
    if (resilienceWrap) {
      const showPill = active && Boolean(pillLabel) && !RM && isFilmOnScreen;
      resilienceWrap.hidden = !showPill;
      if (pillLabel && resilienceLabel) {
        resilienceLabel.textContent = pillLabel;
      }
    }
    if (!isRecoverablePosterFallbackState(nextFallbackState)) {
      cancelPendingRecoveryProbe(`Exit ${nextFallbackState}`);
    }
  }

  function captureSwitchBridgeFrame() {
    if (!switchBridgeCanvas || !videoEl) return false;
    try {
      if (videoEl.readyState >= 2 && videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
        switchBridgeCanvas.width = videoEl.videoWidth;
        switchBridgeCanvas.height = videoEl.videoHeight;
        const ctx = switchBridgeCanvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(videoEl, 0, 0, switchBridgeCanvas.width, switchBridgeCanvas.height);
          switchBridgeCanvas.hidden = false;
          return true;
        }
      }
    } catch { /* ignore */ }
    switchBridgeCanvas.hidden = true;
    return false;
  }

  function clearSwitchBridgeFrame() {
    if (switchBridgeCanvas) {
      if (!switchBridgeCanvas.hidden) switchBridgeCanvas.hidden = true;
      if (switchBridgeCanvas.width > 1 || switchBridgeCanvas.height > 1) {
        switchBridgeCanvas.width = 0;
        switchBridgeCanvas.height = 0;
      }
    }
  }

  function updateSoundButtonUi() {
    if (!soundBtn) return;
    const unmuted = !videoEl.muted;
    const playing = !videoEl.paused;
    soundBtn.classList.toggle('is-sound-active', unmuted);
    soundBtn.setAttribute('aria-pressed', String(unmuted));
    soundBtn.setAttribute('data-sound-state', unmuted ? (playing ? 'on' : 'armed') : 'muted');
    soundBtn.setAttribute(
      'aria-label',
      unmuted ? 'Sound on — mute film audio' : 'Sound muted — unmute film audio'
    );
    const wantIcon = unmuted ? 'on' : 'muted';
    if (soundBtn.dataset.iconState !== wantIcon) {
      soundBtn.dataset.iconState = wantIcon;
      soundBtn.innerHTML = unmuted ? GLYPH_ACTIVE_SVG : GLYPH_MUTED_SVG;
    }
  }

  function markFirstDecodedFrame() {
    if (destroyed) return;
    if (!hasDecodedFirstFrame) {
      hasDecodedFirstFrame = true;
      clearSwitchBridgeFrame();
      if (startupWatchdogTimer) {
        clearTimeout(startupWatchdogTimer);
        startupWatchdogTimer = 0;
      }
      if (fallbackState === 'NONE' || isRecoverablePosterFallback()) {
        resetOutageSessionActiveFlags();
        setPosterFallbackMode('NONE');
      }
    }
  }

  function scheduleRvfcSample() {
    if (destroyed || rvfcHandle || typeof videoEl.requestVideoFrameCallback !== 'function') return;
    const onFrame = (now) => {
      rvfcHandle = 0;
      if (destroyed) return;
      markFirstDecodedFrame();
      if (!videoEl.paused && playbackState === 'ACTIVE') {
        rvfcTimestamps.push(now);
        if (rvfcTimestamps.length > 90) rvfcTimestamps.shift();
        if (rvfcTimestamps.length >= 12) {
          const spanMs = rvfcTimestamps[rvfcTimestamps.length - 1] - rvfcTimestamps[0];
          if (spanMs >= 350) {
            liveMeasuredFps = Number((((rvfcTimestamps.length - 1) * 1000) / spanMs).toFixed(1));
          }
        }
        rvfcHandle = videoEl.requestVideoFrameCallback(onFrame);
      }
    };
    rvfcHandle = videoEl.requestVideoFrameCallback(onFrame);
  }

  function computeBestUpgradeCandidate(hints, obsMbps) {
    if (hints.saveData || !hints.online || userPosterPreference || !obsMbps) return selectedProfileId;
    const now = performance.now();
    const rawRtt = hints.available && hints.rtt !== null ? hints.rtt : 50;
    const rawEffType = hints.available ? hints.effectiveType : null;
    const freshEmpOverride =
      nqeAdvisoryOverridden &&
      networkCapSource !== 'empirical_stall' &&
      hasFreshCapacityProbe(now);
    const rtt = freshEmpOverride && lastCapacityProbeLatencyMs !== null
      ? Math.min(rawRtt, Math.max(5, Math.round(lastCapacityProbeLatencyMs)))
      : rawRtt;
    const effType = freshEmpOverride ? '4g' : rawEffType;

    let netTarget = 'light_30';
    if ((!effType || effType === '4g') && obsMbps >= QUALITY_PROFILES.high_60.minUpgradeMbps && rtt <= QUALITY_PROFILES.high_60.maxRttMs) {
      netTarget = 'high_60';
    } else if ((!effType || effType === '4g') && obsMbps >= QUALITY_PROFILES.high_30.minUpgradeMbps && rtt <= QUALITY_PROFILES.high_30.maxRttMs) {
      netTarget = 'high_30';
    } else if ((!effType || effType === '4g' || (effType === '3g' && obsMbps >= 2.9)) && obsMbps >= QUALITY_PROFILES.balanced_30.minUpgradeMbps && rtt <= QUALITY_PROFILES.balanced_30.maxRttMs) {
      netTarget = 'balanced_30';
    }

    let candidate = minTierId(netTarget, displayCeiling);
    if (decoderCap) candidate = minTierId(candidate, decoderCap);
    if (candidate === 'poster') candidate = 'light_30';
    return candidate;
  }

  function evaluateSafeUpgradeTiming() {
    const t = videoEl.currentTime || 0;
    const dur = Number.isFinite(videoEl.duration) && videoEl.duration > 5 ? videoEl.duration : 22.95;
    const remaining = dur - t;

    if (remaining > 0.35 && remaining <= LOOP_TAIL_DEFER_SEC) {
      return { ready: false, holdReason: 'Loop-tail deferral' };
    }
    if (t >= dur - 0.35 || t <= 0.42) {
      return { ready: true, holdReason: 'Loop wrap (0-seek)' };
    }
    for (const [lo, hi] of SAFE_CUT_WINDOWS) {
      if (t >= lo && t <= hi) {
        return { ready: true, holdReason: `Chapter cut (${t.toFixed(2)}s)` };
      }
    }
    if (t >= HIGH_MOTION_HOLD[0] && t <= HIGH_MOTION_HOLD[1]) {
      return { ready: false, holdReason: 'High-motion hold' };
    }
    if (pendingUpgradeDeferredAt && performance.now() - pendingUpgradeDeferredAt >= SAFEPOINT_MAX_DEFER_MS) {
      return { ready: true, holdReason: `Bounded defer (${SAFEPOINT_MAX_DEFER_MS}ms)` };
    }
    return { ready: false, holdReason: 'Awaiting beat' };
  }

  function canScheduleRecoveryProbe() {
    if (!isRecoverablePosterFallback()) return { allowed: false, blockReason: 'NOT_RECOVERABLE_POSTER' };
    if (RM) return { allowed: false, blockReason: 'REDUCED_MOTION' };
    if (userPosterPreference) return { allowed: false, blockReason: 'USER_OR_MANUAL' };
    const hints = readNetworkHints();
    if (hints.saveData) return { allowed: false, blockReason: 'SAVE_DATA' };
    if (hints.online === false || navigator.onLine === false) return { allowed: false, blockReason: 'OFFLINE' };
    if (document.hidden) return { allowed: false, blockReason: 'DOC_HIDDEN' };
    if (!isFilmOnScreen || pausedByScrollHide) return { allowed: false, blockReason: 'OFF_VIEWPORT' };
    if (posterRestartAttemptsEpisode >= POSTER_MAX_AUTO_RESTARTS_EPISODE) return { allowed: false, blockReason: 'MAX_RESTARTS_BACKOFF' };
    if (posterEpisodeProbeFailures >= POSTER_PROBE_MAX_CONSECUTIVE) return { allowed: false, blockReason: 'CONSECUTIVE_FAIL_CAP' };
    if (recoveryProbeCount >= POSTER_PROBE_MAX_SESSION_TOTAL) return { allowed: false, blockReason: 'SESSION_BYTE_CAP' };
    return { allowed: true, blockReason: 'ELIGIBLE' };
  }

  function scheduleNextRecoveryProbe(delayOverrideMs = null) {
    if (destroyed || recoveryProbeTimer || activeRecoveryAbortCtrl) return;
    const gate = canScheduleRecoveryProbe();
    if (!gate.allowed) return;
    const failIdx = Math.min(posterEpisodeProbeFailures, POSTER_PROBE_BACKOFF_SCHEDULE_MS.length - 1);
    const restartPenalty = posterRestartAttemptsEpisode > 0 ? Math.pow(2, posterRestartAttemptsEpisode) : 1;
    const delayMs = delayOverrideMs !== null
      ? delayOverrideMs
      : Math.min(18000, POSTER_PROBE_BACKOFF_SCHEDULE_MS[failIdx] * restartPenalty);
    recoveryProbeTimer = window.setTimeout(() => {
      recoveryProbeTimer = 0;
      if (!destroyed) executeRecoveryProbe();
    }, delayMs);
  }

  async function executeRecoveryProbe() {
    if (destroyed || activeRecoveryAbortCtrl) return;
    const gate = canScheduleRecoveryProbe();
    if (!gate.allowed) return;

    const probeSeq = recoveryProbeCount + 1;
    const baseSrc = QUALITY_PROFILES.light_30.src;
    const probeUrl = `${baseSrc}?cmfl_probe=${probeSeq}&ts=${Date.now()}`;
    const ctrl = new AbortController();
    activeRecoveryAbortCtrl = ctrl;
    let timedOut = false;
    const abortTimer = window.setTimeout(() => {
      timedOut = true;
      try { ctrl.abort('Probe timeout'); } catch { /* ignore */ }
    }, 6500);

    recoveryProbeCount = probeSeq;

    try {
      const res = await runBoundedRangeProbe({
        probeUrl,
        ctrl,
        expectedMaxBytes: POSTER_PROBE_RANGE_BYTES,
        minValidBytes: PROBE_MIN_VALID_BYTES
      });

      if (destroyed) return;
      const postGate = canScheduleRecoveryProbe();
      if (!postGate.allowed) return;

      const hints = readNetworkHints();
      if (hints.saveData || !hints.online || res.estMbps < POSTER_PROBE_MIN_MBPS) {
        posterConsecutiveGoodProbes = 0;
        posterEpisodeProbeFailures += 1;
        scheduleNextRecoveryProbe();
        return;
      }

      posterConsecutiveGoodProbes += 1;
      if (posterConsecutiveGoodProbes < 2) {
        scheduleNextRecoveryProbe(POSTER_PROBE_CONFIRM_DELAY_MS);
        return;
      }

      posterConsecutiveGoodProbes = 0;
      posterRestartAttemptsEpisode += 1;
      lastAutoRestartAtMs = performance.now();
      lastNetworkImproveTs = lastAutoRestartAtMs;
      throughputEpochTs = lastAutoRestartAtMs;
      stallTimestamps = [];
      if (wasUnmutedBeforeStall && savedSoundPref === null) {
        savedSoundPref = 'on';
      }
      networkCap = 'light_30';
      networkCapSource = 'poster_recovery';
      await loadAndStartSelectedProfile('light_30', { preserveTime: true });
    } catch (err) {
      if (destroyed || (err && err.name === 'AbortError' && !timedOut)) return;
      posterConsecutiveGoodProbes = 0;
      posterEpisodeProbeFailures += 1;
      scheduleNextRecoveryProbe();
    } finally {
      clearTimeout(abortTimer);
      if (activeRecoveryAbortCtrl === ctrl) {
        activeRecoveryAbortCtrl = null;
      }
    }
  }

  function getMaxDesiredQualityTier() {
    let maxTier = minTierId('high_60', displayCeiling);
    if (decoderCap) maxTier = minTierId(maxTier, decoderCap);
    return maxTier;
  }

  function canScheduleCapacityProbe(hints = readNetworkHints(), now = performance.now()) {
    if (fallbackState !== 'NONE' || !selectedProfileId) return { allowed: false, reason: 'NO_ACTIVE_VIDEO' };
    if (RM || userPosterPreference) return { allowed: false, reason: 'OVERRIDE_OR_RM' };
    if (hints.saveData || hints.online === false || navigator.onLine === false) return { allowed: false, reason: 'SAVE_DATA_OR_OFFLINE' };
    if (document.hidden || !isFilmOnScreen || pausedByScrollHide || videoEl.paused || isSwitchingQuality) return { allowed: false, reason: 'INACTIVE_OR_SWITCHING' };
    if (healthState !== 'HEALTHY' || activeWaitStartMs !== null || decoderDegradeStreak > 0) return { allowed: false, reason: 'UNHEALTHY_OR_DECODER_WARN' };
    if (lastPostImprovementStallTs > 0 && now - lastPostImprovementStallTs < POST_RECOVERY_STALL_LOCKOUT_MS) return { allowed: false, reason: 'POST_STALL_LOCKOUT' };
    if (!isLoopFullyBuffered) return { allowed: false, reason: 'NOT_FULLY_BUFFERED' };
    const maxDesired = getMaxDesiredQualityTier();
    if (PROFILE_RANK[selectedProfileId] >= PROFILE_RANK[maxDesired]) return { allowed: false, reason: 'AT_MAX_DESIRED' };
    const activeElapsed = activePlayStartMs > 0 ? now - activePlayStartMs : 0;
    if (activeElapsed < CAPACITY_PROBE_WARMUP_MS) return { allowed: false, reason: 'WARMUP_WAIT' };
    if (capacityProbeState === 'CONFIRMED_HEADROOM' && hasFreshCapacityProbe(now)) return { allowed: false, reason: 'FRESH_CAPACITY_EVIDENCE' };
    if (capacityProbeCount >= CAPACITY_PROBE_MAX_SESSION) return { allowed: false, reason: 'CAPACITY_SESSION_CAP' };
    if (now < capacityProbeBackoffUntil) return { allowed: false, reason: 'CAPACITY_BACKOFF' };
    if (now < (failedUpgradeBackoffUntil[maxDesired] || 0)) return { allowed: false, reason: 'UPGRADE_ROLLBACK_BACKOFF' };
    if (totalSwitchCount >= MAX_AUTO_SWITCHES_PER_SESSION) return { allowed: false, reason: 'MAX_SWITCH_CAP' };
    return { allowed: true, reason: 'ELIGIBLE' };
  }

  function scheduleNextCapacityProbe() {
    if (destroyed || capacityProbeTimer || activeCapacityAbortCtrl) return;
    const gate = canScheduleCapacityProbe();
    if (!gate.allowed) return;
    capacityProbeTimer = window.setTimeout(() => {
      capacityProbeTimer = 0;
      if (!destroyed) executeCapacityProbe();
    }, 320);
  }

  async function executeCapacityProbe() {
    if (destroyed || activeCapacityAbortCtrl) return;
    const gate = canScheduleCapacityProbe();
    if (!gate.allowed) return;

    const probeSeq = capacityProbeCount + 1;
    const baseSrc = QUALITY_PROFILES.light_30.src;
    const probeUrl = `${baseSrc}?cmfl_cap_probe=${probeSeq}&ts=${Date.now()}`;
    const ctrl = new AbortController();
    activeCapacityAbortCtrl = ctrl;
    let timedOut = false;
    const abortTimer = window.setTimeout(() => {
      timedOut = true;
      try { ctrl.abort('Capacity probe timeout'); } catch { /* ignore */ }
    }, 5500);

    capacityProbeCount = probeSeq;
    capacityProbeState = 'PROBING';

    try {
      const res = await runBoundedRangeProbe({
        probeUrl,
        ctrl,
        expectedMaxBytes: CAPACITY_PROBE_RANGE_BYTES,
        minValidBytes: PROBE_MIN_VALID_BYTES
      });

      if (destroyed) return;
      const hints = readNetworkHints();
      const postGate = canScheduleCapacityProbe(hints, performance.now());
      if (!postGate.allowed && postGate.reason !== 'FRESH_CAPACITY_EVIDENCE') return;

      lastCapacityProbeMbps = res.estMbps;
      lastCapacityProbeLatencyMs = res.headerLatencyMs;
      lastCapacityProbeAtMs = performance.now();

      const advisoryDown = hints.available && hints.downlink !== null ? hints.downlink : 0;
      const advisoryContradicted = !hints.available || res.estMbps > Math.max(advisoryDown * 1.45, 2.5);
      const shouldOverrideNqe = advisoryContradicted && res.estMbps >= BALANCED_30_MIN_SUSTAIN_MBPS;

      if (shouldOverrideNqe) {
        nqeAdvisoryOverridden = true;
      }
      const candidateAfterProbe = computeBestUpgradeCandidate(hints, res.estMbps);
      const canAdvance = candidateAfterProbe && PROFILE_RANK[candidateAfterProbe] > PROFILE_RANK[selectedProfileId];

      if (shouldOverrideNqe && canAdvance) {
        networkCapSource = 'empirical_probe';
        capacityProbeConsecLow = 0;
        capacityProbeState = 'CONFIRMED_HEADROOM';
        lastNetworkImproveTs = lastCapacityProbeAtMs;
      } else {
        nqeAdvisoryOverridden = false;
        networkCapSource = 'empirical_probe';
        capacityProbeConsecLow += 1;
        const boIdx = Math.min(capacityProbeConsecLow - 1, CAPACITY_PROBE_BACKOFF_SCHEDULE_MS.length - 1);
        capacityProbeBackoffUntil = performance.now() + CAPACITY_PROBE_BACKOFF_SCHEDULE_MS[boIdx];
        capacityProbeState = capacityProbeCount >= CAPACITY_PROBE_MAX_SESSION ? 'BACKOFF' : 'CONFIRMED_CONSTRAINED';
      }
    } catch (err) {
      if (destroyed || (err && err.name === 'AbortError' && !timedOut)) return;
      capacityProbeConsecLow += 1;
      const boIdx = Math.min(capacityProbeConsecLow - 1, CAPACITY_PROBE_BACKOFF_SCHEDULE_MS.length - 1);
      capacityProbeBackoffUntil = performance.now() + CAPACITY_PROBE_BACKOFF_SCHEDULE_MS[boIdx];
      capacityProbeState = 'REJECTED';
    } finally {
      clearTimeout(abortTimer);
      if (activeCapacityAbortCtrl === ctrl) {
        activeCapacityAbortCtrl = null;
      }
    }
  }

  function enterStalledPosterMode(pillText = 'Retry Film') {
    if (destroyed) return;
    cancelPendingCapacityProbe('Entered STALLED_POSTER');
    const now = performance.now();
    wasUnmutedBeforeStall = !videoEl.muted || savedSoundPref === 'on';
    const failedRecentRestart = lastAutoRestartAtMs > 0 && (now - lastAutoRestartAtMs) < 14000;
    if (failedRecentRestart) {
      posterEpisodeProbeFailures += 1;
      posterConsecutiveGoodProbes = 0;
    } else {
      posterEpisodeProbeFailures = 0;
      posterConsecutiveGoodProbes = 0;
      posterRestartAttemptsEpisode = 0;
    }
    playbackState = 'STALLED';
    try { videoEl.pause(); } catch { /* ignore */ }
    setPosterFallbackMode('STALLED_POSTER', pillText);
    scheduleNextRecoveryProbe();
  }

  function canRunOutageConfirmation(hints = readNetworkHints()) {
    if (RM) return { allowed: false, reason: 'REDUCED_MOTION' };
    if (userPosterPreference) return { allowed: false, reason: 'MANUAL_OR_POSTER' };
    if (hints.saveData) return { allowed: false, reason: 'SAVE_DATA' };
    if (hints.online === false || navigator.onLine === false) return { allowed: false, reason: 'OFFLINE' };
    if (document.hidden) return { allowed: false, reason: 'DOC_HIDDEN' };
    if (!isFilmOnScreen || pausedByScrollHide) return { allowed: false, reason: 'OFF_VIEWPORT' };
    return { allowed: true, reason: 'ELIGIBLE' };
  }

  function enterMediaErrorOrOfflinePoster(nextState, pillLabel, { outageConfirmed = false } = {}) {
    if (destroyed) return;
    cancelPendingCapacityProbe(`Entered ${nextState}`);
    isSwitchingQuality = false;
    if (Number.isFinite(videoEl.currentTime) && videoEl.currentTime > 0) {
      lastPreservedTimestamp = Math.max(lastPreservedTimestamp, videoEl.currentTime);
    }
    const keepMuted = videoEl.muted;
    const keepVol = videoEl.volume > 0 ? videoEl.volume : BASE_SOUND_VOLUME;
    wasUnmutedBeforeStall = !keepMuted || savedSoundPref === 'on';

    if (outageConfirmed) {
      originOutageRecoveryEligible = true;
      selectedProfileId = null;
      posterEpisodeProbeFailures = 0;
      posterConsecutiveGoodProbes = 0;
      posterRestartAttemptsEpisode = 0;
    } else {
      originOutageRecoveryEligible = false;
    }

    playbackState = 'POSTER_FALLBACK';
    try {
      videoEl.pause();
      if (outageConfirmed && videoEl.hasAttribute('src')) {
        videoEl.removeAttribute('src');
        videoEl.load();
        videoEl.muted = keepMuted;
        videoEl.volume = keepVol;
      }
    } catch { /* ignore */ }

    setPosterFallbackMode(nextState, pillLabel);
    if (outageConfirmed) {
      scheduleNextRecoveryProbe();
    }
    updateSoundButtonUi();
  }

  function proceedWithStandardErrorFallback(failedProfileId, reasonText) {
    if (destroyed) return;
    isSwitchingQuality = false;
    if (failedProfileId && failedProfileId !== 'light_30') {
      const nextNet = QUALITY_PROFILES[failedProfileId]?.nextLowerNet || 'light_30';
      networkCap = nextNet;
      networkCapSource = 'empirical_stall';
      nqeAdvisoryOverridden = false;
      capacityProbeBackoffUntil = Math.max(capacityProbeBackoffUntil, performance.now() + CAPACITY_PROBE_BACKOFF_SCHEDULE_MS[0]);
      cancelPendingCapacityProbe('Media error downgrade');
      switchProfile('downgrade', nextNet, reasonText, {
        forceResume: !userPosterPreference && !pausedByScrollHide && !pausedByTabHide
      });
      return;
    }
    enterMediaErrorOrOfflinePoster(
      navigator.onLine === false ? 'OFFLINE_POSTER' : 'MEDIA_ERROR_POSTER',
      navigator.onLine === false ? 'Offline · Retry Film' : 'Retry Film',
      { outageConfirmed: false }
    );
  }

  async function probeSingleRenditionForOutage(profileId, seq) {
    const prof = QUALITY_PROFILES[profileId];
    if (!prof || seq !== outageCheckSeq || destroyed) return { cancelled: true, reason: 'SEQ_STALE' };
    const gate = canRunOutageConfirmation();
    if (!gate.allowed) return { cancelled: true, reason: gate.reason };

    const probeSeq = outageProbeCount + 1;
    const baseSrc = prof.src;
    const probeUrl = `${baseSrc}?cmfl_outage_probe=${probeSeq}&tier=${profileId}&ts=${Date.now()}`;
    const ctrl = new AbortController();
    activeOutageAbortCtrl = ctrl;
    let timedOut = false;
    outageProbeTimer = window.setTimeout(() => {
      timedOut = true;
      try { ctrl.abort('Outage probe timeout'); } catch { /* ignore */ }
    }, OUTAGE_PROBE_TIMEOUT_MS);

    outageProbeCount = probeSeq;

    try {
      const res = await runBoundedRangeProbe({
        probeUrl,
        ctrl,
        expectedMaxBytes: OUTAGE_PROBE_RANGE_BYTES,
        minValidBytes: PROBE_MIN_VALID_BYTES,
        allowCachedTiming: true
      });
      if (destroyed || seq !== outageCheckSeq) return { cancelled: true, reason: 'SEQ_STALE' };
      const postGate = canRunOutageConfirmation();
      if (!postGate.allowed) return { cancelled: true, reason: postGate.reason };

      return { cancelled: false, outcome: 'HEALTHY_206', status: res.httpStatus, profileId, bytes: res.bytes };
    } catch (err) {
      if (destroyed || seq !== outageCheckSeq || (err && err.name === 'AbortError' && !timedOut)) {
        return { cancelled: true, reason: 'ABORTED' };
      }
      const postGate = canRunOutageConfirmation();
      if (!postGate.allowed) return { cancelled: true, reason: postGate.reason };

      if (err && err.name === 'ProbeRejectError') {
        if (err.httpStatus === 503) {
          return { cancelled: false, outcome: 'HTTP_503', status: 503, code: err.code, profileId };
        }
        return { cancelled: false, outcome: 'OTHER_REJECT', status: err.httpStatus, code: err.code, profileId };
      }
      return {
        cancelled: false,
        outcome: 'NETWORK_OR_TIMEOUT',
        status: timedOut ? 408 : null,
        code: timedOut ? 'PROBE_TIMEOUT' : ((err && err.message) || 'NETWORK_ERROR'),
        profileId
      };
    } finally {
      if (outageProbeTimer) {
        clearTimeout(outageProbeTimer);
        outageProbeTimer = 0;
      }
      if (activeOutageAbortCtrl === ctrl) {
        activeOutageAbortCtrl = null;
      }
    }
  }

  async function runOutageConfirmationAndFallback(failedProfileId) {
    if (destroyed || outageCheckInFlight) return;
    const gate = canRunOutageConfirmation();
    if (!gate.allowed) {
      if (gate.reason === 'OFFLINE') {
        enterMediaErrorOrOfflinePoster('OFFLINE_POSTER', 'Offline · Retry Film', { outageConfirmed: false });
      } else if (gate.reason === 'DOC_HIDDEN' || gate.reason === 'OFF_VIEWPORT') {
        deferredMediaErrorProfileId = failedProfileId;
        enterMediaErrorOrOfflinePoster('MEDIA_ERROR_POSTER', 'Retry Film', { outageConfirmed: false });
        deferredMediaErrorProfileId = failedProfileId;
      } else {
        enterMediaErrorOrOfflinePoster('MEDIA_ERROR_POSTER', 'Retry Film', { outageConfirmed: false });
      }
      return;
    }

    const seq = ++outageCheckSeq;
    outageCheckInFlight = true;

    const probe1Id = failedProfileId;
    const probe2Id = failedProfileId !== 'light_30' ? 'light_30' : 'balanced_30';
    let confirmed503CountForCheck = 0;

    try {
      const r1 = await probeSingleRenditionForOutage(probe1Id, seq);
      if (destroyed || r1.cancelled || seq !== outageCheckSeq) return;

      if (r1.outcome === 'HEALTHY_206') {
        outageCheckInFlight = false;
        proceedWithStandardErrorFallback(failedProfileId, 'Media decode/network error on higher tier');
        return;
      }

      if (r1.outcome !== 'HTTP_503') {
        outageCheckInFlight = false;
        proceedWithStandardErrorFallback(failedProfileId, `Media load error (${r1.code || r1.status || 'non-503'})`);
        return;
      }

      confirmed503CountForCheck += 1;
      const r2 = await probeSingleRenditionForOutage(probe2Id, seq);
      if (destroyed || r2.cancelled || seq !== outageCheckSeq) return;

      if (r2.outcome === 'HEALTHY_206') {
        outageCheckInFlight = false;
        proceedWithStandardErrorFallback(
          failedProfileId,
          `Isolated 503 on ${QUALITY_PROFILES[probe1Id].code} (${QUALITY_PROFILES[probe2Id].code} healthy)`
        );
        return;
      }

      if (r2.outcome !== 'HTTP_503') {
        outageCheckInFlight = false;
        proceedWithStandardErrorFallback(failedProfileId, `Inconclusive outage check after ${QUALITY_PROFILES[probe1Id].code} 503`);
        return;
      }

      confirmed503CountForCheck += 1;
      if (confirmed503CountForCheck >= OUTAGE_CONFIRM_MIN_503_RENDITIONS) {
        outageCheckInFlight = false;
        enterMediaErrorOrOfflinePoster('MEDIA_ERROR_POSTER', 'Retry Film', { outageConfirmed: true });
      }
    } finally {
      if (seq === outageCheckSeq) {
        outageCheckInFlight = false;
      }
    }
  }

  function armStartupWatchdog() {
    if (startupWatchdogTimer) clearTimeout(startupWatchdogTimer);
    if (destroyed || !selectedProfileId || RM) return;

    const timeoutMs = selectedProfileId === 'high_60'
      ? 2500
      : (selectedProfileId !== 'light_30' ? 3200 : 6500);

    startupWatchdogTimer = window.setTimeout(() => {
      startupWatchdogTimer = 0;
      if (destroyed || RM || !isFilmOnScreen || document.hidden || isSwitchingQuality) return;
      if (!hasDecodedFirstFrame && videoEl.readyState < 2) {
        const curProf = QUALITY_PROFILES[selectedProfileId];
        const nextNet = curProf?.nextLowerNet;
        if (nextNet) {
          const now = performance.now();
          const hints = readNetworkHints();
          const choice = chooseNetworkDowngradeTarget(curProf, hints, getEffectiveObservedThroughputMbps(hints), true, now, { isStartupTimeout: true });
          networkCap = choice.targetId;
          networkCapSource = 'empirical_stall';
          nqeAdvisoryOverridden = false;
          capacityProbeBackoffUntil = Math.max(capacityProbeBackoffUntil, now + CAPACITY_PROBE_BACKOFF_SCHEDULE_MS[0]);
          switchProfile('downgrade', choice.targetId, `Startup timeout > ${timeoutMs}ms`);
        } else {
          enterStalledPosterMode('Play / Retry Film');
        }
      }
    }, timeoutMs);
  }

  async function resumePreservedPlayback() {
    if (destroyed || RM || document.hidden || !isFilmOnScreen || playbackState === 'REDUCED_MOTION_PAUSED') return;
    if (fallbackState !== 'NONE') return;
    if (!videoEl.getAttribute('src') && !videoEl.currentSrc) return;

    videoEl.loop = true;
    if (!videoEl.muted) {
      videoEl.volume = BASE_SOUND_VOLUME;
    }

    if (videoEl.paused && lastPreservedTimestamp > 0.05 && Number.isFinite(videoEl.duration)) {
      if (Math.abs((videoEl.currentTime || 0) - lastPreservedTimestamp) > 0.25) {
        try { videoEl.currentTime = clamp(lastPreservedTimestamp, 0, Math.max(0, videoEl.duration - 0.1)); } catch { /* ignore */ }
      }
    }

    if (!videoEl.paused) {
      playbackState = 'ACTIVE';
      scheduleRvfcSample();
      updateSoundButtonUi();
      return;
    }

    try {
      await videoEl.play();
      if (destroyed) return;
      playbackState = 'ACTIVE';
      scheduleRvfcSample();
      if (fallbackWrap) fallbackWrap.hidden = true;
      if (fallbackState === 'STALLED_POSTER' && hasDecodedFirstFrame) {
        setPosterFallbackMode('NONE');
      }
    } catch (err) {
      if (destroyed || (err && err.name === 'AbortError')) return;
      if (!videoEl.muted && err && err.name === 'NotAllowedError') {
        videoEl.muted = true;
        try {
          await videoEl.play();
          if (destroyed) return;
          playbackState = 'ACTIVE';
          scheduleRvfcSample();
          if (fallbackWrap) fallbackWrap.hidden = true;
        } catch (err2) {
          if (err2 && err2.name === 'NotAllowedError' && fallbackWrap && !RM) {
            fallbackWrap.hidden = false;
          }
        }
      } else if (err && err.name === 'NotAllowedError' && fallbackWrap && !RM) {
        fallbackWrap.hidden = false;
      }
    }
    if (!destroyed) updateSoundButtonUi();
  }

  async function switchProfile(direction, targetProfileId, _reasonText, options = {}) {
    if (destroyed) return false;
    const nextProf = QUALITY_PROFILES[targetProfileId];
    if (!nextProf || selectedProfileId === targetProfileId) return false;
    const rollbackSourceId = selectedProfileId;
    const rollbackProf = rollbackSourceId ? QUALITY_PROFILES[rollbackSourceId] : null;
    if (!rollbackProf) return false;

    const seq = ++lastSwitchSeq;
    const now = performance.now();
    const tSwitchStart = now;

    const resumeTime = Number.isFinite(videoEl.currentTime) && videoEl.currentTime > 0
      ? videoEl.currentTime
      : lastPreservedTimestamp;
    const wantUnmuted = !videoEl.muted;
    const savedVol = videoEl.volume > 0 ? videoEl.volume : BASE_SOUND_VOLUME;
    const wasPlaying = !videoEl.paused || Boolean(options && options.forceResume);

    selectedProfileId = targetProfileId;
    targetCandidateId = targetProfileId;
    latestSwitchDirection = direction;

    totalSwitchCount += 1;
    lastSwitchTs = now;
    lastSwitchKind = direction;
    upgradeStableCount = 0;
    pendingUpgradeDeferredAt = 0;
    negativeSlopeStreak = 0;
    prevSampledBufAhead = null;
    prevSampleTs = 0;
    throughputEpochTs = now;

    captureSwitchBridgeFrame();
    if (posterUnderlayEl) {
      posterUnderlayEl.style.opacity = '0';
    }
    isSwitchingQuality = true;
    stallTimestamps = [];
    activeWaitStartMs = null;
    clearWatchdogs();
    if (upgradeRollbackTimer) {
      clearTimeout(upgradeRollbackTimer);
      upgradeRollbackTimer = 0;
    }
    hasDecodedFirstFrame = false;
    lastBufEnd = 0;
    lastBufSampleTs = 0;
    lastBufVelocityTs = 0;
    bufVelWindowEnd = 0;
    bufVelWindowTs = 0;
    loadStartPerfMs = now;
    lastProgressPerfMs = now;
    lastBufGrowthPerfMs = now;
    observedBufferMbps = null;
    bufferSampleCount = 0;

    let seekApplied = false;
    const applySwitchSeek = () => {
      if (destroyed || lastSwitchSeq !== seq || seekApplied) return;
      if (resumeTime > 0.05 && Number.isFinite(videoEl.duration) && resumeTime < videoEl.duration) {
        seekApplied = true;
        try { videoEl.currentTime = resumeTime; } catch { /* ignore */ }
      }
    };

    cancelPendingOutageCheck(`Quality switch ${rollbackProf.code} -> ${nextProf.code}`);
    cancelPendingCapacityProbe(`Quality switch ${rollbackProf.code} -> ${nextProf.code}`);
    videoEl.preload = 'auto';
    videoEl.src = nextProf.src;
    videoEl.loop = true;
    videoEl.muted = !wantUnmuted;
    if (wantUnmuted) videoEl.volume = savedVol;

    const abortUpgradeToRollback = (_failReason, { recordBackoff = true } = {}) => {
      if (destroyed || lastSwitchSeq !== seq || direction !== 'upgrade') return;
      activeUpgradeAbortFn = null;
      if (upgradeRollbackTimer) {
        clearTimeout(upgradeRollbackTimer);
        upgradeRollbackTimer = 0;
      }
      if (recordBackoff) {
        const rbUntil = performance.now() + FAILED_UPGRADE_BACKOFF_MS;
        failedUpgradeBackoffUntil[targetProfileId] = rbUntil;
        capacityProbeBackoffUntil = Math.max(capacityProbeBackoffUntil, rbUntil);
        networkCapSource = 'empirical_stall';
        nqeAdvisoryOverridden = false;
      }
      latestSwitchDirection = 'rollback';
      selectedProfileId = rollbackProf.id;
      isSwitchingQuality = true;
      captureSwitchBridgeFrame();
      let rbSeekDone = false;
      const applyRbSeek = () => {
        if (destroyed || rbSeekDone) return;
        if (resumeTime > 0.05 && Number.isFinite(videoEl.duration) && resumeTime < videoEl.duration) {
          rbSeekDone = true;
          try { videoEl.currentTime = resumeTime; } catch { /* ignore */ }
        }
      };
      videoEl.src = rollbackProf.src;
      videoEl.loop = true;
      videoEl.muted = !wantUnmuted;
      if (wantUnmuted) videoEl.volume = savedVol;
      videoEl.addEventListener('durationchange', applyRbSeek, { once: true });
      videoEl.addEventListener('loadedmetadata', applyRbSeek, { once: true });
      videoEl.addEventListener('playing', () => {
        if (destroyed) return;
        clearSwitchBridgeFrame();
        isSwitchingQuality = false;
        activePlayStartMs = performance.now();
        resetHealthWindow();
      }, { once: true });
      videoEl.load();
      if (!pausedByScrollHide && isFilmOnScreen && !document.hidden) {
        videoEl.play().catch(() => {});
      } else {
        clearSwitchBridgeFrame();
        isSwitchingQuality = false;
      }
    };

    activeUpgradeAbortFn = direction === 'upgrade' ? abortUpgradeToRollback : null;

    if (direction === 'upgrade') {
      upgradeRollbackTimer = window.setTimeout(() => {
        upgradeRollbackTimer = 0;
        if (!destroyed && lastSwitchSeq === seq && isSwitchingQuality && videoEl.readyState < 2) {
          abortUpgradeToRollback('Startup timeout > 2800ms');
        }
      }, 2800);
    } else {
      armStartupWatchdog();
    }

    videoEl.addEventListener('durationchange', applySwitchSeek, { once: true });
    videoEl.addEventListener('loadedmetadata', applySwitchSeek, { once: true });

    videoEl.addEventListener('playing', () => {
      if (destroyed || lastSwitchSeq !== seq) return;
      activeUpgradeAbortFn = null;
      if (upgradeRollbackTimer) {
        clearTimeout(upgradeRollbackTimer);
        upgradeRollbackTimer = 0;
      }
      const doneNow = performance.now();
      const switchDelayMs = Math.round(doneNow - tSwitchStart);
      avgSwitchDelaySec = Number(lerp(avgSwitchDelaySec, clamp(switchDelayMs / 1000, 0.15, 2.0), 0.5).toFixed(3));
      clearSwitchBridgeFrame();
      isSwitchingQuality = false;
      activePlayStartMs = doneNow;
      resetHealthWindow();
      updateSoundButtonUi();
    }, { once: true });

    videoEl.load();
    if (wasPlaying && !RM && !document.hidden && isFilmOnScreen && !pausedByScrollHide && !pausedByTabHide && !userPosterPreference) {
      await resumePreservedPlayback();
    } else {
      clearSwitchBridgeFrame();
      isSwitchingQuality = false;
    }
    return true;
  }

  async function loadAndStartSelectedProfile(profileId, { preserveTime = false } = {}) {
    if (destroyed) return;
    const prof = QUALITY_PROFILES[profileId];
    if (!prof) return;

    clearWatchdogs();
    cancelPendingOutageCheck('Loading new profile');
    cancelPendingCapacityProbe('Loading new profile');
    resetOutageSessionActiveFlags();
    selectedProfileId = profileId;
    targetCandidateId = profileId;
    setPosterFallbackMode('NONE');

    const resumeTime = preserveTime ? lastPreservedTimestamp : 0;
    hasDecodedFirstFrame = false;
    lastBufEnd = 0;
    lastBufSampleTs = 0;
    lastBufVelocityTs = 0;
    bufVelWindowEnd = 0;
    bufVelWindowTs = 0;
    loadStartPerfMs = performance.now();
    lastProgressPerfMs = loadStartPerfMs;
    lastBufGrowthPerfMs = loadStartPerfMs;
    prevSampledBufAhead = null;
    prevSampleTs = 0;
    negativeSlopeStreak = 0;
    bufferSampleCount = 0;
    throughputEpochTs = loadStartPerfMs;
    if (preserveTime) {
      captureSwitchBridgeFrame();
    } else if (posterUnderlayEl) {
      posterUnderlayEl.style.opacity = '1';
    }

    const wasUnmutedNow = !videoEl.muted;
    videoEl.loop = true;
    videoEl.preload = 'auto';
    videoEl.src = prof.src;

    if (resumeTime > 0.05) {
      let initSeekDone = false;
      const applyInitSeek = () => {
        if (destroyed || initSeekDone) return;
        if (Number.isFinite(videoEl.duration) && resumeTime < videoEl.duration) {
          initSeekDone = true;
          try { videoEl.currentTime = resumeTime; } catch { /* ignore */ }
        }
      };
      videoEl.addEventListener('durationchange', applyInitSeek, { once: true });
      videoEl.addEventListener('loadedmetadata', applyInitSeek, { once: true });
    }

    videoEl.load();

    if (RM) {
      playbackState = 'REDUCED_MOTION_PAUSED';
      videoEl.pause();
      clearSwitchBridgeFrame();
      updateSoundButtonUi();
      return;
    }

    if (!isFilmOnScreen) {
      pausedByScrollHide = true;
      playbackState = 'HIDDEN_PAUSED';
      videoEl.pause();
      clearSwitchBridgeFrame();
      updateSoundButtonUi();
      return;
    }

    armStartupWatchdog();

    const shouldTrySoundFirst = wasUnmutedNow || savedSoundPref === 'on' || (preserveTime && wasUnmutedBeforeStall) || (savedSoundPref === null && Boolean(navigator.userActivation && navigator.userActivation.hasBeenActive));

    if (shouldTrySoundFirst) {
      try {
        videoEl.muted = false;
        videoEl.volume = BASE_SOUND_VOLUME;
        await videoEl.play();
        if (destroyed) return;
        playbackState = 'ACTIVE';
        scheduleRvfcSample();
        if (fallbackWrap) fallbackWrap.hidden = true;
        updateSoundButtonUi();
        return;
      } catch (err) {
        if (destroyed || (err && err.name === 'AbortError')) {
          if (!destroyed) updateSoundButtonUi();
          return;
        }
        videoEl.muted = true;
      }
    } else {
      videoEl.muted = true;
    }

    try {
      await videoEl.play();
      if (destroyed) return;
      playbackState = 'ACTIVE';
      scheduleRvfcSample();
      if (fallbackWrap) fallbackWrap.hidden = true;
    } catch (err) {
      if (!destroyed && err && err.name === 'NotAllowedError' && fallbackWrap && !RM) {
        fallbackWrap.hidden = false;
      }
    }
    if (!destroyed) updateSoundButtonUi();
  }

  function evaluateHealthAndAdaptation() {
    if (destroyed) return;
    sampleBufferDynamics();
    const hints = readNetworkHints();
    const obsMbps = getEffectiveObservedThroughputMbps(hints);
    const now = performance.now();

    if (RM || !isFilmOnScreen || document.hidden || pausedByScrollHide) {
      upgradeStableCount = 0;
      pendingUpgradeDeferredAt = 0;
      cancelPendingOutageCheck('Film off-screen or document hidden');
      cancelPendingRecoveryProbe('Film off-screen or document hidden');
      cancelPendingCapacityProbe('Film off-screen or document hidden');
      if (isSwitchingQuality && latestSwitchDirection === 'upgrade' && typeof activeUpgradeAbortFn === 'function') {
        activeUpgradeAbortFn('Hidden film pause', { recordBackoff: false });
      }
      return;
    }

    if (userPosterPreference) {
      cancelPendingOutageCheck('User poster');
      cancelPendingCapacityProbe('User poster');
      targetCandidateId = selectedProfileId;
      return;
    }

    if (hints.saveData) {
      cancelPendingOutageCheck('Save-Data active');
      cancelPendingCapacityProbe('Save-Data active');
      upgradeStableCount = 0;
      posterRecoverStableCount = 0;
      targetCandidateId = null;
      return;
    }

    if (outageCheckInFlight) return;

    if (isSwitchingQuality && latestSwitchDirection === 'upgrade' && typeof activeUpgradeAbortFn === 'function') {
      const tProf = selectedProfileId ? QUALITY_PROFILES[selectedProfileId] : null;
      const allowNqeAbort = !nqeAdvisoryOverridden;
      if (allowNqeAbort && hints.available && tProf && (hints.effectiveType === '2g' || (hints.downlink !== null && hints.downlink < (tProf.bitratebps / 1_000_000) * 0.65))) {
        activeUpgradeAbortFn(`Mid-upgrade drop (${hints.effectiveType} ${hints.downlink ?? '?'}Mbps)`);
        return;
      }
    }

    if ((fallbackState === 'LOW_BANDWIDTH_POSTER' || isRecoverablePosterFallback()) && (!selectedProfileId || isRecoverablePosterFallback())) {
      targetCandidateId = 'light_30';
      const allowNetInfoRecovery = fallbackState !== 'MEDIA_ERROR_POSTER';
      const recoveredNetInfo = allowNetInfoRecovery && hints.online && hints.available && hints.effectiveType === '4g' && hints.downlink !== null && hints.downlink >= 3.0 && (hints.rtt === null || hints.rtt <= 180);
      if (recoveredNetInfo) {
        if (lastNetworkImproveTs < 0) lastNetworkImproveTs = now;
        posterRecoverStableCount += 1;
        if (posterRecoverStableCount >= UPGRADE_STABLE_SAMPLES_REQUIRED && totalSwitchCount < MAX_AUTO_SWITCHES_PER_SESSION) {
          posterRecoverStableCount = 0;
          cancelPendingRecoveryProbe('NetInfo recovery promoted');
          lastNetworkImproveTs = performance.now();
          networkCap = 'light_30';
          networkCapSource = 'poster_recovery';
          stallTimestamps = [];
          loadAndStartSelectedProfile('light_30', { preserveTime: fallbackState === 'STALLED_POSTER' });
        }
      } else if (isRecoverablePosterFallback()) {
        posterRecoverStableCount = 0;
        const gate = canScheduleRecoveryProbe();
        if (gate.allowed && !recoveryProbeTimer && !activeRecoveryAbortCtrl) {
          scheduleNextRecoveryProbe();
        }
      } else {
        posterRecoverStableCount = 0;
      }
      return;
    }

    if (!selectedProfileId || fallbackState !== 'NONE' || isSwitchingQuality || videoEl.paused) return;

    const prof = QUALITY_PROFILES[selectedProfileId];
    const dur = Number.isFinite(videoEl.duration) && videoEl.duration > 5 ? videoEl.duration : 22.95;
    const maxBufEnd = videoEl.buffered && videoEl.buffered.length ? videoEl.buffered.end(videoEl.buffered.length - 1) : 0;
    isLoopFullyBuffered = maxBufEnd >= dur - 0.65;
    const bufAhead = getBufferedAheadSec();

    stallTimestamps = stallTimestamps.filter((ts) => now - ts < REBUFFER_WINDOW_MS);
    const recentActiveOrPostStalls = stallTimestamps.filter((ts) => {
      if (lastNetworkImproveTs > 0 && ts < lastNetworkImproveTs + POST_RECOVERY_SETTLE_GRACE_MS && activeWaitStartMs === null) {
        return false;
      }
      return true;
    });

    const rttMargin = hints.available && hints.rtt !== null ? Math.min(1.1, hints.rtt / 1000) : 0.08;
    const switchMarginSec = clamp(avgSwitchDelaySec + rttMargin, 0.85, 2.3);
    const atRiskBufThreshold = Math.max(2.45, switchMarginSec + 1.25);
    const watchBufThreshold = atRiskBufThreshold + 2.2;

    let decoderAlert = false;
    let decoderAlertReason = '';
    const q = typeof videoEl.getVideoPlaybackQuality === 'function' ? videoEl.getVideoPlaybackQuality() : null;
    const recentStallCount = recentActiveOrPostStalls.filter((ts) => now - ts < 6000).length;
    const activePlayingElapsed = activePlayStartMs > 0 ? now - activePlayStartMs : 0;

    if (activePlayingElapsed >= WARMUP_MS && !warmupBaselined) {
      warmupBaselined = true;
      winStartMs = now;
      winStartTotalFrames = q ? q.totalVideoFrames : 0;
      winStartDroppedFrames = q ? q.droppedVideoFrames : 0;
      decoderDegradeStreak = 0;
    }

    if (warmupBaselined && prof && prof.nextLowerCpu && activePlayingElapsed >= WARMUP_MS && now - lastSwitchTs >= DOWNGRADE_COOLDOWN_MS) {
      const winElapsed = now - winStartMs;
      if (winElapsed >= HEALTH_WINDOW_MS && q) {
        const totalNow = q.totalVideoFrames;
        const droppedNow = q.droppedVideoFrames;
        const dTot = totalNow - winStartTotalFrames;
        const dDrop = droppedNow - winStartDroppedFrames;
        const ratio = dTot > 0 ? dDrop / dTot : 0;
        const notStarving = videoEl.readyState >= 3 && activeWaitStartMs === null && recentStallCount === 0;

        if (notStarving && dTot >= MIN_WINDOW_FRAMES && dDrop >= MIN_WINDOW_DROPPED && ratio > SUSTAINED_DROP_PCT) {
          decoderDegradeStreak += 1;
          if (decoderDegradeStreak >= 2) {
            decoderAlert = true;
            decoderAlertReason = 'Sustained decoder drops';
          }
        } else if (notStarving && selectedProfileId === 'high_60' && dTot >= 45 && liveMeasuredFps !== null && liveMeasuredFps < MIN_60FPS_ACHIEVED) {
          decoderDegradeStreak += 1;
          if (decoderDegradeStreak >= 2) {
            decoderAlert = true;
            decoderAlertReason = 'Sustained low 60fps cadence';
          }
        } else if (dTot >= MIN_WINDOW_FRAMES) {
          decoderDegradeStreak = 0;
        }
        winStartMs = now;
        winStartTotalFrames = totalNow;
        winStartDroppedFrames = droppedNow;
      }
    }
    const decoderWarning = decoderDegradeStreak > 0 && !decoderAlert;

    const profMbps = prof.bitratebps / 1_000_000;
    const sustainedPostStartupDrain = activePlayingElapsed > 3200 && negativeSlopeStreak >= 4 && bufAhead <= atRiskBufThreshold;
    const strongBandwidthEvidence = obsMbps !== null && obsMbps >= profMbps * 1.25 && !sustainedPostStartupDrain;
    const recentDemuxProgress = (lastBufGrowthPerfMs > 0 && (now - lastBufGrowthPerfMs) < 1500) || (lastProgressPerfMs > 0 && (now - lastProgressPerfMs) < 1200);
    const throughputCorroboratesDrain =
      (obsMbps !== null && obsMbps < profMbps * 0.98) ||
      sustainedPostStartupDrain ||
      activeWaitStartMs !== null ||
      videoEl.readyState < 3 ||
      !recentDemuxProgress;

    const activeWaitMs = activeWaitStartMs !== null ? now - activeWaitStartMs : 0;
    const isCriticalBuffer = !isLoopFullyBuffered &&
      activePlayingElapsed > 1200 &&
      ((bufAhead <= 0.32 && bufferNetSlope < -0.10 && negativeSlopeStreak >= 2) ||
       (bufAhead <= 0.95 && bufferNetSlope < -0.14 && negativeSlopeStreak >= 3 && !strongBandwidthEvidence && throughputCorroboratesDrain));
    const isCriticalStall = activeWaitMs >= 950 || recentActiveOrPostStalls.length >= 2;
    const isPredictiveDepletionAtRisk = !isLoopFullyBuffered &&
      activePlayingElapsed >= 950 &&
      bufAhead > 0 &&
      !strongBandwidthEvidence &&
      negativeSlopeStreak >= 3 &&
      ((bufAhead <= atRiskBufThreshold && bufferNetSlope < -0.14 && (bufAhead >= 1.25 || throughputCorroboratesDrain)) ||
        (predictedTimeToEmptySec !== null && predictedTimeToEmptySec <= (switchMarginSec + 1.85) && bufAhead <= 3.0 && throughputCorroboratesDrain));

    const nqeWarningSuppressed = nqeAdvisoryOverridden && obsMbps !== null && obsMbps >= profMbps * 1.15 && bufferNetSlope >= 0;
    const networkSoftWarning = !isLoopFullyBuffered && (
      (!nqeWarningSuppressed && hints.available && hints.downlink !== null && hints.downlink < profMbps * 0.85) ||
      (negativeSlopeStreak >= 1 && bufAhead < watchBufThreshold)
    );

    if (isCriticalStall || isCriticalBuffer) healthState = 'CRITICAL';
    else if (decoderAlert || isPredictiveDepletionAtRisk) healthState = 'AT_RISK';
    else if (networkSoftWarning || decoderWarning) healthState = 'WATCH';
    else healthState = 'HEALTHY';

    if ((healthState === 'AT_RISK' || healthState === 'CRITICAL') && prof.nextLowerNet && now - lastSwitchTs >= DOWNGRADE_COOLDOWN_MS) {
      if (decoderAlert && !isPredictiveDepletionAtRisk && !isCriticalStall) {
        const nextCpu = prof.nextLowerCpu;
        decoderCap = minTierId(decoderCap, nextCpu);
        switchProfile('downgrade', nextCpu, decoderAlertReason, { capKind: 'decoder' });
        return;
      }

      if (isPredictiveDepletionAtRisk || isCriticalBuffer || isCriticalStall) {
        const choice = chooseNetworkDowngradeTarget(prof, hints, obsMbps, isCriticalStall, now, { isStartupTimeout: false, isCriticalBuffer });
        if (PROFILE_RANK[choice.targetId] < PROFILE_RANK[selectedProfileId]) {
          cancelPendingCapacityProbe('Predictive or critical network downgrade');
          networkCap = choice.targetId;
          networkCapSource = 'empirical_stall';
          nqeAdvisoryOverridden = false;
          capacityProbeBackoffUntil = Math.max(capacityProbeBackoffUntil, now + CAPACITY_PROBE_BACKOFF_SCHEDULE_MS[0]);
          switchProfile('downgrade', choice.targetId, choice.why, { capKind: 'network' });
          return;
        }
      }
    }

    if (healthState === 'AT_RISK' || healthState === 'CRITICAL') {
      cancelPendingCapacityProbe(`Health state ${healthState}`);
      upgradeStableCount = 0;
      return;
    }

    const capGate = canScheduleCapacityProbe(hints, now);
    if (capGate.allowed && !capacityProbeTimer && !activeCapacityAbortCtrl) {
      scheduleNextCapacityProbe();
    }

    if (totalSwitchCount >= MAX_AUTO_SWITCHES_PER_SESSION) {
      targetCandidateId = selectedProfileId;
      return;
    }

    const reqUpgradeCooldown = lastSwitchKind === 'downgrade' ? UPGRADE_COOLDOWN_AFTER_DOWNGRADE_MS : UPGRADE_COOLDOWN_AFTER_UPGRADE_MS;
    if (lastSwitchTs > 0 && (now - lastSwitchTs) < reqUpgradeCooldown) {
      upgradeStableCount = 0;
      return;
    }

    const candidateId = computeBestUpgradeCandidate(hints, obsMbps);
    targetCandidateId = candidateId;

    if (!candidateId || PROFILE_RANK[candidateId] <= PROFILE_RANK[selectedProfileId]) {
      upgradeStableCount = 0;
      pendingUpgradeDeferredAt = 0;
      return;
    }

    if (now < (failedUpgradeBackoffUntil[candidateId] || 0)) {
      upgradeStableCount = 0;
      return;
    }

    const activePostStallBlocked = lastPostImprovementStallTs > 0 && now - lastPostImprovementStallTs < POST_RECOVERY_STALL_LOCKOUT_MS;
    const preStallSettling = activeWaitStartMs === null && lastPreImprovementStallResolvedTs > 0 && now - lastPreImprovementStallResolvedTs < PRE_IMPROVEMENT_SETTLE_MS;
    const bufferOk = bufAhead >= MIN_BUFFER_FOR_UPGRADE_SEC || isLoopFullyBuffered;
    const winTot = q ? Math.max(0, q.totalVideoFrames - winStartTotalFrames) : 0;
    const winDrop = q ? Math.max(0, q.droppedVideoFrames - winStartDroppedFrames) : 0;
    const dropRatio = winTot >= 24 ? winDrop / winTot : 0;

    if (activeWaitStartMs !== null || activePostStallBlocked || preStallSettling || !bufferOk || dropRatio > 0.12) {
      upgradeStableCount = 0;
      pendingUpgradeDeferredAt = 0;
      return;
    }

    if (lastNetworkImproveTs < 0) lastNetworkImproveTs = now;
    upgradeStableCount += 1;
    if (upgradeStableCount < UPGRADE_STABLE_SAMPLES_REQUIRED) return;

    if (!pendingUpgradeDeferredAt) pendingUpgradeDeferredAt = now;
    const sp = evaluateSafeUpgradeTiming();
    if (!sp.ready) return;

    networkCap = null;
    switchProfile('upgrade', candidateId, `Recovery upgrade (${sp.holdReason})`, { capKind: 'none' });
  }

  async function bootAdaptiveExperience() {
    if (destroyed || bootInitiated) return;
    bootInitiated = true;
    pendingBootOnVisible = false;
    bootPerfNow = performance.now();
    throughputEpochTs = bootPerfNow;

    const decision = await selectInitialProfile();
    if (destroyed) return;

    if (decision.mode === 'inactive') {
      playbackState = 'REDUCED_MOTION_PAUSED';
      selectedProfileId = null;
      return;
    }

    const posterMap = {
      poster_savedata: ['SAVE_DATA_POSTER', 'Play Film (2.7 MiB)'],
      poster_lowbw: ['LOW_BANDWIDTH_POSTER', 'Play Film (2.7 MiB)'],
      poster_offline: ['OFFLINE_POSTER', 'Offline · Retry Film'],
      poster_unsupported: ['UNSUPPORTED_CODEC_POSTER', null]
    };

    if (posterMap[decision.mode]) {
      playbackState = 'POSTER_FALLBACK';
      selectedProfileId = null;
      const [state, pill] = posterMap[decision.mode];
      setPosterFallbackMode(state, pill);
      return;
    }

    if (!bufferSamplerTimer) {
      bufferSamplerTimer = window.setInterval(sampleBufferDynamics, BUFFER_SAMPLE_INTERVAL_MS);
    }
    if (!controllerTimer) {
      controllerTimer = window.setInterval(evaluateHealthAndAdaptation, CONTROLLER_INTERVAL_MS);
    }

    await loadAndStartSelectedProfile(decision.profileId);
  }

  function maybeBootAdaptiveExperience() {
    if (destroyed || bootInitiated) return;
    if (awaitingDeepLinkScroll || (!RM && !isFilmOnScreen)) {
      pendingBootOnVisible = true;
      playbackState = 'HIDDEN_PAUSED';
      return;
    }
    bootAdaptiveExperience();
  }

  function handleVisibilityChangeMetrics(m) {
    if (destroyed) return;
    if (RM) {
      clearDeepLinkDeferredGuard();
      isFilmOnScreen = false;
      if (!videoEl.paused) videoEl.pause();
      playbackState = 'REDUCED_MOTION_PAUSED';
      return;
    }

    const prev = isFilmOnScreen;
    isFilmOnScreen = Boolean(m && m.onScreen);

    if (!isFilmOnScreen) {
      clearDeepLinkDeferredGuard();
      upgradeStableCount = 0;
      cancelPendingOutageCheck('Rendered film rect off-viewport');
      cancelPendingRecoveryProbe('Rendered film rect off-viewport');
      cancelPendingCapacityProbe('Rendered film rect off-viewport');
      if (isSwitchingQuality && latestSwitchDirection === 'upgrade' && typeof activeUpgradeAbortFn === 'function') {
        activeUpgradeAbortFn('Rendered film rect off-viewport', { recordBackoff: false });
      }
      if (!videoEl.paused) {
        lastPreservedTimestamp = videoEl.currentTime || lastPreservedTimestamp;
        pausedByScrollHide = true;
        playbackState = 'HIDDEN_PAUSED';
        videoEl.pause();
      }
      return;
    }

    if (awaitingDeepLinkScroll) {
      return;
    }

    if (pendingBootOnVisible && !bootInitiated) {
      const isIntroActive = Boolean(docEl && docEl.classList?.contains('has-intro') && root.getElementById?.('mondo-intro'));
      if (!isIntroActive) {
        bootAdaptiveExperience();
        return;
      }
    }

    if (!prev && !document.hidden) {
      if (pausedByScrollHide) {
        pausedByScrollHide = false;
        if (deferredMediaErrorProfileId && !userPosterPreference) {
          const savedFailedId = deferredMediaErrorProfileId;
          deferredMediaErrorProfileId = null;
          runOutageConfirmationAndFallback(savedFailedId);
        } else if (isRecoverablePosterFallback() && !pausedByTabHide && !userPosterPreference) {
          scheduleNextRecoveryProbe();
          scheduleDeferredEvaluation();
        } else if (fallbackState === 'NONE' && selectedProfileId && !userPosterPreference) {
          resumePreservedPlayback();
          scheduleDeferredEvaluation();
        }
      } else if (deferredMediaErrorProfileId && !pausedByTabHide && !userPosterPreference) {
        const savedFailedId = deferredMediaErrorProfileId;
        deferredMediaErrorProfileId = null;
        runOutageConfirmationAndFallback(savedFailedId);
      } else if (isRecoverablePosterFallback() && !pausedByTabHide && !userPosterPreference) {
        scheduleNextRecoveryProbe();
        scheduleDeferredEvaluation();
      } else if (bootInitiated && fallbackState === 'NONE' && selectedProfileId && videoEl.paused && !pausedByTabHide && !userPosterPreference) {
        resumePreservedPlayback();
      }
    }
  }

  async function onSoundBtnClick() {
    if (destroyed) return;
    if (!selectedProfileId && (fallbackState === 'SAVE_DATA_POSTER' || fallbackState === 'LOW_BANDWIDTH_POSTER')) {
      savedSoundPref = 'on';
      saveSoundPreference('on');
      userPosterPreference = false;
      if (!bufferSamplerTimer) bufferSamplerTimer = window.setInterval(sampleBufferDynamics, BUFFER_SAMPLE_INTERVAL_MS);
      if (!controllerTimer) controllerTimer = window.setInterval(evaluateHealthAndAdaptation, CONTROLLER_INTERVAL_MS);
      bootInitiated = true;
      await loadAndStartSelectedProfile('light_30');
      if (destroyed) return;
      videoEl.muted = false;
      videoEl.volume = BASE_SOUND_VOLUME;
      await resumePreservedPlayback();
      updateSoundButtonUi();
      return;
    }

    if (videoEl.muted) {
      videoEl.muted = false;
      videoEl.volume = BASE_SOUND_VOLUME;
      savedSoundPref = 'on';
      saveSoundPreference('on');
      wasUnmutedBeforeStall = true;
      await resumePreservedPlayback();
    } else {
      videoEl.muted = true;
      savedSoundPref = 'muted';
      saveSoundPreference('muted');
      wasUnmutedBeforeStall = false;
    }
    if (!destroyed) updateSoundButtonUi();
  }

  async function onFallbackBtnClick() {
    if (destroyed) return;
    if (!selectedProfileId) {
      bootInitiated = true;
      await loadAndStartSelectedProfile('light_30');
      if (destroyed) return;
    }
    try {
      videoEl.muted = false;
      videoEl.volume = BASE_SOUND_VOLUME;
      savedSoundPref = 'on';
      saveSoundPreference('on');
      await videoEl.play();
      if (destroyed) return;
      playbackState = 'ACTIVE';
      scheduleRvfcSample();
      if (fallbackWrap) fallbackWrap.hidden = true;
    } catch {
      if (destroyed) return;
      videoEl.muted = true;
      try {
        await videoEl.play();
        if (destroyed) return;
        playbackState = 'ACTIVE';
        scheduleRvfcSample();
        if (fallbackWrap) fallbackWrap.hidden = true;
      } catch { /* keep fallback */ }
    }
    if (!destroyed) updateSoundButtonUi();
  }

  async function onResilienceBtnClick() {
    if (destroyed) return;
    cancelPendingOutageCheck('User manual Retry Film');
    cancelPendingRecoveryProbe('User manual Retry Film');
    cancelPendingCapacityProbe('User manual Retry Film');
    resetOutageSessionActiveFlags();
    userPosterPreference = false;
    posterEpisodeProbeFailures = 0;
    posterConsecutiveGoodProbes = 0;
    posterRestartAttemptsEpisode = 0;
    stallTimestamps = [];
    const retryTier = selectedProfileId || 'light_30';
    bootInitiated = true;
    await loadAndStartSelectedProfile(retryTier, { preserveTime: lastPreservedTimestamp > 0.05 });
  }

  function onVideoProgress() {
    if (destroyed) return;
    const now = performance.now();
    lastProgressPerfMs = now;
    if (videoEl.buffered && videoEl.buffered.length) {
      const end = videoEl.buffered.end(videoEl.buffered.length - 1);
      if (end > lastBufEnd + 0.08) lastBufGrowthPerfMs = now;
    }
  }

  function onVideoLoadedData() {
    if (!destroyed && videoEl.readyState >= 2) markFirstDecodedFrame();
  }

  function onVideoPlaying() {
    if (destroyed) return;
    markFirstDecodedFrame();
    clearSwitchBridgeFrame();
    const now = performance.now();
    if (startupWaitConfirmTimer) {
      clearTimeout(startupWaitConfirmTimer);
      startupWaitConfirmTimer = 0;
    }
    if (firstPlayingMs === null) firstPlayingMs = now;
    activePlayStartMs = now;
    resetHealthWindow();

    if (activeWaitStartMs !== null) {
      if (lastNetworkImproveTs < 0 || activeWaitStartMs < lastNetworkImproveTs) {
        lastPreImprovementStallResolvedTs = now;
      }
      activeWaitStartMs = null;
    }
    if (rebufferWatchdogTimer) {
      clearTimeout(rebufferWatchdogTimer);
      rebufferWatchdogTimer = 0;
    }
    if (fallbackWrap) fallbackWrap.hidden = true;
    if (fallbackState !== 'NONE') {
      resetOutageSessionActiveFlags();
      setPosterFallbackMode('NONE');
    }
    if (!document.hidden && isFilmOnScreen) {
      playbackState = 'ACTIVE';
      scheduleRvfcSample();
    }
    updateSoundButtonUi();
  }

  function onVideoWaiting() {
    if (destroyed || isSwitchingQuality || videoEl.seeking || (performance.now() - lastSeekTs < 450)) return;
    if (firstPlayingMs !== null && activeWaitStartMs === null && !videoEl.paused && isFilmOnScreen) {
      const now = performance.now();
      const isInitialRangeFill = (videoEl.currentTime || 0) < 0.45 && activePlayStartMs > 0 && (now - activePlayStartMs) < 1100;
      const recordStallEvent = (eventNow) => {
        if (destroyed || activeWaitStartMs !== null || videoEl.paused || !isFilmOnScreen) return;
        rebufferCount += 1;
        activeWaitStartMs = eventNow;
        upgradeStableCount = 0;
        stallTimestamps = stallTimestamps.filter((ts) => eventNow - ts < REBUFFER_WINDOW_MS);
        stallTimestamps.push(eventNow);

        if (lastNetworkImproveTs > 0 && eventNow >= lastNetworkImproveTs + POST_RECOVERY_SETTLE_GRACE_MS) {
          lastPostImprovementStallTs = eventNow;
        }
        if (!selectedProfileId) return;

        const prof = QUALITY_PROFILES[selectedProfileId];
        const nextNet = prof ? prof.nextLowerNet : null;
        if (nextNet) {
          if (stallTimestamps.length >= 2 && (eventNow - lastSwitchTs >= DOWNGRADE_COOLDOWN_MS || lastSwitchTs < 0)) {
            const hints = readNetworkHints();
            const choice = chooseNetworkDowngradeTarget(prof, hints, getEffectiveObservedThroughputMbps(hints), true, eventNow, { isStartupTimeout: false });
            networkCap = choice.targetId;
            networkCapSource = 'empirical_stall';
            nqeAdvisoryOverridden = false;
            capacityProbeBackoffUntil = Math.max(capacityProbeBackoffUntil, eventNow + CAPACITY_PROBE_BACKOFF_SCHEDULE_MS[0]);
            cancelPendingCapacityProbe('Waiting stall downgrade');
            switchProfile('downgrade', choice.targetId, choice.why);
          } else if (!rebufferWatchdogTimer) {
            rebufferWatchdogTimer = window.setTimeout(() => {
              rebufferWatchdogTimer = 0;
              if (!destroyed && activeWaitStartMs !== null && selectedProfileId && QUALITY_PROFILES[selectedProfileId]?.nextLowerNet) {
                const nowCb = performance.now();
                const hints = readNetworkHints();
                const choice = chooseNetworkDowngradeTarget(QUALITY_PROFILES[selectedProfileId], hints, getEffectiveObservedThroughputMbps(hints), true, nowCb, { isStartupTimeout: false });
                networkCap = choice.targetId;
                networkCapSource = 'empirical_stall';
                nqeAdvisoryOverridden = false;
                capacityProbeBackoffUntil = Math.max(capacityProbeBackoffUntil, nowCb + CAPACITY_PROBE_BACKOFF_SCHEDULE_MS[0]);
                cancelPendingCapacityProbe('Prolonged stall downgrade');
                switchProfile('downgrade', choice.targetId, choice.why);
              }
            }, PROLONGED_STALL_MS);
          }
        } else if (selectedProfileId === 'light_30') {
          if (stallTimestamps.length >= 3 && getBufferedAheadSec() < 0.85) {
            enterStalledPosterMode('Retry Film');
            return;
          }
          if (!rebufferWatchdogTimer) {
            rebufferWatchdogTimer = window.setTimeout(() => {
              rebufferWatchdogTimer = 0;
              if (!destroyed && activeWaitStartMs !== null && isFilmOnScreen) {
                enterStalledPosterMode('Retry Film');
              }
            }, 3200);
          }
        }
      };

      if (isInitialRangeFill) {
        if (!startupWaitConfirmTimer) {
          const waitStartAt = now;
          const onResumeEarly = () => {};
          startupWaitConfirmTimer = window.setTimeout(() => {
            startupWaitConfirmTimer = 0;
            videoEl.removeEventListener('playing', onResumeEarly);
            if (!destroyed && videoEl.readyState < 3 && !videoEl.paused && activeWaitStartMs === null) {
              recordStallEvent(waitStartAt);
            }
          }, 980);
          videoEl.addEventListener('playing', onResumeEarly, { once: true });
        }
      } else {
        recordStallEvent(now);
      }
    }
  }

  function onVideoStalled() {
    if (destroyed) return;
    if (isSwitchingQuality && latestSwitchDirection === 'upgrade' && typeof activeUpgradeAbortFn === 'function') {
      activeUpgradeAbortFn('Stalled during upgrade load');
      return;
    }
    if (!hasDecodedFirstFrame && selectedProfileId && QUALITY_PROFILES[selectedProfileId]?.nextLowerNet) {
      const now = performance.now();
      const curProf = QUALITY_PROFILES[selectedProfileId];
      const hints = readNetworkHints();
      const choice = chooseNetworkDowngradeTarget(curProf, hints, getEffectiveObservedThroughputMbps(hints), true, now, { isStartupTimeout: true });
      networkCap = choice.targetId;
      networkCapSource = 'empirical_stall';
      nqeAdvisoryOverridden = false;
      capacityProbeBackoffUntil = Math.max(capacityProbeBackoffUntil, now + CAPACITY_PROBE_BACKOFF_SCHEDULE_MS[0]);
      cancelPendingCapacityProbe('Startup stall downgrade');
      switchProfile('downgrade', choice.targetId, choice.why);
    }
  }

  function onVideoError() {
    if (destroyed) return;
    clearWatchdogs();
    clearSwitchBridgeFrame();
    if (Number.isFinite(videoEl.currentTime) && videoEl.currentTime > 0) {
      lastPreservedTimestamp = Math.max(lastPreservedTimestamp, videoEl.currentTime);
    }
    if (isSwitchingQuality && latestSwitchDirection === 'upgrade' && typeof activeUpgradeAbortFn === 'function') {
      activeUpgradeAbortFn('Media load error on upgrade');
      return;
    }
    activeWaitStartMs = null;

    if (navigator.onLine === false || readNetworkHints().online === false) {
      enterMediaErrorOrOfflinePoster('OFFLINE_POSTER', 'Offline · Retry Film', { outageConfirmed: false });
      return;
    }

    if (!selectedProfileId) {
      enterMediaErrorOrOfflinePoster('MEDIA_ERROR_POSTER', 'Retry Film', { outageConfirmed: false });
      return;
    }

    const failedProfileId = selectedProfileId;
    const mediaErrCode = videoEl.error ? videoEl.error.code : 0;

    if (mediaErrCode === 3) {
      proceedWithStandardErrorFallback(failedProfileId, 'Media decode error on higher tier');
      return;
    }

    const gate = canRunOutageConfirmation();
    if (!gate.allowed) {
      isSwitchingQuality = false;
      if (gate.reason === 'SAVE_DATA') {
        enterMediaErrorOrOfflinePoster('SAVE_DATA_POSTER', 'Play Film (2.7 MiB)', { outageConfirmed: false });
      } else if (gate.reason === 'DOC_HIDDEN' || gate.reason === 'OFF_VIEWPORT') {
        deferredMediaErrorProfileId = failedProfileId;
        enterMediaErrorOrOfflinePoster('MEDIA_ERROR_POSTER', 'Retry Film', { outageConfirmed: false });
        deferredMediaErrorProfileId = failedProfileId;
      } else {
        enterMediaErrorOrOfflinePoster('MEDIA_ERROR_POSTER', 'Retry Film', { outageConfirmed: false });
      }
      return;
    }

    if (!outageCheckInFlight) {
      runOutageConfirmationAndFallback(failedProfileId);
    }
  }

  function onVideoTimeUpdate() {
    if (destroyed) return;
    const ct = videoEl.currentTime;
    if (!videoEl.paused && Number.isFinite(ct)) {
      lastPreservedTimestamp = ct;
    }
  }

  function onVideoEnded() {
    if (!destroyed && !RM && isFilmOnScreen && !document.hidden && fallbackState === 'NONE') {
      videoEl.play().catch(() => {});
    }
  }

  function onConnChange() {
    if (destroyed) return;
    const h = readNetworkHints();
    const now = performance.now();
    throughputEpochTs = now;
    observedBufferMbps = null;
    lastBufVelocityTs = 0;
    lastBufSampleTs = 0;
    bufferSampleCount = 0;

    if (h.saveData || h.effectiveType === '2g' || h.effectiveType === '3g' || (h.downlink !== null && h.downlink < 4.5)) {
      upgradeStableCount = 0;
      posterRecoverStableCount = 0;
      pendingUpgradeDeferredAt = 0;
    }
    if (h.saveData) {
      cancelPendingOutageCheck('Save-Data activated');
      cancelPendingRecoveryProbe('Save-Data activated');
      cancelPendingCapacityProbe('Save-Data activated');
      if (isSwitchingQuality && latestSwitchDirection === 'upgrade' && typeof activeUpgradeAbortFn === 'function') {
        activeUpgradeAbortFn('Save-Data activated mid-upgrade', { recordBackoff: false });
      }
    } else if (isSwitchingQuality && latestSwitchDirection === 'upgrade' && typeof activeUpgradeAbortFn === 'function') {
      const targetProf = selectedProfileId ? QUALITY_PROFILES[selectedProfileId] : null;
      const allowNqeAbort = !nqeAdvisoryOverridden;
      if (allowNqeAbort && targetProf && (h.effectiveType === '2g' || (h.downlink !== null && h.downlink < (targetProf.bitratebps / 1_000_000) * 0.75))) {
        activeUpgradeAbortFn(`Mid-upgrade network drop (${h.effectiveType} ${h.downlink ?? '?'}Mbps)`);
      }
    } else if (selectedProfileId && h.downlink !== null && h.downlink >= (QUALITY_PROFILES[selectedProfileId].bitratebps / 1e6) * UPGRADE_BITRATE_HEADROOM) {
      lastNetworkImproveTs = now;
    }
  }

  function onOffline() {
    if (destroyed) return;
    upgradeStableCount = 0;
    posterRecoverStableCount = 0;
    cancelPendingOutageCheck('Device offline');
    cancelPendingRecoveryProbe('Device offline');
    cancelPendingCapacityProbe('Device offline');
    if (isSwitchingQuality && latestSwitchDirection === 'upgrade' && typeof activeUpgradeAbortFn === 'function') {
      activeUpgradeAbortFn('Device went offline mid-upgrade', { recordBackoff: false });
    }
    if (videoEl.readyState < 3 && isFilmOnScreen) {
      resetOutageSessionActiveFlags();
      playbackState = 'POSTER_FALLBACK';
      setPosterFallbackMode('OFFLINE_POSTER', 'Offline · Retry Film');
    }
  }

  function onOnline() {
    if (destroyed) return;
    lastNetworkImproveTs = performance.now();
    throughputEpochTs = lastNetworkImproveTs;
    posterEpisodeProbeFailures = 0;
    posterRestartAttemptsEpisode = 0;
    if ((fallbackState === 'OFFLINE_POSTER' || fallbackState === 'MEDIA_ERROR_POSTER' || fallbackState === 'STALLED_POSTER') && !RM && isFilmOnScreen && !document.hidden) {
      const tier = selectedProfileId || 'light_30';
      cancelPendingOutageCheck('Online event triggered');
      cancelPendingRecoveryProbe('Online event triggered');
      resetOutageSessionActiveFlags();
      setPosterFallbackMode('NONE');
      bootInitiated = true;
      loadAndStartSelectedProfile(tier, { preserveTime: lastPreservedTimestamp > 0.05 });
    }
  }

  function onVisibilityChange() {
    if (destroyed || RM) return;
    if (document.hidden) {
      upgradeStableCount = 0;
      cancelPendingOutageCheck('Document hidden');
      cancelPendingRecoveryProbe('Document hidden');
      cancelPendingCapacityProbe('Document hidden');
      if (isSwitchingQuality && latestSwitchDirection === 'upgrade' && typeof activeUpgradeAbortFn === 'function') {
        activeUpgradeAbortFn('Tab hidden', { recordBackoff: false });
      }
      if (!videoEl.paused) {
        lastPreservedTimestamp = videoEl.currentTime || lastPreservedTimestamp;
        pausedByTabHide = true;
        playbackState = 'TAB_PAUSED';
        videoEl.pause();
      }
      morphController.syncVisibility();
    } else {
      morphController.syncVisibility();
      if (pausedByTabHide) {
        pausedByTabHide = false;
        if (isFilmOnScreen && !pausedByScrollHide && fallbackState === 'NONE' && !userPosterPreference) {
          resumePreservedPlayback();
          scheduleDeferredEvaluation();
        }
      }
      if (deferredMediaErrorProfileId && isFilmOnScreen && !pausedByScrollHide && !userPosterPreference) {
        const savedFailedId = deferredMediaErrorProfileId;
        deferredMediaErrorProfileId = null;
        runOutageConfirmationAndFallback(savedFailedId);
      } else if (isRecoverablePosterFallback() && isFilmOnScreen && !pausedByScrollHide) {
        scheduleNextRecoveryProbe();
      }
    }
  }

  const morphController = createMorphAndVisibilityController({
    elements,
    reducedMotion: RM,
    onDisplayCeilingChange: (disp) => {
      displayCeiling = disp.displayCeiling;
    },
    onVisibilityChange: handleVisibilityChangeMetrics
  });

  soundBtn?.addEventListener('click', onSoundBtnClick);
  fallbackBtn?.addEventListener('click', onFallbackBtnClick);
  resilienceBtn?.addEventListener('click', onResilienceBtnClick);

  videoEl.addEventListener('progress', onVideoProgress);
  videoEl.addEventListener('loadeddata', onVideoLoadedData);
  videoEl.addEventListener('playing', onVideoPlaying);
  videoEl.addEventListener('waiting', onVideoWaiting);
  videoEl.addEventListener('stalled', onVideoStalled);
  videoEl.addEventListener('error', onVideoError);
  videoEl.addEventListener('pause', updateSoundButtonUi);
  videoEl.addEventListener('volumechange', updateSoundButtonUi);
  videoEl.addEventListener('timeupdate', onVideoTimeUpdate);
  videoEl.addEventListener('ended', onVideoEnded);

  const connObj = navigator.connection || navigator.mozConnection || navigator.webkitConnection || null;
  if (connObj && typeof connObj.addEventListener === 'function') {
    connObj.addEventListener('change', onConnChange);
  }
  function onHashOrHistoryNavigation() {
    if (destroyed) return;
    if (awaitingDeepLinkScroll && !hasPendingDownstreamHashNavigation()) {
      clearDeepLinkDeferredGuard();
    }
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => {
        if (!destroyed) morphController.refresh();
      });
    } else {
      morphController.refresh();
    }
  }

  window.addEventListener('offline', onOffline);
  window.addEventListener('online', onOnline);
  window.addEventListener('hashchange', onHashOrHistoryNavigation);
  window.addEventListener('popstate', onHashOrHistoryNavigation);
  document.addEventListener('visibilitychange', onVisibilityChange);

  updateSoundButtonUi();

  // Decision D1 — Option A: defer adaptive video boot while #mondo-intro is active
  const introEl = root.getElementById ? root.getElementById('mondo-intro') : document.getElementById('mondo-intro');
  const waitingForIntro = Boolean(docEl && docEl.classList?.contains('has-intro') && introEl);

  // Batch 04: defer initial boot transiently if startup has a valid downstream hash target
  // whose destination places the film offscreen once fragment / anchor scroll completes.
  if (!waitingForIntro && hasPendingDownstreamHashNavigation()) {
    awaitingDeepLinkScroll = true;

    const releaseAndCheckVisibility = () => {
      if (destroyed || !awaitingDeepLinkScroll) return;
      clearDeepLinkDeferredGuard();
      morphController.refresh();
      if (pendingBootOnVisible && !bootInitiated && !RM && isFilmOnScreen) {
        maybeBootAdaptiveExperience();
      }
    };

    const scheduleDeepLinkSettle = (delayMs) => {
      if (deepLinkSettleTimer) clearTimeout(deepLinkSettleTimer);
      deepLinkSettleTimer = window.setTimeout(() => {
        deepLinkSettleTimer = 0;
        releaseAndCheckVisibility();
      }, delayMs);
    };

    const onDeepLinkScroll = () => {
      if (!awaitingDeepLinkScroll) return;
      scheduleDeepLinkSettle(220);
    };
    const onDeepLinkScrollEnd = () => {
      if (!awaitingDeepLinkScroll) return;
      scheduleDeepLinkSettle(40);
    };
    const onDeepLinkUserInterrupt = (e) => {
      if (!awaitingDeepLinkScroll) return;
      if (e && e.type === 'keydown') {
        const navKeys = ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '];
        if (!navKeys.includes(e.key)) return;
      }
      releaseAndCheckVisibility();
    };

    window.addEventListener('scroll', onDeepLinkScroll, { passive: true });
    window.addEventListener('scrollend', onDeepLinkScrollEnd, { passive: true });
    window.addEventListener('wheel', onDeepLinkUserInterrupt, { passive: true });
    window.addEventListener('touchstart', onDeepLinkUserInterrupt, { passive: true });
    window.addEventListener('keydown', onDeepLinkUserInterrupt);

    removeDeepLinkListeners = () => {
      window.removeEventListener('scroll', onDeepLinkScroll);
      window.removeEventListener('scrollend', onDeepLinkScrollEnd);
      window.removeEventListener('wheel', onDeepLinkUserInterrupt);
      window.removeEventListener('touchstart', onDeepLinkUserInterrupt);
      window.removeEventListener('keydown', onDeepLinkUserInterrupt);
    };

    // Upper headroom if anchor scroll has not yet initiated after hydration/scripts settle
    scheduleDeepLinkSettle(650);
  }

  if (waitingForIntro && typeof MutationObserver === 'function') {
    introObserver = new MutationObserver(() => {
      if (destroyed) return;
      if (!docEl.classList.contains('has-intro')) {
        if (introObserver) {
          introObserver.disconnect();
          introObserver = null;
        }
        morphController.refresh();
        maybeBootAdaptiveExperience();
      }
    });
    introObserver.observe(docEl, { attributes: true, attributeFilter: ['class'] });
  } else {
    maybeBootAdaptiveExperience();
  }

  return {
    mounted: true,
    active: true,
    refresh() {
      if (!destroyed) morphController.refresh();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (introObserver) {
        introObserver.disconnect();
        introObserver = null;
      }

      cancelPendingOutageCheck('Runtime unmounted');
      cancelPendingRecoveryProbe('Runtime unmounted');
      cancelPendingCapacityProbe('Runtime unmounted');
      clearAllPendingTimeouts();

      if (rvfcHandle && typeof videoEl.cancelVideoFrameCallback === 'function') {
        try { videoEl.cancelVideoFrameCallback(rvfcHandle); } catch { /* ignore */ }
        rvfcHandle = 0;
      }

      soundBtn?.removeEventListener('click', onSoundBtnClick);
      fallbackBtn?.removeEventListener('click', onFallbackBtnClick);
      resilienceBtn?.removeEventListener('click', onResilienceBtnClick);

      videoEl.removeEventListener('progress', onVideoProgress);
      videoEl.removeEventListener('loadeddata', onVideoLoadedData);
      videoEl.removeEventListener('playing', onVideoPlaying);
      videoEl.removeEventListener('waiting', onVideoWaiting);
      videoEl.removeEventListener('stalled', onVideoStalled);
      videoEl.removeEventListener('error', onVideoError);
      videoEl.removeEventListener('pause', updateSoundButtonUi);
      videoEl.removeEventListener('volumechange', updateSoundButtonUi);
      videoEl.removeEventListener('timeupdate', onVideoTimeUpdate);
      videoEl.removeEventListener('ended', onVideoEnded);

      if (connObj && typeof connObj.removeEventListener === 'function') {
        connObj.removeEventListener('change', onConnChange);
      }
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('hashchange', onHashOrHistoryNavigation);
      window.removeEventListener('popstate', onHashOrHistoryNavigation);
      document.removeEventListener('visibilitychange', onVisibilityChange);

      try {
        videoEl.pause();
        if (videoEl.hasAttribute('src')) {
          videoEl.removeAttribute('src');
          videoEl.load();
        }
      } catch { /* ignore */ }

      morphController.destroy();
    }
  };
}
