/**
 * MONDO — Clean Morph Quality Profiles, Posters & Core Helpers
 * Preserves the approved Clean Morph — Final Reliability R1 quality ladder
 * and policy thresholds using production same-origin /assets/film/ URLs.
 */

export const SOUND_PREF_KEY = 'mondo_cmfl_r1_sound_pref';
export const POSTER_FRAME0_URL = '/assets/film/a-r5/poster-frame0-1080p.v5.webp';
export const POSTER_REDUCED_MOTION_URL = '/assets/film/poster-brand-mark.webp';
export const BASE_SOUND_VOLUME = 0.88;

// Visibility adapter thresholds
export const VIS_MIN_PX = 2.0;
export const VIS_MIN_AREA_RATIO = 0.005;

// Adaptive quality & buffer health constants
export const BUFFER_SAMPLE_INTERVAL_MS = 350;
export const CONTROLLER_INTERVAL_MS = 600;
export const WARMUP_MS = 1650;
export const HEALTH_WINDOW_MS = 1800;
export const MIN_WINDOW_FRAMES = 48;
export const SUSTAINED_DROP_PCT = 0.18;
export const MIN_WINDOW_DROPPED = 10;
export const MIN_60FPS_ACHIEVED = 38.0;

export const DOWNGRADE_COOLDOWN_MS = 4500;
export const UPGRADE_COOLDOWN_AFTER_DOWNGRADE_MS = 6500;
export const UPGRADE_COOLDOWN_AFTER_UPGRADE_MS = 7000;
export const FAILED_UPGRADE_BACKOFF_MS = 24000;
export const REBUFFER_WINDOW_MS = 12000;
export const POST_RECOVERY_STALL_LOCKOUT_MS = 10000;
export const POST_RECOVERY_SETTLE_GRACE_MS = 1600;
export const PRE_IMPROVEMENT_SETTLE_MS = 1200;
export const PROLONGED_STALL_MS = 2200;

export const UPGRADE_STABLE_SAMPLES_REQUIRED = 5;
export const UPGRADE_BITRATE_HEADROOM = 1.65;
export const MIN_BUFFER_FOR_UPGRADE_SEC = 2.4;
export const MAX_AUTO_SWITCHES_PER_SESSION = 4;
export const SAFEPOINT_MAX_DEFER_MS = 1750;
export const LOOP_TAIL_DEFER_SEC = 3.8;

export const BALANCED_30_MIN_SUSTAIN_MBPS = 2.25;
export const BUF_VEL_WARMUP_MS = 1800;
export const BUF_VEL_CONFIRMED_AGE_MS = 3500;
export const BUF_VEL_CONFIRMED_SAMPLES = 2;

export const PROBE_MAX_BYTES = 49152;
export const PROBE_MIN_VALID_BYTES = 8192;
export const POSTER_PROBE_RANGE_BYTES = PROBE_MAX_BYTES;
export const POSTER_PROBE_BACKOFF_SCHEDULE_MS = [2600, 4200, 6800, 11000];
export const POSTER_PROBE_CONFIRM_DELAY_MS = 950;
export const POSTER_PROBE_MIN_MBPS = 1.65;
export const POSTER_PROBE_MAX_CONSECUTIVE = 4;
export const POSTER_PROBE_MAX_SESSION_TOTAL = 8;
export const POSTER_MAX_AUTO_RESTARTS_EPISODE = 2;

export const CAPACITY_PROBE_RANGE_BYTES = PROBE_MAX_BYTES;
export const CAPACITY_PROBE_WARMUP_MS = 1800;
export const CAPACITY_PROBE_TTL_MS = 22000;
export const CAPACITY_PROBE_MAX_SESSION = 4;
export const CAPACITY_PROBE_BACKOFF_SCHEDULE_MS = [9000, 18000, 36000, 60000];

export const OUTAGE_PROBE_RANGE_BYTES = PROBE_MIN_VALID_BYTES;
export const OUTAGE_PROBE_TIMEOUT_MS = 3500;
export const OUTAGE_CONFIRM_MIN_503_RENDITIONS = 2;

export const MIN_RES_BYTES_FOR_TP = 131072;
export const MIN_RES_DUR_MS = 0.8;

export const SAFE_CUT_WINDOWS = [
  [0.0, 0.42],
  [2.65, 3.15],
  [5.20, 5.75],
  [8.15, 8.70],
  [13.45, 14.00],
  [16.15, 16.70],
  [18.45, 19.05]
];

export const HIGH_MOTION_HOLD = [11.20, 12.60];

