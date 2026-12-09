import { icons } from '../../../shared/icons.js';
import { escapeHtml } from '../../../shared/dom.js';
import { slugify } from '../ui/rendering.js';
import { confirmCloseEditor, hasUnsavedProjectChanges } from '../ui/dialogs.js';
import { syncNotices } from '../ui/notices.js';
import { uploadProjectMedia, abortActiveUpload, formatUploadProgressCopy } from './project-upload.js';
import { saveProject as defaultSaveProject } from '../../../shared/api.js';

/**
 * Generates a schema-valid, unique URL slug from a project title for new projects.
 * Disambiguates against existing project slugs (excluding currentId).
 * @param {string} title
 * @param {Array<object>} [projects=[]]
 * @param {string} [currentId='']
 * @returns {string}
 */
export function generateUniqueProjectSlug(title, projects = [], currentId = '') {
  const baseRaw = slugify(title) || 'project';
  const base = baseRaw.slice(0, 90).replace(/-+$/g, '') || 'project';
  const usedSlugs = new Set(
    (Array.isArray(projects) ? projects : [])
      .filter((p) => p && p.id !== currentId && p.slug)
      .map((p) => String(p.slug).toLowerCase())
  );
  if (!usedSlugs.has(base)) {
    return base;
  }
  let suffix = 2;
  while (usedSlugs.has(`${base}-${suffix}`)) {
    suffix++;
  }
  return `${base}-${suffix}`;
}

/**
 * Validates whether a project image URL is safe for inline preview rendering.
 * Matches server `mediaUrl` contract: relative `/assets/` or `/media/` paths or HTTPS URLs without credentials.
 * @param {string} value
 * @returns {boolean}
 */
export function isSafePreviewImageUrl(value) {
  const trimmed = String(value || '').trim();
  if (!trimmed || trimmed.length > 1000) return false;
  if (/^\/(assets|media)\/[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*$/.test(trimmed)) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    return Boolean(parsed.hostname && !parsed.username && !parsed.password && parsed.protocol === 'https:');
  } catch {
    return false;
  }
}

/**
 * Computes static inline preview metadata for the current cover image value.
 * @param {string} imageValue
 * @returns {{ status: 'empty'|'ready'|'invalid', url: string, message: string }}
 */
export function getCoverPreviewState(imageValue) {
  const trimmed = String(imageValue || '').trim();
  if (!trimmed) {
    return {
      status: 'empty',
      url: '',
      message: 'No cover'
    };
  }
  if (!isSafePreviewImageUrl(trimmed)) {
    return {
      status: 'invalid',
      url: '',
      message: 'Unsupported cover image path. Upload a JPG, PNG, or WebP file.'
    };
  }
  return {
    status: 'ready',
    url: trimmed,
    message: ''
  };
}

function renderUploadProgressHtml(kind, state) {
  const active = state?.uploadProgress && state.uploadProgress.kind === kind ? state.uploadProgress : null;
  const isError = Boolean(active && active.phase === 'error');
  const isVisible = Boolean(active && !isError);
  const copy = isVisible
    ? formatUploadProgressCopy(kind, active)
    : { label: '', pctText: '', fillWidth: '0%', showPct: false, indeterminate: false };

  return `
    <div
      class="admin-upload-progress"
      id="proj-${kind}-progress"
      data-phase="${isVisible ? escapeHtml(active.phase || 'uploading') : 'idle'}"
      data-measurable="${isVisible && active.measurable ? 'true' : 'false'}"
      ${isVisible ? '' : 'hidden'}
    >
      <div class="admin-upload-progress-meta">
        <span class="admin-upload-progress-label">${escapeHtml(copy.label)}</span>
        <span class="admin-upload-progress-pct" ${copy.showPct ? '' : 'hidden'}>${escapeHtml(copy.pctText)}</span>
      </div>
      <div
        class="admin-upload-progress-track"
        role="progressbar"
        aria-label="${kind === 'image' ? 'Cover image upload progress' : 'Trailer video upload progress'}"
        aria-valuemin="0"
        aria-valuemax="100"
        ${copy.showPct ? `aria-valuenow="${escapeHtml(String(active.percent))}"` : ''}
      >
        <div
          class="admin-upload-progress-fill${copy.indeterminate ? ' is-indeterminate' : ''}"
          style="width: ${copy.fillWidth};"
        ></div>
      </div>
    </div>
    ${isError ? `<span class="field-help admin-upload-error" id="proj-${kind}-upload-error" role="alert">${escapeHtml(active.message || 'Upload failed.')}</span>` : ''}
  `;
}

/**
 * Generates HTML markup for the simplified project editor form.
 * @param {Object} editor
 * @param {Object} state
 * @returns {string}
 */
