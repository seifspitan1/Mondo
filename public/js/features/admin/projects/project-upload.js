import {
  uploadMedia as defaultUploadMedia,
  requestImageUploadUrl as defaultRequestImageUploadUrl,
  confirmImageUpload as defaultConfirmImageUpload
} from '../../../shared/api.js';
import { uploadImageViaTus as defaultUploadImageViaTus } from './image-tus-upload.js';
import {
  optimizeProjectImage as defaultOptimizeProjectImage,
  INPUT_MAX_BYTES,
  ALLOWED_IMAGE_MIME_TYPES as OPTIMIZER_IMAGE_MIME_TYPES
} from './image-optimizer.js';
import { syncNotices } from '../ui/notices.js';

export const ALLOWED_IMAGE_MIME_TYPES = [...OPTIMIZER_IMAGE_MIME_TYPES];
export const ALLOWED_VIDEO_MIME_TYPES = ['video/mp4', 'video/webm'];
export const MAX_IMAGE_UPLOAD_BYTES = INPUT_MAX_BYTES;
export const MAX_VIDEO_UPLOAD_BYTES = 80 * 1024 * 1024;

const IMAGE_EXTENSION_TO_MIME = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp'
};

// Conservative local reuse window for cached verified derivative tokens (server TTL is 3600s).
const VERIFIED_DERIVATIVE_REUSE_TTL_MS = 1800 * 1000;

let uploadSeq = 0;
let activeUploadAbortController = null;
let completionResetTimer = null;

// In-memory verification tokens returned by /api/v1/upload-confirm (never stored in localStorage).
const verifiedImageTokens = new Map();
// In-memory pending resumable image sessions keyed by file/derivative fingerprint (allows manual retry/resume).
const pendingImageUploadSessions = new Map();
// In-memory pending derivative pair state keyed by source file fingerprint (prevents half-pair saves while enabling retry).
const pendingImagePairs = new Map();

function getFileFingerprint(file, mimeType) {
  const name = typeof file?.name === 'string' ? file.name : '';
  const size = typeof file?.size === 'number' ? file.size : 0;
  const lastModified = typeof file?.lastModified === 'number' ? file.lastModified : 0;
  return `${name}|${size}|${lastModified}|${mimeType}`;
}

export function resolveImageMimeType(file) {
  const mime = typeof file?.type === 'string' ? file.type.trim().toLowerCase() : '';
  if (mime) {
    return ALLOWED_IMAGE_MIME_TYPES.includes(mime) ? mime : '';
  }
  const name = typeof file?.name === 'string' ? file.name.trim().toLowerCase() : '';
  const match = /\.([a-z0-9]+)$/.exec(name);
  if (!match) return '';
  return IMAGE_EXTENSION_TO_MIME[match[1]] || '';
}

export function getVerifiedImageToken(imageUrl) {
  if (typeof imageUrl !== 'string') return '';
  return verifiedImageTokens.get(imageUrl.trim()) || '';
}

export function getVerifiedImageTokens(imageUrls = []) {
  const out = {};
  if (!Array.isArray(imageUrls)) return out;
  for (const rawUrl of imageUrls) {
    if (typeof rawUrl !== 'string') continue;
    const trimmed = rawUrl.trim();
    if (!trimmed) continue;
    const tok = verifiedImageTokens.get(trimmed);
    if (tok) {
      out[trimmed] = tok;
    }
  }
  return out;
}

export function clearVerifiedImageToken(imageUrl) {
  if (typeof imageUrl === 'string' && imageUrl.trim()) {
    verifiedImageTokens.delete(imageUrl.trim());
  } else {
    verifiedImageTokens.clear();
  }
}

export function _clearPendingImageUploadSessionsForTesting() {
  pendingImageUploadSessions.clear();
  pendingImagePairs.clear();
}

function clearOtherFingerprints(activeFingerprint) {
  const prefix = `${activeFingerprint}|`;
  for (const key of Array.from(pendingImageUploadSessions.keys())) {
    if (key !== activeFingerprint && !key.startsWith(prefix)) {
      pendingImageUploadSessions.delete(key);
    }
  }
  for (const key of Array.from(pendingImagePairs.keys())) {
    if (key !== activeFingerprint) {
      pendingImagePairs.delete(key);
    }
  }
}

function clearCompletionTimer() {
  if (completionResetTimer) {
    clearTimeout(completionResetTimer);
    completionResetTimer = null;
  }
}

/**
 * Cancels any in-flight upload/optimization and clears pending retry sessions and timers.
 */
