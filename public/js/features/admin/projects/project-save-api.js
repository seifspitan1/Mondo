/**
 * Admin-only API client helper for explicit CREATE / UPDATE project saves.
 * Kept isolated under features/admin/ so zero Admin mutation code enters
 * public bundles or modifies public/js/shared/api.js.
 */

import { resolveApiErrorMessage } from '../../../shared/api.js';

const AMBIGUOUS_SAVE_CODES = new Set([
  'MUTATION_OUTCOME_UNKNOWN',
  'UNEXPECTED_INSERT_RESULT',
  'UNEXPECTED_UPDATE_RESULT'
]);

const PRE_WRITE_DEFINITIVE_CODES = new Set([
  'UNCONFIGURED',
  'INVALID_PROJECT_RECORD',
  'INCOMPLETE_SCAN'
]);

function createAmbiguousSaveError(message, status = 0, code = '') {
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
 * Persists a single project via POST /api/v1/save with explicit mutation intent.
 * Never retries automatically and never embeds `mode` inside `data`.
 * Conservatively classifies network failures, aborts/timeouts, generic/unknown 5xx,
 * ambiguous mutation-outcome codes, and malformed/mismatched 2xx responses as `isAmbiguous: true`.
 * @param {object} project
 * @param {object} options
 * @param {'create'|'update'} options.mode
 * @param {string} [options.mediaVerificationToken]
 * @param {object} [options.mediaVerificationTokens]
 * @returns {Promise<{ ok: true, project: object, mode: 'create'|'update' }>}
 */
export async function saveProject(
  project,
  { mode, mediaVerificationToken, mediaVerificationTokens } = {}
) {
  if (mode !== 'create' && mode !== 'update') {
    const err = new Error('Project save mode must be "create" or "update".');
    err.status = 400;
    err.code = 'INVALID_MUTATION_MODE';
    throw err;
  }

  const cleanData = project && typeof project === 'object' ? { ...project } : project;
  if (cleanData && typeof cleanData === 'object' && Object.prototype.hasOwnProperty.call(cleanData, 'mode')) {
    delete cleanData.mode;
  }

  const payload = { type: 'project', mode, data: cleanData };
  if (typeof mediaVerificationToken === 'string' && mediaVerificationToken.trim()) {
    payload.mediaVerificationToken = mediaVerificationToken.trim();
  }
  if (
    mediaVerificationTokens &&
    typeof mediaVerificationTokens === 'object' &&
    !Array.isArray(mediaVerificationTokens)
  ) {
    const cleanTokens = {};
    for (const [key, val] of Object.entries(mediaVerificationTokens)) {
      if (typeof val === 'string' && val.trim()) {
        cleanTokens[key] = val.trim();
      }
    }
    if (Object.keys(cleanTokens).length > 0) {
      payload.mediaVerificationTokens = cleanTokens;
    }
  }

  let res;
  try {
    res = await fetch('/api/v1/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
  } catch (caught) {
    const isAbort = caught?.name === 'AbortError' || caught?.name === 'TimeoutError';
    throw createAmbiguousSaveError(
      isAbort
        ? 'Request timed out while saving the project. Checking workspace state…'
        : 'Connection lost while saving the project. Checking workspace state…',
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
    const fallback =
      res.status === 404
        ? 'This project no longer exists. Refresh your project list before continuing.'
        : 'Could not save the project.';
    const message = resolveApiErrorMessage(res.status, data, fallback, { context: 'admin' });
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
      AMBIGUOUS_SAVE_CODES.has(code) ||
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
    !data.project ||
    typeof data.project !== 'object' ||
    data.project.id !== cleanData?.id
  ) {
    throw createAmbiguousSaveError(
      'Received an unexpected response while saving the project. Checking workspace state…',
      res.status,
      'MUTATION_OUTCOME_UNKNOWN'
    );
  }

  return data;
}
