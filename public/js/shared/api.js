/**
 * MONDO Frontend API Client
 */

function isSafeApiErrorMessage(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 320) return false;
  if (/^\s*</.test(trimmed) || /<\/?[a-z][\s\S]*>/i.test(trimmed)) return false;
  if (trimmed.includes('node_modules') || /\n\s*at\s+/.test(trimmed) || /\bSyntaxError\b/.test(trimmed)) {
    return false;
  }
  return true;
}

function formatStatusFallbackMessage(status, fallbackMessage, { context = 'admin' } = {}) {
  if (status === 413) {
    return context === 'upload'
      ? 'File is too large for the upload service. Choose a smaller file and try again.'
      : 'Request payload is too large. Reduce the content size and try again.';
  }
  if (status === 401 || status === 403) {
    if (context === 'login') {
      return status === 401
        ? 'Invalid username or password.'
        : 'Sign-in request was rejected. Refresh the page and try again.';
    }
    if (context !== 'public') {
      return 'Your admin session expired or access was denied. Sign in again and retry.';
    }
  }
  if (status === 429) {
    return 'Too many requests. Please wait a moment and try again.';
  }
  if (status === 502 || status === 503 || status === 504) {
    return context === 'public'
      ? fallbackMessage
      : 'The studio service timed out or is temporarily unavailable. Please try again shortly.';
  }
  return fallbackMessage;
}

export function resolveApiErrorMessage(status, data, fallbackMessage, options = {}) {
  if (data && typeof data === 'object' && !Array.isArray(data) && isSafeApiErrorMessage(data.error)) {
    return data.error.trim();
  }
  return formatStatusFallbackMessage(status, fallbackMessage, options);
}

async function readResponseBody(res) {
  if (!res) {
    return { data: null, isEmpty: true, parseError: new Error('Empty response') };
  }
  if (typeof res.text === 'function') {
    let rawText = '';
    try {
      rawText = await res.text();
    } catch (err) {
      return { data: null, isEmpty: true, parseError: err };
    }
    const trimmed = typeof rawText === 'string' ? rawText.trim() : '';
    if (!trimmed) {
      return { data: null, isEmpty: true, parseError: null };
    }
    try {
      return { data: JSON.parse(trimmed), isEmpty: false, parseError: null };
    } catch (err) {
      return { data: null, isEmpty: false, parseError: err };
    }
  }
  if (typeof res.json === 'function') {
    try {
      const data = await res.json();
      return { data, isEmpty: false, parseError: null };
    } catch (err) {
      return { data: null, isEmpty: false, parseError: err };
    }
  }
  return { data: null, isEmpty: true, parseError: new Error('Unsupported response object') };
}

function createNetworkError(message) {
  const netErr = new Error(message);
  netErr.status = 0;
  netErr.isNetworkError = true;
  return netErr;
}

function createHttpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

let pendingPublicLoadPromise = null;

function createCodeHttpError(status, message, code = '') {
  const err = createHttpError(status, message);
  if (typeof code === 'string' && code.trim()) {
    err.code = code.trim();
  }
  return err;
}

function validatePublicContentPayload(data, status) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw createCodeHttpError(status, 'Invalid content response received.', 'INVALID_PAYLOAD');
  }
  if (data.ok === false) {
    throw createCodeHttpError(
      status,
      resolveApiErrorMessage(status, data, 'Portfolio projects are temporarily unavailable.', { context: 'public' }),
      typeof data.code === 'string' ? data.code : 'PROJECTS_UNAVAILABLE'
    );
  }
  if (!Array.isArray(data.projects)) {
    throw createCodeHttpError(status, 'Invalid content response received.', 'INVALID_PAYLOAD');
  }
  if (
    data.projectsStatus !== undefined &&
    data.projectsStatus !== 'complete' &&
    data.projectsStatus !== 'partial'
  ) {
    throw createCodeHttpError(status, 'Invalid content response received.', 'INVALID_PAYLOAD');
  }
  return {
    ...data,
    projects: data.projects,
    projectsStatus: data.projectsStatus === 'partial' ? 'partial' : 'complete'
  };
}