export function abortActiveUpload() {
  clearCompletionTimer();
  pendingImageUploadSessions.clear();
  pendingImagePairs.clear();
  uploadSeq += 1;
  if (activeUploadAbortController) {
    try {
      activeUploadAbortController.abort();
    } catch {
      /* ignore */
    }
    activeUploadAbortController = null;
  }
}

/**
 * Formats display label, percentage text, and bar state for an upload progress object.
 * @param {'image'|'video'} kind
 * @param {Object|null} progress
 * @returns {{ label: string, pctText: string, fillWidth: string, showPct: boolean, indeterminate: boolean }}
 */
export function formatUploadProgressCopy(kind, progress) {
  const isVideo = kind === 'video';
  if (!progress) {
    return { label: '', pctText: '', fillWidth: '0%', showPct: false, indeterminate: false };
  }

  const phase = progress.phase || 'uploading';
  const measurable = phase !== 'optimizing' && Boolean(progress.measurable);
  const percent = measurable && typeof progress.percent === 'number'
    ? Math.min(100, Math.max(0, Math.round(progress.percent)))
    : null;

  let label = '';
  if (phase === 'optimizing') {
    label = 'Optimizing image…';
  } else if (phase === 'processing') {
    label = isVideo ? 'Processing video…' : 'Verifying image…';
  } else if (phase === 'complete') {
    label = isVideo ? 'Trailer video uploaded' : 'Image ready to save.';
  } else if (phase === 'error') {
    label = progress.message || 'Upload failed.';
  } else {
    label = isVideo ? 'Uploading video…' : 'Uploading image…';
  }

  const showPct = percent !== null && phase !== 'error';
  const pctText = showPct ? `${percent}%` : '';
  const indeterminate = !measurable && (phase === 'optimizing' || phase === 'uploading' || phase === 'processing');
  const fillWidth = showPct ? `${percent}%` : (phase === 'complete' ? '100%' : '36%');

  return { label, pctText, fillWidth, showPct, indeterminate };
}

function setProgressState(store, progress) {
  if (typeof store.setUploadProgress === 'function') {
    store.setUploadProgress(progress);
  } else if (typeof store.setState === 'function') {
    store.setState({ uploadProgress: progress ? { ...progress } : null });
  } else if (store.getState()) {
    store.getState().uploadProgress = progress ? { ...progress } : null;
  }
}

function syncUploadProgressDom(kind, progress) {
  if (typeof document === 'undefined') return;
  const el = document.getElementById(`proj-${kind}-progress`);
  if (!el) return;

  if (!progress || progress.phase === 'error') {
    el.setAttribute('hidden', '');
    return;
  }

  const { label, pctText, fillWidth, showPct, indeterminate } = formatUploadProgressCopy(kind, progress);
  el.removeAttribute('hidden');
  el.setAttribute('data-phase', progress.phase || 'uploading');
  el.setAttribute('data-measurable', progress.measurable ? 'true' : 'false');

  const labelEl = el.querySelector('.admin-upload-progress-label');
  if (labelEl) {
    labelEl.textContent = label;
  }

  const pctEl = el.querySelector('.admin-upload-progress-pct');
  if (pctEl) {
    pctEl.textContent = pctText;
    if (showPct) pctEl.removeAttribute('hidden');
    else pctEl.setAttribute('hidden', '');
  }

  const trackEl = el.querySelector('.admin-upload-progress-track');
  if (trackEl) {
    if (showPct) trackEl.setAttribute('aria-valuenow', String(progress.percent));
    else trackEl.removeAttribute('aria-valuenow');
  }

  const fillEl = el.querySelector('.admin-upload-progress-fill');
  if (fillEl) {
    fillEl.style.width = fillWidth;
    if (fillEl.classList) {
      fillEl.classList.toggle('is-indeterminate', indeterminate);
    }
  }
}

/**
 * Validates a selected file before uploading.
 * Images use the direct 3-stage Supabase TUS flow; videos retain the legacy endpoint in this batch.
 * @param {File|object} file
 * @param {'image'|'video'} kind
 * @returns {string|null} Error message if invalid, or null if valid
 */
