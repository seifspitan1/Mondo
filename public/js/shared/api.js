/**
 * MONDO Frontend API Client
 */

export async function loadPublicContent() {
  const res = await fetch('/api/v1/load');
  if (!res.ok) throw new Error('Failed to load content.');
  return await res.json();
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
  const res = await fetch('/api/v1/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password })
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || 'Login failed.');
  }
  return data;
}

export async function checkSession() {
  let res;
  try {
    res = await fetch('/api/v1/session');
  } catch (err) {
    const netErr = new Error('Network error. Unable to reach the studio workspace.');
    netErr.status = 0;
    netErr.isNetworkError = true;
    throw netErr;
  }

  // HTTP 401 indicates genuine lack of authentication
  if (res.status === 401) {
    return { authenticated: false };
  }

  // Server error (5xx) or unexpected status: do not treat as unauthenticated
  if (!res.ok) {
    let message = 'Studio workspace is temporarily unavailable.';
    try {
      const data = await res.json();
      if (data && typeof data.error === 'string') {
        // Sanitize: do not expose internal stack traces or database details
        if (!data.error.includes('stack') && !data.error.includes('node_modules') && !data.error.includes('at ')) {
          message = data.error;
        }
      }
    } catch { }

    const serverErr = new Error(message);
    serverErr.status = res.status;
    serverErr.isServerError = true;
    throw serverErr;
  }

  try {
    return await res.json();
  } catch (err) {
    const parseErr = new Error('Invalid response received from the studio workspace.');
    parseErr.status = res.status;
    throw parseErr;
  }
}

export async function adminLogout() {
  const res = await fetch('/api/v1/logout', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' }
  });
  return await res.json();
}

export async function saveProject(project) {
  const res = await fetch('/api/v1/save', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'project', data: project })
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || 'Could not save the project.');
  }
  return data;
}

export async function reorderProjects(orderedIds) {
  const res = await fetch('/api/v1/save', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'reorder', data: { orderedIds } })
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || 'Could not save project order.');
  }
  return data;
}

export async function saveSettings(settings) {
  const res = await fetch('/api/v1/save', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'settings', data: settings })
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || 'Could not save settings.');
  }
  return data;
}

export function uploadMedia(file, { onProgress, onProcessing, signal } = {}) {
  const formData = new FormData();
  formData.set('file', file);

  if (typeof XMLHttpRequest === 'undefined') {
    return (async () => {
      if (typeof onProgress === 'function') {
        onProgress({
          measurable: false,
          loaded: 0,
          total: file?.size || 0,
          percent: null
        });
      }
      const res = await fetch('/api/v1/upload', {
        method: 'POST',
        body: formData,
        signal
      });
      if (typeof onProcessing === 'function') {
        onProcessing();
      }
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Upload failed.');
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
      let data = null;
      try {
        data = xhr.responseText ? JSON.parse(xhr.responseText) : {};
      } catch {
        data = null;
      }

      if (xhr.status >= 200 && xhr.status < 300) {
        if (!data || typeof data !== 'object') {
          fail(new Error('Invalid response received from upload service.'));
          return;
        }
        succeed(data);
      } else {
        const message = (data && typeof data.error === 'string' && data.error.trim())
          ? data.error
          : 'Upload failed.';
        fail(new Error(message));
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
