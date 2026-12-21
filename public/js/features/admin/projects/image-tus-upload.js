import * as tus from 'tus-js-client';

function parseWrappedSupabaseStatus(err) {
  const rawBody = typeof err?.originalResponse?.getBody === 'function'
    ? err.originalResponse.getBody()
    : '';
  if (typeof rawBody !== 'string') return 0;
  const trimmed = rawBody.trim();
  if (!trimmed || trimmed.startsWith('<')) return 0;
  try {
    const parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return 0;
    const rawCode = Number(parsed.statusCode ?? parsed.status ?? 0);
    if (
      rawCode === 401 ||
      rawCode === 403 ||
      rawCode === 409 ||
      rawCode === 413 ||
      rawCode === 429 ||
      (rawCode >= 500 && rawCode <= 599)
    ) {
      return rawCode;
    }
    const errCode = typeof parsed.code === 'string' ? parsed.code.trim().toLowerCase() : '';
    const errName = typeof parsed.error === 'string' ? parsed.error.trim().toLowerCase() : '';
    if (errCode === 'accessdenied' || errCode === 'unauthorized' || errName === 'unauthorized') {
      return 403;
    }
  } catch {
    return 0;
  }
  return 0;
}

export function resolveEffectiveTusStatus(err) {
  const httpStatus = Number(err?.originalResponse?.getStatus?.() || 0);
  if (httpStatus === 400) {
    const wrapped = parseWrappedSupabaseStatus(err);
    if (wrapped) return wrapped;
  }
  return httpStatus;
}

function shouldRetryTusError(err) {
  const effectiveStatus = resolveEffectiveTusStatus(err);
  if (effectiveStatus === 401 || effectiveStatus === 403 || effectiveStatus === 413) {
    return false;
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return false;
  }
  const httpStatus = Number(err?.originalResponse?.getStatus?.() || 0);
  if (httpStatus === 409 || httpStatus === 423) {
    return true;
  }
  if (httpStatus >= 400 && httpStatus < 500) {
    return false;
  }
  return err?.originalRequest != null;
}

export function createTusError(err) {
  const status = resolveEffectiveTusStatus(err);
  let message = 'Could not upload image to storage. Please retry.';
  if (status === 413) {
    message = 'Image exceeds the storage size limit. Choose an image under 12 MB.';
  } else if (status === 401 || status === 403) {
    message = 'Upload permission expired or was denied. Please try uploading again.';
  } else if (status === 409) {
    message = 'An upload conflict occurred. Please retry the upload.';
  } else if (status === 429) {
    message = 'Too many upload requests. Please wait a moment and try again.';
  } else if (status >= 500 && status <= 599) {
    message = 'Storage service is temporarily unavailable. Please try again shortly.';
  } else {
    const msg = typeof err?.message === 'string' ? err.message.trim() : '';
    if (msg && !/bearer|x-signature|eyJ[A-Za-z0-9_-]{10,}|<|https?:\/\//i.test(msg) && msg.length <= 220) {
      if (/network|failed to fetch|offline|connection/i.test(msg)) {
        message = 'Network interruption while uploading image. Retry to resume.';
      } else if (/aborted|cancelled|canceled/i.test(msg)) {
        message = 'Upload was cancelled.';
      }
    }
  }
  const out = new Error(message);
  if (status) out.status = status;
  return out;
}

/**
 * Uploads a validated image directly to Supabase Storage using official tus-js-client
 * resumable uploads with a server-issued signed token in the `x-signature` header.
 * No image bytes pass through MONDO's serverless backend.
 *
 * @param {File|Blob} file
 * @param {object} uploadAuth
 * @param {object} [options]
 * @param {Function} [options.onProgress]
 * @param {AbortSignal} [options.signal]
 * @param {Function} [options.TusUpload]
 * @param {boolean} [options.resumePrevious]
 * @returns {Promise<{ key: string, resumableUrl: string }>}
 */
export function uploadImageViaTus(
  file,
  uploadAuth,
  { onProgress, signal, TusUpload = tus.Upload, resumePrevious = false } = {}
) {
  if (!file) {
    return Promise.reject(new Error('No file selected.'));
  }
  if (
    !uploadAuth ||
    typeof uploadAuth.resumableEndpoint !== 'string' ||
    !uploadAuth.resumableEndpoint ||
    typeof uploadAuth.token !== 'string' ||
    !uploadAuth.token ||
    typeof uploadAuth.key !== 'string' ||
    !uploadAuth.key ||
    typeof uploadAuth.bucket !== 'string' ||
    !uploadAuth.bucket
  ) {
    return Promise.reject(new Error('Invalid upload authorization received.'));
  }

  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      reject(new Error('Upload was cancelled.'));
      return;
    }

    let settled = false;
    let upload = null;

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

    const succeed = (result) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const onAbortSignal = () => {
      if (upload && typeof upload.abort === 'function') {
        try {
          Promise.resolve(upload.abort(true)).catch(() => { });
        } catch {
          /* ignore */
        }
      }
      fail(new Error('Upload was cancelled.'));
    };

    if (signal && typeof signal.addEventListener === 'function') {
      signal.addEventListener('abort', onAbortSignal, { once: true });
    }

    try {
      upload = new TusUpload(file, {
        endpoint: uploadAuth.resumableEndpoint,
        retryDelays: [0, 1000, 3000, 5000],
        chunkSize: uploadAuth.chunkSize || 6 * 1024 * 1024,
        uploadDataDuringCreation: true,
        removeFingerprintOnSuccess: true,
        metadata: {
          bucketName: uploadAuth.bucket,
          objectName: uploadAuth.key,
          contentType: uploadAuth.mimeType || file.type || '',
          cacheControl: String(uploadAuth.cacheControl || '31536000')
        },
        headers: {
          'x-signature': uploadAuth.token,
          'x-upsert': 'false'
        },
        onShouldRetry: shouldRetryTusError,
        onProgress(bytesUploaded, bytesTotal) {
          if (settled || typeof onProgress !== 'function') return;
          const total = typeof bytesTotal === 'number' && bytesTotal > 0 ? bytesTotal : 0;
          const loaded = typeof bytesUploaded === 'number' && bytesUploaded >= 0 ? bytesUploaded : 0;
          onProgress({
            measurable: total > 0,
            loaded,
            total,
            percent: total > 0 ? Math.min(100, Math.max(0, Math.round((loaded / total) * 100))) : null
          });
        },
        onError(err) {
          fail(createTusError(err));
        },
        onSuccess() {
          succeed({
            key: uploadAuth.key,
            resumableUrl: upload?.url || ''
          });
        }
      });
    } catch {
      fail(new Error('Could not initialize resumable image upload.'));
      return;
    }

    const startUpload = () => {
      if (settled) return;
      try {
        upload.start();
      } catch {
        fail(new Error('Could not start resumable image upload.'));
      }
    };

    if (resumePrevious && typeof upload.findPreviousUploads === 'function') {
      Promise.resolve(upload.findPreviousUploads())
        .then((previousUploads) => {
          if (settled) return;
          if (
            Array.isArray(previousUploads) &&
            previousUploads.length > 0 &&
            typeof upload.resumeFromPreviousUpload === 'function'
          ) {
            upload.resumeFromPreviousUpload(previousUploads[0]);
          }
          startUpload();
        })
        .catch(() => {
          startUpload();
        });
    } else {
      startUpload();
    }
  });
}
