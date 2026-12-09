import { uploadMedia as defaultUploadMedia } from '../../../shared/api.js';
import { syncNotices } from '../ui/notices.js';

export const ALLOWED_IMAGE_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
export const ALLOWED_VIDEO_MIME_TYPES = ['video/mp4', 'video/webm'];
export const MAX_IMAGE_UPLOAD_BYTES = 12 * 1024 * 1024;
export const MAX_VIDEO_UPLOAD_BYTES = 80 * 1024 * 1024;

let uploadSeq = 0;
let activeUploadAbortController = null;
let completionResetTimer = null;

function clearCompletionTimer() {
  if (completionResetTimer) {
    clearTimeout(completionResetTimer);
    completionResetTimer = null;
  }
}

/**
 * Cancels any in-flight upload and clears pending completion reset timers.
 */
export function abortActiveUpload() {
  clearCompletionTimer();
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
  const measurable = Boolean(progress.measurable);
  const percent = measurable && typeof progress.percent === 'number'
    ? Math.min(100, Math.max(0, Math.round(progress.percent)))
    : null;

  let label = '';
  if (phase === 'processing') {
    label = isVideo ? 'Processing video…' : 'Processing image…';
  } else if (phase === 'complete') {
    label = isVideo ? 'Trailer video uploaded' : 'Cover image uploaded';
  } else if (phase === 'error') {
    label = progress.message || 'Upload failed.';
  } else {
    label = isVideo ? 'Uploading video…' : 'Uploading image…';
  }

  const showPct = percent !== null && phase !== 'error';
  const pctText = showPct ? `${percent}%` : '';
  const indeterminate = !measurable && (phase === 'uploading' || phase === 'processing');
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
 * Validates a selected file before uploading to `/api/v1/upload`.
 * @param {File|object} file
 * @param {'image'|'video'} kind
 * @returns {string|null} Error message if invalid, or null if valid
 */
export function validateSelectedMediaFile(file, kind) {
  if (!file) return 'No file selected.';

  const mime = typeof file.type === 'string' ? file.type.trim().toLowerCase() : '';
  if (mime) {
    if (kind === 'image' && !ALLOWED_IMAGE_MIME_TYPES.includes(mime)) {
      return 'Unsupported image format. Choose a JPG, PNG, or WebP file.';
    }
    if (kind === 'video' && !ALLOWED_VIDEO_MIME_TYPES.includes(mime)) {
      return 'Unsupported video format. Choose an MP4 or WebM file.';
    }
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

/**
 * Handles project media file uploads with real byte-progress reporting,
 * server processing state, and asynchronous safety guards.
 * Prevents duplicate submissions while an upload is active and preserves
 * the existing media value if validation or upload fails.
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
  if (!currentEditor || currentState.uploading) return;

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

  const uploadFn = context.uploadMedia || defaultUploadMedia;
  const currentSeq = ++uploadSeq;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  activeUploadAbortController = controller;

  let progressState = {
    kind,
    phase: 'uploading',
    measurable: false,
    loaded: 0,
    total: typeof file.size === 'number' ? file.size : 0,
    percent: null,
    message: ''
  };

  store.setUploading(kind);
  setProgressState(store, progressState);
  store.notice(kind === 'image' ? 'Uploading cover image…' : 'Uploading trailer video…');
  renderProjectsTab();
  syncNotices(store);

  const isStillCurrent = () => {
    const st = store.getState();
    return currentSeq === uploadSeq && Boolean(st.editor && st.editor.id === targetProjectId);
  };

  let uploadSucceeded = false;

  try {
    const res = await uploadFn(file, {
      signal: controller ? controller.signal : undefined,
      onProgress: ({ measurable, loaded, total, percent } = {}) => {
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
      },
      onProcessing: () => {
        if (!isStillCurrent()) return;
        progressState = {
          ...progressState,
          phase: 'processing',
          percent: progressState.measurable ? 100 : null
        };
        setProgressState(store, progressState);
        syncUploadProgressDom(kind, progressState);
      }
    });

    if (!res || typeof res.url !== 'string' || !res.url.trim()) {
      throw new Error('Upload did not return a valid media path.');
    }

    if (isStillCurrent()) {
      if (kind === 'image') {
        store.updateEditor({ image: res.url.trim() });
      } else if (kind === 'video') {
        store.updateEditor({ video: res.url.trim() });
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
  } catch (err) {
    if (currentSeq === uploadSeq) {
      const errorMsg = err?.message || 'File upload failed.';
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