export function validateSelectedMediaFile(file, kind) {
  if (!file) return 'No file selected.';

  const mime = typeof file.type === 'string' ? file.type.trim().toLowerCase() : '';
  if (kind === 'image') {
    if (mime && !ALLOWED_IMAGE_MIME_TYPES.includes(mime)) {
      return 'Unsupported image format. Choose a JPG, PNG, or WebP file.';
    }
    if (!mime && !resolveImageMimeType(file)) {
      return 'Unsupported image format. Choose a JPG, PNG, or WebP file.';
    }
  } else if (mime && !ALLOWED_VIDEO_MIME_TYPES.includes(mime)) {
    return 'Unsupported video format. Choose an MP4 or WebM file.';
  }

  if (typeof file.size === 'number') {
    if (file.size <= 0) {
      return 'Selected file is empty.';
    }
    if (kind === 'image' && file.size > MAX_IMAGE_UPLOAD_BYTES) {
      return 'Image exceeds the 12 MB maximum size.';
    }
    if (kind === 'video' && file.size > MAX_VIDEO_UPLOAD_BYTES) {
      return 'Video exceeds the 80 MB maximum size.';
    }
  }

  return null;
}

async function uploadAndConfirmSingleDerivative({
  blob,
  mimeType,
  sizeBytes,
  sessionKey,
  targetProjectId,
  controller,
  requestUploadUrlFn,
  uploadImageDirectFn,
  confirmUploadFn,
  isStillCurrent,
  onByteProgress,
  onProcessing
}) {
  const nowMs = Date.now();
  let pending = pendingImageUploadSessions.get(sessionKey);
  let isResuming = false;

  if (pending && pending.expiresAtMs > nowMs + 15000 && pending.projectId === targetProjectId) {
    isResuming = true;
  } else {
    if (pending) {
      pendingImageUploadSessions.delete(sessionKey);
    }
    const uploadAuth = await requestUploadUrlFn(
      { mimeType, sizeBytes },
      { signal: controller ? controller.signal : undefined }
    );
    if (!uploadAuth || typeof uploadAuth.key !== 'string' || typeof uploadAuth.confirmToken !== 'string') {
      throw new Error('Upload authorization did not return valid credentials.');
    }
    const expiresInSec = typeof uploadAuth.expiresIn === 'number' ? uploadAuth.expiresIn : 1800;
    pending = {
      uploadAuth,
      projectId: targetProjectId,
      expiresAtMs: nowMs + expiresInSec * 1000
    };
    pendingImageUploadSessions.set(sessionKey, pending);
  }

  if (!isStillCurrent()) {
    pendingImageUploadSessions.delete(sessionKey);
    return null;
  }

  try {
    await uploadImageDirectFn(blob, pending.uploadAuth, {
      signal: controller ? controller.signal : undefined,
      onProgress: onByteProgress,
      resumePrevious: isResuming
    });
  } catch (directErr) {
    const directStatus = Number(directErr?.status || 0);
    if (
      controller?.signal?.aborted ||
      directStatus === 400 ||
      directStatus === 401 ||
      directStatus === 403 ||
      directStatus === 409 ||
      directStatus === 413
    ) {
      pendingImageUploadSessions.delete(sessionKey);
    }
    throw directErr;
  }

  if (!isStillCurrent()) {
    return null;
  }

  onProcessing();

  let res;
  try {
    res = await confirmUploadFn(
      {
        key: pending.uploadAuth.key,
        confirmToken: pending.uploadAuth.confirmToken
      },
      { signal: controller ? controller.signal : undefined }
    );
  } catch (confirmErr) {
    const errStatus = Number(confirmErr?.status || 0);
    // Terminal confirmation failures (mismatch/expired/replayed) require a fresh authorization next time.
    if (errStatus === 400 || errStatus === 403 || errStatus === 409) {
      pendingImageUploadSessions.delete(sessionKey);
    }
    throw confirmErr;
  }

  pendingImageUploadSessions.delete(sessionKey);
  if (!res || typeof res.url !== 'string' || !res.url.trim()) {
    throw new Error('Upload did not return a valid media path.');
  }
  return res;
}

/**
 * Handles project media file uploads with client-side Option B WebP optimization
 * (for browser image Files/Blobs or injected optimizeImage hooks), real combined
 * byte-progress reporting, server processing state, atomic derivative attachment,
 * and asynchronous cancellation/stale-result safety guards.
 *
 * @param {File} file
 * @param {'image'|'video'} kind
 * @param {Object} store
 * @param {Function} renderProjectsTab
 * @param {Object} context
 */
