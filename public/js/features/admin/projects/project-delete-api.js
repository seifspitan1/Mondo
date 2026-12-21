/**
 * Admin-only API client helper for permanent single-project deletion.
 * Kept isolated under features/admin/ so zero deletion code enters public bundles
 * or modifies public/js/shared/api.js.
 */

import { resolveApiErrorMessage } from '../../../shared/api.js';

const AMBIGUOUS_DELETE_CODES = new Set([
  'MUTATION_OUTCOME_UNKNOWN',
  'UNEXPECTED_DELETE_RESULT'
]);

const PRE_WRITE_DEFINITIVE_CODES = new Set([
  'UNCONFIGURED',
  'INVALID_PROJECT_RECORD',
  'INCOMPLETE_SCAN'
]);

function createAmbiguousDeleteError(message, status = 0, code = '') {
  const err = new Error(message);
  err.status = status;
  err.isAmbiguous = true;
  if (code) err.code = code;
  if (status === 0) {
    err.isNetworkError = true;
  }
  return err;
}

/**
 * Requests permanent deletion of a single database project row via POST /api/v1/delete.
 * Never retries automatically. Conservatively classifies network failures, aborts/timeouts,
 * generic/unknown 5xx, ambiguous deletion codes, and malformed/mismatched 2xx responses as
 * `isAmbiguous: true` so the caller reconciles against authoritative state.
 * @param {string} id
 * @returns {Promise<{ ok: true, id: string }>}
 */
export async function deleteProject(id) {
  const targetId = typeof id === 'string' ? id : '';
  if (!targetId || targetId !== targetId.trim()) {
    const err = new Error('Provide a valid project ID.');
    err.status = 400;
    throw err;
  }

  let res;
  try {
    res = await fetch('/api/v1/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: targetId })
    });
  } catch (caught) {
    const isAbort = caught?.name === 'AbortError' || caught?.name === 'TimeoutError';
    throw createAmbiguousDeleteError(
      isAbort
        ? 'Request timed out while deleting the project. Checking workspace state…'
        : 'Connection lost while deleting the project. Checking workspace state…',
      0,
      'MUTATION_OUTCOME_UNKNOWN'
    );
  }

  let data = null;
  let parseError = null;
  if (typeof res.text === 'function') {
    try {
      const raw = (await res.text()).trim();
      if (raw) {
        data = JSON.parse(raw);
      }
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
    const message = resolveApiErrorMessage(
      res.status,
      data,
      res.status === 404
        ? 'Project was not found. It may have already been removed.'
        : 'Could not delete the project.',
      { context: 'admin' }
    );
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
      AMBIGUOUS_DELETE_CODES.has(code) ||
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
    data.id !== targetId
  ) {
    throw createAmbiguousDeleteError(
      'Received an unexpected response while deleting the project. Checking workspace state…',
      res.status,
      'MUTATION_OUTCOME_UNKNOWN'
    );
  }

  return data;
}
