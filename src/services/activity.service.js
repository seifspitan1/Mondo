import crypto from 'node:crypto';
import { isSupabaseConfigured } from '../config/supabase.js';
import { eventSchema } from '../schemas/event.schema.js';
import { insertEvent } from '../repositories/event.repository.js';

export const EVENTS_RATE_LIMIT_MAX = 60;
export const EVENTS_RATE_LIMIT_WINDOW_MS = 60 * 1000; // 1 minute
export const MAX_EVENT_RATE_ENTRIES = 2000;

// Best-effort per-instance in-memory rate limiter (no Redis / no extra DB queries).
// Note: Separate Vercel Serverless instances do not share counters.
const eventRateCounters = new Map();
let lastEventCapWarnAt = 0;

function pruneExpiredEventCounters(nowMs) {
  for (const [ip, rec] of eventRateCounters) {
    if (!rec || nowMs >= rec.resetAt) {
      eventRateCounters.delete(ip);
    }
  }
}

export function _resetEventRateLimitForTesting() {
  eventRateCounters.clear();
  lastEventCapWarnAt = 0;
}

export function _getEventRateLimitSizeForTesting() {
  return eventRateCounters.size;
}

/**
 * Checks and consumes one analytics event slot for the given validated IP identity.
 * Bounded strictly to MAX_EVENT_RATE_ENTRIES (2,000); preserves active limited entries
 * when saturated by preferring eviction of entries still below the limit.
 * @param {string} ip
 * @param {number} [nowMs]
 * @returns {{ allowed: boolean, retryAfterSeconds: number }}
 */
export function checkAndConsumeEventRateLimit(ip, nowMs = Date.now()) {
  const key = typeof ip === 'string' && ip.trim() ? ip.trim().slice(0, 64) : 'unknown';
  pruneExpiredEventCounters(nowMs);

  const existing = eventRateCounters.get(key);
  if (existing) {
    if (existing.count >= EVENTS_RATE_LIMIT_MAX) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAt - nowMs) / 1000))
      };
    }
    existing.count += 1;
    return { allowed: true, retryAfterSeconds: 0 };
  }

  if (eventRateCounters.size >= MAX_EVENT_RATE_ENTRIES) {
    let evictedKey = null;
    for (const [candidate, rec] of eventRateCounters) {
      if (rec.count < EVENTS_RATE_LIMIT_MAX) {
        evictedKey = candidate;
        break;
      }
    }
    if (evictedKey) {
      eventRateCounters.delete(evictedKey);
    } else {
      if (nowMs - lastEventCapWarnAt > 60_000) {
        lastEventCapWarnAt = nowMs;
        console.warn('[activity.service] Event rate-limit map saturated with active limits; throttling new key.');
      }
      return {
        allowed: false,
        retryAfterSeconds: Math.ceil(EVENTS_RATE_LIMIT_WINDOW_MS / 1000)
      };
    }
  }

  eventRateCounters.set(key, {
    count: 1,
    resetAt: nowMs + EVENTS_RATE_LIMIT_WINDOW_MS
  });
  return { allowed: true, retryAfterSeconds: 0 };
}

/**
 * Validates and records a public engagement event (`project_open` or `trailer_play`).
 * Zero extra database lookups are performed per event (syntax validation via `eventSchema`
 * plus bounded in-memory rate limiting in `api/v1/events.js`).
 * @param {string} type
 * @param {string} slug
 * @param {object} [deps]
 * @returns {Promise<{ ok: boolean, recorded?: boolean }>}
 */
export async function recordEvent(type, slug = '', {
  isConfigured = isSupabaseConfigured,
  insertRow = insertEvent
} = {}) {
  const parsed = eventSchema.safeParse({ type, slug });
  if (!parsed.success) {
    const error = new Error('Invalid event payload.');
    error.status = 400;
    throw error;
  }

  if (!isConfigured()) {
    return { ok: true, recorded: false };
  }

  const { error } = await insertRow({
    id: crypto.randomUUID(),
    type: parsed.data.type,
    slug: parsed.data.slug,
    created_at: new Date().toISOString()
  });

  if (error) {
    console.error('Failed to record event:', error?.code || 'EVENT_INSERT_ERROR');
    return { ok: true, recorded: false };
  }

  return { ok: true, recorded: true };
}