export async function uploadProjectMedia(file, kind, store, renderProjectsTab, context = {}) {
  if (!file) return;

  const currentState = store.getState();
  const currentEditor = currentState.editor;
  if (!currentEditor) return;
  if (currentState.uploading) {
    if (!context.replaceActiveUpload) return;
    // Supersede the active operation so stale async results are aborted and ignored.
    if (activeUploadAbortController) {
      try { activeUploadAbortController.abort(); } catch { /* ignore */ }
      activeUploadAbortController = null;
    }
    uploadSeq += 1;
  }

  const targetProjectId = currentEditor.id;
  clearCompletionTimer();
  setProgressState(store, null);

  const validationError = validateSelectedMediaFile(file, kind);
  if (validationError) {
    setProgressState(store, {
      kind,
      phase: 'error',
      measurable: false,
      loaded: 0,
      total: 0,
      percent: null,
      message: validationError
    });
    store.notice(validationError, true);
    renderProjectsTab();
    syncNotices(store);
    return;
  }

  const hasExplicitDirectHooks =
    typeof context.requestImageUploadUrl === 'function' ||
    typeof context.uploadImageDirect === 'function' ||
    typeof context.confirmImageUpload === 'function';
  const useDirectImageFlow =
    kind === 'image' &&
    (hasExplicitDirectHooks || typeof context.uploadMedia !== 'function');
  const isRealBrowserBlob =
    typeof file.slice === 'function' && typeof file.arrayBuffer === 'function';
  const optimizeImageFn =
    useDirectImageFlow && (typeof context.optimizeImage === 'function' || isRealBrowserBlob)
      ? (context.optimizeImage || defaultOptimizeProjectImage)
      : null;

  const uploadFn = context.uploadMedia || defaultUploadMedia;
  const requestUploadUrlFn = context.requestImageUploadUrl || defaultRequestImageUploadUrl;
  const uploadImageDirectFn = context.uploadImageDirect || defaultUploadImageViaTus;
  const confirmUploadFn = context.confirmImageUpload || defaultConfirmImageUpload;
  const currentSeq = ++uploadSeq;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  activeUploadAbortController = controller;

  let progressState = {
    kind,
    phase: optimizeImageFn ? 'optimizing' : 'uploading',
    measurable: false,
    loaded: 0,
    total: optimizeImageFn ? 0 : (typeof file.size === 'number' ? file.size : 0),
    percent: null,
    message: ''
  };

  store.setUploading(kind);
  setProgressState(store, progressState);
  store.notice(
    optimizeImageFn
      ? 'Optimizing image…'
      : (kind === 'image' ? 'Uploading cover image…' : 'Uploading trailer video…')
  );
  renderProjectsTab();
  syncNotices(store);

  const isStillCurrent = () => {
    const st = store.getState();
    return currentSeq === uploadSeq && Boolean(st.editor && st.editor.id === targetProjectId);
  };

  const updateProgress = ({ measurable, loaded, total, percent } = {}) => {
    if (!isStillCurrent()) return;
    progressState = {
      ...progressState,
      phase: 'uploading',
      measurable: Boolean(measurable),
      loaded: typeof loaded === 'number' ? loaded : progressState.loaded,
      total: typeof total === 'number' ? total : progressState.total,
      percent: Boolean(measurable) && typeof percent === 'number' ? percent : null
    };
    setProgressState(store, progressState);
    syncUploadProgressDom(kind, progressState);
  };

  const notifyProcessing = () => {
    if (!isStillCurrent()) return;
    progressState = {
      ...progressState,
      phase: 'processing',
      percent: progressState.measurable ? 100 : null
    };
    setProgressState(store, progressState);
    syncUploadProgressDom(kind, progressState);
  };

  let uploadSucceeded = false;

  try {
    if (useDirectImageFlow && optimizeImageFn) {
      const mimeType = resolveImageMimeType(file);
      const sourceFingerprint = getFileFingerprint(file, mimeType);
      clearOtherFingerprints(sourceFingerprint);

      const nowMs = Date.now();
      let pairState = pendingImagePairs.get(sourceFingerprint);
      if (!pairState || pairState.projectId !== targetProjectId) {
        pairState = null;
      }

      let derivatives;
      if (pairState && pairState.primaryDeriv) {
        derivatives = {
          primary: pairState.primaryDeriv,
          secondary: pairState.secondaryDeriv || null
        };
      } else {
        const optimized = await optimizeImageFn(file, {
          signal: controller ? controller.signal : undefined
        });
        if (!isStillCurrent()) return;
        if (!optimized || !optimized.primary || !optimized.primary.blob) {
          throw new Error('Could not optimize this image. Please try another JPG, PNG, or WebP file.');
        }
        derivatives = {
          primary: optimized.primary,
          secondary: optimized.secondary || null
        };
        pairState = {
          projectId: targetProjectId,
          primaryDeriv: derivatives.primary,
          secondaryDeriv: derivatives.secondary,
          primaryConfirmed: null,
          secondaryConfirmed: null
        };
        pendingImagePairs.set(sourceFingerprint, pairState);
      }

      const requiredList = derivatives.secondary
        ? [derivatives.primary, derivatives.secondary]
        : [derivatives.primary];

      const totalBytes = requiredList.reduce(
        (sum, d) => sum + (typeof d.sizeBytes === 'number' ? d.sizeBytes : (d.blob?.size || 0)),
        0
      );
      let completedBytes = 0;

      // Determine already-confirmed reusable derivatives (only if still well inside token TTL)
      const isFreshConfirmed = (entry) =>
        Boolean(entry && entry.url && entry.verificationToken && entry.expiresAtMs > nowMs + 15000);

      if (isFreshConfirmed(pairState.primaryConfirmed)) {
        completedBytes += derivatives.primary.sizeBytes || derivatives.primary.blob?.size || 0;
      } else {
        pairState.primaryConfirmed = null;
      }
      if (derivatives.secondary && isFreshConfirmed(pairState.secondaryConfirmed)) {
        completedBytes += derivatives.secondary.sizeBytes || derivatives.secondary.blob?.size || 0;
      } else {
        pairState.secondaryConfirmed = null;
      }

      progressState = {
        kind,
        phase: 'uploading',
        measurable: totalBytes > 0,
        loaded: completedBytes,
        total: totalBytes,
        percent: totalBytes > 0 ? Math.min(100, Math.round((completedBytes / totalBytes) * 100)) : null,
        message: ''
      };
      setProgressState(store, progressState);
      store.notice('Uploading image…');
      renderProjectsTab();
      syncNotices(store);
      syncUploadProgressDom(kind, progressState);

      for (const deriv of requiredList) {
        if (!isStillCurrent()) return;
        const confirmedKey = deriv.role === 'secondary' ? 'secondaryConfirmed' : 'primaryConfirmed';
        if (pairState[confirmedKey]) continue;

        const derivSize = typeof deriv.sizeBytes === 'number' ? deriv.sizeBytes : (deriv.blob?.size || 0);
        const derivMime = deriv.mimeType || 'image/webp';
        const sessionKey = `${sourceFingerprint}|${deriv.role}`;

        const res = await uploadAndConfirmSingleDerivative({
          blob: deriv.blob,
          mimeType: derivMime,
          sizeBytes: derivSize,
          sessionKey,
          targetProjectId,
          controller,
          requestUploadUrlFn,
          uploadImageDirectFn,
          confirmUploadFn,
          isStillCurrent,
          onByteProgress: ({ measurable, loaded } = {}) => {
            if (!isStillCurrent()) return;
            const curLoaded = typeof loaded === 'number' ? Math.min(loaded, derivSize) : 0;
            const combinedLoaded = Math.min(totalBytes, completedBytes + curLoaded);
            const combinedMeasurable = Boolean(measurable) && totalBytes > 0;
            updateProgress({
              measurable: combinedMeasurable,
              loaded: combinedLoaded,
              total: totalBytes,
              percent: combinedMeasurable ? Math.min(100, Math.round((combinedLoaded / totalBytes) * 100)) : null
            });
          },
          onProcessing: () => {
            if (!isStillCurrent()) return;
            store.notice('Verifying image…');
            notifyProcessing();
          }
        });

        if (!res || !isStillCurrent()) return;

        pairState[confirmedKey] = {
          url: res.url.trim(),
          key: res.key,
          verificationToken: typeof res.verificationToken === 'string' ? res.verificationToken.trim() : '',
          width: deriv.width,
          height: deriv.height,
          expiresAtMs: Date.now() + VERIFIED_DERIVATIVE_REUSE_TTL_MS
        };
        completedBytes += derivSize;
      }

      if (!isStillCurrent()) return;

      // Require complete verification before touching editor state atomically
      const primaryDone = pairState.primaryConfirmed;
      const secondaryDone = derivatives.secondary ? pairState.secondaryConfirmed : null;
      if (!primaryDone || (derivatives.secondary && !secondaryDone)) {
        throw new Error('Could not verify all required image sizes. Please retry.');
      }

      if (primaryDone.verificationToken) {
        verifiedImageTokens.set(primaryDone.url, primaryDone.verificationToken);
      }
      if (secondaryDone && secondaryDone.verificationToken) {
        verifiedImageTokens.set(secondaryDone.url, secondaryDone.verificationToken);
      }

      const editorPatch = secondaryDone
        ? {
            image: primaryDone.url,
            imageSmall: secondaryDone.url,
            imageWidth: primaryDone.width,
            imageHeight: primaryDone.height,
            imageSmallWidth: secondaryDone.width
          }
        : {
            image: primaryDone.url,
            imageSmall: '',
            imageWidth: primaryDone.width,
            imageHeight: primaryDone.height,
            imageSmallWidth: undefined
          };

      store.updateEditor(editorPatch);
      pendingImagePairs.delete(sourceFingerprint);

      progressState = {
        ...progressState,
        phase: 'complete',
        loaded: totalBytes,
        total: totalBytes,
        percent: totalBytes > 0 ? 100 : null
      };
      setProgressState(store, progressState);
      store.notice('Image ready to save.');
      uploadSucceeded = true;
    } else if (useDirectImageFlow) {
      // Legacy non-Blob synthetic unit-test fallback (never hit by real browser File inputs).
      const mimeType = resolveImageMimeType(file);
      const fingerprint = getFileFingerprint(file, mimeType);
      const res = await uploadAndConfirmSingleDerivative({
        blob: file,
        mimeType,
        sizeBytes: file.size,
        sessionKey: fingerprint,
        targetProjectId,
        controller,
        requestUploadUrlFn,
        uploadImageDirectFn,
        confirmUploadFn,
        isStillCurrent,
        onByteProgress: updateProgress,
        onProcessing: notifyProcessing
      });
      if (!res || !isStillCurrent()) return;

      const normalizedUrl = res.url.trim();
      if (typeof res.verificationToken === 'string' && res.verificationToken.trim()) {
        verifiedImageTokens.set(normalizedUrl, res.verificationToken.trim());
      }
      store.updateEditor({ image: normalizedUrl });

      progressState = {
        ...progressState,
        phase: 'complete',
        percent: progressState.measurable ? 100 : null
      };
      setProgressState(store, progressState);
      store.notice('File uploaded. Save the project to persist.');
      uploadSucceeded = true;
    } else {
      const res = await uploadFn(file, {
        signal: controller ? controller.signal : undefined,
        onProgress: updateProgress,
        onProcessing: notifyProcessing
      });
      if (!res || typeof res.url !== 'string' || !res.url.trim()) {
        throw new Error('Upload did not return a valid media path.');
      }
      if (isStillCurrent()) {
        const normalizedUrl = res.url.trim();
        if (kind === 'image') {
          if (typeof res.verificationToken === 'string' && res.verificationToken.trim()) {
            verifiedImageTokens.set(normalizedUrl, res.verificationToken.trim());
          }
          store.updateEditor({ image: normalizedUrl });
        } else if (kind === 'video') {
          store.updateEditor({ video: normalizedUrl });
        }

        progressState = {
          ...progressState,
          phase: 'complete',
          percent: progressState.measurable ? 100 : null
        };
        setProgressState(store, progressState);
        store.notice('File uploaded. Save the project to persist.');
        uploadSucceeded = true;
      } else {
        console.warn('Upload completed for a project editor that is no longer active.');
      }
    }
  } catch (err) {
    if (currentSeq === uploadSeq) {
      const isAbort = err?.name === 'AbortError' || controller?.signal?.aborted;
      const errorMsg = isAbort ? 'Upload was cancelled.' : (err?.message || 'File upload failed.');
      setProgressState(store, {
        kind,
        phase: 'error',
        measurable: false,
        loaded: 0,
        total: 0,
        percent: null,
        message: errorMsg
      });
      store.notice(errorMsg, true);
    }
  } finally {
    if (activeUploadAbortController === controller) {
      activeUploadAbortController = null;
    }
    if (currentSeq === uploadSeq) {
      store.setUploading('');
      renderProjectsTab();
      syncNotices(store);

      if (uploadSucceeded) {
        completionResetTimer = setTimeout(() => {
          completionResetTimer = null;
          const st = store.getState();
          if (
            currentSeq === uploadSeq &&
            !st.uploading &&
            st.editor?.id === targetProjectId &&
            st.uploadProgress?.kind === kind &&
            st.uploadProgress?.phase === 'complete'
          ) {
            setProgressState(store, null);
            syncUploadProgressDom(kind, null);
          }
        }, 2500);
      }
    }
  }
}