export async function loadPublicContent({ fresh = false } = {}) {
  if (!fresh && pendingPublicLoadPromise) {
    return pendingPublicLoadPromise;
  }

  const requestPromise = (async () => {
    let earlyPromise = null;
    if (typeof window !== 'undefined' && window.__MONDO_EARLY_LOAD__) {
      const entry = window.__MONDO_EARLY_LOAD__;
      delete window.__MONDO_EARLY_LOAD__;
      if (!fresh && entry && entry.url === '/api/v1/load' && entry.promise && typeof entry.promise.then === 'function') {
        earlyPromise = entry.promise;
      }
    }
    let res;
    try {
      res = await (earlyPromise || fetch('/api/v1/load'));
    } catch {
      throw createNetworkError('Portfolio projects are temporarily unavailable.');
    }
    const { data, parseError } = await readResponseBody(res);
    if (!res.ok) {
      const code =
        data && typeof data === 'object' && !Array.isArray(data) && typeof data.code === 'string'
          ? data.code
          : '';
      throw createCodeHttpError(
        res.status,
        resolveApiErrorMessage(res.status, data, 'Portfolio projects are temporarily unavailable.', { context: 'public' }),
        code
      );
    }
    if (parseError) {
      throw createCodeHttpError(res.status, 'Invalid content response received.', 'INVALID_PAYLOAD');
    }
    return validatePublicContentPayload(data, res.status);
  })();

  if (!fresh) {
    pendingPublicLoadPromise = requestPromise;
  }

  try {
    return await requestPromise;
  } finally {
    if (pendingPublicLoadPromise === requestPromise) {
      pendingPublicLoadPromise = null;
    }
  }
}

export function track(type, slug = '') {
  try {
    fetch('/api/v1/events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type, slug }),
      keepalive: true
    }).catch(() => { });
  } catch { }
}

export async function adminLogin(username, password) {
  let res;
  try {
    res = await fetch('/api/v1/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password })
    });
  } catch {
    throw createNetworkError('Network error. Unable to reach sign-in service.');
  }
  const { data, parseError } = await readResponseBody(res);
  if (!res.ok) {
    throw createHttpError(
      res.status,
      resolveApiErrorMessage(res.status, data, 'Login failed.', { context: 'login' })
    );
  }
  if (parseError || !data || typeof data !== 'object' || Array.isArray(data)) {
    throw createHttpError(res.status, 'Invalid response received from sign-in service.');
  }
  return data;
}

export async function checkSession() {
  let res;
  try {
    res = await fetch('/api/v1/session');
  } catch {
    throw createNetworkError('Network error. Unable to reach the studio workspace.');
  }

  // HTTP 401 indicates genuine lack of authentication
  if (res.status === 401) {
    return { authenticated: false };
  }

  const { data, parseError } = await readResponseBody(res);

  // Server error (5xx) or unexpected status: do not treat as unauthenticated
  if (!res.ok) {
    let message = 'Studio workspace is temporarily unavailable.';
    if (
      data &&
      typeof data === 'object' &&
      !Array.isArray(data) &&
      isSafeApiErrorMessage(data.error) &&
      !data.error.includes('stack') &&
      !data.error.includes('at ')
    ) {
      message = data.error.trim();
    }

    const serverErr = new Error(message);
    serverErr.status = res.status;
    serverErr.isServerError = true;
    throw serverErr;
  }

  if (parseError || !data || typeof data !== 'object' || Array.isArray(data)) {
    throw createHttpError(res.status, 'Invalid response received from the studio workspace.');
  }

  return data;
}