export function generateProjectEditorHtml(editor, state) {
  if (!editor) return '';

  const projects = Array.isArray(state.projects) ? state.projects : [];
  const originalProject = projects.find((p) => p.id === editor.id) || null;
  const isNew = !originalProject;
  const coverPreview = getCoverPreviewState(editor.image);
  const hasImage = coverPreview.status === 'ready';
  const isImageUnsaved = hasImage && (!originalProject || String(originalProject.image || '') !== String(editor.image || ''));
  const hasVideo = Boolean(String(editor.video || '').trim());
  const showVideoField = editor.category === 'Trailers' || hasVideo;
  const isUploading = Boolean(state.uploading);

  const uploadNotice =
    state.uploading === 'image'
      ? 'Uploading cover image… Wait until upload completes before saving.'
      : state.uploading === 'video'
        ? 'Uploading trailer video… Wait until upload completes before saving.'
        : '';

  const coverStatusText =
    state.uploading === 'image'
      ? 'Uploading cover image…'
      : isImageUnsaved
        ? 'Uploaded image ready. Click Save project to save this cover.'
        : hasImage
          ? 'Current cover loaded. Upload a new file to replace it, then click Save project.'
          : 'Upload a cover image. It becomes the saved cover after Save project.';

  return `
    <section class="admin-editor" id="project-editor-panel" aria-label="${isNew ? 'New project' : 'Edit project'}">
      <div class="editor-top">
        <h2>${isNew ? 'New project' : 'Edit project'}</h2>
        <button type="button" class="icon-button" id="close-editor-btn" aria-label="Close editor" title="Close editor">
          ${icons.close(16)}
        </button>
      </div>

      <form class="admin-form" id="project-form">
        <div class="editor-row-primary">
          <label>
            Project name
            <input id="proj-title" required maxlength="120" value="${escapeHtml(editor.title)}" />
          </label>

          <label>
            Category
            <select id="proj-category">
              <option value="Thumbnails" ${editor.category === 'Thumbnails' ? 'selected' : ''}>Thumbnails</option>
              <option value="Trailers" ${editor.category === 'Trailers' ? 'selected' : ''}>Trailers</option>
            </select>
          </label>
        </div>

        ${uploadNotice ? `<div class="editor-upload-status" role="status">${escapeHtml(uploadNotice)}</div>` : ''}

        <div class="editor-cover-row">
          <div class="editor-media-preview" id="proj-image-preview-box" data-preview-status="${coverPreview.status}">
            <div class="editor-preview-frame">
              <img
                id="proj-image-preview"
                ${coverPreview.status === 'ready' ? `src="${escapeHtml(coverPreview.url)}"` : ''}
                alt="${escapeHtml(editor.title ? `${editor.title} cover preview` : 'Project cover preview')}"
                ${coverPreview.status === 'ready' ? '' : 'hidden'}
              />
              <div class="editor-preview-empty" id="proj-image-preview-fallback" ${coverPreview.status === 'ready' ? 'hidden' : ''}>
                ${escapeHtml(coverPreview.status === 'invalid' ? 'Invalid image' : coverPreview.message)}
              </div>
            </div>
          </div>

          <div class="editor-cover-control">
            <span class="editor-field-label">Cover image</span>
            <div class="upload-row">
              <label class="upload-button" id="upload-image-btn" aria-busy="${state.uploading === 'image' ? 'true' : 'false'}" aria-disabled="${isUploading ? 'true' : 'false'}">
                ${state.uploading === 'image' ? 'Uploading…' : `${icons.upload(13)} ${hasImage ? 'Replace image' : 'Upload image'}`}
                <input type="file" id="upload-image-input" accept="image/jpeg,image/png,image/webp" ${isUploading ? 'disabled' : ''} />
              </label>
            </div>
            ${renderUploadProgressHtml('image', state)}
            <span class="field-help">JPG, PNG, or WebP · max 12 MB.</span>
            <span class="field-help editor-media-status" id="proj-image-status">${escapeHtml(coverStatusText)}</span>
            <span class="field-help editor-preview-error" id="proj-image-preview-msg" ${coverPreview.status === 'invalid' ? '' : 'hidden'}>${escapeHtml(coverPreview.message)}</span>
          </div>
        </div>

        <div class="editor-video-field" id="proj-video-field" ${showVideoField ? '' : 'hidden'}>
          <label for="proj-video">Trailer video</label>
          <div class="upload-row">
            <input id="proj-video" value="${escapeHtml(editor.video)}" placeholder="MP4/WebM URL or upload" ${state.uploading === 'video' ? 'disabled' : ''} />
            <label class="upload-button" id="upload-video-btn" aria-busy="${state.uploading === 'video' ? 'true' : 'false'}" aria-disabled="${isUploading ? 'true' : 'false'}">
              ${state.uploading === 'video' ? 'Uploading…' : `${icons.upload(13)} Upload`}
              <input type="file" id="upload-video-input" accept="video/mp4,video/webm" ${isUploading ? 'disabled' : ''} />
            </label>
          </div>
          ${renderUploadProgressHtml('video', state)}
          <span class="field-help editor-media-status" id="proj-video-status">${hasVideo ? `Attached: ${escapeHtml(String(editor.video).trim())} · ` : ''}MP4 or WebM · max 80 MB. Published trailers require a video.</span>
        </div>

        <label>
          Description
          <textarea id="proj-desc" required maxlength="3000" rows="3">${escapeHtml(editor.description)}</textarea>
        </label>

        <div class="editor-footer-controls">
          <label class="checkbox-row editor-published-toggle">
            <input id="proj-published" type="checkbox" ${editor.published ? 'checked' : ''} />
            <span>Published</span>
          </label>
        </div>

        <div class="editor-actions">
          <button type="button" class="admin-btn-secondary" id="cancel-editor-btn">Cancel</button>
          <button type="submit" class="button button-small" id="save-proj-btn" ${state.busy || isUploading ? 'disabled' : ''}>
            ${state.busy ? 'Saving…' : isUploading ? 'Uploading…' : `${icons.save(15)} Save project`}
          </button>
        </div>
      </form>
    </section>
  `;
}