export const QUALITY_PROFILES = Object.freeze({
  high_60: {
    id: 'high_60',
    code: 'HIGH_60',
    label: 'HIGH_60 (1080p60 · 11.35 MiB)',
    src: '/assets/film/a-r6/mondo-film-high-1080p60.v6.mp4',
    mimeCodec: 'video/mp4; codecs="avc1.64002A, mp4a.40.2"',
    mcVideoCodec: 'video/mp4; codecs="avc1.64002A"',
    codecShort: 'H.264 High@L4.2 + AAC-LC',
    width: 1920,
    height: 1080,
    fps: 60,
    bitratebps: 4147800,
    minUpgradeMbps: 6.85,
    maxRttMs: 120,
    fileBytes: 11898969,
    nextLowerCpu: 'high_30',
    nextLowerNet: 'high_30'
  },
  high_30: {
    id: 'high_30',
    code: 'HIGH_30',
    label: 'HIGH_30 (1080p30 · 8.23 MiB)',
    src: '/assets/film/a-r5/mondo-film-high-1080p30.v5.mp4',
    mimeCodec: 'video/mp4; codecs="avc1.640028, mp4a.40.2"',
    mcVideoCodec: 'video/mp4; codecs="avc1.640028"',
    codecShort: 'H.264 High@L4.0 + AAC-LC',
    width: 1920,
    height: 1080,
    fps: 30,
    bitratebps: 3009800,
    minUpgradeMbps: 4.85,
    maxRttMs: 150,
    fileBytes: 8628099,
    nextLowerCpu: 'balanced_30',
    nextLowerNet: 'balanced_30'
  },
  balanced_30: {
    id: 'balanced_30',
    code: 'BALANCED_30',
    label: 'BALANCED_30 (720p30 · 4.69 MiB)',
    src: '/assets/film/a-r5/mondo-film-balanced-720p30.v5.mp4',
    mimeCodec: 'video/mp4; codecs="avc1.4D401F, mp4a.40.2"',
    mcVideoCodec: 'video/mp4; codecs="avc1.4D401F"',
    codecShort: 'H.264 Main@L3.1 + AAC-LC',
    width: 1280,
    height: 720,
    fps: 30,
    bitratebps: 1715200,
    minUpgradeMbps: 2.75,
    maxRttMs: 220,
    fileBytes: 4916931,
    nextLowerCpu: 'light_30',
    nextLowerNet: 'light_30'
  },
  light_30: {
    id: 'light_30',
    code: 'LIGHT_30',
    label: 'LIGHT_30 (540p30 · 2.69 MiB)',
    src: '/assets/film/a-r5/mondo-film-light-540p30.v5.mp4',
    mimeCodec: 'video/mp4; codecs="avc1.4D401F, mp4a.40.2"',
    mcVideoCodec: 'video/mp4; codecs="avc1.4D401F"',
    codecShort: 'H.264 Main@L3.1 + AAC-LC',
    width: 960,
    height: 540,
    fps: 30,
    bitratebps: 984700,
    minUpgradeMbps: 1.45,
    maxRttMs: 320,
    fileBytes: 2822812,
    nextLowerCpu: null,
    nextLowerNet: null
  }
});

export const PROFILE_RANK = Object.freeze({
  poster: 0,
  light_30: 1,
  balanced_30: 2,
  high_30: 3,
  high_60: 4
});

export const GLYPH_MUTED_SVG = `
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
    <line x1="22" y1="9" x2="16" y2="15" />
    <line x1="16" y1="9" x2="22" y2="15" />
  </svg>
`;

export const GLYPH_ACTIVE_SVG = `
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
    <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
    <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
  </svg>
`;

export function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0 || 1), 0, 1);
  return t * t * (3 - 2 * t);
}

export function easeInOutCubic(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

export function isReducedMotion() {
  try {
    return Boolean(
      typeof window !== 'undefined' &&
      window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    );
  } catch {
    return false;
  }
}

export function readSavedSoundPreference() {
  try {
    if (typeof sessionStorage !== 'undefined') {
      const sess = sessionStorage.getItem(SOUND_PREF_KEY);
      if (sess === 'on' || sess === 'muted') return sess;
    }
  } catch { /* ignore */ }
  try {
    if (typeof localStorage !== 'undefined') {
      const loc = localStorage.getItem(SOUND_PREF_KEY);
      if (loc === 'on' || loc === 'muted') return loc;
    }
  } catch { /* ignore */ }
  return null;
}

export function saveSoundPreference(pref) {
  try {
    if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(SOUND_PREF_KEY, pref);
  } catch { /* ignore */ }
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(SOUND_PREF_KEY, pref);
  } catch { /* ignore */ }
}

export function minTierId(a, b) {
  if (!a) return b;
  if (!b) return a;
  return PROFILE_RANK[a] <= PROFILE_RANK[b] ? a : b;
}

export function computeDisplayCeiling() {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return { W: 1440, H: 900, dpr: 1, physicalW: 1440, displayCeiling: 'high_60' };
  }
  const W = window.innerWidth || document.documentElement?.clientWidth || 1440;
  const H = window.innerHeight || document.documentElement?.clientHeight || 900;
  const dpr = clamp(window.devicePixelRatio || 1, 1, 3);
  const physicalW = Math.round(W * dpr);
  const displayCeiling = W <= 320 && dpr <= 1.25 ? 'balanced_30' : 'high_60';
  return { W, H, dpr, physicalW, displayCeiling };
}