export async function adminLogout() {
  let res;
  try {
    res = await fetch('/api/v1/logout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    });
  } catch {
    throw createNetworkError('Network error while signing out.');
  }
  const { data, isEmpty, parseError } = await readResponseBody(res);
  if (!res.ok) {
    throw createHttpError(
      res.status,
      resolveApiErrorMessage(res.status, data, 'Could not sign out.', { context: 'admin' })
    );
  }
  if (isEmpty) {
    return { ok: true };
  }
  if (parseError || !data || typeof data !== 'object' || Array.isArray(data)) {
    throw createHttpError(res.status, 'Invalid response received from sign-out service.');
  }
  return data;
}

export async function saveProject(project, { mediaVerificationToken, mediaVerificationTokens } = {}) {
  let res;
  const payload = { type: 'project', data: project };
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
  try {
    res = await fetch('/api/v1/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
  } catch {
    throw createNetworkError('Network error. Could not save the project.');
  }
  const { data, parseError } = await readResponseBody(res);
  if (!res.ok) {
    throw createHttpError(
      res.status,
      resolveApiErrorMessage(res.status, data, 'Could not save the project.', { context: 'admin' })
    );
  }
  if (parseError || !data || typeof data !== 'object' || Array.isArray(data)) {
    throw createHttpError(res.status, 'Invalid response received while saving the project.');
  }
  return data;
}

export async function requestImageUploadUrl({ mimeType, sizeBytes }, { signal } = {}) {
  if (signal && signal.aborted) {
    throw new Error('Upload was cancelled.');
  }
  let res;
  try {
    res = await fetch('/api/v1/upload-url', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'image', mimeType, sizeBytes }),
      signal
    });
  } catch (err) {
    if ((signal && signal.aborted) || err?.name === 'AbortError') {
      throw new Error('Upload was cancelled.');
    }
    throw createNetworkError('Network error while authorizing image upload.');
  }
  const { data, parseError } = await readResponseBody(res);
  if (!res.ok) {
    throw createHttpError(
      res.status,
      resolveApiErrorMessage(res.status, data, 'Could not authorize image upload.', { context: 'upload' })
    );
  }
  if (parseError || !data || typeof data !== 'object' || Array.isArray(data)) {
    throw createHttpError(res.status, 'Invalid response received from upload authorization service.');
  }
  return data;
}

export async function confirmImageUpload({ key, confirmToken }, { signal } = {}) {
  if (signal && signal.aborted) {
    throw new Error('Upload was cancelled.');
  }
  let res;
  try {
    res = await fetch('/api/v1/upload-confirm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key, confirmToken }),
      signal
    });
  } catch (err) {
    if ((signal && signal.aborted) || err?.name === 'AbortError') {
      throw new Error('Upload was cancelled.');
    }
    throw createNetworkError('Network error while verifying uploaded image.');
  }
  const { data, parseError } = await readResponseBody(res);
  if (!res.ok) {
    throw createHttpError(
      res.status,
      resolveApiErrorMessage(res.status, data, 'Could not verify uploaded image.', { context: 'upload' })
    );
  }
  if (parseError || !data || typeof data !== 'object' || Array.isArray(data)) {
    throw createHttpError(res.status, 'Invalid response received from upload verification service.');
  }
  return data;
}

export async function reorderProjects(orderedIds) {
  let res;
  try {
    res = await fetch('/api/v1/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'reorder', data: { orderedIds } })
    });
  } catch {
    throw createNetworkError('Network error. Could not save project order.');
  }
  const { data, parseError } = await readResponseBody(res);
  if (!res.ok) {
    throw createHttpError(
      res.status,
      resolveApiErrorMessage(res.status, data, 'Could not save project order.', { context: 'admin' })
    );
  }
  if (parseError || !data || typeof data !== 'object' || Array.isArray(data)) {
    throw createHttpError(res.status, 'Invalid response received while saving project order.');
  }
  return data;
}

export async function saveSettings(settings) {
  let res;
  try {
    res = await fetch('/api/v1/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'settings', data: settings })
    });
  } catch {
    throw createNetworkError('Network error. Could not save settings.');
  }
  const { data, parseError } = await readResponseBody(res);
  if (!res.ok) {
    throw createHttpError(
      res.status,
      resolveApiErrorMessage(res.status, data, 'Could not save settings.', { context: 'admin' })
    );
  }
  if (parseError || !data || typeof data !== 'object' || Array.isArray(data)) {
    throw createHttpError(res.status, 'Invalid response received while saving settings.');
  }
  return data;
}