/**
 * Binds interaction and lifecycle events to the project editor form.
 *
 * @param {HTMLElement} container
 * @param {Object} store
 * @param {Function} renderProjectsTab
 * @param {Object} context
 */
export function bindProjectEditorEvents(container, store, renderProjectsTab, context = {}) {
  const editor = store.getState().editor;
  if (!editor) return;

  const saveFn = context.saveProject || defaultSaveProject;

  const handleCloseEditor = () => {
    const activeState = store.getState();
    const closedId = activeState.editor?.id;
    const isExisting = closedId && activeState.projects.some((p) => p.id === closedId);

    if (hasUnsavedProjectChanges(activeState) && !confirmCloseEditor()) {
      return;
    }

    abortActiveUpload();
    store.setUploading('');
    if (typeof store.setUploadProgress === 'function') {
      store.setUploadProgress(null);
    }
    store.setEditor(null);
    store.notice('');
    syncNotices(store);
    renderProjectsTab();

    // Immediate, focus-aware return to the originating project card or Add button
    const escapedId = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(closedId) : closedId;
    const returnTarget = isExisting
      ? container.querySelector(`.admin-project[data-id="${escapedId}"]`)
      : container.querySelector('#add-project-btn');
    if (returnTarget && typeof returnTarget.focus === 'function') {
      try {
        returnTarget.focus({ preventScroll: true });
      } catch {
        returnTarget.focus();
      }
    }
  };

  container.querySelector('#close-editor-btn')?.addEventListener('click', handleCloseEditor);
  container.querySelector('#cancel-editor-btn')?.addEventListener('click', handleCloseEditor);

  // Title and automatic slug generation for new projects (existing slugs preserved)
  const titleInput = container.querySelector('#proj-title');
  titleInput?.addEventListener('input', (ev) => {
    const val = ev.target.value;
    const currentState = store.getState();
    const currentEditor = currentState.editor;
    if (!currentEditor) return;

    const isExisting = currentState.projects.some((p) => p.id === currentEditor.id);
    currentEditor.title = val;

    if (!isExisting) {
      currentEditor.slug = val.trim()
        ? generateUniqueProjectSlug(val, currentState.projects, currentEditor.id)
        : '';
    }
  });

  // Cover preview broken-image fallback
  const previewBox = container.querySelector('#proj-image-preview-box');
  const previewImg = container.querySelector('#proj-image-preview');
  const previewFallback = container.querySelector('#proj-image-preview-fallback');
  const previewMsg = container.querySelector('#proj-image-preview-msg');

  previewImg?.addEventListener('error', () => {
    const errorText = 'Could not load cover preview. Upload a valid JPG, PNG, or WebP image.';
    if (previewBox) previewBox.setAttribute('data-preview-status', 'error');
    if (previewImg) previewImg.setAttribute('hidden', '');
    if (previewFallback) {
      previewFallback.textContent = 'Load failed';
      previewFallback.removeAttribute('hidden');
    }
    if (previewMsg) {
      previewMsg.textContent = errorText;
      previewMsg.removeAttribute('hidden');
    }
  });

  previewImg?.addEventListener('load', () => {
    const activeUrl = previewImg.getAttribute('src') || '';
    if (!activeUrl) return;
    if (previewBox) previewBox.setAttribute('data-preview-status', 'ready');
    if (previewImg) previewImg.removeAttribute('hidden');
    if (previewFallback) previewFallback.setAttribute('hidden', '');
    if (previewMsg) {
      previewMsg.textContent = '';
      previewMsg.setAttribute('hidden', '');
    }
  });

  // Conditional Trailer video visibility on Category change
  const videoFieldEl = container.querySelector('#proj-video-field');
  const syncVideoFieldVisibility = (category, videoVal) => {
    if (!videoFieldEl) return;
    const shouldShow = category === 'Trailers' || Boolean(String(videoVal || '').trim());
    if (shouldShow) videoFieldEl.removeAttribute('hidden');
    else videoFieldEl.setAttribute('hidden', '');
  };

  container.querySelector('#proj-category')?.addEventListener('change', (ev) => {
    const currentEditor = store.getState().editor;
    if (currentEditor) {
      currentEditor.category = ev.target.value;
      syncVideoFieldVisibility(currentEditor.category, currentEditor.video);
    }
  });

  const videoStatusEl = container.querySelector('#proj-video-status');
  container.querySelector('#proj-video')?.addEventListener('input', (ev) => {
    const currentEditor = store.getState().editor;
    if (currentEditor) {
      currentEditor.video = ev.target.value;
      const trimmed = String(ev.target.value || '').trim();
      if (videoStatusEl) {
        videoStatusEl.textContent = trimmed
          ? `Attached: ${trimmed} · MP4 or WebM · max 80 MB. Published trailers require a video.`
          : 'MP4 or WebM · max 80 MB. Published trailers require a video.';
      }
    }
  });

  container.querySelector('#proj-desc')?.addEventListener('input', (ev) => {
    const currentEditor = store.getState().editor;
    if (currentEditor) currentEditor.description = ev.target.value;
  });

  container.querySelector('#proj-published')?.addEventListener('change', (ev) => {
    const currentEditor = store.getState().editor;
    if (currentEditor) currentEditor.published = ev.target.checked;
  });

  // File uploads
  container.querySelector('#upload-image-input')?.addEventListener('change', (ev) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    uploadProjectMedia(file, 'image', store, renderProjectsTab, context);
  });

  container.querySelector('#upload-video-input')?.addEventListener('change', (ev) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    uploadProjectMedia(file, 'video', store, renderProjectsTab, context);
  });

  // Save project form submission
  container.querySelector('#project-form')?.addEventListener('submit', async (ev) => {
    ev.preventDefault();

    const state = store.getState();
    if (state.busy || state.uploading || !state.editor) return;

    if (!String(state.editor.image || '').trim()) {
      store.notice('Add a cover image.', true);
      renderProjectsTab();
      syncNotices(store);
      const uploadInput = container.querySelector('#upload-image-input');
      if (uploadInput && typeof uploadInput.focus === 'function') uploadInput.focus();
      return;
    }

    if (state.editor.published && state.editor.category === 'Trailers' && !String(state.editor.video || '').trim()) {
      store.notice('Published trailers need a video.', true);
      renderProjectsTab();
      syncNotices(store);
      const videoInput = container.querySelector('#proj-video');
      if (videoInput && typeof videoInput.focus === 'function') videoInput.focus();
      return;
    }

    const existingRecord = state.projects.find((p) => p.id === state.editor.id) || null;
    if (existingRecord) {
      store.updateEditor({ slug: existingRecord.slug });
    } else if (!String(state.editor.slug || '').trim()) {
      store.updateEditor({
        slug: generateUniqueProjectSlug(state.editor.title, state.projects, state.editor.id)
      });
    }

    store.setBusy(true);
    renderProjectsTab();

    let savedProject = null;
    try {
      const res = await saveFn(store.getState().editor);
      savedProject = res.project;
      const currentProjects = store.getState().projects;
      const updatedList = [...currentProjects.filter((p) => p.id !== savedProject.id), savedProject].sort(
        (a, b) => a.order - b.order
      );

      store.setProjects(updatedList);
      if (
        (savedProject.category === 'Thumbnails' || savedProject.category === 'Trailers') &&
        typeof store.setProjectCategoryTab === 'function'
      ) {
        store.setProjectCategoryTab(savedProject.category);
      }
      store.setEditor(null);
      store.notice(savedProject.published ? 'Project saved and visible in portfolio.' : 'Project saved as hidden draft.');
    } catch (err) {
      store.notice(err.message || 'Could not save the project.', true);
    } finally {
      store.setBusy(false);
      if (savedProject && typeof context.renderDashboard === 'function') {
        context.renderDashboard();
        if (typeof document !== 'undefined') {
          const escapedId = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
            ? CSS.escape(savedProject.id)
            : savedProject.id;
          const savedCard = document.querySelector(`.admin-project[data-id="${escapedId}"]`);
          if (savedCard && typeof savedCard.focus === 'function') {
            try {
              savedCard.focus({ preventScroll: true });
            } catch {
              savedCard.focus();
            }
          }
        }
      } else {
        renderProjectsTab();
        syncNotices(store);
      }
    }
  });
}
