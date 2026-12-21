/**
 * Admin-only API client helper for project reordering.
 * Kept isolated under features/admin/ so zero Admin mutation recovery logic
 * enters public bundles or modifies public/js/shared/api.js.
 */

import { resolveApiErrorMessage } from '../../../shared/api.js';

const AMBIGUOUS_REORDER_CODES = new Set([
  'MUTATION_OUTCOME_UNKNOWN',
  'UNEXPECTED_UPDATE_RESULT',
  'REORDER_PARTIAL_FAILURE'
]);

const PRE_WRITE_DEFINITIVE_CODES = new Set([
  'UNCONFIGURED',
  'INVALID_PROJECT_RECORD',
  'INCOMPLETE_SCAN'
]);

const MAX_PARTIAL_COUNT = 10000;

function createAmbiguousReorderError(message, status = 0, code = '', partialCount = undefined) {
  const err = new Error(message);
  err.status = status;
  err.isAmbiguous = true;
  if (code) err.code = code;
  if (status === 0) err.isNetworkError = true;
  if (typeof partialCount === 'number') err.partialCount = partialCount;
  return err;
}

/**
 * Persists a complete ordered project ID list via POST /api/v1/save ({ type: 'reorder' }).
 * Never retries automatically. Conservatively classifies network failures, aborts/timeouts,
 * generic/unknown 5xx, partial/ambiguous codes, and malformed/mismatched 2xx responses as
 * `isAmbiguous: true` so the caller reconciles against the authoritative Admin catalog.
 *
 * @param {Array<string>} orderedIds
 * @returns {Promise<{ ok: true, projects: Array<object> }>}
 */
export async function reorderProjects(orderedIds) {
  let res;
  try {
    res = await fetch('/api/v1/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'reorder', data: { orderedIds } })
    });
  } catch (caught) {
    const isAbort = caught?.name === 'AbortError' || caught?.name === 'TimeoutError';
    throw createAmbiguousReorderError(
      isAbort
        ? 'Request timed out while saving project order. Checking workspace state…'
        : 'Connection lost while saving project order. Checking workspace state…',
      0,
      'MUTATION_OUTCOME_UNKNOWN'
    );
  }

  let data = null;
  let parseError = null;
  if (typeof res.text === 'function') {
    try {
      const raw = (await res.text()).trim();
      if (raw) data = JSON.parse(raw);
    } catch (err) {
      parseError = err;
    }
  } else if (typeof res.json === 'function') {
    try {
      data = await res.json();
    } catch (err) {
      parseError = err;
    }
  }

  if (!res.ok) {
    const message = resolveApiErrorMessage(res.status, data, 'Could not save project order.', {
      context: 'admin'
    });
    const err = new Error(message);
    err.status = res.status;
    const code =
      data && typeof data === 'object' && !Array.isArray(data) && typeof data.code === 'string'
        ? data.code.trim()
        : '';
    if (code) {
      err.code = code;
    }
    if (
      data &&
      typeof data === 'object' &&
      !Array.isArray(data) &&
      typeof data.partialCount === 'number' &&
      Number.isInteger(data.partialCount) &&
      data.partialCount >= 0 &&
      data.partialCount <= MAX_PARTIAL_COUNT
    ) {
      err.partialCount = data.partialCount;
    }
    if (
      AMBIGUOUS_REORDER_CODES.has(code) ||
      (typeof err.partialCount === 'number' && err.partialCount > 0) ||
      (res.status >= 500 && !PRE_WRITE_DEFINITIVE_CODES.has(code))
    ) {
      err.isAmbiguous = true;
    }
    throw err;
  }

  if (
    parseError ||
    !data ||
    typeof data !== 'object' ||
    Array.isArray(data) ||
    data.ok !== true ||
    !Array.isArray(data.projects)
  ) {
    throw createAmbiguousReorderError(
      'Received an unexpected response while saving project order. Checking workspace state…',
      res.status,
      'MUTATION_OUTCOME_UNKNOWN'
    );
  }

  return data;
}