export function uploadMedia(file, { onProgress, onProcessing, signal } = {}) {
  const formData = new FormData();
  formData.set('file', file);

  if (typeof XMLHttpRequest === 'undefined') {
    return (async () => {
      if (signal && signal.aborted) {
        throw new Error('Upload was cancelled.');
      }
      if (typeof onProgress === 'function') {
        onProgress({
          measurable: false,
          loaded: 0,
          total: file?.size || 0,
          percent: null
        });
      }
      let res;
      try {
        res = await fetch('/api/v1/upload', {
          method: 'POST',
          body: formData,
          signal
        });
      } catch (err) {
        if ((signal && signal.aborted) || err?.name === 'AbortError') {
          throw new Error('Upload was cancelled.');
        }
        throw createNetworkError('Network error while uploading file.');
      }
      if (typeof onProcessing === 'function') {
        onProcessing();
      }
      const { data, parseError } = await readResponseBody(res);
      if (!res.ok) {
        throw createHttpError(
          res.status,
          resolveApiErrorMessage(res.status, data, 'Upload failed.', { context: 'upload' })
        );
      }
      if (parseError || !data || typeof data !== 'object' || Array.isArray(data)) {
        throw createHttpError(res.status, 'Invalid response received from upload service.');
      }
      return data;
    })();
  }

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let settled = false;
    let processingNotified = false;

    const cleanup = () => {
      if (signal && typeof signal.removeEventListener === 'function') {
        signal.removeEventListener('abort', onAbortSignal);
      }
    };

    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const succeed = (data) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(data);
    };

    const onAbortSignal = () => {
      try {
        xhr.abort();
      } catch {
        /* ignore */
      }
      fail(new Error('Upload was cancelled.'));
    };

    if (signal) {
      if (signal.aborted) {
        fail(new Error('Upload was cancelled.'));
        return;
      }
      if (typeof signal.addEventListener === 'function') {
        signal.addEventListener('abort', onAbortSignal, { once: true });
      }
    }

    xhr.open('POST', '/api/v1/upload', true);

    if (xhr.upload && typeof xhr.upload.addEventListener === 'function') {
      xhr.upload.addEventListener('progress', (event) => {
        if (settled || typeof onProgress !== 'function') return;
        if (event && event.lengthComputable && event.total > 0) {
          const percent = Math.min(100, Math.max(0, Math.round((event.loaded / event.total) * 100)));
          onProgress({
            measurable: true,
            loaded: event.loaded,
            total: event.total,
            percent
          });
        } else {
          onProgress({
            measurable: false,
            loaded: event?.loaded || 0,
            total: event?.total || 0,
            percent: null
          });
        }
      });

      xhr.upload.addEventListener('load', () => {
        if (settled || processingNotified) return;
        processingNotified = true;
        if (typeof onProcessing === 'function') {
          onProcessing();
        }
      });
    }

    xhr.addEventListener('load', () => {
      const rawText = typeof xhr.responseText === 'string' ? xhr.responseText.trim() : '';
      let data = null;
      let parseError = null;
      if (rawText) {
        try {
          data = JSON.parse(rawText);
        } catch (err) {
          parseError = err;
        }
      } else if (xhr.status >= 200 && xhr.status < 300) {
        data = {};
      }

      if (xhr.status >= 200 && xhr.status < 300) {
        if (parseError || !data || typeof data !== 'object' || Array.isArray(data)) {
          fail(createHttpError(xhr.status, 'Invalid response received from upload service.'));
          return;
        }
        succeed(data);
      } else {
        const message = resolveApiErrorMessage(xhr.status, data, 'Upload failed.', {
          context: 'upload'
        });
        fail(createHttpError(xhr.status, message));
      }
    });

    xhr.addEventListener('error', () => {
      fail(new Error('Network error while uploading file.'));
    });

    xhr.addEventListener('abort', () => {
      fail(new Error('Upload was cancelled.'));
    });

    xhr.send(formData);
  });
}
