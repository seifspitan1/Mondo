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

const SAFE_REUSE_BUFFER_AHEAD_SEC = 1.5;
const SAFE_REUSE_LOOP_WRAP_MIN_SEC = 0.75;
const LOOP_START_OFFSET_TOLERANCE_SEC = 0.15;
const LOOP_END_OFFSET_TOLERANCE_SEC = 0.25;
const RECOVERY_EPISODE_GRADUATE_PLAY_MS = 14000;
// Bounded recovery play() watchdog derived from light_30 startup watchdog and probe abort timeouts (6500ms)
const RECOVERY_PLAY_WATCHDOG_MS = 6500;
const RECOVERY_PROGRESS_GRACE_MS = 3000;
const RECOVERY_MAX_PLAY_WAIT_MS = RECOVERY_PLAY_WATCHDOG_MS * 3;
const RECOVERY_MANUAL_SUPERSESSION_STALL_MS = 2500;
const RECOVERY_MANUAL_PROGRESS_GRACE_MS = 1800;

function resolveComparableMediaUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  try {
    const base =
      typeof window !== 'undefined' && window.location && window.location.href
        ? window.location.href
        : 'https://mondo.local/';
    return new URL(trimmed, base).href;
  } catch {
    return trimmed;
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

function makeProbeAbortError(reason = 'The operation was aborted.') {
  const err = new Error(typeof reason === 'string' ? reason : 'The operation was aborted.');
  err.name = 'AbortError';
  return err;
}

function measureRangeProbeTiming(probeUrl, t0, tHeaders, tStreamEnd, receivedBytes = 0) {
  const resolvedUrl = new URL(probeUrl, window.location.href);
  const isCrossOrigin = resolvedUrl.origin !== window.location.origin;
  const wallTotalMs = Math.max(0.5, tStreamEnd - t0);
  const wallBodyMs = Math.max(0.5, tStreamEnd - tHeaders);
  const wallHeaderMs = Math.max(0.5, tHeaders - t0);

  let latest = null;
  try {
    if (typeof performance.getEntriesByName === 'function') {
      const entries = performance.getEntriesByName(resolvedUrl.href);
      latest = entries && entries.length ? entries[entries.length - 1] : null;
    }
  } catch { /* ignore */ }

  const hasCompleteEntry = Boolean(
    latest &&
    typeof latest.responseEnd === 'number' &&
    Number.isFinite(latest.responseEnd) &&
    latest.responseEnd > 0
  );
  const transferSize =
    hasCompleteEntry && typeof latest.transferSize === 'number' && Number.isFinite(latest.transferSize) && latest.transferSize >= 0
      ? latest.transferSize
      : null;
  const encodedBodySize =
    hasCompleteEntry && typeof latest.encodedBodySize === 'number' && Number.isFinite(latest.encodedBodySize) && latest.encodedBodySize >= 0
      ? latest.encodedBodySize
      : null;
  const startTime =
    hasCompleteEntry && typeof latest.startTime === 'number' && Number.isFinite(latest.startTime) && latest.startTime >= 0
      ? latest.startTime
      : null;
  const requestStart =
    hasCompleteEntry && typeof latest.requestStart === 'number' && Number.isFinite(latest.requestStart) && latest.requestStart > 0
      ? latest.requestStart
      : 0;
  const responseStart =
    hasCompleteEntry && typeof latest.responseStart === 'number' && Number.isFinite(latest.responseStart) && latest.responseStart > 0
      ? latest.responseStart
      : 0;
  const responseEnd = hasCompleteEntry ? latest.responseEnd : 0;

  // Zero-delta (responseEnd === responseStart) indicates timer clamping or memory-cache flush, not wire duration
  const resBodyMs = (hasCompleteEntry && responseStart > 0 && responseEnd > responseStart)
    ? (responseEnd - responseStart)
    : null;
  const resOriginStart = (startTime !== null && responseStart >= startTime) ? startTime : requestStart;
  const resHeaderMs =
    hasCompleteEntry && responseStart > 0 && responseStart >= resOriginStart && (startTime !== null || requestStart > 0)
      ? Math.max(0.5, responseStart - resOriginStart)
      : null;
  const requestLatencyMs = resHeaderMs !== null ? Math.max(wallHeaderMs, resHeaderMs) : wallHeaderMs;

  const minExpectedWireBytes = receivedBytes > 0 ? Math.max(1024, Math.floor(receivedBytes * 0.5)) : 0;
  const isHeaderOnlyOrPartialCache =
    hasCompleteEntry &&
    transferSize !== null &&
    transferSize > 0 &&
    minExpectedWireBytes > 0 &&
    transferSize < minExpectedWireBytes;
  const isSameOriginCacheHit =
    !isCrossOrigin &&
    (wallTotalMs < 1.2 || (hasCompleteEntry && transferSize === 0) || isHeaderOnlyOrPartialCache);
  const isCorsTaoCacheHit =
    isCrossOrigin &&
    (wallTotalMs < 0.6 || (hasCompleteEntry && transferSize === 0 && (encodedBodySize || 0) > 0) || isHeaderOnlyOrPartialCache);

  if (isSameOriginCacheHit || isCorsTaoCacheHit) {
    return {
      cachedReject: true,
      timingSource: 'CACHED',
      bodyTransferMs: Math.max(0.5, wallBodyMs),
      effectiveMs: wallTotalMs,
      headerLatencyMs: requestLatencyMs,
      endToEndMs: wallTotalMs
    };
  }

  const corsTaoOmitted =
    isCrossOrigin &&
    (!hasCompleteEntry || (transferSize === 0 && responseStart === 0 && (encodedBodySize || 0) === 0));
  const rawBodyMs = (!corsTaoOmitted && resBodyMs !== null) ? Math.max(resBodyMs, wallBodyMs) : wallBodyMs;
  const bodyTransferMs = Math.max(6, rawBodyMs);
  const timingSource = corsTaoOmitted
    ? 'WALL_CLOCK_CORS'
    : (resBodyMs !== null ? 'RESOURCE_TIMING' : 'WALL_CLOCK');

  // Separate (A) raw body transfer duration from (C) conservative sustained media delivery window,
  // discounting high TTFB/queueing latency and short single-window Range bursts.
  const moderateLatencyPenaltyMs = Math.max(0, Math.min(requestLatencyMs, 120) - 30) * 0.35;
  const highLatencyPenaltyMs = Math.max(0, requestLatencyMs - 120);
  const payloadRatio = receivedBytes > 0 ? clamp(receivedBytes / PROBE_MAX_BYTES, 0.25, 1) : 1;
  const shortWindowPenaltyMs = (1 - payloadRatio) * Math.max(18, requestLatencyMs * 0.5);
  const sustainedWindowMs = Math.max(
    bodyTransferMs,
    bodyTransferMs + moderateLatencyPenaltyMs + highLatencyPenaltyMs + shortWindowPenaltyMs
  );
  const endToEndMs = Math.max(wallTotalMs, requestLatencyMs + rawBodyMs);

  return {
    cachedReject: false,
    timingSource,
    bodyTransferMs,
    effectiveMs: sustainedWindowMs,
    headerLatencyMs: requestLatencyMs,
    endToEndMs
  };
}

async function waitForResourceTimingEntry(href, signal = null) {
  try {
    if (signal && signal.aborted) return;
    if (typeof performance.getEntriesByName === 'function' && performance.getEntriesByName(href).length) return;
    await new Promise((resolve) => {
      let timerId = 0;
      const onAbort = () => {
        if (timerId) {
          if (typeof window !== 'undefined' && typeof window.clearTimeout === 'function') {
            window.clearTimeout(timerId);
          } else {
            clearTimeout(timerId);
          }
          timerId = 0;
        }
        resolve();
      };
      if (signal && typeof signal.addEventListener === 'function') {
        signal.addEventListener('abort', onAbort, { once: true });
      }
      timerId = window.setTimeout(() => {
        timerId = 0;
        if (signal && typeof signal.removeEventListener === 'function') {
          signal.removeEventListener('abort', onAbort);
        }
        resolve();
      }, 15);
    });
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

  await waitForResourceTimingEntry(resolved.href, ctrl.signal);
  if (ctrl.signal.aborted) {
    throw makeProbeAbortError(ctrl.signal.reason);
  }
  const timing = measureRangeProbeTiming(resolved.href, t0, tHeaders, tStreamEnd, receivedBytes);
  if (timing.cachedReject && !allowCachedTiming) {
    throw new ProbeRejectError('PROBE_CACHED_REJECT', 'Cached probe response rejected', {
      httpStatus: resp.status,
      observedBytes: receivedBytes
    });
  }

  const transferMbps = Number(
    clamp((receivedBytes * 8) / (timing.bodyTransferMs / 1000) / 1_000_000, 0.05, 45).toFixed(2)
  );
  const payloadRatio = receivedBytes > 0 ? clamp(receivedBytes / PROBE_MAX_BYTES, 0.25, 1) : 1;
  const sampleConfidence = payloadRatio < 1 ? (0.45 + (0.55 * payloadRatio)) : 1;
  const rawSustainedMbps = (receivedBytes * 8) / (timing.effectiveMs / 1000) / 1_000_000;
  const sustainedMbps = Number(clamp(rawSustainedMbps * sampleConfidence, 0.05, 45).toFixed(2));

  return {
    httpStatus: resp.status,
    bytes: receivedBytes,
    transferMbps,
    sustainedMbps,
    estMbps: sustainedMbps,
    headerLatencyMs: Number(timing.headerLatencyMs.toFixed(1)),
    bodyTransferMs: Number(timing.bodyTransferMs.toFixed(1)),
    effectiveMs: Number(timing.effectiveMs.toFixed(1)),
    endToEndMs: Number(timing.endToEndMs.toFixed(1)),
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
    resilienceLabel,
    manualControlsWrap = null,
    manualPlayBtn = null,
    manualPlayIcon = null,
    manualPlayLabel = null,
    manualStatusEl = null
  } = elements;

  let RM = isReducedMotion();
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

  // P09-FIX-B: explicit manual playback state for reduced-motion mode (never persisted across visits)
  const MANUAL_PLAY_SVG = '<polygon points="6,4 20,12 6,20" />';
  const MANUAL_PAUSE_SVG = '<rect x="5" y="4" width="5" height="16" /><rect x="14" y="4" width="5" height="16" />';
  const MANUAL_LOAD_WATCHDOG_MS = 12000;
  let manualRmSession = false;
  let manualRmState = 'IDLE'; // IDLE | LOADING | PLAYING | PAUSED | FAILED
  let manualRmFailureReason = null;
  let manualRmStatusMsg = '';
  let manualRmOpSeq = 0;
  let manualRmLoadWatchdog = 0;
  let manualRmMutedPref = true; // always start muted in reduced-motion manual mode
  let saveDataConfirmedForManual = false;
  let rmMediaQuery = null;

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
  let recoveryProbeSeq = 0;
  let recoveryProbeTimer = 0;
  let recoveryProbeAbortTimer = 0;
  let activeRecoveryAbortCtrl = null;
  let posterEpisodeProbeFailures = 0;
  let posterConsecutiveGoodProbes = 0;
  let posterRestartAttemptsEpisode = 0;
  let lastAutoRestartAtMs = 0;
  let recoveryHealthyPlayMs = 0;
  let recoveryHealthSamplePerfMs = 0;
  let recoveryHealthSampleCt = null;

  // Buffered capacity reassessment state
  let capacityProbeCount = 0;
  let capacityProbeSeq = 0;
  let lastCapacityProbeMbps = null;
  let lastCapacityProbeTransferMbps = null;
  let lastCapacityProbeLatencyMs = null;
  let lastCapacityProbeTimingSource = null;
  let lastCapacityProbeAtMs = 0;
  let capacityProbeTimer = 0;
  let capacityProbeAbortTimer = 0;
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
  let activeSwitchCleanup = null;
  let activeInitSeekCleanup = null;
  let lastSeekTs = -1000;
  let switchStartedAtMs = 0;
  let switchProgressAtMs = 0;
  let switchBufSpanSec = 0;
  let activeSwitchPlayPendingSeq = 0;

  let recoverySeq = 0;
  let activeRecoveryPromise = null;
  let activeRecoveryProfileId = null;
  let activeRecoveryPlaySeq = 0;
  let activeRecoveryStartedAtMs = 0;
  let activeRecoveryProgressAtMs = 0;
  let activeRecoveryBufSpanSec = 0;
  let recoveryPlayWatchdogTimer = 0;
  let recoveryTimedOutAwaitingRetry = false;
  let playRejectedRequiresManualRetry = false;
  const pendingPlayCancelWaiters = new Set();

  let winStartMs = 0;
  let winStartTotalFrames = 0;
  let winStartDroppedFrames = 0;
  let rvfcTimestamps = [];
  let rvfcHandle = 0;
  let rvfcSeq = 0;
  let liveMeasuredFps = null;

  function clearWinTimeout(id) {
    if (!id) return;
    if (typeof window !== 'undefined' && typeof window.clearTimeout === 'function') {
      window.clearTimeout(id);
    } else {
      clearTimeout(id);
    }
  }

  function clearWinInterval(id) {
    if (!id) return;
    if (typeof window !== 'undefined' && typeof window.clearInterval === 'function') {
      window.clearInterval(id);
    } else {
      clearInterval(id);
    }
  }

  function clearInitSeekListeners() {
    if (typeof activeInitSeekCleanup === 'function') {
      const cleanupFn = activeInitSeekCleanup;
      activeInitSeekCleanup = null;
      try { cleanupFn(); } catch { /* ignore */ }
    }
  }

  function clearAllPendingTimeouts() {
    clearWatchdogs();
    clearRecoveryPlayWatchdog();
    cancelRvfcSample();
    if (upgradeRollbackTimer) { clearWinTimeout(upgradeRollbackTimer); upgradeRollbackTimer = 0; }
    if (startupWaitConfirmTimer) { clearWinTimeout(startupWaitConfirmTimer); startupWaitConfirmTimer = 0; }
    if (deferredEvalTimer) { clearWinTimeout(deferredEvalTimer); deferredEvalTimer = 0; }
    if (bufferSamplerTimer) { clearWinInterval(bufferSamplerTimer); bufferSamplerTimer = 0; }
    if (controllerTimer) { clearWinInterval(controllerTimer); controllerTimer = 0; }
    if (deepLinkSettleTimer) { clearWinTimeout(deepLinkSettleTimer); deepLinkSettleTimer = 0; }
    if (removeDeepLinkListeners) { removeDeepLinkListeners(); removeDeepLinkListeners = null; }
  }

  function clearDeepLinkDeferredGuard() {
    awaitingDeepLinkScroll = false;
    if (deepLinkSettleTimer) {
      clearWinTimeout(deepLinkSettleTimer);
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
        if (!e.responseStart || e.responseStart <= 0 || !Number.isFinite(e.responseEnd) || e.responseEnd <= e.responseStart) continue;
        const durMs = e.responseEnd - e.responseStart;
        const reqWaitMs =
          typeof e.requestStart === 'number' && Number.isFinite(e.requestStart) && e.requestStart > 0 && e.responseStart >= e.requestStart
            ? (e.responseStart - e.requestStart)
            : 0;
        const effDurMs = e.transferSize < 524_288 ? (durMs + Math.max(0, reqWaitMs - 120)) : durMs;
        if (e.transferSize >= MIN_RES_BYTES_FOR_TP && durMs >= MIN_RES_DUR_MS && effDurMs < 20000) {
          const rawMbps = (e.transferSize * 8) / (effDurMs / 1000) / 1_000_000;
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

  function getBufferedAheadSec(ranges = getMergedBufferedRanges()) {
    if (!ranges.length) return 0;
    const ct = Number.isFinite(videoEl.currentTime) ? videoEl.currentTime : 0;
    for (let i = 0; i < ranges.length; i++) {
      const [s, e] = ranges[i];
      if (ct >= s - 0.15 && ct <= e + 0.1) {
        return Math.max(0, e - ct);
      }
    }
    return 0;
  }

  function isBufferedLoopComplete(ranges, duration) {
    if (!ranges.length || !Number.isFinite(duration) || duration <= 5) return false;
    if (ranges.length !== 1) return false;
    const [start, end] = ranges[0];
    return (
      start <= LOOP_START_OFFSET_TOLERANCE_SEC &&
      end >= duration - LOOP_END_OFFSET_TOLERANCE_SEC &&
      (end - start) >= duration * 0.9
    );
  }

  function sampleBufferDynamics() {
    if (destroyed || !selectedProfileId) return;
    if (!isPlaybackVisibilityAllowed() || userPosterPreference || fallbackState !== 'NONE') {
      const keepPosterCtrl =
        !userPosterPreference &&
        isPlaybackVisibilityAllowed() &&
        canMonitorPosterRecovery() &&
        navigator.onLine !== false &&
        !readNetworkHints().saveData;
      stopAdaptiveMonitoring({ keepController: keepPosterCtrl });
      cancelRvfcSample();
      return;
    }
    const now = performance.now();
    const rawDur = Number(videoEl.duration);
    const ranges = getMergedBufferedRanges();
    isLoopFullyBuffered = !isSwitchingQuality && isBufferedLoopComplete(ranges, rawDur);
    if (videoEl.paused || !ranges.length || isSwitchingQuality) {
      updateRecoveryHealthProgress(now);
      return;
    }
    const prof = QUALITY_PROFILES[selectedProfileId];
    if (!prof) return;
    const ct = Number.isFinite(videoEl.currentTime) ? videoEl.currentTime : 0;
    const dur = Number.isFinite(rawDur) && rawDur > 5 ? rawDur : 22.95;
    const bufAhead = getBufferedAheadSec(ranges);
    const maxBufEnd = ranges[ranges.length - 1][1];
    updateRecoveryHealthProgress(now);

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
        if (
          bufFresh &&
          observedBufferMbps !== null &&
          lastBufVelocityTs >= lastCapacityProbeAtMs &&
          activePlayStartMs > 0 &&
          now - activePlayStartMs > 1800 &&
          observedBufferMbps < freshCapMbps * 0.7
        ) {
          return Number(((freshCapMbps * 0.35) + (observedBufferMbps * 0.65)).toFixed(2));
        }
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

  function checkExactCodecSupport(profile) {
    try {
      const exact = videoEl.canPlayType(profile.mimeCodec);
      return exact === 'probably' || exact === 'maybe' ? exact : '';
    } catch {
      return 'maybe';
    }
  }

  function checkCodecSupport(profile) {
    const exact = checkExactCodecSupport(profile);
    if (exact) return exact;
    try {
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

    const failed60 = Boolean(mc60Result && (mc60Result.supported === false || mc60Result.smooth === false));
    const failed30 = Boolean(mc30Result && (mc30Result.supported === false || mc30Result.smooth === false));
    let mcCap = null;
    if (failed60 && !failed30) {
      mcCap = 'high_30';
    } else if (failed30) {
      const rBal = await queryMediaCapabilities(QUALITY_PROFILES.balanced_30);
      if (destroyed) return;
      const failedBal = Boolean(rBal && (rBal.supported === false || rBal.smooth === false));
      mcCap = failedBal ? 'light_30' : 'balanced_30';
    }
    decoderCap = mcCap ? minTierId(decoderCap, mcCap) : decoderCap;
  }

  async function selectInitialProfile({ allowManualRm = false } = {}) {
    const hints = readNetworkHints();
    if (RM && !allowManualRm) {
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

    if (hints.saveData && !(allowManualRm && saveDataConfirmedForManual)) {
      return { mode: 'poster_savedata', profileId: null, reason: 'Save-Data enabled — poster-first (zero video downloads)' };
    }

    if (
      !allowManualRm &&
      hints.available &&
      (hints.effectiveType === 'slow-2g' ||
        (hints.effectiveType === '2g' && (hints.downlink === null || hints.downlink <= 0.45)))
    ) {
      networkCap = 'light_30';
      networkCapSource = 'advisory_nqe';
      return { mode: 'poster_lowbw', profileId: null, reason: `Severe low bandwidth (${hints.effectiveType} ${hints.downlink ?? '?'}Mbps) — poster-first` };
    }

    const orderedTiers = ['high_60', 'high_30', 'balanced_30', 'light_30'];
    let highestExactSupported = null;
    for (const id of orderedTiers) {
      if (checkExactCodecSupport(QUALITY_PROFILES[id])) {
        highestExactSupported = id;
        break;
      }
    }
    if (highestExactSupported) {
      if (highestExactSupported !== 'high_60') {
        decoderCap = minTierId(decoderCap, highestExactSupported);
      }
    } else if (!checkCodecSupport(QUALITY_PROFILES.light_30)) {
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
      (allowManualRm && hints.saveData && saveDataConfirmedForManual) ||
      hints.effectiveType === 'slow-2g' ||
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

  function canMonitorPosterRecovery() {
    return fallbackState === 'LOW_BANDWIDTH_POSTER' || isRecoverablePosterFallback();
  }

  function stopAdaptiveMonitoring({ keepController = false } = {}) {
    if (bufferSamplerTimer) {
      clearWinInterval(bufferSamplerTimer);
      bufferSamplerTimer = 0;
    }
    if (!keepController && controllerTimer) {
      clearWinInterval(controllerTimer);
      controllerTimer = 0;
    }
  }

  function ensureAdaptiveMonitoring({ posterWatchOnly = false } = {}) {
    if (destroyed || RM || userPosterPreference || !isPlaybackVisibilityAllowed()) return;
    if (posterWatchOnly) {
      if (!canMonitorPosterRecovery()) return;
      const hints = readNetworkHints();
      if (hints.saveData || !hints.online) return;
      if (!controllerTimer) {
        controllerTimer = window.setInterval(evaluateHealthAndAdaptation, CONTROLLER_INTERVAL_MS);
      }
      return;
    }
    if (!bufferSamplerTimer) {
      bufferSamplerTimer = window.setInterval(sampleBufferDynamics, BUFFER_SAMPLE_INTERVAL_MS);
    }
    if (!controllerTimer) {
      controllerTimer = window.setInterval(evaluateHealthAndAdaptation, CONTROLLER_INTERVAL_MS);
    }
  }

  function cancelPendingOutageCheck(why = '') {
    outageCheckSeq += 1;
    if (outageProbeTimer) {
      clearWinTimeout(outageProbeTimer);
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

  function notifyPendingPlayCancelWaiters() {
    if (!pendingPlayCancelWaiters.size) return;
    for (const notify of [...pendingPlayCancelWaiters]) {
      try { notify(); } catch { /* ignore */ }
    }
  }

  function clearRecoveryPlayWatchdog() {
    if (recoveryPlayWatchdogTimer) {
      clearWinTimeout(recoveryPlayWatchdogTimer);
      recoveryPlayWatchdogTimer = 0;
    }
  }

  function cancelPendingRecovery(_why = '') {
    recoverySeq += 1;
    activeRecoveryPromise = null;
    activeRecoveryProfileId = null;
    activeRecoveryPlaySeq = 0;
    activeRecoveryStartedAtMs = 0;
    activeRecoveryProgressAtMs = 0;
    activeRecoveryBufSpanSec = 0;
    clearRecoveryPlayWatchdog();
    clearInitSeekListeners();
    notifyPendingPlayCancelWaiters();
  }

  function cancelPendingRecoveryProbe(why = '') {
    recoveryProbeSeq += 1;
    posterConsecutiveGoodProbes = 0;
    if (recoveryProbeTimer) {
      clearWinTimeout(recoveryProbeTimer);
      recoveryProbeTimer = 0;
    }
    if (recoveryProbeAbortTimer) {
      clearWinTimeout(recoveryProbeAbortTimer);
      recoveryProbeAbortTimer = 0;
    }
    if (activeRecoveryAbortCtrl) {
      const ctrl = activeRecoveryAbortCtrl;
      activeRecoveryAbortCtrl = null;
      try { ctrl.abort(why || 'Cancelled'); } catch { /* ignore */ }
    }
  }

  function cancelPendingCapacityProbe(why = '') {
    capacityProbeSeq += 1;
    if (capacityProbeTimer) {
      clearWinTimeout(capacityProbeTimer);
      capacityProbeTimer = 0;
    }
    if (capacityProbeAbortTimer) {
      clearWinTimeout(capacityProbeAbortTimer);
      capacityProbeAbortTimer = 0;
    }
    if (activeCapacityAbortCtrl) {
      const ctrl = activeCapacityAbortCtrl;
      activeCapacityAbortCtrl = null;
      try { ctrl.abort(why || 'Cancelled'); } catch { /* ignore */ }
    }
  }

  function resetRecoveryHealthyStreak() {
    recoveryHealthyPlayMs = 0;
    recoveryHealthSamplePerfMs = 0;
    recoveryHealthSampleCt = null;
  }

  function recordPosterEpisodeEntry() {
    const inRecoveryEpisode =
      lastAutoRestartAtMs > 0 || posterRestartAttemptsEpisode > 0 || posterEpisodeProbeFailures > 0;
    posterConsecutiveGoodProbes = 0;
    if (inRecoveryEpisode) {
      posterEpisodeProbeFailures += 1;
    } else {
      posterEpisodeProbeFailures = 0;
      posterRestartAttemptsEpisode = 0;
    }
    resetRecoveryHealthyStreak();
  }

  function markAutomaticRecoveryRestart(now = performance.now()) {
    posterConsecutiveGoodProbes = 0;
    posterRestartAttemptsEpisode += 1;
    lastAutoRestartAtMs = now;
    lastNetworkImproveTs = now;
    throughputEpochTs = now;
    resetRecoveryHealthyStreak();
  }

  function updateRecoveryHealthProgress(now = performance.now()) {
    const inEpisode = lastAutoRestartAtMs > 0 || posterRestartAttemptsEpisode > 0 || posterEpisodeProbeFailures > 0;
    const healthy =
      inEpisode && !destroyed && selectedProfileId !== null && playbackState === 'ACTIVE' &&
      fallbackState === 'NONE' && !userPosterPreference && !videoEl.paused && !videoEl.error &&
      hasDecodedFirstFrame && isPlaybackVisibilityAllowed() && activeWaitStartMs === null &&
      videoEl.readyState >= 3 && healthState !== 'CRITICAL' && !isSwitchingQuality;
    if (!healthy) {
      recoveryHealthSamplePerfMs = 0;
      recoveryHealthSampleCt = null;
      return;
    }

    const ct = Number.isFinite(videoEl.currentTime) && videoEl.currentTime >= 0 ? videoEl.currentTime : 0;
    const dtMs = recoveryHealthSamplePerfMs > 0 ? now - recoveryHealthSamplePerfMs : -1;
    if (dtMs === 0) return;

    if (recoveryHealthSamplePerfMs > 0 && recoveryHealthSampleCt !== null && dtMs > 0 && dtMs <= 2500) {
      const rawDur = Number(videoEl.duration);
      const dur = Number.isFinite(rawDur) && rawDur > 5 ? rawDur : 22.95;
      const wrapped = recoveryHealthSampleCt > dur * 0.7 && ct < dur * 0.3;
      const rawDelta = ct >= recoveryHealthSampleCt
        ? (ct - recoveryHealthSampleCt)
        : (wrapped ? Math.max(0, (dur - recoveryHealthSampleCt) + ct) : -1);
      const dtSec = dtMs / 1000;
      if (rawDelta >= 0.04 && rawDelta <= (dtSec * 2.0) + 0.35) {
        recoveryHealthyPlayMs += Math.min(dtMs, Math.min(rawDelta, dtSec * 1.25) * 1250);
        if (recoveryHealthyPlayMs >= RECOVERY_EPISODE_GRADUATE_PLAY_MS) {
          posterEpisodeProbeFailures = 0;
          posterConsecutiveGoodProbes = 0;
          posterRestartAttemptsEpisode = 0;
          lastAutoRestartAtMs = 0;
          recoveryHealthyPlayMs = 0;
        }
      } else if (rawDelta >= 0 && rawDelta < 0.04 && dtMs < 1000) {
        return;
      }
    }
    recoveryHealthSamplePerfMs = now;
    recoveryHealthSampleCt = ct;
  }

  function resetOutageSessionActiveFlags() {
    originOutageRecoveryEligible = false;
    deferredMediaErrorProfileId = null;
  }

  function clearSwitchProgressState() {
    switchStartedAtMs = 0;
    switchProgressAtMs = 0;
    switchBufSpanSec = 0;
    activeSwitchPlayPendingSeq = 0;
  }

  function resetSwitchProgressTracking(now = performance.now()) {
    switchStartedAtMs = now;
    switchProgressAtMs = now;
    switchBufSpanSec = getTotalBufferedSpanSec();
  }

  function refreshSwitchProgressSample(now = performance.now()) {
    if (!isSwitchingQuality) return;
    const span = getTotalBufferedSpanSec();
    if (span > switchBufSpanSec + 0.04) {
      switchBufSpanSec = span;
      switchProgressAtMs = now;
    }
  }

  function clearWatchdogs() {
    if (startupWatchdogTimer) { clearWinTimeout(startupWatchdogTimer); startupWatchdogTimer = 0; }
    if (rebufferWatchdogTimer) { clearWinTimeout(rebufferWatchdogTimer); rebufferWatchdogTimer = 0; }
    if (startupWaitConfirmTimer) { clearWinTimeout(startupWaitConfirmTimer); startupWaitConfirmTimer = 0; }
    if (upgradeRollbackTimer) { clearWinTimeout(upgradeRollbackTimer); upgradeRollbackTimer = 0; }
    clearSwitchProgressState();
  }

  function cancelRvfcSample() {
    rvfcSeq += 1;
    if (rvfcHandle && typeof videoEl.cancelVideoFrameCallback === 'function') {
      try { videoEl.cancelVideoFrameCallback(rvfcHandle); } catch { /* ignore */ }
    }
    rvfcHandle = 0;
  }

  function resetHealthWindow() {
    winStartMs = performance.now();
    warmupBaselined = false;
    decoderDegradeStreak = 0;
    const q = typeof videoEl.getVideoPlaybackQuality === 'function' ? videoEl.getVideoPlaybackQuality() : null;
    winStartTotalFrames = q ? q.totalVideoFrames : 0;
    winStartDroppedFrames = q ? q.droppedVideoFrames : 0;
    cancelRvfcSample();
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
    if (active) {
      cancelRvfcSample();
      if (!activeRecoveryPromise) {
        const keepCtrl =
          (nextFallbackState === 'LOW_BANDWIDTH_POSTER' || isRecoverablePosterFallbackState(nextFallbackState)) &&
          !userPosterPreference &&
          isPlaybackVisibilityAllowed() &&
          navigator.onLine !== false &&
          !readNetworkHints().saveData;
        stopAdaptiveMonitoring({ keepController: keepCtrl });
      }
    }
    if (!isRecoverablePosterFallbackState(nextFallbackState)) {
      cancelPendingRecoveryProbe(`Exit ${nextFallbackState}`);
    }
  }

  function captureSwitchBridgeFrame() {
    if (!switchBridgeCanvas || !videoEl) return false;
    const hasExistingBridgeFrame =
      !switchBridgeCanvas.hidden &&
      switchBridgeCanvas.width > 1 &&
      switchBridgeCanvas.height > 1;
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
    if (hasExistingBridgeFrame) {
      return true;
    }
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
    if (destroyed || isSwitchingQuality || videoEl.seeking || videoEl.error) return;
    if (!hasDecodedFirstFrame) {
      hasDecodedFirstFrame = true;
      clearSwitchBridgeFrame();
      if (startupWatchdogTimer) {
        clearWinTimeout(startupWatchdogTimer);
        startupWatchdogTimer = 0;
      }
      // Decoded frames alone cannot dismiss an active fallback poster; recovery confirmation owns poster exit.
      if (
        fallbackState === 'NONE' &&
        !userPosterPreference &&
        !videoEl.error &&
        isPlaybackVisibilityAllowed()
      ) {
        setPosterFallbackMode('NONE');
      }
    }
  }

  function scheduleRvfcSample() {
    if (destroyed || rvfcHandle || typeof videoEl.requestVideoFrameCallback !== 'function') return;
    if (!isPlaybackVisibilityAllowed() || videoEl.paused || playbackState !== 'ACTIVE' || fallbackState !== 'NONE') return;
    if (isSwitchingQuality || videoEl.seeking || videoEl.error) return;
    if (hasDecodedFirstFrame && selectedProfileId !== 'high_60') return;

    const cbSeq = ++rvfcSeq;
    const expectedProfileId = selectedProfileId;
    const expectedSwitchSeq = lastSwitchSeq;
    const expectedRecoverySeq = recoverySeq;
    const expectedSrcFallback = videoEl.src || videoEl.currentSrc || videoEl.getAttribute?.('src') || '';

    const onFrame = (now) => {
      if (cbSeq === rvfcSeq) {
        rvfcHandle = 0;
      }
      if (
        destroyed ||
        cbSeq !== rvfcSeq ||
        expectedSwitchSeq !== lastSwitchSeq ||
        expectedRecoverySeq !== recoverySeq ||
        expectedProfileId !== selectedProfileId ||
        isSwitchingQuality ||
        videoEl.seeking ||
        Boolean(videoEl.error) ||
        !isPlaybackVisibilityAllowed() ||
        videoEl.paused ||
        playbackState !== 'ACTIVE' ||
        fallbackState !== 'NONE'
      ) {
        return;
      }
      const expectedProf = expectedProfileId ? QUALITY_PROFILES[expectedProfileId] : null;
      if (expectedProf && !doesVideoMatchProfileSource(expectedProf)) {
        return;
      }
      if (!expectedProf && expectedSrcFallback) {
        const curSrc = videoEl.currentSrc || videoEl.src || videoEl.getAttribute?.('src') || '';
        if (curSrc && curSrc !== expectedSrcFallback) return;
      }
      markFirstDecodedFrame();
      if (selectedProfileId !== 'high_60') {
        rvfcTimestamps = [];
        liveMeasuredFps = null;
        return;
      }
      rvfcTimestamps.push(now);
      if (rvfcTimestamps.length > 90) rvfcTimestamps.shift();
      if (rvfcTimestamps.length >= 12) {
        const spanMs = rvfcTimestamps[rvfcTimestamps.length - 1] - rvfcTimestamps[0];
        if (spanMs >= 350) {
          liveMeasuredFps = Number((((rvfcTimestamps.length - 1) * 1000) / spanMs).toFixed(1));
        }
      }
      scheduleRvfcSample();
    };
    rvfcHandle = videoEl.requestVideoFrameCallback(onFrame);
  }

  function computeBestUpgradeCandidate(hints, obsMbps) {
    if (hints.saveData || !hints.online || userPosterPreference || !obsMbps) return selectedProfileId;
    const now = performance.now();
    const hasFreshProbeLatency = hasFreshCapacityProbe(now) && lastCapacityProbeLatencyMs !== null;
    const measuredProbeRtt = hasFreshProbeLatency ? Math.max(5, Math.round(lastCapacityProbeLatencyMs)) : null;
    const rawRtt = hints.available && hints.rtt !== null ? hints.rtt : (measuredProbeRtt ?? 50);
    const rawEffType = hints.available ? hints.effectiveType : null;
    const freshEmpOverride =
      nqeAdvisoryOverridden &&
      networkCapSource !== 'empirical_stall' &&
      hasFreshCapacityProbe(now);
    const rtt = freshEmpOverride && measuredProbeRtt !== null
      ? measuredProbeRtt
      : (measuredProbeRtt !== null ? Math.max(rawRtt, measuredProbeRtt) : rawRtt);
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
    if (activeRecoveryPromise) return { allowed: false, blockReason: 'RECOVERY_IN_FLIGHT' };
    if (playRejectedRequiresManualRetry) return { allowed: false, blockReason: 'PLAY_REJECTED_MANUAL_RETRY' };
    if (RM) return { allowed: false, blockReason: 'REDUCED_MOTION' };
    if (userPosterPreference) return { allowed: false, blockReason: 'USER_OR_MANUAL' };
    if (fallbackWrap && !fallbackWrap.hidden) return { allowed: false, blockReason: 'AUTOPLAY_USER_GESTURE_REQUIRED' };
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

    const seq = ++recoveryProbeSeq;
    const probeNum = recoveryProbeCount + 1;
    const baseSrc = QUALITY_PROFILES.light_30.src;
    const probeUrl = `${baseSrc}?cmfl_probe=${probeNum}&ts=${Date.now()}`;
    const ctrl = new AbortController();
    activeRecoveryAbortCtrl = ctrl;
    let timedOut = false;
    if (recoveryProbeAbortTimer) {
      clearWinTimeout(recoveryProbeAbortTimer);
    }
    recoveryProbeAbortTimer = window.setTimeout(() => {
      recoveryProbeAbortTimer = 0;
      timedOut = true;
      try { ctrl.abort('Probe timeout'); } catch { /* ignore */ }
    }, 6500);

    recoveryProbeCount = probeNum;

    let nextScheduleDelayMs = undefined;
    let shouldStartRecovery = false;

    try {
      const res = await runBoundedRangeProbe({
        probeUrl,
        ctrl,
        expectedMaxBytes: POSTER_PROBE_RANGE_BYTES,
        minValidBytes: PROBE_MIN_VALID_BYTES
      });

      if (!destroyed && seq === recoveryProbeSeq && !ctrl.signal.aborted) {
        const postGate = canScheduleRecoveryProbe();
        if (!postGate.allowed) {
          posterConsecutiveGoodProbes = 0;
        } else {
          const hints = readNetworkHints();
          if (hints.saveData || !hints.online || res.estMbps < POSTER_PROBE_MIN_MBPS) {
            posterConsecutiveGoodProbes = 0;
            posterEpisodeProbeFailures += 1;
            nextScheduleDelayMs = null;
          } else {
            posterConsecutiveGoodProbes += 1;
            if (posterConsecutiveGoodProbes < 2) {
              nextScheduleDelayMs = POSTER_PROBE_CONFIRM_DELAY_MS;
            } else {
              markAutomaticRecoveryRestart(performance.now());
              stallTimestamps = [];
              if (wasUnmutedBeforeStall && savedSoundPref === null) {
                savedSoundPref = 'on';
              }
              networkCap = 'light_30';
              networkCapSource = 'poster_recovery';
              shouldStartRecovery = true;
            }
          }
        }
      }
    } catch (err) {
      const wasExternallyAborted =
        destroyed ||
        seq !== recoveryProbeSeq ||
        (err && err.name === 'AbortError' && !timedOut);
      if (!wasExternallyAborted) {
        posterConsecutiveGoodProbes = 0;
        posterEpisodeProbeFailures += 1;
        nextScheduleDelayMs = null;
      }
    } finally {
      if (recoveryProbeAbortTimer) {
        clearWinTimeout(recoveryProbeAbortTimer);
        recoveryProbeAbortTimer = 0;
      }
      if (activeRecoveryAbortCtrl === ctrl) {
        activeRecoveryAbortCtrl = null;
      }
    }

    if (destroyed || seq !== recoveryProbeSeq) return;
    if (shouldStartRecovery) {
      if (!activeRecoveryPromise) {
        await loadAndStartSelectedProfile('light_30', { preserveTime: true });
      }
    } else if (nextScheduleDelayMs !== undefined) {
      scheduleNextRecoveryProbe(nextScheduleDelayMs);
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

    const seq = ++capacityProbeSeq;
    const probeNum = capacityProbeCount + 1;
    const baseSrc = QUALITY_PROFILES.light_30.src;
    const probeUrl = `${baseSrc}?cmfl_cap_probe=${probeNum}&ts=${Date.now()}`;
    const ctrl = new AbortController();
    activeCapacityAbortCtrl = ctrl;
    let timedOut = false;
    if (capacityProbeAbortTimer) {
      clearWinTimeout(capacityProbeAbortTimer);
    }
    capacityProbeAbortTimer = window.setTimeout(() => {
      capacityProbeAbortTimer = 0;
      timedOut = true;
      try { ctrl.abort('Capacity probe timeout'); } catch { /* ignore */ }
    }, 5500);

    capacityProbeCount = probeNum;
    capacityProbeState = 'PROBING';

    try {
      const res = await runBoundedRangeProbe({
        probeUrl,
        ctrl,
        expectedMaxBytes: CAPACITY_PROBE_RANGE_BYTES,
        minValidBytes: PROBE_MIN_VALID_BYTES
      });

      if (destroyed || seq !== capacityProbeSeq || ctrl.signal.aborted) return;
      const hints = readNetworkHints();
      const postGate = canScheduleCapacityProbe(hints, performance.now());
      if (!postGate.allowed && postGate.reason !== 'FRESH_CAPACITY_EVIDENCE') return;

      lastCapacityProbeMbps = res.estMbps;
      lastCapacityProbeTransferMbps = res.transferMbps;
      lastCapacityProbeLatencyMs = res.headerLatencyMs;
      lastCapacityProbeTimingSource = res.timingSource;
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
      if (
        destroyed ||
        seq !== capacityProbeSeq ||
        (err && err.name === 'AbortError' && !timedOut)
      ) {
        return;
      }
      capacityProbeConsecLow += 1;
      const boIdx = Math.min(capacityProbeConsecLow - 1, CAPACITY_PROBE_BACKOFF_SCHEDULE_MS.length - 1);
      capacityProbeBackoffUntil = performance.now() + CAPACITY_PROBE_BACKOFF_SCHEDULE_MS[boIdx];
      capacityProbeState = 'REJECTED';
    } finally {
      if (capacityProbeAbortTimer) {
        clearWinTimeout(capacityProbeAbortTimer);
        capacityProbeAbortTimer = 0;
      }
      if (activeCapacityAbortCtrl === ctrl) {
        activeCapacityAbortCtrl = null;
      }
    }
  }

  function cancelActiveQualitySwitch(_why = '', { clearBridge = true } = {}) {
    lastSwitchSeq += 1;
    activeUpgradeAbortFn = null;
    clearWatchdogs();
    if (typeof activeSwitchCleanup === 'function') {
      const cleanupFn = activeSwitchCleanup;
      activeSwitchCleanup = null;
      try { cleanupFn(); } catch { /* ignore */ }
    }
    isSwitchingQuality = false;
    cancelRvfcSample();
    if (clearBridge) {
      clearSwitchBridgeFrame();
    }
    notifyPendingPlayCancelWaiters();
  }

  function attachSwitchTransactionListeners(txSeq, { resumeTime, onPlaying }) {
    if (typeof activeSwitchCleanup === 'function') {
      const prevCleanup = activeSwitchCleanup;
      activeSwitchCleanup = null;
      try { prevCleanup(); } catch { /* ignore */ }
    }

    let seekApplied = false;
    let settled = false;

    const cleanup = () => {
      videoEl.removeEventListener('durationchange', applySeek);
      videoEl.removeEventListener('loadedmetadata', applySeek);
      videoEl.removeEventListener('playing', handlePlaying);
    };

    const applySeek = () => {
      if (destroyed || lastSwitchSeq !== txSeq || seekApplied) {
        if (destroyed || lastSwitchSeq !== txSeq) {
          videoEl.removeEventListener('durationchange', applySeek);
          videoEl.removeEventListener('loadedmetadata', applySeek);
        }
        return;
      }
      if (resumeTime > 0.05 && Number.isFinite(videoEl.duration) && resumeTime < videoEl.duration) {
        seekApplied = true;
        seekVideoSafely(resumeTime);
        videoEl.removeEventListener('durationchange', applySeek);
        videoEl.removeEventListener('loadedmetadata', applySeek);
      }
    };

    const handlePlaying = () => {
      if (settled) return;
      settled = true;
      cleanup();
      if (activeSwitchCleanup === cleanup) {
        activeSwitchCleanup = null;
      }
      if (destroyed || lastSwitchSeq !== txSeq) return;
      onPlaying();
    };

    activeSwitchCleanup = cleanup;
    videoEl.addEventListener('durationchange', applySeek);
    videoEl.addEventListener('loadedmetadata', applySeek);
    videoEl.addEventListener('playing', handlePlaying);
  }

  function enterStalledPosterMode(pillText = 'Retry Film') {
    if (destroyed) return;
    clearWatchdogs();
    cancelPendingRecovery('Entered STALLED_POSTER');
    cancelPendingCapacityProbe('Entered STALLED_POSTER');
    cancelActiveQualitySwitch('Entered STALLED_POSTER');
    if (Number.isFinite(videoEl.currentTime) && videoEl.currentTime > 0) {
      lastPreservedTimestamp = videoEl.currentTime;
    }
    wasUnmutedBeforeStall = !videoEl.muted || savedSoundPref === 'on';
    recordPosterEpisodeEntry();
    playbackState = 'STALLED';
    try { videoEl.pause(); } catch { /* ignore */ }
    setPosterFallbackMode('STALLED_POSTER', pillText);
    ensureAdaptiveMonitoring({ posterWatchOnly: true });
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
    playRejectedRequiresManualRetry = false;
    cancelPendingRecovery(`Entered ${nextState}`);
    cancelPendingCapacityProbe(`Entered ${nextState}`);
    cancelActiveQualitySwitch(`Entered ${nextState}`);
    if (Number.isFinite(videoEl.currentTime) && videoEl.currentTime > 0) {
      lastPreservedTimestamp = Math.max(lastPreservedTimestamp, videoEl.currentTime);
    }
    const keepMuted = videoEl.muted;
    const keepVol = videoEl.volume > 0 ? videoEl.volume : BASE_SOUND_VOLUME;
    wasUnmutedBeforeStall = !keepMuted || savedSoundPref === 'on';

    if (outageConfirmed) {
      originOutageRecoveryEligible = true;
      selectedProfileId = null;
      recordPosterEpisodeEntry();
    } else {
      originOutageRecoveryEligible = false;
      resetRecoveryHealthyStreak();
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
      ensureAdaptiveMonitoring({ posterWatchOnly: true });
      scheduleNextRecoveryProbe();
    }
    updateSoundButtonUi();
  }

  function proceedWithStandardErrorFallback(failedProfileId, reasonText, { isDecodeError = false } = {}) {
    if (destroyed) return;
    cancelActiveQualitySwitch('Proceeding with error fallback', { clearBridge: false });
    if (isDecodeError && failedProfileId && QUALITY_PROFILES[failedProfileId]) {
      const nextCpu = QUALITY_PROFILES[failedProfileId].nextLowerCpu;
      if (nextCpu) {
        decoderCap = minTierId(decoderCap, nextCpu);
      }
      failedUpgradeBackoffUntil[failedProfileId] = performance.now() + FAILED_UPGRADE_BACKOFF_MS;
    }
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
        clearWinTimeout(outageProbeTimer);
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
    if (startupWatchdogTimer) clearWinTimeout(startupWatchdogTimer);
    if (destroyed || !selectedProfileId || RM) return;

    const timeoutMs = selectedProfileId === 'high_60'
      ? 2500
      : (selectedProfileId !== 'light_30' ? 3200 : 6500);

    startupWatchdogTimer = window.setTimeout(() => {
      startupWatchdogTimer = 0;
      if (destroyed || RM || !isFilmOnScreen || document.hidden || pausedByScrollHide || pausedByTabHide || fallbackState !== 'NONE') return;
      if (isSwitchingQuality && latestSwitchDirection === 'upgrade') return;

      const isSwitchPlayPending = isSwitchingQuality && activeSwitchPlayPendingSeq === lastSwitchSeq;
      if (isSwitchingQuality && !videoEl.seeking && videoEl.readyState >= 2 && !isSwitchPlayPending) {
        return;
      }

      const now = performance.now();
      if (isSwitchingQuality) {
        refreshSwitchProgressSample(now);
        const elapsed = switchStartedAtMs > 0 ? now - switchStartedAtMs : 0;
        const staleMs = switchProgressAtMs > 0 ? now - switchProgressAtMs : elapsed;
        const maxSwitchWaitMs = Math.max(RECOVERY_MAX_PLAY_WAIT_MS, timeoutMs * 3);
        const stillProgressing =
          !videoEl.error &&
          elapsed < maxSwitchWaitMs &&
          staleMs <= RECOVERY_PROGRESS_GRACE_MS &&
          switchBufSpanSec > 0.04;
        if (stillProgressing) {
          armStartupWatchdog();
          return;
        }
      }

      const timedOutOnActiveSwitch =
        isSwitchingQuality &&
        (videoEl.readyState < 2 || videoEl.seeking || isSwitchPlayPending);
      if (timedOutOnActiveSwitch || (!hasDecodedFirstFrame && videoEl.readyState < 2)) {
        if (timedOutOnActiveSwitch) {
          cancelActiveQualitySwitch('Startup watchdog timeout on active switch', { clearBridge: false });
        }
        const curProf = QUALITY_PROFILES[selectedProfileId];
        const nextNet = curProf?.nextLowerNet;
        if (nextNet) {
          const hints = readNetworkHints();
          const choice = chooseNetworkDowngradeTarget(curProf, hints, getEffectiveObservedThroughputMbps(hints), true, now, { isStartupTimeout: true });
          networkCap = choice.targetId;
          networkCapSource = 'empirical_stall';
          nqeAdvisoryOverridden = false;
          capacityProbeBackoffUntil = Math.max(capacityProbeBackoffUntil, now + CAPACITY_PROBE_BACKOFF_SCHEDULE_MS[0]);
          switchProfile('downgrade', choice.targetId, `Startup timeout > ${timeoutMs}ms`, { forceResume: timedOutOnActiveSwitch });
        } else {
          enterStalledPosterMode('Play / Retry Film');
        }
      }
    }, timeoutMs);
  }

  function getConfiguredVideoSource() {
    const hasAttr = typeof videoEl.hasAttribute === 'function' ? videoEl.hasAttribute('src') : null;
    const attrSrc = typeof videoEl.getAttribute === 'function' ? videoEl.getAttribute('src') : null;
    const propSrc = typeof videoEl.src === 'string' ? videoEl.src.trim() : '';
    if (hasAttr === false && !propSrc) return '';
    if (typeof attrSrc === 'string' && attrSrc.trim()) return attrSrc.trim();
    return propSrc;
  }

  function doesVideoMatchProfileSource(prof) {
    if (!prof || !prof.src) return false;
    const targetUrl = resolveComparableMediaUrl(prof.src);
    if (!targetUrl) return false;
    const configuredSrc = getConfiguredVideoSource();
    if (!configuredSrc || resolveComparableMediaUrl(configuredSrc) !== targetUrl) {
      return false;
    }
    const curSrc = typeof videoEl.currentSrc === 'string' ? videoEl.currentSrc.trim() : '';
    if (curSrc && resolveComparableMediaUrl(curSrc) !== targetUrl) {
      return false;
    }
    return true;
  }

  function getMergedBufferedRanges() {
    const ranges = [];
    try {
      const br = videoEl.buffered;
      const len = br && typeof br.length === 'number' ? br.length : 0;
      for (let i = 0; i < len; i += 1) {
        const start = br.start(i);
        const end = br.end(i);
        if (Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end > start) {
          ranges.push([start, end]);
        }
      }
    } catch {
      return [];
    }
    if (ranges.length <= 1) return ranges;
    ranges.sort((a, b) => a[0] - b[0]);
    const merged = [ranges[0].slice()];
    for (let i = 1; i < ranges.length; i += 1) {
      const prev = merged[merged.length - 1];
      const cur = ranges[i];
      if (cur[0] <= prev[1] + 0.05) {
        prev[1] = Math.max(prev[1], cur[1]);
      } else {
        merged.push(cur.slice());
      }
    }
    return merged;
  }

  function findCoveringBufferedRange(ranges, targetTime) {
    const allowOriginOffset = targetTime <= LOOP_START_OFFSET_TOLERANCE_SEC;
    for (let i = 0; i < ranges.length; i += 1) {
      const [s, e] = ranges[i];
      const startOk = s <= targetTime + 0.02 || (allowOriginOffset && s <= LOOP_START_OFFSET_TOLERANCE_SEC);
      if (startOk && e >= targetTime) {
        return [s, e];
      }
    }
    return null;
  }

  function isTimeSafelyBuffered(targetTime, duration) {
    if (!Number.isFinite(duration) || duration <= 0) return false;
    if (!Number.isFinite(targetTime) || targetTime < 0) return false;
    const ranges = getMergedBufferedRanges();
    if (!ranges.length) return false;

    const covering = findCoveringBufferedRange(ranges, targetTime);
    if (!covering) return false;
    const [, covEnd] = covering;

    const requiredAhead = Math.min(SAFE_REUSE_BUFFER_AHEAD_SEC, Math.max(0.35, duration * 0.5));
    if (targetTime + requiredAhead <= duration - 0.15) {
      return covEnd >= targetTime + requiredAhead;
    }

    if (covEnd < duration - LOOP_END_OFFSET_TOLERANCE_SEC) {
      return false;
    }
    const wrapRequired = Math.min(SAFE_REUSE_LOOP_WRAP_MIN_SEC, Math.max(0.25, duration * 0.25));
    const startRange = findCoveringBufferedRange(ranges, 0);
    return Boolean(startRange && startRange[1] >= wrapRequired);
  }

  function resolveRecoveryTargetTime(preserveTime, duration) {
    const rawCurrent = Number.isFinite(videoEl.currentTime) && videoEl.currentTime > 0 ? videoEl.currentTime : 0;
    const rawTarget = preserveTime
      ? (lastPreservedTimestamp > 0.05 ? lastPreservedTimestamp : rawCurrent)
      : 0;
    if (!Number.isFinite(duration) || duration <= 0) return Math.max(0, rawTarget);
    return clamp(rawTarget, 0, Math.max(0, duration - 0.1));
  }

  function syncPreservedTimestampFromVideo({ onlyIfUnset = false } = {}) {
    if (Number.isFinite(videoEl.currentTime) && videoEl.currentTime > 0.05) {
      if (!onlyIfUnset || lastPreservedTimestamp <= 0.05) {
        lastPreservedTimestamp = videoEl.currentTime;
      }
    }
    return lastPreservedTimestamp > 0.05;
  }

  /**
   * Checks whether the already-loaded media resource can be safely resumed in place
   * without reassigning `videoEl.src` or calling `videoEl.load()`.
   */
  function evaluateReuseEligibility(prof, { preserveTime = false } = {}) {
    if (destroyed) return { reusable: false, reason: 'DESTROYED' };
    if (RM || document.hidden || !isFilmOnScreen || pausedByScrollHide || pausedByTabHide) {
      return { reusable: false, reason: 'VISIBILITY_OR_RM' };
    }
    if (isSwitchingQuality) return { reusable: false, reason: 'SWITCHING_QUALITY' };
    if (originOutageRecoveryEligible || deferredMediaErrorProfileId || fallbackState === 'MEDIA_ERROR_POSTER') {
      return { reusable: false, reason: 'MEDIA_ERROR_STATE' };
    }
    if (videoEl.error) return { reusable: false, reason: 'ACTIVE_MEDIA_ERROR' };
    if (videoEl.networkState === 3) return { reusable: false, reason: 'NETWORK_NO_SOURCE' };
    if (!doesVideoMatchProfileSource(prof)) return { reusable: false, reason: 'SOURCE_MISMATCH' };

    const readyState = Number(videoEl.readyState);
    const duration = Number(videoEl.duration);
    if (!Number.isFinite(readyState) || readyState < 2) {
      return { reusable: false, reason: 'INSUFFICIENT_READY_STATE' };
    }
    if (!Number.isFinite(duration) || duration <= 0) {
      return { reusable: false, reason: 'MISSING_DURATION' };
    }
    if (typeof videoEl.videoWidth === 'number' && videoEl.videoWidth <= 0) {
      return { reusable: false, reason: 'MISSING_VIDEO_DIMENSIONS' };
    }
    if (typeof videoEl.videoHeight === 'number' && videoEl.videoHeight <= 0) {
      return { reusable: false, reason: 'MISSING_VIDEO_DIMENSIONS' };
    }

    const targetTime = resolveRecoveryTargetTime(preserveTime, duration);
    if (!isTimeSafelyBuffered(targetTime, duration)) {
      return { reusable: false, reason: 'INSUFFICIENT_BUFFER', targetTime };
    }

    return { reusable: true, reason: 'REUSABLE', targetTime, duration };
  }

  function seekVideoSafely(targetTime) {
    if (!Number.isFinite(targetTime) || targetTime < 0) return false;
    const prevSeekTs = lastSeekTs;
    lastSeekTs = performance.now();
    try {
      videoEl.currentTime = targetTime;
      return true;
    } catch {
      lastSeekTs = prevSeekTs;
      return false;
    }
  }

  function getTotalBufferedSpanSec(ranges = getMergedBufferedRanges()) {
    let total = 0;
    for (let i = 0; i < ranges.length; i += 1) {
      total += Math.max(0, ranges[i][1] - ranges[i][0]);
    }
    return total;
  }

  function refreshRecoveryProgressSample(now = performance.now()) {
    if (!activeRecoveryPromise) return;
    const span = getTotalBufferedSpanSec();
    if (span > activeRecoveryBufSpanSec + 0.04) {
      activeRecoveryBufSpanSec = span;
      activeRecoveryProgressAtMs = now;
    }
  }

  function isInFlightRecoveryDemonstrablyStuck(now = performance.now()) {
    if (!activeRecoveryPromise || hasDecodedFirstFrame || playbackState === 'ACTIVE') {
      return false;
    }
    refreshRecoveryProgressSample(now);
    const elapsed = activeRecoveryStartedAtMs > 0 ? now - activeRecoveryStartedAtMs : 0;
    const staleMs = activeRecoveryProgressAtMs > 0 ? now - activeRecoveryProgressAtMs : elapsed;
    return elapsed >= RECOVERY_MANUAL_SUPERSESSION_STALL_MS && staleMs >= RECOVERY_MANUAL_PROGRESS_GRACE_MS;
  }

  /** Coalesce onto an active same-tier recovery unless stalled long enough to supersede safely. */
  function coalesceOrSupersedeSameTierRecovery(tierId, cancelReason) {
    if (!activeRecoveryPromise || activeRecoveryProfileId !== tierId) {
      return null;
    }
    if (!isInFlightRecoveryDemonstrablyStuck()) {
      return activeRecoveryPromise;
    }
    cancelPendingRecovery(cancelReason);
    return null;
  }

  function expireStuckRecovery(seq) {
    if (destroyed || seq !== recoverySeq || !activeRecoveryPromise) return;
    if (!isPlaybackVisibilityAllowed() || userPosterPreference) {
      cancelPendingRecovery('Recovery visibility blocked on timeout');
      return;
    }
    const now = performance.now();
    refreshRecoveryProgressSample(now);
    const elapsed = activeRecoveryStartedAtMs > 0 ? now - activeRecoveryStartedAtMs : 0;
    const staleMs = activeRecoveryProgressAtMs > 0 ? now - activeRecoveryProgressAtMs : elapsed;
    const stillProgressing =
      elapsed < RECOVERY_MAX_PLAY_WAIT_MS &&
      staleMs <= RECOVERY_PROGRESS_GRACE_MS &&
      activeRecoveryBufSpanSec > 0.04;
    if (stillProgressing) {
      scheduleRecoveryPlayWatchdog(seq);
      return;
    }

    const keepOutagePoster = fallbackState === 'MEDIA_ERROR_POSTER' && originOutageRecoveryEligible;
    const nextFallbackState = keepOutagePoster ? 'MEDIA_ERROR_POSTER' : 'STALLED_POSTER';
    cancelPendingRecovery('Recovery play stalled without progress');
    clearWatchdogs();
    recoveryTimedOutAwaitingRetry = true;
    playbackState = 'STALLED';
    try { if (!videoEl.paused) videoEl.pause(); } catch { /* ignore */ }
    if (fallbackWrap) fallbackWrap.hidden = true;
    recordPosterEpisodeEntry();
    setPosterFallbackMode(nextFallbackState, 'Retry Film');
    ensureAdaptiveMonitoring({ posterWatchOnly: true });
    scheduleNextRecoveryProbe();
    updateSoundButtonUi();
  }

  function scheduleRecoveryPlayWatchdog(seq) {
    clearRecoveryPlayWatchdog();
    if (destroyed || seq !== recoverySeq || !activeRecoveryPromise) return;
    recoveryPlayWatchdogTimer = window.setTimeout(() => {
      recoveryPlayWatchdogTimer = 0;
      expireStuckRecovery(seq);
    }, RECOVERY_PLAY_WATCHDOG_MS);
  }

  function beginRecoveryTransactionState(profileId) {
    const seq = ++recoverySeq;
    const now = performance.now();
    activeRecoveryProfileId = profileId;
    activeRecoveryPlaySeq = 0;
    activeRecoveryStartedAtMs = now;
    activeRecoveryProgressAtMs = now;
    activeRecoveryBufSpanSec = getTotalBufferedSpanSec();
    recoveryTimedOutAwaitingRetry = false;
    return seq;
  }

  function runRecoveryTransaction(seq, profileId, runWorkFn, isCancelledFn) {
    let tracked = null;
    let cancelWaiter = null;
    let settled = false;

    const releaseOwnership = () => {
      if (activeRecoveryPromise === tracked) {
        activeRecoveryPromise = null;
        if (activeRecoveryProfileId === profileId) {
          activeRecoveryProfileId = null;
        }
        activeRecoveryStartedAtMs = 0;
        activeRecoveryProgressAtMs = 0;
        clearRecoveryPlayWatchdog();
      }
      if (cancelWaiter) {
        pendingPlayCancelWaiters.delete(cancelWaiter);
        cancelWaiter = null;
      }
    };

    const workPromise = runWorkFn(releaseOwnership, () => { settled = true; });
    const cancelPromise = new Promise((resolve) => {
      cancelWaiter = () => {
        if (!settled && isCancelledFn()) {
          releaseOwnership();
          resolve(false);
        }
      };
      pendingPlayCancelWaiters.add(cancelWaiter);
    });

    tracked = Promise.race([workPromise, cancelPromise]);
    if (!settled) {
      activeRecoveryPromise = tracked;
      scheduleRecoveryPlayWatchdog(seq);
    }
    return tracked;
  }

  /** Attach a no-op catch directly so superseded native play() rejections never go unhandled without adding an await hop. */
  function playWithUnmutedGuard(mutedMode) {
    videoEl.muted = mutedMode;
    const playPromise = videoEl.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch(() => {});
    }
    return playPromise;
  }

  function isPlaybackVisibilityAllowed() {
    return !destroyed && !RM && !document.hidden && isFilmOnScreen && !pausedByScrollHide && !pausedByTabHide;
  }

  function applyPlaybackFailureState(outcome) {
    if (destroyed) return;
    activeRecoveryPlaySeq = 0;
    if (outcome.reason === 'VISIBILITY_OR_RM' || outcome.reason === 'CANCELLED' || outcome.reason === 'ABORT_ERROR') {
      if (!isPlaybackVisibilityAllowed()) {
        try { videoEl.pause(); } catch { /* ignore */ }
        if (RM) playbackState = 'REDUCED_MOTION_PAUSED';
        stopAdaptiveMonitoring();
        cancelRvfcSample();
      }
      updateSoundButtonUi();
      return;
    }
    if (playbackState === 'ACTIVE') {
      playbackState = fallbackState !== 'NONE' ? 'POSTER_FALLBACK' : 'BOOTING';
    }
    if (outcome.reason === 'NOT_ALLOWED') {
      if (fallbackWrap && !RM) fallbackWrap.hidden = false;
      if (fallbackState === 'OFFLINE_POSTER') {
        setPosterFallbackMode('STALLED_POSTER', 'Play / Retry Film');
      }
      playbackState = fallbackState !== 'NONE' ? 'POSTER_FALLBACK' : 'AUTOPLAY_BLOCKED';
      if (videoEl.paused && (fallbackState === 'NONE' || !isRecoverablePosterFallback())) {
        stopAdaptiveMonitoring();
        cancelRvfcSample();
      }
    } else if (outcome.reason === 'PLAY_REJECTED' && !videoEl.error) {
      clearWatchdogs();
      playRejectedRequiresManualRetry = true;
      syncPreservedTimestampFromVideo({ onlyIfUnset: true });
      try { videoEl.pause(); } catch { /* ignore */ }
      if (fallbackWrap) fallbackWrap.hidden = true;
      if (fallbackState === 'OFFLINE_POSTER' || fallbackState === 'NONE') {
        setPosterFallbackMode('STALLED_POSTER', 'Retry Film');
      }
      playbackState = 'STALLED';
    }
    updateSoundButtonUi();
  }

  async function attemptPlayWithSoundPolicy({ shouldTrySoundFirst, preservedVol, seq = null, switchSeq = null }) {
    const isCancelled = () =>
      destroyed ||
      (seq !== null && seq !== recoverySeq) ||
      (switchSeq !== null && switchSeq !== lastSwitchSeq);
    if (isCancelled() || !isPlaybackVisibilityAllowed()) {
      return { ok: false, reason: isCancelled() ? 'CANCELLED' : 'VISIBILITY_OR_RM' };
    }

    const isRecoveryCall = seq !== null;
    const clearRecoveryPlayAuthorization = () => {
      if (isRecoveryCall && activeRecoveryPlaySeq === seq) {
        activeRecoveryPlaySeq = 0;
      }
    };
    const confirmActiveAfterPlay = () => {
      if (isCancelled()) {
        clearRecoveryPlayAuthorization();
        if (
          destroyed ||
          userPosterPreference ||
          !isPlaybackVisibilityAllowed() ||
          (!activeRecoveryPromise && !isSwitchingQuality && fallbackState !== 'NONE')
        ) {
          try { videoEl.pause(); } catch { /* ignore */ }
        }
        return false;
      }
      if (
        userPosterPreference ||
        !isPlaybackVisibilityAllowed() ||
        (!isRecoveryCall && fallbackState !== 'NONE')
      ) {
        clearRecoveryPlayAuthorization();
        try { videoEl.pause(); } catch { /* ignore */ }
        return false;
      }
      if (videoEl.error) {
        clearRecoveryPlayAuthorization();
        return false;
      }
      return true;
    };

    if (!videoEl.paused) {
      if (shouldTrySoundFirst) {
        if (!videoEl.muted) {
          if (preservedVol > 0) videoEl.volume = preservedVol;
          if (isRecoveryCall) activeRecoveryPlaySeq = seq;
          if (!confirmActiveAfterPlay()) {
            return { ok: false, reason: isCancelled() ? 'CANCELLED' : 'VISIBILITY_OR_RM' };
          }
          return { ok: true };
        }
        // Unmuting an active element falls through to the unified play() + NotAllowedError path
      } else {
        videoEl.muted = true;
        if (preservedVol > 0) videoEl.volume = preservedVol;
        if (isRecoveryCall) activeRecoveryPlaySeq = seq;
        if (!confirmActiveAfterPlay()) {
          return { ok: false, reason: isCancelled() ? 'CANCELLED' : 'VISIBILITY_OR_RM' };
        }
        return { ok: true };
      }
    }

    if (shouldTrySoundFirst) {
      try {
        videoEl.volume = preservedVol;
        if (isRecoveryCall && !isCancelled()) activeRecoveryPlaySeq = seq;
        await playWithUnmutedGuard(false);
        if (!confirmActiveAfterPlay()) {
          return { ok: false, reason: isCancelled() ? 'CANCELLED' : 'VISIBILITY_OR_RM' };
        }
        return { ok: true };
      } catch (err) {
        clearRecoveryPlayAuthorization();
        if (isCancelled()) return { ok: false, reason: 'CANCELLED', err };
        if (err && err.name === 'AbortError') return { ok: false, reason: 'ABORT_ERROR', err };
        if (!err || err.name !== 'NotAllowedError') {
          return { ok: false, reason: 'PLAY_REJECTED', err };
        }
        videoEl.muted = true;
      }
    } else {
      videoEl.muted = true;
      if (preservedVol > 0) videoEl.volume = preservedVol;
    }

    try {
      if (isRecoveryCall && !isCancelled()) activeRecoveryPlaySeq = seq;
      await playWithUnmutedGuard(videoEl.muted);
      if (!confirmActiveAfterPlay()) {
        return { ok: false, reason: isCancelled() ? 'CANCELLED' : 'VISIBILITY_OR_RM' };
      }
      return { ok: true };
    } catch (err) {
      clearRecoveryPlayAuthorization();
      if (isCancelled()) return { ok: false, reason: 'CANCELLED', err };
      if (err && err.name === 'AbortError') return { ok: false, reason: 'ABORT_ERROR', err };
      if (err && err.name === 'NotAllowedError') return { ok: false, reason: 'NOT_ALLOWED', err };
      return { ok: false, reason: 'PLAY_REJECTED', err };
    }
  }

  function confirmPlaybackStarted() {
    if (destroyed || RM || userPosterPreference || videoEl.error || !isPlaybackVisibilityAllowed()) return;
    playRejectedRequiresManualRetry = false;
    recoveryTimedOutAwaitingRetry = false;
    activeRecoveryPlaySeq = 0;
    clearRecoveryPlayWatchdog();
    if (videoEl.readyState >= 2) {
      hasDecodedFirstFrame = true;
    }
    clearSwitchBridgeFrame();
    activeWaitStartMs = null;
    if (rebufferWatchdogTimer) {
      clearWinTimeout(rebufferWatchdogTimer);
      rebufferWatchdogTimer = 0;
    }
    if (fallbackWrap) fallbackWrap.hidden = true;
    if (fallbackState !== 'NONE') {
      resetOutageSessionActiveFlags();
    }
    setPosterFallbackMode('NONE');
    playbackState = 'ACTIVE';
    ensureAdaptiveMonitoring();
    const now = performance.now();
    if (firstPlayingMs === null) firstPlayingMs = now;
    activePlayStartMs = now;
    resetHealthWindow();
    scheduleRvfcSample();
    updateRecoveryHealthProgress(now);
    updateSoundButtonUi();
  }

  async function resumePreservedPlayback({ switchSeq = null, skipTimestampSeek = false } = {}) {
    const isSwitchCancelled = () => destroyed || (switchSeq !== null && switchSeq !== lastSwitchSeq);
    if (isSwitchCancelled() || RM || document.hidden || !isFilmOnScreen || playbackState === 'REDUCED_MOTION_PAUSED') return false;
    if (pausedByScrollHide || pausedByTabHide) return false;
    if (fallbackState !== 'NONE') return false;
    if (videoEl.error) return false;
    if (!getConfiguredVideoSource() && !videoEl.currentSrc) return false;

    videoEl.loop = true;
    const preservedVol = videoEl.volume > 0 ? videoEl.volume : BASE_SOUND_VOLUME;
    if (!videoEl.muted) {
      videoEl.volume = preservedVol;
    }

    if (!skipTimestampSeek && videoEl.paused && lastPreservedTimestamp > 0.05 && Number.isFinite(videoEl.duration)) {
      if (Math.abs((videoEl.currentTime || 0) - lastPreservedTimestamp) > 0.25) {
        seekVideoSafely(clamp(lastPreservedTimestamp, 0, Math.max(0, videoEl.duration - 0.1)));
      }
    }

    if (!videoEl.paused) {
      playbackState = 'ACTIVE';
      ensureAdaptiveMonitoring();
      scheduleRvfcSample();
      updateSoundButtonUi();
      return true;
    }

    let playOutcomePromise = attemptPlayWithSoundPolicy({
      shouldTrySoundFirst: !videoEl.muted,
      preservedVol,
      switchSeq
    });
    let switchCancelWaiter = null;
    if (switchSeq !== null) {
      let settled = false;
      const markedWork = playOutcomePromise.then(
        (res) => { settled = true; return res; },
        (err) => { settled = true; throw err; }
      );
      const cancelPromise = new Promise((resolve) => {
        switchCancelWaiter = () => {
          if (!settled && isSwitchCancelled()) {
            resolve({ ok: false, reason: 'CANCELLED' });
          }
        };
        pendingPlayCancelWaiters.add(switchCancelWaiter);
      });
      playOutcomePromise = Promise.race([markedWork, cancelPromise]);
    }
    let outcome;
    try {
      outcome = await playOutcomePromise;
    } finally {
      if (switchCancelWaiter) {
        pendingPlayCancelWaiters.delete(switchCancelWaiter);
        switchCancelWaiter = null;
      }
    }
    if (isSwitchCancelled()) return false;
    if (outcome.ok) {
      if (fallbackState !== 'NONE') return false;
      playbackState = 'ACTIVE';
      ensureAdaptiveMonitoring();
      scheduleRvfcSample();
      if (fallbackWrap) fallbackWrap.hidden = true;
      updateSoundButtonUi();
      return true;
    }
    if (outcome.reason === 'CANCELLED') return false;
    applyPlaybackFailureState(outcome);
    return false;
  }

  async function switchProfile(direction, targetProfileId, _reasonText, options = {}) {
    if (destroyed) return false;
    const nextProf = QUALITY_PROFILES[targetProfileId];
    if (!nextProf || selectedProfileId === targetProfileId) return false;
    if (isSwitchingQuality) {
      if (direction === 'upgrade') {
        return false;
      }
      if (latestSwitchDirection !== 'upgrade') {
        return false;
      }
      const abortedUpgradeId = selectedProfileId;
      cancelActiveQualitySwitch('Preempted by critical downgrade', { clearBridge: false });
      if (abortedUpgradeId) {
        const rbUntil = performance.now() + FAILED_UPGRADE_BACKOFF_MS;
        failedUpgradeBackoffUntil[abortedUpgradeId] = rbUntil;
      }
    }
    const rollbackSourceId = selectedProfileId;
    const rollbackProf = rollbackSourceId ? QUALITY_PROFILES[rollbackSourceId] : null;
    if (!rollbackProf) return false;

    const seq = ++lastSwitchSeq;
    playRejectedRequiresManualRetry = false;
    cancelPendingRecovery(`Quality switch ${rollbackProf.code} -> ${nextProf.code}`);
    const now = performance.now();
    const tSwitchStart = now;

    const resumeTime = Number.isFinite(videoEl.currentTime) && videoEl.currentTime > 0
      ? videoEl.currentTime
      : lastPreservedTimestamp;
    lastPreservedTimestamp = resumeTime;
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
    cancelRvfcSample();
    resetSwitchProgressTracking(now);
    hasDecodedFirstFrame = false;
    isLoopFullyBuffered = false;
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
      clearWatchdogs();
      cancelRvfcSample();

      let targetRollbackProf = rollbackProf;
      if (recordBackoff) {
        const rbNow = performance.now();
        const rbUntil = rbNow + FAILED_UPGRADE_BACKOFF_MS;
        failedUpgradeBackoffUntil[targetProfileId] = rbUntil;
        capacityProbeBackoffUntil = Math.max(capacityProbeBackoffUntil, rbUntil);
        networkCapSource = 'empirical_stall';
        nqeAdvisoryOverridden = false;

        const hints = readNetworkHints();
        const obsMbps = getEffectiveObservedThroughputMbps(hints);
        if (
          hints.available &&
          rollbackProf.id !== 'light_30' &&
          (hints.effectiveType === '2g' ||
            hints.effectiveType === 'slow-2g' ||
            hints.effectiveType === '3g' ||
            (hints.downlink !== null && hints.downlink < (rollbackProf.bitratebps / 1_000_000) * 0.75))
        ) {
          const choice = chooseNetworkDowngradeTarget(rollbackProf, hints, obsMbps, true, rbNow, { isStartupTimeout: true });
          const chosenId = minTierId(rollbackProf.id, choice.targetId);
          if (chosenId && QUALITY_PROFILES[chosenId]) {
            targetRollbackProf = QUALITY_PROFILES[chosenId];
            if (chosenId !== rollbackProf.id) {
              networkCap = chosenId;
            }
          }
        }
      }

      const rbSeq = ++lastSwitchSeq;
      notifyPendingPlayCancelWaiters();
      latestSwitchDirection = targetRollbackProf.id === rollbackProf.id ? 'rollback' : 'downgrade';
      if (targetRollbackProf.id !== rollbackProf.id) {
        lastSwitchKind = 'downgrade';
      }
      selectedProfileId = targetRollbackProf.id;
      targetCandidateId = targetRollbackProf.id;
      hasDecodedFirstFrame = false;
      isLoopFullyBuffered = false;
      isSwitchingQuality = true;
      captureSwitchBridgeFrame();

      const rbWantUnmuted = !videoEl.muted;
      const rbSavedVol = videoEl.volume > 0 ? videoEl.volume : savedVol;

      attachSwitchTransactionListeners(rbSeq, {
        resumeTime,
        onPlaying: () => {
          activeUpgradeAbortFn = null;
          clearWatchdogs();
          isSwitchingQuality = false;
          markFirstDecodedFrame();
          clearSwitchBridgeFrame();
          activePlayStartMs = performance.now();
          resetHealthWindow();
          scheduleRvfcSample();
          updateSoundButtonUi();
        }
      });

      videoEl.preload = 'auto';
      videoEl.src = targetRollbackProf.src;
      videoEl.loop = true;
      videoEl.muted = !rbWantUnmuted;
      if (rbWantUnmuted) videoEl.volume = rbSavedVol;
      videoEl.load();

      if (destroyed || lastSwitchSeq !== rbSeq) return;
      resetSwitchProgressTracking(performance.now());

      if (wasPlaying && isPlaybackVisibilityAllowed() && !userPosterPreference && fallbackState === 'NONE' && navigator.onLine !== false) {
        activeSwitchPlayPendingSeq = rbSeq;
        armStartupWatchdog();
        resumePreservedPlayback({ switchSeq: rbSeq, skipTimestampSeek: true })
          .then((ok) => {
            if (activeSwitchPlayPendingSeq === rbSeq) activeSwitchPlayPendingSeq = 0;
            if (!ok && !destroyed && lastSwitchSeq === rbSeq) {
              cancelActiveQualitySwitch('Rollback play failed');
            }
          })
          .catch(() => {
            if (activeSwitchPlayPendingSeq === rbSeq) activeSwitchPlayPendingSeq = 0;
            if (!destroyed && lastSwitchSeq === rbSeq) {
              cancelActiveQualitySwitch('Rollback play rejected');
            }
          });
      } else {
        cancelActiveQualitySwitch('Rollback paused or hidden');
      }
    };

    activeUpgradeAbortFn = direction === 'upgrade' ? abortUpgradeToRollback : null;

    const armUpgradeRollbackWatchdog = () => {
      if (upgradeRollbackTimer) clearWinTimeout(upgradeRollbackTimer);
      if (destroyed || lastSwitchSeq !== seq || !isSwitchingQuality || direction !== 'upgrade') return;
      upgradeRollbackTimer = window.setTimeout(() => {
        upgradeRollbackTimer = 0;
        if (destroyed || lastSwitchSeq !== seq || !isSwitchingQuality) return;
        const isSwitchPlayPending = activeSwitchPlayPendingSeq === seq;
        if (hasDecodedFirstFrame || (videoEl.readyState >= 2 && !videoEl.seeking && !isSwitchPlayPending)) {
          return;
        }
        const nowRb = performance.now();
        refreshSwitchProgressSample(nowRb);
        const elapsed = switchStartedAtMs > 0 ? nowRb - switchStartedAtMs : 0;
        const staleMs = switchProgressAtMs > 0 ? nowRb - switchProgressAtMs : elapsed;
        const stillProgressing =
          !videoEl.error &&
          elapsed < 8400 &&
          staleMs <= 2000 &&
          switchBufSpanSec > 0.04;
        if (stillProgressing) {
          armUpgradeRollbackWatchdog();
          return;
        }
        abortUpgradeToRollback('Startup timeout > 2800ms');
      }, 2800);
    };

    attachSwitchTransactionListeners(seq, {
      resumeTime,
      onPlaying: () => {
        activeUpgradeAbortFn = null;
        clearWatchdogs();
        const doneNow = performance.now();
        const switchDelayMs = Math.round(doneNow - tSwitchStart);
        avgSwitchDelaySec = Number(lerp(avgSwitchDelaySec, clamp(switchDelayMs / 1000, 0.15, 2.0), 0.5).toFixed(3));
        isSwitchingQuality = false;
        markFirstDecodedFrame();
        clearSwitchBridgeFrame();
        activePlayStartMs = doneNow;
        resetHealthWindow();
        scheduleRvfcSample();
        updateSoundButtonUi();
      }
    });

    videoEl.load();
    if (destroyed || lastSwitchSeq !== seq) return false;
    resetSwitchProgressTracking(performance.now());

    if (direction === 'upgrade') {
      armUpgradeRollbackWatchdog();
    } else {
      armStartupWatchdog();
    }

    if (wasPlaying && isPlaybackVisibilityAllowed() && !userPosterPreference && fallbackState === 'NONE') {
      activeSwitchPlayPendingSeq = seq;
      let ok = false;
      try {
        ok = await resumePreservedPlayback({ switchSeq: seq, skipTimestampSeek: true });
      } finally {
        if (activeSwitchPlayPendingSeq === seq) activeSwitchPlayPendingSeq = 0;
      }
      if (!ok && !destroyed && lastSwitchSeq === seq) {
        cancelActiveQualitySwitch('Switch play failed');
        return false;
      }
      if (destroyed || lastSwitchSeq !== seq) return false;
    } else {
      cancelActiveQualitySwitch('Switch paused or hidden');
    }
    return true;
  }

  async function loadAndStartSelectedProfile(profileId, { preserveTime = false, userPlayGesture = false } = {}) {
    if (destroyed) return false;
    const prof = QUALITY_PROFILES[profileId];
    if (!prof) return false;

    if (RM) {
      playbackState = 'REDUCED_MOTION_PAUSED';
      try { videoEl.pause(); } catch { /* ignore */ }
      clearSwitchBridgeFrame();
      updateSoundButtonUi();
      return false;
    }

    if (activeRecoveryPromise) {
      if (activeRecoveryProfileId === profileId) {
        return activeRecoveryPromise;
      }
      cancelPendingRecovery('Superseded by profile change');
    }

    const seq = beginRecoveryTransactionState(profileId);

    return runRecoveryTransaction(
      seq,
      profileId,
      async (releaseOwnership, markSettled) => {
        try {
          const reuse = evaluateReuseEligibility(prof, { preserveTime });
          const wasUnmutedNow = !videoEl.muted;
          const shouldTrySoundFirst =
            wasUnmutedNow ||
            savedSoundPref === 'on' ||
            (preserveTime && wasUnmutedBeforeStall) ||
            (savedSoundPref !== 'muted' && (
              Boolean(userPlayGesture) ||
              (savedSoundPref === null && Boolean(navigator.userActivation && navigator.userActivation.hasBeenActive))
            ));
          const preservedVol = videoEl.volume > 0 ? videoEl.volume : BASE_SOUND_VOLUME;

          if (reuse.reusable) {
            if (navigator.onLine !== false) ensureAdaptiveMonitoring();
            clearWatchdogs();
            cancelPendingOutageCheck('Reusing buffered resource');
            cancelPendingRecoveryProbe('Reusing buffered resource');
            cancelPendingCapacityProbe('Reusing buffered resource');
            cancelActiveQualitySwitch('Reusing buffered resource', { clearBridge: !preserveTime });
            resetOutageSessionActiveFlags();
            selectedProfileId = profileId;
            targetCandidateId = profileId;

            videoEl.loop = true;
            if (preserveTime) {
              if (reuse.targetTime > 0.05 && Math.abs((videoEl.currentTime || 0) - reuse.targetTime) > 0.25) {
                seekVideoSafely(reuse.targetTime);
              }
            } else if ((videoEl.currentTime || 0) > 0.25) {
              seekVideoSafely(0);
            }

            const outcome = await attemptPlayWithSoundPolicy({
              shouldTrySoundFirst,
              preservedVol,
              seq
            });
            if (destroyed || seq !== recoverySeq) return false;

            if (outcome.ok) {
              if (userPlayGesture && !videoEl.muted) {
                savedSoundPref = 'on';
                saveSoundPreference('on');
                wasUnmutedBeforeStall = true;
              }
              stallTimestamps = [];
              confirmPlaybackStarted();
              return true;
            }
            if (wasUnmutedNow && outcome.reason === 'PLAY_REJECTED') {
              wasUnmutedBeforeStall = true;
            }
            applyPlaybackFailureState(outcome);
            return false;
          }

          if (document.hidden || !isFilmOnScreen || pausedByScrollHide || pausedByTabHide) {
            cancelActiveQualitySwitch('Profile load paused while hidden');
            if (!selectedProfileId && fallbackState === 'NONE' && !getConfiguredVideoSource()) {
              pendingBootOnVisible = true;
              bootInitiated = false;
            }
            if (document.hidden || pausedByTabHide) {
              pausedByTabHide = true;
              if (fallbackState === 'NONE') playbackState = 'TAB_PAUSED';
            } else {
              pausedByScrollHide = true;
              if (fallbackState === 'NONE') playbackState = 'HIDDEN_PAUSED';
            }
            try { videoEl.pause(); } catch { /* ignore */ }
            clearSwitchBridgeFrame();
            updateSoundButtonUi();
            return false;
          }

          if (navigator.onLine !== false) ensureAdaptiveMonitoring();
          clearWatchdogs();
          cancelRvfcSample();
          cancelPendingOutageCheck('Loading new profile');
          cancelPendingRecoveryProbe('Loading new profile');
          cancelPendingCapacityProbe('Loading new profile');
          cancelActiveQualitySwitch('Superseded by profile load', { clearBridge: !preserveTime });
          resetOutageSessionActiveFlags();
          selectedProfileId = profileId;
          targetCandidateId = profileId;

          const resumeTime = preserveTime ? lastPreservedTimestamp : 0;
          hasDecodedFirstFrame = false;
          isLoopFullyBuffered = false;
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

          videoEl.loop = true;
          videoEl.preload = 'auto';
          videoEl.src = prof.src;

          clearInitSeekListeners();
          if (resumeTime > 0.05) {
            let initSeekDone = false;
            const detachInitSeek = () => {
              videoEl.removeEventListener('durationchange', applyInitSeek);
              videoEl.removeEventListener('loadedmetadata', applyInitSeek);
              if (activeInitSeekCleanup === detachInitSeek) {
                activeInitSeekCleanup = null;
              }
            };
            const applyInitSeek = () => {
              if (destroyed || seq !== recoverySeq || initSeekDone) {
                if (destroyed || seq !== recoverySeq) detachInitSeek();
                return;
              }
              if (Number.isFinite(videoEl.duration) && resumeTime < videoEl.duration) {
                initSeekDone = true;
                seekVideoSafely(resumeTime);
                detachInitSeek();
              }
            };
            activeInitSeekCleanup = detachInitSeek;
            videoEl.addEventListener('durationchange', applyInitSeek);
            videoEl.addEventListener('loadedmetadata', applyInitSeek);
          }

          videoEl.load();
          activeRecoveryBufSpanSec = getTotalBufferedSpanSec();
          activeRecoveryProgressAtMs = performance.now();

          if (RM) {
            playbackState = 'REDUCED_MOTION_PAUSED';
            videoEl.pause();
            clearSwitchBridgeFrame();
            updateSoundButtonUi();
            return false;
          }

          if (!isFilmOnScreen || document.hidden || pausedByScrollHide || pausedByTabHide) {
            pausedByScrollHide = !isFilmOnScreen || pausedByScrollHide;
            pausedByTabHide = document.hidden || pausedByTabHide;
            if (fallbackState === 'NONE') {
              playbackState = pausedByTabHide ? 'TAB_PAUSED' : 'HIDDEN_PAUSED';
            }
            videoEl.pause();
            clearSwitchBridgeFrame();
            updateSoundButtonUi();
            return false;
          }

          armStartupWatchdog();

          const reloadVol = preserveTime && videoEl.volume > 0 ? videoEl.volume : BASE_SOUND_VOLUME;
          const outcome = await attemptPlayWithSoundPolicy({
            shouldTrySoundFirst,
            preservedVol: reloadVol,
            seq
          });
          if (destroyed || seq !== recoverySeq) return false;

          if (outcome.ok) {
            if (userPlayGesture && !videoEl.muted) {
              savedSoundPref = 'on';
              saveSoundPreference('on');
              wasUnmutedBeforeStall = true;
            }
            confirmPlaybackStarted();
            return true;
          }

          if (wasUnmutedNow && outcome.reason === 'PLAY_REJECTED') {
            wasUnmutedBeforeStall = true;
          }
          applyPlaybackFailureState(outcome);
          return false;
        } finally {
          markSettled();
          releaseOwnership();
        }
      },
      () => destroyed || seq !== recoverySeq
    );
  }

  function evaluateHealthAndAdaptation() {
    if (destroyed) return;

    if (RM || !isFilmOnScreen || document.hidden || pausedByScrollHide || pausedByTabHide) {
      upgradeStableCount = 0;
      posterRecoverStableCount = 0;
      pendingUpgradeDeferredAt = 0;
      cancelPendingOutageCheck('Film off-screen or document hidden');
      cancelPendingRecoveryProbe('Film off-screen or document hidden');
      cancelPendingCapacityProbe('Film off-screen or document hidden');
      if (isSwitchingQuality && latestSwitchDirection === 'upgrade' && typeof activeUpgradeAbortFn === 'function') {
        activeUpgradeAbortFn('Hidden film pause', { recordBackoff: false });
      }
      stopAdaptiveMonitoring();
      cancelRvfcSample();
      return;
    }

    if (userPosterPreference) {
      cancelPendingOutageCheck('User poster');
      cancelPendingRecoveryProbe('User poster');
      cancelPendingCapacityProbe('User poster');
      targetCandidateId = selectedProfileId;
      stopAdaptiveMonitoring();
      cancelRvfcSample();
      return;
    }

    const hints = readNetworkHints();
    if (hints.saveData) {
      cancelPendingOutageCheck('Save-Data active');
      cancelPendingRecoveryProbe('Save-Data active');
      cancelPendingCapacityProbe('Save-Data active');
      if (isSwitchingQuality && latestSwitchDirection === 'upgrade' && typeof activeUpgradeAbortFn === 'function') {
        activeUpgradeAbortFn('Save-Data active mid-upgrade', { recordBackoff: false });
      }
      upgradeStableCount = 0;
      posterRecoverStableCount = 0;
      targetCandidateId = null;
      if (fallbackState !== 'NONE' || !selectedProfileId || videoEl.paused) {
        stopAdaptiveMonitoring();
        cancelRvfcSample();
      }
      return;
    }

    const now = performance.now();
    if (activeRecoveryPromise) {
      refreshRecoveryProgressSample(now);
    }
    if (outageCheckInFlight || activeRecoveryPromise) return;
    if (isSwitchingQuality && latestSwitchDirection === 'upgrade' && typeof activeUpgradeAbortFn === 'function') {
      const tProf = selectedProfileId ? QUALITY_PROFILES[selectedProfileId] : null;
      const allowNqeAbort = !nqeAdvisoryOverridden;
      if (allowNqeAbort && hints.available && tProf && (hints.effectiveType === '2g' || (hints.downlink !== null && hints.downlink < (tProf.bitratebps / 1_000_000) * 0.65))) {
        activeUpgradeAbortFn(`Mid-upgrade drop (${hints.effectiveType} ${hints.downlink ?? '?'}Mbps)`);
        return;
      }
    }

    if (canMonitorPosterRecovery()) {
      cancelRvfcSample();
      if (!hints.online) {
        posterRecoverStableCount = 0;
        stopAdaptiveMonitoring();
        return;
      }
      stopAdaptiveMonitoring({ keepController: true });
      targetCandidateId = 'light_30';
      const allowNetInfoRecovery =
        fallbackState !== 'MEDIA_ERROR_POSTER' &&
        !playRejectedRequiresManualRetry &&
        (!fallbackWrap || fallbackWrap.hidden);
      const recoveredNetInfo = allowNetInfoRecovery && hints.online && hints.available && hints.effectiveType === '4g' && hints.downlink !== null && hints.downlink >= 3.0 && (hints.rtt === null || hints.rtt <= 180);
      if (recoveredNetInfo) {
        if (lastNetworkImproveTs < 0) lastNetworkImproveTs = now;
        posterRecoverStableCount += 1;
        if (posterRecoverStableCount >= UPGRADE_STABLE_SAMPLES_REQUIRED && totalSwitchCount < MAX_AUTO_SWITCHES_PER_SESSION) {
          if (isRecoverablePosterFallback() && posterRestartAttemptsEpisode >= POSTER_MAX_AUTO_RESTARTS_EPISODE) {
            posterRecoverStableCount = 0;
            return;
          }
          posterRecoverStableCount = 0;
          cancelPendingRecoveryProbe('NetInfo recovery promoted');
          if (isRecoverablePosterFallback()) {
            markAutomaticRecoveryRestart(now);
          } else {
            lastNetworkImproveTs = performance.now();
          }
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

    if (!selectedProfileId || fallbackState !== 'NONE' || isSwitchingQuality || videoEl.paused) {
      if (fallbackState !== 'NONE' || playbackState === 'AUTOPLAY_BLOCKED' || !selectedProfileId) {
        stopAdaptiveMonitoring();
        cancelRvfcSample();
      }
      return;
    }

    sampleBufferDynamics();
    const obsMbps = getEffectiveObservedThroughputMbps(hints);

    const prof = QUALITY_PROFILES[selectedProfileId];
    const ranges = getMergedBufferedRanges();
    isLoopFullyBuffered = isBufferedLoopComplete(ranges, Number(videoEl.duration));
    const bufAhead = getBufferedAheadSec(ranges);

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
      if (decoderAlert && prof.nextLowerCpu) {
        decoderCap = minTierId(decoderCap, prof.nextLowerCpu);
      }
      if (decoderAlert && !isPredictiveDepletionAtRisk && !isCriticalStall) {
        const nextCpu = prof.nextLowerCpu;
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
      if (state === 'LOW_BANDWIDTH_POSTER') {
        ensureAdaptiveMonitoring({ posterWatchOnly: true });
      }
      return;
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
      const rawVisible = Boolean(m && (typeof m.rawOnScreen === 'boolean' ? m.rawOnScreen : m.onScreen));
      isFilmOnScreen = rawVisible;
      // Never auto-start or auto-resume in reduced-motion mode; pause active manual playback when scrolled offscreen.
      if (!rawVisible && manualRmSession && (manualRmState === 'PLAYING' || manualRmState === 'LOADING')) {
        pauseManualRmPlayback({ statusMessage: 'Showreel paused offscreen — press Resume to continue.' });
      }
      stopAdaptiveMonitoring();
      cancelRvfcSample();
      return;
    }

    const prev = isFilmOnScreen;
    isFilmOnScreen = Boolean(m && m.onScreen);

    if (!isFilmOnScreen) {
      updateRecoveryHealthProgress(performance.now());
      clearDeepLinkDeferredGuard();
      upgradeStableCount = 0;
      cancelPendingRecovery('Rendered film rect off-viewport');
      cancelPendingOutageCheck('Rendered film rect off-viewport');
      cancelPendingRecoveryProbe('Rendered film rect off-viewport');
      cancelPendingCapacityProbe('Rendered film rect off-viewport');
      stopAdaptiveMonitoring();
      cancelRvfcSample();
      const wasActiveOrSwitching =
        !videoEl.paused ||
        (isSwitchingQuality && !pausedByScrollHide && !pausedByTabHide && fallbackState === 'NONE' && !userPosterPreference);
      if (isSwitchingQuality && latestSwitchDirection === 'upgrade' && typeof activeUpgradeAbortFn === 'function') {
        activeUpgradeAbortFn('Rendered film rect off-viewport', { recordBackoff: false });
      } else if (isSwitchingQuality) {
        cancelActiveQualitySwitch('Rendered film rect off-viewport mid-switch');
      }
      if (wasActiveOrSwitching) {
        if (Number.isFinite(videoEl.currentTime) && videoEl.currentTime > 0) {
          lastPreservedTimestamp = videoEl.currentTime;
        }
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
        } else if (canMonitorPosterRecovery() && !pausedByTabHide && !userPosterPreference) {
          ensureAdaptiveMonitoring({ posterWatchOnly: true });
          if (isRecoverablePosterFallback()) {
            scheduleNextRecoveryProbe();
          }
          scheduleDeferredEvaluation();
        } else if (fallbackState === 'NONE' && selectedProfileId && !userPosterPreference) {
          resumePreservedPlayback();
          scheduleDeferredEvaluation();
        }
      } else if (deferredMediaErrorProfileId && !pausedByTabHide && !userPosterPreference) {
        const savedFailedId = deferredMediaErrorProfileId;
        deferredMediaErrorProfileId = null;
        runOutageConfirmationAndFallback(savedFailedId);
      } else if (canMonitorPosterRecovery() && !pausedByTabHide && !userPosterPreference) {
        ensureAdaptiveMonitoring({ posterWatchOnly: true });
        if (isRecoverablePosterFallback()) {
          scheduleNextRecoveryProbe();
        }
        scheduleDeferredEvaluation();
      } else if (bootInitiated && fallbackState === 'NONE' && selectedProfileId && videoEl.paused && !pausedByTabHide && !userPosterPreference) {
        resumePreservedPlayback();
      } else if (bootInitiated && fallbackState === 'NONE' && selectedProfileId && !videoEl.paused && !pausedByTabHide && !pausedByScrollHide && !userPosterPreference) {
        ensureAdaptiveMonitoring();
        scheduleRvfcSample();
      }
    }
  }

  async function onSoundBtnClick() {
    if (destroyed) return;
    if (RM) {
      if (!manualRmSession || (manualRmState !== 'PLAYING' && manualRmState !== 'PAUSED')) return;
      if (videoEl.muted) {
        videoEl.muted = false;
        videoEl.volume = BASE_SOUND_VOLUME;
        manualRmMutedPref = false;
      } else {
        videoEl.muted = true;
        manualRmMutedPref = true;
      }
      if (!destroyed) updateSoundButtonUi();
      return;
    }
    if (!selectedProfileId && (fallbackState === 'SAVE_DATA_POSTER' || fallbackState === 'LOW_BANDWIDTH_POSTER')) {
      savedSoundPref = 'on';
      saveSoundPreference('on');
      userPosterPreference = false;
      bootInitiated = true;
      const started = await loadAndStartSelectedProfile('light_30');
      if (destroyed || !started) return;
      videoEl.muted = false;
      videoEl.volume = BASE_SOUND_VOLUME;
      await resumePreservedPlayback();
      if (destroyed) return;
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
    if (destroyed || RM || userPosterPreference) return false;
    if (!isPlaybackVisibilityAllowed() || isSwitchingQuality) return false;

    const retryTier = selectedProfileId || 'light_30';
    const existingRecovery = coalesceOrSupersedeSameTierRecovery(retryTier, 'Fallback Play superseded stuck recovery');
    if (existingRecovery) {
      return existingRecovery;
    }
    if (activeRecoveryPromise) {
      return false;
    }

    const currentProf = selectedProfileId ? QUALITY_PROFILES[selectedProfileId] : null;
    const hasLoadedSource = Boolean(
      currentProf &&
      !videoEl.error &&
      videoEl.networkState !== 3 &&
      doesVideoMatchProfileSource(currentProf)
    );

    if (!hasLoadedSource) {
      const preserveTime = syncPreservedTimestampFromVideo({ onlyIfUnset: true });
      bootInitiated = true;
      return loadAndStartSelectedProfile(retryTier, { preserveTime, userPlayGesture: true });
    }

    const switchSeqEpoch = lastSwitchSeq;
    const seq = beginRecoveryTransactionState(retryTier);

    return runRecoveryTransaction(
      seq,
      retryTier,
      async (releaseOwnership, markSettled) => {
        try {
          playRejectedRequiresManualRetry = false;
          if (navigator.onLine !== false) ensureAdaptiveMonitoring();
          videoEl.loop = true;

          const wantsMuted = savedSoundPref === 'muted';
          const preservedVol = videoEl.volume > 0 ? videoEl.volume : BASE_SOUND_VOLUME;
          if (!wantsMuted) {
            videoEl.volume = preservedVol;
          }

          if (videoEl.paused && lastPreservedTimestamp > 0.05 && Number.isFinite(videoEl.duration)) {
            if (Math.abs((videoEl.currentTime || 0) - lastPreservedTimestamp) > 0.25) {
              seekVideoSafely(clamp(lastPreservedTimestamp, 0, Math.max(0, videoEl.duration - 0.1)));
            }
          }

          const outcome = await attemptPlayWithSoundPolicy({
            shouldTrySoundFirst: !wantsMuted,
            preservedVol,
            seq,
            switchSeq: switchSeqEpoch
          });
          if (destroyed || seq !== recoverySeq || switchSeqEpoch !== lastSwitchSeq) return false;

          if (outcome.ok) {
            if (!videoEl.muted) {
              savedSoundPref = 'on';
              saveSoundPreference('on');
              wasUnmutedBeforeStall = true;
            } else {
              wasUnmutedBeforeStall = false;
            }
            confirmPlaybackStarted();
            return true;
          }

          applyPlaybackFailureState(outcome);
          return false;
        } finally {
          markSettled();
          releaseOwnership();
        }
      },
      () => destroyed || seq !== recoverySeq || switchSeqEpoch !== lastSwitchSeq
    );
  }

  async function onResilienceBtnClick() {
    if (destroyed || RM) return;
    const retryTier = selectedProfileId || 'light_30';
    const existingRecovery = coalesceOrSupersedeSameTierRecovery(retryTier, 'Manual Retry superseded stuck recovery');
    if (existingRecovery) {
      return existingRecovery;
    }
    if (document.hidden || !isFilmOnScreen || pausedByScrollHide || pausedByTabHide) {
      return false;
    }
    cancelPendingOutageCheck('User manual Retry Film');
    cancelPendingRecoveryProbe('User manual Retry Film');
    cancelPendingCapacityProbe('User manual Retry Film');
    resetOutageSessionActiveFlags();
    userPosterPreference = false;
    posterEpisodeProbeFailures = 0;
    posterConsecutiveGoodProbes = 0;
    posterRestartAttemptsEpisode = 0;
    lastAutoRestartAtMs = 0;
    resetRecoveryHealthyStreak();
    playRejectedRequiresManualRetry = false;
    stallTimestamps = [];
    const preserveTime = syncPreservedTimestampFromVideo({ onlyIfUnset: true });
    bootInitiated = true;
    return loadAndStartSelectedProfile(retryTier, { preserveTime });
  }

  function onVideoProgress() {
    if (destroyed) return;
    const now = performance.now();
    lastProgressPerfMs = now;
    if (videoEl.buffered && videoEl.buffered.length) {
      const end = videoEl.buffered.end(videoEl.buffered.length - 1);
      if (end > lastBufEnd + 0.08) lastBufGrowthPerfMs = now;
    }
    refreshRecoveryProgressSample(now);
    refreshSwitchProgressSample(now);
  }

  function clearManualLoadWatchdog() {
    if (manualRmLoadWatchdog) {
      clearWinTimeout(manualRmLoadWatchdog);
      manualRmLoadWatchdog = 0;
    }
  }

  function restoreReducedMotionPoster() {
    videoEl.poster = POSTER_REDUCED_MOTION_URL;
    if (posterUnderlayEl) {
      posterUnderlayEl.src = POSTER_REDUCED_MOTION_URL;
      posterUnderlayEl.style.opacity = '1';
    }
    sceneEl.classList.add('is-poster-fallback');
  }

  function clearManualVideoSource() {
    try {
      videoEl.pause();
      if (videoEl.hasAttribute('src')) {
        videoEl.removeAttribute('src');
        videoEl.load();
      }
    } catch { /* ignore */ }
    hasDecodedFirstFrame = false;
    selectedProfileId = null;
    targetCandidateId = null;
  }

  function syncManualControlsUi() {
    if (!manualControlsWrap) return;
    const show = RM && !destroyed;
    manualControlsWrap.hidden = !show;
    manualControlsWrap.setAttribute('data-manual-playback-state', manualRmState);
    if (!show) {
      morphController.setManualControlLayout({ soundVisible: false, cornerDocked: false });
      return;
    }

    const cornerDocked = manualRmState === 'PLAYING' || manualRmState === 'PAUSED';
    const soundVisible = manualRmSession && (manualRmState === 'PLAYING' || manualRmState === 'PAUSED');
    morphController.setManualControlLayout({ soundVisible, cornerDocked });

    if (manualPlayBtn) {
      let label = 'Play showreel';
      let ariaLabel = 'Play showreel (starts muted)';
      let iconMarkup = MANUAL_PLAY_SVG;
      let busy = false;

      if (manualRmState === 'LOADING') {
        label = 'Loading…';
        ariaLabel = 'Loading showreel';
        busy = true;
      } else if (manualRmState === 'PLAYING') {
        label = 'Pause';
        ariaLabel = 'Pause showreel';
        iconMarkup = MANUAL_PAUSE_SVG;
      } else if (manualRmState === 'PAUSED') {
        label = 'Resume';
        ariaLabel = 'Resume showreel';
        iconMarkup = MANUAL_PLAY_SVG;
      } else if (manualRmState === 'FAILED') {
        if (manualRmFailureReason === 'SAVE_DATA') {
          label = 'Play (2.7 MiB)';
          ariaLabel = 'Data saver active — play lightweight showreel (about 2.7 MiB, starts muted)';
        } else {
          label = 'Retry showreel';
          ariaLabel = manualRmStatusMsg ? `Retry showreel. ${manualRmStatusMsg}` : 'Retry showreel';
        }
      }

      if (manualPlayLabel) manualPlayLabel.textContent = label;
      if (manualPlayIcon) manualPlayIcon.innerHTML = iconMarkup;
      manualPlayBtn.setAttribute('aria-label', ariaLabel);
      manualPlayBtn.setAttribute('aria-busy', busy ? 'true' : 'false');
      manualPlayBtn.setAttribute('aria-disabled', busy ? 'true' : 'false');
    }

    if (manualStatusEl) {
      const showVisibleMsg = manualRmState === 'FAILED' && Boolean(manualRmStatusMsg);
      manualStatusEl.textContent = manualRmStatusMsg;
      manualStatusEl.classList.toggle('is-sr-only', !showVisibleMsg);
    }
    updateSoundButtonUi();
  }

  function failManualRmPlayback(reason, message, { clearSource = true } = {}) {
    manualRmOpSeq += 1;
    clearManualLoadWatchdog();
    if (clearSource) clearManualVideoSource();
    else {
      try { videoEl.pause(); } catch { /* ignore */ }
    }
    restoreReducedMotionPoster();
    manualRmSession = false;
    manualRmState = 'FAILED';
    manualRmFailureReason = reason;
    manualRmStatusMsg = message;
    playbackState = 'REDUCED_MOTION_PAUSED';
    syncManualControlsUi();
  }

  function pauseManualRmPlayback({ statusMessage = 'Showreel paused' } = {}) {
    manualRmOpSeq += 1;
    clearManualLoadWatchdog();
    if (Number.isFinite(videoEl.currentTime) && videoEl.currentTime > 0) {
      lastPreservedTimestamp = videoEl.currentTime;
    }
    try { videoEl.pause(); } catch { /* ignore */ }
    manualRmState = 'PAUSED';
    manualRmFailureReason = null;
    manualRmStatusMsg = statusMessage;
    playbackState = 'REDUCED_MOTION_PAUSED';
    syncManualControlsUi();
  }

  async function startManualRmPlayback() {
    if (destroyed || !RM) return false;
    if (manualRmState === 'LOADING') return false;

    if (manualRmState === 'FAILED' && manualRmFailureReason === 'SAVE_DATA') {
      saveDataConfirmedForManual = true;
    }

    const opSeq = ++manualRmOpSeq;
    clearManualLoadWatchdog();
    stopAdaptiveMonitoring();
    cancelRvfcSample();
    cancelPendingOutageCheck('Manual RM playback');
    cancelPendingRecoveryProbe('Manual RM playback');
    cancelPendingCapacityProbe('Manual RM playback');
    cancelActiveQualitySwitch('Manual RM playback');

    manualRmSession = true;
    manualRmState = 'LOADING';
    manualRmFailureReason = null;
    manualRmStatusMsg = 'Loading showreel';
    manualRmMutedPref = true;
    sceneEl.classList.remove('is-poster-fallback');
    syncManualControlsUi();

    const decision = await selectInitialProfile({ allowManualRm: true });
    if (destroyed || !RM || opSeq !== manualRmOpSeq) return false;

    if (decision.mode === 'poster_offline') {
      failManualRmPlayback('OFFLINE', 'Offline — connect to play showreel.');
      return false;
    }
    if (decision.mode === 'poster_savedata') {
      failManualRmPlayback('SAVE_DATA', 'Data saver is on — streaming uses ~2.7 MiB.');
      return false;
    }
    if (decision.mode === 'poster_unsupported' || !decision.profileId) {
      failManualRmPlayback('UNSUPPORTED', 'Video playback is unavailable in this browser.');
      return false;
    }

    const prof = QUALITY_PROFILES[decision.profileId];
    if (!prof) {
      failManualRmPlayback('ERROR', 'Showreel unavailable. Please retry.');
      return false;
    }

    selectedProfileId = prof.id;
    targetCandidateId = prof.id;
    hasDecodedFirstFrame = false;
    lastPreservedTimestamp = 0;

    manualRmLoadWatchdog = window.setTimeout(() => {
      manualRmLoadWatchdog = 0;
      if (destroyed || !RM || opSeq !== manualRmOpSeq || manualRmState !== 'LOADING') return;
      failManualRmPlayback('TIMEOUT', 'Showreel timed out — tap retry to try again.');
    }, MANUAL_LOAD_WATCHDOG_MS);

    try {
      videoEl.muted = true;
      videoEl.loop = true;
      videoEl.preload = 'auto';
      videoEl.src = prof.src;
      videoEl.load();
    } catch {
      if (destroyed || !RM || opSeq !== manualRmOpSeq) return false;
      failManualRmPlayback('ERROR', 'Could not start showreel. Please retry.');
      return false;
    }

    try {
      const p = videoEl.play();
      if (p && typeof p.then === 'function') {
        await p;
      }
    } catch (err) {
      if (destroyed || !RM || opSeq !== manualRmOpSeq) return false;
      const errName = err && err.name ? err.name : 'PlayError';
      failManualRmPlayback(
        errName === 'NotAllowedError' ? 'NOT_ALLOWED' : 'PLAY_REJECTED',
        errName === 'NotAllowedError'
          ? 'Playback was blocked by the browser — tap retry.'
          : 'Could not play showreel. Please retry.'
      );
      return false;
    }

    if (destroyed || !RM || opSeq !== manualRmOpSeq) {
      try { videoEl.pause(); } catch { /* ignore */ }
      return false;
    }

    clearManualLoadWatchdog();
    if (document.hidden) {
      pauseManualRmPlayback({ statusMessage: 'Paused while tab was hidden — press Resume.' });
      return false;
    }
    manualRmState = 'PLAYING';
    manualRmFailureReason = null;
    manualRmStatusMsg = 'Showreel playing (muted)';
    playbackState = 'ACTIVE';
    if (posterUnderlayEl) posterUnderlayEl.style.opacity = '0';
    hasDecodedFirstFrame = true;
    syncManualControlsUi();
    return true;
  }

  async function resumeManualRmPlayback() {
    if (destroyed || !RM) return false;
    const prof = selectedProfileId ? QUALITY_PROFILES[selectedProfileId] : null;
    if (!prof || videoEl.error || !doesVideoMatchProfileSource(prof)) {
      return startManualRmPlayback();
    }
    if (navigator.onLine === false) {
      failManualRmPlayback('OFFLINE', 'Offline — connect to resume showreel.', { clearSource: false });
      return false;
    }

    const opSeq = ++manualRmOpSeq;
    manualRmSession = true;
    manualRmState = 'LOADING';
    manualRmFailureReason = null;
    manualRmStatusMsg = 'Resuming showreel';
    sceneEl.classList.remove('is-poster-fallback');
    syncManualControlsUi();

    try {
      videoEl.muted = Boolean(manualRmMutedPref);
      if (lastPreservedTimestamp > 0.05 && Number.isFinite(videoEl.duration) && Math.abs((videoEl.currentTime || 0) - lastPreservedTimestamp) > 0.25) {
        seekVideoSafely(clamp(lastPreservedTimestamp, 0, Math.max(0, videoEl.duration - 0.1)));
      }
      const p = videoEl.play();
      if (p && typeof p.then === 'function') {
        await p;
      }
    } catch (err) {
      if (destroyed || !RM || opSeq !== manualRmOpSeq) return false;
      const errName = err && err.name ? err.name : 'PlayError';
      failManualRmPlayback(
        errName === 'NotAllowedError' ? 'NOT_ALLOWED' : 'PLAY_REJECTED',
        'Could not resume showreel — tap retry.',
        { clearSource: false }
      );
      return false;
    }

    if (destroyed || !RM || opSeq !== manualRmOpSeq) {
      try { videoEl.pause(); } catch { /* ignore */ }
      return false;
    }
    manualRmState = 'PLAYING';
    manualRmFailureReason = null;
    manualRmStatusMsg = manualRmMutedPref ? 'Showreel playing (muted)' : 'Showreel playing';
    playbackState = 'ACTIVE';
    if (posterUnderlayEl) posterUnderlayEl.style.opacity = '0';
    syncManualControlsUi();
    return true;
  }

  function onManualPlayBtnClick() {
    if (destroyed || !RM) return false;
    if (manualRmState === 'LOADING') return false;
    if (manualRmState === 'PLAYING') {
      pauseManualRmPlayback();
      return true;
    }
    if (manualRmState === 'PAUSED') {
      return resumeManualRmPlayback();
    }
    return startManualRmPlayback();
  }

  function onReducedMotionPreferenceChange(event) {
    if (destroyed) return;
    const nextRm = Boolean(event ? event.matches : isReducedMotion());
    if (nextRm === RM) return;

    RM = nextRm;
    if (docEl && docEl.classList) {
      docEl.classList.toggle('is-reduced-motion', RM);
    }

    if (RM) {
      // Stop all automatic motion & network activity immediately and return to static poster
      manualRmOpSeq += 1;
      clearManualLoadWatchdog();
      cancelPendingRecovery('Reduced motion enabled');
      cancelActiveQualitySwitch('Reduced motion enabled');
      cancelPendingOutageCheck('Reduced motion enabled');
      cancelPendingRecoveryProbe('Reduced motion enabled');
      cancelPendingCapacityProbe('Reduced motion enabled');
      clearWatchdogs();
      stopAdaptiveMonitoring();
      cancelRvfcSample();
      clearSwitchBridgeFrame();
      clearManualVideoSource();
      restoreReducedMotionPoster();
      manualRmSession = false;
      manualRmState = 'IDLE';
      manualRmFailureReason = null;
      manualRmStatusMsg = '';
      manualRmMutedPref = true;
      saveDataConfirmedForManual = false;
      userPosterPreference = false;
      playbackState = 'REDUCED_MOTION_PAUSED';
      if (fallbackWrap) fallbackWrap.hidden = true;
      if (resilienceWrap) resilienceWrap.hidden = true;
      morphController.setReducedMotion(true);
      syncManualControlsUi();
    } else {
      // Respect explicit manual pause if user had paused the showreel; otherwise restore normal mode cleanly
      const wasManuallyPaused = manualRmState === 'PAUSED' && manualRmSession;
      manualRmOpSeq += 1;
      clearManualLoadWatchdog();
      manualRmSession = false;
      manualRmFailureReason = null;
      manualRmStatusMsg = '';
      manualRmState = wasManuallyPaused ? 'PAUSED' : 'IDLE';
      sceneEl.classList.remove('is-poster-fallback');
      if (!hasDecodedFirstFrame) {
        videoEl.poster = POSTER_FRAME0_URL;
        if (posterUnderlayEl) {
          posterUnderlayEl.src = POSTER_FRAME0_URL;
          posterUnderlayEl.style.opacity = '1';
        }
      }
      morphController.setReducedMotion(false);
      syncManualControlsUi();
      if (!wasManuallyPaused && !hasDecodedFirstFrame && !selectedProfileId) {
        bootInitiated = false;
        maybeBootAdaptiveExperience();
      }
    }
  }

  /** Permit loadeddata first-frame fade only when no fallback poster or stall/pause gate holds the poster. */
  function canDismissPosterOnLoadedData() {
    if (destroyed || userPosterPreference || videoEl.error) return false;
    if (RM) {
      return manualRmSession && (manualRmState === 'LOADING' || manualRmState === 'PLAYING') && !document.hidden;
    }
    if (!isPlaybackVisibilityAllowed()) return false;
    if (fallbackState !== 'NONE' || recoveryTimedOutAwaitingRetry) return false;
    if (isSwitchingQuality || videoEl.seeking) return false;
    if (
      playbackState === 'STALLED' ||
      playbackState === 'POSTER_FALLBACK' ||
      playbackState === 'AUTOPLAY_BLOCKED' ||
      playbackState === 'REDUCED_MOTION_PAUSED' ||
      playbackState === 'TAB_PAUSED' ||
      playbackState === 'HIDDEN_PAUSED'
    ) {
      return false;
    }
    if (videoEl.paused && !activeRecoveryPromise) {
      return false;
    }
    return true;
  }

  /** Permit native playing to dismiss an active fallback poster only for a currently playing recovery transaction. */
  function canPlayingTransitionToActive() {
    if (destroyed || videoEl.paused || videoEl.error || userPosterPreference) return false;
    if (RM) {
      return manualRmSession && (manualRmState === 'LOADING' || manualRmState === 'PLAYING') && !document.hidden;
    }
    if (!isPlaybackVisibilityAllowed()) return false;
    if (fallbackState !== 'NONE') {
      return Boolean(
        activeRecoveryPromise &&
        !recoveryTimedOutAwaitingRetry &&
        !playRejectedRequiresManualRetry &&
        activeRecoveryPlaySeq === recoverySeq &&
        !(fallbackWrap && !fallbackWrap.hidden)
      );
    }
    if (
      !activeRecoveryPromise &&
      !isSwitchingQuality &&
      (playbackState === 'STALLED' ||
        playbackState === 'POSTER_FALLBACK' ||
        playbackState === 'AUTOPLAY_BLOCKED' ||
        playbackState === 'REDUCED_MOTION_PAUSED')
    ) {
      return false;
    }
    return true;
  }

  function onVideoLoadedData() {
    if (!canDismissPosterOnLoadedData()) return;
    if (videoEl.readyState >= 2) markFirstDecodedFrame();
  }

  function onVideoPlaying() {
    if (destroyed) return;
    if (RM) {
      if (!manualRmSession || (manualRmState !== 'LOADING' && manualRmState !== 'PLAYING') || document.hidden) {
        try { if (!videoEl.paused) videoEl.pause(); } catch { /* ignore */ }
        playbackState = 'REDUCED_MOTION_PAUSED';
        updateSoundButtonUi();
        return;
      }
      clearManualLoadWatchdog();
      manualRmState = 'PLAYING';
      manualRmFailureReason = null;
      manualRmStatusMsg = manualRmMutedPref ? 'Showreel playing (muted)' : 'Showreel playing';
      playbackState = 'ACTIVE';
      hasDecodedFirstFrame = true;
      if (posterUnderlayEl) posterUnderlayEl.style.opacity = '0';
      sceneEl.classList.remove('is-poster-fallback');
      syncManualControlsUi();
      return;
    }
    if (!canPlayingTransitionToActive()) {
      try { if (!videoEl.paused) videoEl.pause(); } catch { /* ignore */ }
      if (RM) playbackState = 'REDUCED_MOTION_PAUSED';
      updateSoundButtonUi();
      return;
    }
    markFirstDecodedFrame();
    if (!isSwitchingQuality && !videoEl.seeking) {
      clearSwitchBridgeFrame();
    }
    recoveryTimedOutAwaitingRetry = false;
    playRejectedRequiresManualRetry = false;
    const now = performance.now();
    if (startupWaitConfirmTimer) {
      clearWinTimeout(startupWaitConfirmTimer);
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
      clearWinTimeout(rebufferWatchdogTimer);
      rebufferWatchdogTimer = 0;
    }
    if (fallbackWrap) fallbackWrap.hidden = true;
    if (fallbackState !== 'NONE') {
      resetOutageSessionActiveFlags();
      setPosterFallbackMode('NONE');
    }
    playbackState = 'ACTIVE';
    ensureAdaptiveMonitoring();
    scheduleRvfcSample();
    updateRecoveryHealthProgress(now);
    updateSoundButtonUi();
  }

  function onVideoWaiting() {
    if (
      destroyed ||
      RM ||
      document.hidden ||
      !isFilmOnScreen ||
      pausedByScrollHide ||
      pausedByTabHide ||
      fallbackState !== 'NONE' ||
      isSwitchingQuality ||
      activeRecoveryPromise ||
      videoEl.seeking ||
      (performance.now() - lastSeekTs < 450)
    ) return;
    if (firstPlayingMs !== null && activeWaitStartMs === null && !videoEl.paused && isFilmOnScreen) {
      const now = performance.now();
      const isInitialRangeFill = (videoEl.currentTime || 0) < 0.45 && activePlayStartMs > 0 && (now - activePlayStartMs) < 1100;
      const recordStallEvent = (eventNow) => {
        if (
          destroyed ||
          RM ||
          document.hidden ||
          !isFilmOnScreen ||
          pausedByScrollHide ||
          pausedByTabHide ||
          fallbackState !== 'NONE' ||
          isSwitchingQuality ||
          activeRecoveryPromise ||
          activeWaitStartMs !== null ||
          videoEl.paused
        ) return;
        rebufferCount += 1;
        activeWaitStartMs = eventNow;
        resetRecoveryHealthyStreak();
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
              if (
                !destroyed &&
                !RM &&
                !document.hidden &&
                isFilmOnScreen &&
                !pausedByScrollHide &&
                !pausedByTabHide &&
                fallbackState === 'NONE' &&
                !isSwitchingQuality &&
                !activeRecoveryPromise &&
                activeWaitStartMs !== null &&
                selectedProfileId &&
                QUALITY_PROFILES[selectedProfileId]?.nextLowerNet
              ) {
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
          startupWaitConfirmTimer = window.setTimeout(() => {
            startupWaitConfirmTimer = 0;
            if (!destroyed && !isSwitchingQuality && videoEl.readyState < 3 && !videoEl.paused && activeWaitStartMs === null) {
              recordStallEvent(waitStartAt);
            }
          }, 980);
        }
      } else {
        recordStallEvent(now);
      }
    }
  }

  function onVideoStalled() {
    if (
      destroyed ||
      RM ||
      document.hidden ||
      !isFilmOnScreen ||
      pausedByScrollHide ||
      pausedByTabHide ||
      userPosterPreference ||
      fallbackState !== 'NONE'
    ) return;
    if (isSwitchingQuality) {
      if (latestSwitchDirection === 'upgrade' && typeof activeUpgradeAbortFn === 'function') {
        activeUpgradeAbortFn('Stalled during upgrade load');
      }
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
    if (RM) {
      if (manualRmSession || manualRmState === 'LOADING' || manualRmState === 'PLAYING') {
        failManualRmPlayback(
          navigator.onLine === false ? 'OFFLINE' : 'NETWORK_ERROR',
          navigator.onLine === false
            ? 'Offline — connect and retry.'
            : 'Could not load showreel — check connection and retry.'
        );
      }
      return;
    }
    clearWatchdogs();
    cancelPendingRecovery('Video element error');
    if (Number.isFinite(videoEl.currentTime) && videoEl.currentTime > 0) {
      lastPreservedTimestamp = Math.max(lastPreservedTimestamp, videoEl.currentTime);
    }
    if (isSwitchingQuality && latestSwitchDirection === 'upgrade' && typeof activeUpgradeAbortFn === 'function') {
      activeUpgradeAbortFn('Media load error on upgrade');
      return;
    }
    cancelActiveQualitySwitch('Video element error');
    activeWaitStartMs = null;
    isLoopFullyBuffered = false;
    resetRecoveryHealthyStreak();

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
      proceedWithStandardErrorFallback(failedProfileId, 'Media decode error on higher tier', { isDecodeError: true });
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
    updateRecoveryHealthProgress(performance.now());
  }

  function onVideoEnded() {
    if (destroyed || fallbackState !== 'NONE') return;
    if (RM) {
      if (manualRmSession && manualRmState === 'PLAYING' && !document.hidden) {
        videoEl.play().catch(() => {});
      }
      return;
    }
    if (isFilmOnScreen && !document.hidden) {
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
      if (fallbackState !== 'NONE' || !selectedProfileId || videoEl.paused) {
        stopAdaptiveMonitoring();
        cancelRvfcSample();
      }
    } else if (isSwitchingQuality && latestSwitchDirection === 'upgrade' && typeof activeUpgradeAbortFn === 'function') {
      const targetProf = selectedProfileId ? QUALITY_PROFILES[selectedProfileId] : null;
      const allowNqeAbort = !nqeAdvisoryOverridden;
      if (
        allowNqeAbort &&
        targetProf &&
        (h.effectiveType === '2g' ||
          h.effectiveType === 'slow-2g' ||
          (h.effectiveType === '3g' && (h.downlink === null || h.downlink < (targetProf.bitratebps / 1_000_000) * 0.75)) ||
          (h.downlink !== null && h.downlink < (targetProf.bitratebps / 1_000_000) * 0.75))
      ) {
        activeUpgradeAbortFn(`Mid-upgrade network drop (${h.effectiveType} ${h.downlink ?? '?'}Mbps)`);
      }
    } else if (selectedProfileId && h.downlink !== null && h.downlink >= (QUALITY_PROFILES[selectedProfileId].bitratebps / 1e6) * UPGRADE_BITRATE_HEADROOM) {
      lastNetworkImproveTs = now;
    }
    if (!h.saveData && canMonitorPosterRecovery()) {
      ensureAdaptiveMonitoring({ posterWatchOnly: true });
      if (isRecoverablePosterFallback()) {
        scheduleNextRecoveryProbe();
      }
    }
  }

  function onOffline() {
    if (destroyed) return;
    if (RM) {
      if (manualRmSession && (manualRmState === 'LOADING' || manualRmState === 'PLAYING')) {
        failManualRmPlayback('OFFLINE', 'Offline — connect and retry.');
      }
      return;
    }
    updateRecoveryHealthProgress(performance.now());
    upgradeStableCount = 0;
    posterRecoverStableCount = 0;
    cancelPendingRecovery('Device offline');
    cancelPendingOutageCheck('Device offline');
    cancelPendingRecoveryProbe('Device offline');
    cancelPendingCapacityProbe('Device offline');
    if (isSwitchingQuality && latestSwitchDirection === 'upgrade' && typeof activeUpgradeAbortFn === 'function') {
      activeUpgradeAbortFn('Device went offline mid-upgrade', { recordBackoff: false });
    } else if (isSwitchingQuality) {
      cancelActiveQualitySwitch('Device went offline mid-switch');
    }
    if (videoEl.readyState < 3 && isFilmOnScreen) {
      cancelActiveQualitySwitch('Entered OFFLINE_POSTER');
      syncPreservedTimestampFromVideo();
      resetOutageSessionActiveFlags();
      playbackState = 'POSTER_FALLBACK';
      setPosterFallbackMode('OFFLINE_POSTER', 'Offline · Retry Film');
    } else if (fallbackState !== 'NONE') {
      stopAdaptiveMonitoring();
      cancelRvfcSample();
    }
  }

  function onOnline() {
    if (destroyed) return;
    const now = performance.now();
    lastNetworkImproveTs = now;
    throughputEpochTs = now;
    const episodeExhausted = posterRestartAttemptsEpisode >= POSTER_MAX_AUTO_RESTARTS_EPISODE;
    if (!episodeExhausted) {
      posterEpisodeProbeFailures = 0;
    }
    if (fallbackState === 'LOW_BANDWIDTH_POSTER') {
      ensureAdaptiveMonitoring({ posterWatchOnly: true });
      return;
    }
    if (episodeExhausted) {
      if (fallbackState === 'OFFLINE_POSTER' && !RM && isFilmOnScreen) {
        setPosterFallbackMode(
          originOutageRecoveryEligible ? 'MEDIA_ERROR_POSTER' : 'STALLED_POSTER',
          'Retry Film'
        );
      }
      return;
    }
    if (
      (fallbackState === 'OFFLINE_POSTER' || fallbackState === 'MEDIA_ERROR_POSTER' || fallbackState === 'STALLED_POSTER') &&
      !RM &&
      !userPosterPreference &&
      isFilmOnScreen &&
      !document.hidden &&
      !pausedByScrollHide &&
      !pausedByTabHide
    ) {
      if (readNetworkHints().saveData) {
        if (!selectedProfileId && fallbackState === 'OFFLINE_POSTER') {
          setPosterFallbackMode('SAVE_DATA_POSTER', 'Play Film (2.7 MiB)');
        }
        return;
      }
      const tier = selectedProfileId || 'light_30';
      if (coalesceOrSupersedeSameTierRecovery(tier, 'Online event superseded stuck recovery')) {
        return;
      }
      cancelPendingOutageCheck('Online event triggered');
      cancelPendingRecoveryProbe('Online event triggered');
      if (selectedProfileId !== null || originOutageRecoveryEligible) {
        markAutomaticRecoveryRestart(now);
      }
      playRejectedRequiresManualRetry = false;
      const preserveTime = syncPreservedTimestampFromVideo({ onlyIfUnset: true });
      bootInitiated = true;
      loadAndStartSelectedProfile(tier, { preserveTime });
    }
  }

  function onVisibilityChange() {
    if (destroyed) return;
    if (RM) {
      if (document.hidden && manualRmSession && (manualRmState === 'PLAYING' || manualRmState === 'LOADING')) {
        pauseManualRmPlayback({ statusMessage: 'Paused while tab was hidden — press Resume.' });
      }
      morphController.syncVisibility();
      return;
    }
    if (document.hidden) {
      updateRecoveryHealthProgress(performance.now());
      upgradeStableCount = 0;
      cancelPendingRecovery('Document hidden');
      cancelPendingOutageCheck('Document hidden');
      cancelPendingRecoveryProbe('Document hidden');
      cancelPendingCapacityProbe('Document hidden');
      stopAdaptiveMonitoring();
      cancelRvfcSample();
      const wasActiveOrSwitching =
        !videoEl.paused ||
        (isSwitchingQuality && !pausedByTabHide && !pausedByScrollHide && fallbackState === 'NONE' && !userPosterPreference);
      if (isSwitchingQuality && latestSwitchDirection === 'upgrade' && typeof activeUpgradeAbortFn === 'function') {
        activeUpgradeAbortFn('Tab hidden', { recordBackoff: false });
      } else if (isSwitchingQuality) {
        cancelActiveQualitySwitch('Tab hidden mid-switch');
      }
      if (wasActiveOrSwitching) {
        if (Number.isFinite(videoEl.currentTime) && videoEl.currentTime > 0) {
          lastPreservedTimestamp = videoEl.currentTime;
        }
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
      } else if (isFilmOnScreen && !pausedByScrollHide && fallbackState === 'NONE' && selectedProfileId && !videoEl.paused && !userPosterPreference) {
        ensureAdaptiveMonitoring();
        scheduleRvfcSample();
      }
      if (deferredMediaErrorProfileId && isFilmOnScreen && !pausedByScrollHide && !userPosterPreference) {
        const savedFailedId = deferredMediaErrorProfileId;
        deferredMediaErrorProfileId = null;
        runOutageConfirmationAndFallback(savedFailedId);
      } else if (canMonitorPosterRecovery() && isFilmOnScreen && !pausedByScrollHide && !userPosterPreference) {
        ensureAdaptiveMonitoring({ posterWatchOnly: true });
        if (isRecoverablePosterFallback()) {
          scheduleNextRecoveryProbe();
        }
        scheduleDeferredEvaluation();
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

  function onVideoPause() {
    if (destroyed) return;
    if (RM && manualRmSession && manualRmState === 'PLAYING') {
      if (Number.isFinite(videoEl.currentTime) && videoEl.currentTime > 0) {
        lastPreservedTimestamp = videoEl.currentTime;
      }
      manualRmState = 'PAUSED';
      manualRmStatusMsg = 'Showreel paused';
      playbackState = 'REDUCED_MOTION_PAUSED';
      syncManualControlsUi();
      return;
    }
    cancelRvfcSample();
    updateSoundButtonUi();
  }

  soundBtn?.addEventListener('click', onSoundBtnClick);
  fallbackBtn?.addEventListener('click', onFallbackBtnClick);
  resilienceBtn?.addEventListener('click', onResilienceBtnClick);
  manualPlayBtn?.addEventListener('click', onManualPlayBtnClick);

  try {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      rmMediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
      if (rmMediaQuery && typeof rmMediaQuery.addEventListener === 'function') {
        rmMediaQuery.addEventListener('change', onReducedMotionPreferenceChange);
      } else if (rmMediaQuery && typeof rmMediaQuery.addListener === 'function') {
        rmMediaQuery.addListener(onReducedMotionPreferenceChange);
      }
    }
  } catch { /* ignore */ }

  videoEl.addEventListener('progress', onVideoProgress);
  videoEl.addEventListener('loadeddata', onVideoLoadedData);
  videoEl.addEventListener('playing', onVideoPlaying);
  videoEl.addEventListener('waiting', onVideoWaiting);
  videoEl.addEventListener('stalled', onVideoStalled);
  videoEl.addEventListener('error', onVideoError);
  videoEl.addEventListener('pause', onVideoPause);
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
  syncManualControlsUi();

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
      if (deepLinkSettleTimer) clearWinTimeout(deepLinkSettleTimer);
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
    getState() {
      return {
        destroyed,
        reducedMotion: RM,
        manualPlaybackState: manualRmState,
        manualPlaybackActive: RM && manualRmSession,
        manualPlaybackStatus: manualRmStatusMsg,
        manualFailureReason: manualRmFailureReason,
        playbackState,
        fallbackState,
        healthState,
        selectedProfileId,
        targetCandidateId,
        isFilmOnScreen,
        pausedByScrollHide,
        pausedByTabHide,
        lastPreservedTimestamp,
        totalSwitchCount,
        networkCap,
        networkCapSource,
        decoderCap,
        observedBufferMbps,
        observedResourceMbps,
        lastCapacityProbeTransferMbps,
        lastCapacityProbeSustainedMbps: lastCapacityProbeMbps,
        lastCapacityProbeLatencyMs,
        lastCapacityProbeTimingSource,
        bufferSampleCount,
        isSwitchingQuality,
        latestSwitchDirection,
        recoveryInFlight: Boolean(activeRecoveryPromise),
        outageCheckInFlight
      };
    },
    refresh() {
      if (!destroyed) morphController.refresh();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      manualRmOpSeq += 1;
      clearManualLoadWatchdog();
      cancelPendingRecovery('Runtime unmounted');
      cancelActiveQualitySwitch('Runtime unmounted');
      if (introObserver) {
        introObserver.disconnect();
        introObserver = null;
      }

      cancelPendingOutageCheck('Runtime unmounted');
      cancelPendingRecoveryProbe('Runtime unmounted');
      cancelPendingCapacityProbe('Runtime unmounted');
      clearAllPendingTimeouts();
      cancelRvfcSample();

      soundBtn?.removeEventListener('click', onSoundBtnClick);
      fallbackBtn?.removeEventListener('click', onFallbackBtnClick);
      resilienceBtn?.removeEventListener('click', onResilienceBtnClick);
      manualPlayBtn?.removeEventListener('click', onManualPlayBtnClick);
      try {
        if (rmMediaQuery && typeof rmMediaQuery.removeEventListener === 'function') {
          rmMediaQuery.removeEventListener('change', onReducedMotionPreferenceChange);
        } else if (rmMediaQuery && typeof rmMediaQuery.removeListener === 'function') {
          rmMediaQuery.removeListener(onReducedMotionPreferenceChange);
        }
      } catch { /* ignore */ }
      rmMediaQuery = null;

      videoEl.removeEventListener('progress', onVideoProgress);
      videoEl.removeEventListener('loadeddata', onVideoLoadedData);
      videoEl.removeEventListener('playing', onVideoPlaying);
      videoEl.removeEventListener('waiting', onVideoWaiting);
      videoEl.removeEventListener('stalled', onVideoStalled);
      videoEl.removeEventListener('error', onVideoError);
      videoEl.removeEventListener('pause', onVideoPause);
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
