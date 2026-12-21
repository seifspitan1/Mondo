import { icons } from '../../../shared/icons.js';
import { escapeHtml } from '../../../shared/dom.js';
import { slugify } from '../ui/rendering.js';
import { confirmCloseEditor, hasUnsavedProjectChanges } from '../ui/dialogs.js';
import { syncNotices } from '../ui/notices.js';
import {
  uploadProjectMedia,
  abortActiveUpload,
  formatUploadProgressCopy,
  getVerifiedImageToken,
  getVerifiedImageTokens,
  clearVerifiedImageToken
} from './project-upload.js';
import {
  checkSession as defaultCheckSession
} from '../../../shared/api.js';
import { saveProject as defaultSaveProject } from './project-save-api.js';
import { deleteProject as defaultDeleteProject } from './project-delete-api.js';

let inFlightDelete = false;

export function resetDeleteLock() {
  inFlightDelete = false;
}

function revokeLocalBlobPreview(url) {
  if (
    typeof url === 'string' &&
    url.startsWith('blob:') &&
    typeof URL !== 'undefined' &&
    typeof URL.revokeObjectURL === 'function'
  ) {
    try {
      URL.revokeObjectURL(url);
    } catch {
      /* ignore */
    }
  }
}

function isProjectMarkedDeleted(state, id) {
  return Boolean(id && Array.isArray(state?.deletedProjectIds) && state.deletedProjectIds.includes(id));
}

function isSameActiveSession(state, capturedUser, capturedResetSeq = 0) {
  if ((state?.sessionResetSeq || 0) !== capturedResetSeq) return false;
  if (capturedUser) {
    return Boolean(state?.user && String(state.user.username || '') === String(capturedUser.username || ''));
  }
  return true;
}

function normalizeComparableProject(project) {
  if (!project || typeof project !== 'object') return null;
  const imageSmall = String(project.imageSmall || '').trim();
  return {
    id: String(project.id || ''),
    slug: String(project.slug || ''),
    title: String(project.title || '').trim(),
    category: String(project.category || ''),
    image: String(project.image || '').trim(),
    imageSmall,
    imageWidth: project.imageWidth ?? null,
    imageHeight: project.imageHeight ?? null,
    imageSmallWidth: imageSmall ? (project.imageSmallWidth ?? null) : null,
    video: String(project.video || '').trim(),
    description: String(project.description || '').trim(),
    objective: String(project.objective || ''),
    hook: String(project.hook || ''),
    role: String(project.role || ''),
    published: Boolean(project.published),
    featured: Boolean(project.featured),
    concept: Boolean(project.concept),
    order: Number(project.order ?? 0)
  };
}

export function canonicalProjectMatches(actual, expected) {
  const a = normalizeComparableProject(actual);
  const b = normalizeComparableProject(expected);
  if (!a || !b) return false;
  return Object.keys(b).every((key) => a[key] === b[key]);
}

function applyDeleteSuccessLocally(store, targetId, capturedUrls = [], noticeMessage = 'Project deleted. Uploaded media was retained.') {
  for (const url of capturedUrls) {
    clearVerifiedImageToken(url);
    revokeLocalBlobPreview(url);
  }
  if (typeof store.recordDeletedProjectId === 'function') {
    store.recordDeletedProjectId(targetId);
  }
  const latestState = store.getState();
  const remaining = (Array.isArray(latestState.projects) ? latestState.projects : []).filter(
    (p) => p && p.id !== targetId
  );
  store.setProjects(remaining);
  if (typeof store.setDeleteConfirmId === 'function') {
    store.setDeleteConfirmId(null);
  }
  if (latestState.editor?.id === targetId) {
    store.setEditor(null);
  }
  store.notice(noticeMessage);
}

function renderDeleteConfirmationHtml(originalProject, state) {
  if (!originalProject || state.deleteConfirmId !== originalProject.id) {
    return '';
  }
  const titleText = originalProject.title || 'Untitled project';
  const hasUnsaved = hasUnsavedProjectChanges(state);
  const isDeleting = Boolean(state.deleting);

  return `
    <div
      class="admin-delete-dialog"
      id="delete-project-dialog"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="delete-project-dialog-title"
      aria-describedby="delete-project-dialog-desc"
      tabindex="-1"
    >
      <h3 id="delete-project-dialog-title">Delete project?</h3>
      <div id="delete-project-dialog-desc">
        <p>This will permanently remove &ldquo;${escapeHtml(titleText)}&rdquo; from your portfolio.</p>
        ${hasUnsaved ? '<p class="admin-delete-dialog-warn">Confirming deletion will discard your unsaved changes.</p>' : ''}
        <p>Uploaded media will be retained.</p>
      </div>
      <div class="admin-delete-dialog-actions">
        <button type="button" class="admin-btn-secondary" id="delete-project-cancel-btn" ${isDeleting ? 'disabled' : ''}>Cancel</button>
        <button type="button" class="admin-btn-danger" id="delete-project-confirm-btn" ${isDeleting ? 'disabled' : ''}>
          ${isDeleting ? 'Deleting…' : `${icons.trash(14)} Delete project`}
        </button>
      </div>
    </div>
  `;
}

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
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 1000 || trimmed.includes('\\')) return false;
  if (trimmed.startsWith('/assets/')) {
    const rest = trimmed.slice('/assets/'.length);
    if (!rest) return false;
    return rest
      .split('/')
      .every((seg) => seg.length > 0 && seg !== '.' && seg !== '..' && /^[a-zA-Z0-9_.-]+$/.test(seg));
  }
  if (trimmed.startsWith('/media/')) {
    const rest = trimmed.slice('/media/'.length);
    return rest.length > 0 && !rest.includes('/') && rest !== '.' && rest !== '..' && /^[a-zA-Z0-9_.-]+$/.test(rest);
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
  const isNew = state.editorMode === 'create' ? true : (state.editorMode === 'update' ? false : !originalProject);
  const coverPreview = getCoverPreviewState(editor.image);
  const hasImage = coverPreview.status === 'ready';
  const isImageUnsaved =
    hasImage &&
    (!originalProject ||
      String(originalProject.image || '') !== String(editor.image || '') ||
      String(originalProject.imageSmall || '') !== String(editor.imageSmall || ''));
  const hasVideo = Boolean(String(editor.video || '').trim());
  const showVideoField = editor.category === 'Trailers' || hasVideo;
  const isUploading = Boolean(state.uploading);
  const isDeleting = Boolean(state.deleting);
  const isReordering = Boolean(state.reordering);
  const isOperationLocked = Boolean(state.busy || isUploading || isReordering || isDeleting);
  const isConfirmOpen = Boolean(originalProject && !isNew && state.deleteConfirmId === originalProject.id);
  const isOptimizingImage = state.uploading === 'image' && state.uploadProgress?.phase === 'optimizing';

  const uploadNotice =
    isOptimizingImage
      ? 'Optimizing image… Wait until upload completes before saving.'
      : state.uploading === 'image'
        ? 'Uploading cover image… Wait until upload completes before saving.'
        : state.uploading === 'video'
          ? 'Uploading trailer video… Wait until upload completes before saving.'
          : '';

  const coverStatusText =
    isOptimizingImage
      ? 'Optimizing image…'
      : state.uploading === 'image'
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
        <button type="button" class="icon-button" id="close-editor-btn" aria-label="Close editor" title="Close editor" ${isDeleting ? 'disabled' : ''}>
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
                ${isOptimizingImage ? 'Optimizing…' : state.uploading === 'image' ? 'Uploading…' : `${icons.upload(13)} ${hasImage ? 'Replace image' : 'Upload image'}`}
                <input type="file" id="upload-image-input" accept="image/jpeg,image/png,image/webp" ${isOperationLocked ? 'disabled' : ''} />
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
          <div class="video-upload-overlay-host" id="video-upload-overlay-host">
            <div class="video-upload-legacy-slot" inert aria-hidden="true">
              <label class="upload-button" id="upload-video-btn" aria-busy="${state.uploading === 'video' ? 'true' : 'false'}" aria-disabled="${isUploading ? 'true' : 'false'}">
                ${state.uploading === 'video' ? 'Uploading…' : `${icons.upload(13)} Upload`}
                <input type="file" id="upload-video-input" accept="video/mp4,video/webm" tabindex="-1" ${isUploading ? 'disabled' : ''} />
              </label>
            </div>
            <div class="video-upload-overlay" id="video-upload-overlay" role="region" aria-label="Direct video upload unavailable">
              <div class="video-upload-overlay-copy">
                <strong class="video-upload-overlay-title">Direct video upload unavailable</strong>
                <p class="video-upload-overlay-desc">Upload your video to Cloudflare R2 and paste its public URL below.</p>
                <span class="video-upload-overlay-path">R2 &gt; Video bucket &gt; Upload &gt; Copy URL</span>
              </div>
              <a
                class="admin-btn-secondary video-upload-r2-link"
                id="open-cloudflare-r2-link"
                href="https://dash.cloudflare.com/"
                target="_blank"
                rel="noopener noreferrer"
              >Open Cloudflare R2 ${icons.arrowUpRight(13)}</a>
            </div>
          </div>
          <div class="upload-row">
            <input id="proj-video" value="${escapeHtml(editor.video)}" placeholder="https://your-domain.com/trailer.mp4" ${state.uploading === 'video' ? 'disabled' : ''} />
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

        <div class="editor-actions${isNew || !originalProject ? '' : ' editor-actions-split'}">
          ${
            isNew || !originalProject
              ? ''
              : `<button type="button" class="admin-btn-danger" id="delete-project-open-btn" aria-expanded="${isConfirmOpen ? 'true' : 'false'}" ${isOperationLocked || isConfirmOpen ? 'disabled' : ''}>
                  ${isDeleting ? 'Deleting…' : `${icons.trash(14)} Delete project`}
                </button>`
          }
          <div class="editor-actions-group">
            <button type="button" class="admin-btn-secondary" id="cancel-editor-btn" ${isDeleting ? 'disabled' : ''}>Cancel</button>
            <button type="submit" class="button button-small" id="save-proj-btn" ${isOperationLocked ? 'disabled' : ''}>
              ${state.busy ? 'Saving…' : isDeleting ? 'Deleting…' : isUploading ? 'Uploading…' : `${icons.save(15)} Save project`}
            </button>
          </div>
        </div>
        ${renderDeleteConfirmationHtml(originalProject, state)}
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
  const deleteFn = context.deleteProject || defaultDeleteProject;
  const reconcileFn = context.checkSession || defaultCheckSession;

  const focusEl = (selector) => {
    const el = container.querySelector(selector);
    if (el && typeof el.focus === 'function') {
      try {
        el.focus({ preventScroll: true });
      } catch {
        el.focus();
      }
    }
  };

  const handleCloseEditor = () => {
    const activeState = store.getState();
    if (inFlightDelete || activeState.deleting) return;
    const closedId = activeState.editor?.id;
    const isExisting = closedId && activeState.projects.some((p) => p.id === closedId);

    if (hasUnsavedProjectChanges(activeState) && !confirmCloseEditor()) {
      return;
    }

    abortActiveUpload();
    clearVerifiedImageToken(activeState.editor?.image);
    clearVerifiedImageToken(activeState.editor?.imageSmall);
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

  // Permanent single-project deletion (existing DB-backed projects only)
  const dismissDeleteDialog = () => {
    const st = store.getState();
    if (inFlightDelete || st.deleting) return;
    if (typeof store.setDeleteConfirmId === 'function') {
      store.setDeleteConfirmId(null);
    }
    renderProjectsTab();
    focusEl('#delete-project-open-btn');
  };

  container.querySelector('#delete-project-open-btn')?.addEventListener('click', () => {
    const st = store.getState();
    if (inFlightDelete || st.deleting || st.busy || st.uploading || st.reordering || !st.editor) return;
    const targetProject = (Array.isArray(st.projects) ? st.projects : []).find((p) => p.id === st.editor.id);
    if (!targetProject) return;
    if (typeof store.setDeleteConfirmId === 'function') {
      store.setDeleteConfirmId(targetProject.id);
    }
    renderProjectsTab();
    focusEl('#delete-project-cancel-btn');
  });

  const deleteDialog = container.querySelector('#delete-project-dialog');
  deleteDialog?.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') {
      if (typeof ev.preventDefault === 'function') ev.preventDefault();
      dismissDeleteDialog();
    }
  });

  container.querySelector('#delete-project-cancel-btn')?.addEventListener('click', dismissDeleteDialog);

  container.querySelector('#delete-project-confirm-btn')?.addEventListener('click', async () => {
    const st = store.getState();
    if (inFlightDelete || st.deleting || st.busy || st.uploading || st.reordering || !st.editor) return;

    const targetProject = (Array.isArray(st.projects) ? st.projects : []).find(
      (p) => p && p.id === st.deleteConfirmId && p.id === st.editor.id
    );
    if (!targetProject) return;

    // Capture immutable identity and preview URLs before starting the async request
    const targetId = targetProject.id;
    const capturedOpenSeq = st.editorOpenSeq || 0;
    const capturedUser = st.user;
    const capturedResetSeq = st.sessionResetSeq || 0;
    const capturedUrls = [
      st.editor.image,
      st.editor.imageSmall,
      targetProject.image,
      targetProject.imageSmall
    ].filter(Boolean);

    inFlightDelete = true;
    store.setDeleting(true);
    store.notice('Deleting project…');
    renderProjectsTab();
    syncNotices(store);

    let deletedConfirmed = false;
    try {
      await deleteFn(targetId);
      if (isSameActiveSession(store.getState(), capturedUser, capturedResetSeq)) {
        deletedConfirmed = true;
        applyDeleteSuccessLocally(store, targetId, capturedUrls);
      }
    } catch (err) {
      const shouldReconcile = Boolean(
        err?.isAmbiguous ||
        err?.isNetworkError ||
        err?.status === 404 ||
        err?.code === 'PROJECT_NOT_FOUND' ||
        err?.code === 'UNEXPECTED_DELETE_RESULT' ||
        err?.code === 'MUTATION_OUTCOME_UNKNOWN'
      );
      if (shouldReconcile) {
        try {
          const session = await reconcileFn();
          const latest = store.getState();
          if (!isSameActiveSession(latest, capturedUser, capturedResetSeq)) {
            return;
          }
          if (session && session.authenticated && Array.isArray(session.projects)) {
            const stillPresent = session.projects.some((p) => p && p.id === targetId);
            if (!stillPresent) {
              deletedConfirmed = true;
              const noticeMsg = err?.status === 404 || err?.code === 'PROJECT_NOT_FOUND'
                ? 'Project is no longer present. Workspace refreshed. Uploaded media was retained.'
                : 'Project deleted. Uploaded media was retained.';
              applyDeleteSuccessLocally(store, targetId, capturedUrls, noticeMsg);
              const afterApply = store.getState();
              const merged = session.projects.filter((p) => p && !isProjectMarkedDeleted(afterApply, p.id));
              store.setProjects(merged);
            } else {
              const merged = session.projects.filter((p) => p && !isProjectMarkedDeleted(latest, p.id));
              store.setProjects(merged);
              if (typeof store.setDeleteConfirmId === 'function') {
                store.setDeleteConfirmId(null);
              }
              store.notice('Deletion did not complete. The project is still saved — you can try again.', true);
            }
          } else {
            if (typeof store.setDeleteConfirmId === 'function') {
              store.setDeleteConfirmId(null);
            }
            store.notice(
              'Could not confirm whether the project was deleted due to a connection issue. Refresh the workspace to verify before retrying.',
              true
            );
          }
        } catch {
          if (!isSameActiveSession(store.getState(), capturedUser, capturedResetSeq)) {
            return;
          }
          if (typeof store.setDeleteConfirmId === 'function') {
            store.setDeleteConfirmId(null);
          }
          store.notice(
            'Could not confirm whether the project was deleted due to a connection issue. Refresh the workspace to verify before retrying.',
            true
          );
        }
      } else {
        if (!isSameActiveSession(store.getState(), capturedUser, capturedResetSeq)) {
          return;
        }
        if (typeof store.setDeleteConfirmId === 'function') {
          store.setDeleteConfirmId(null);
        }
        store.notice(err?.message || 'Could not delete the project.', true);
      }
    } finally {
      inFlightDelete = false;
      store.setDeleting(false);
      if (!isSameActiveSession(store.getState(), capturedUser, capturedResetSeq)) {
        return;
      }
      if (deletedConfirmed && typeof context.renderDashboard === 'function') {
        context.renderDashboard();
        if (typeof document !== 'undefined') {
          const addBtn = document.querySelector('#add-project-btn');
          if (addBtn && typeof addBtn.focus === 'function') {
            try {
              addBtn.focus({ preventScroll: true });
            } catch {
              addBtn.focus();
            }
          }
        }
      } else {
        renderProjectsTab();
        syncNotices(store);
        if ((store.getState().editorOpenSeq || 0) === capturedOpenSeq) {
          focusEl('#delete-project-open-btn');
        }
      }
    }
  });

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

  // UI-only drag-and-drop guard on the temporary video upload overlay
  const videoOverlayHost = container.querySelector('#video-upload-overlay-host');
  if (videoOverlayHost) {
    const blockDragDrop = (ev) => {
      if (typeof ev?.preventDefault === 'function') ev.preventDefault();
      if (typeof ev?.stopPropagation === 'function') ev.stopPropagation();
    };
    videoOverlayHost.addEventListener('dragenter', blockDragDrop);
    videoOverlayHost.addEventListener('dragover', blockDragDrop);
    videoOverlayHost.addEventListener('drop', blockDragDrop);
  }

  // Save project form submission
  container.querySelector('#project-form')?.addEventListener('submit', async (ev) => {
    ev.preventDefault();

    const state = store.getState();
    if (state.busy || state.uploading || state.deleting || state.reordering || inFlightDelete || !state.editor) return;

    if (isProjectMarkedDeleted(state, state.editor.id)) {
      store.setEditor(null);
      store.notice('This project was already deleted and cannot be saved.', true);
      renderProjectsTab();
      syncNotices(store);
      return;
    }

    const saveTargetId = state.editor.id;
    const saveOpenSeq = state.editorOpenSeq || 0;
    const capturedUser = state.user;
    const capturedResetSeq = state.sessionResetSeq || 0;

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
    // Explicit mutation intent captured from editor lifecycle; NEVER flips 'update' -> 'create'
    const mutationMode =
      state.editorMode === 'create' || state.editorMode === 'update'
        ? state.editorMode
        : (existingRecord ? 'update' : 'create');

    if (existingRecord) {
      store.updateEditor({ slug: existingRecord.slug });
    } else if (mutationMode === 'create' && !String(state.editor.slug || '').trim()) {
      store.updateEditor({
        slug: generateUniqueProjectSlug(state.editor.title, state.projects, state.editor.id)
      });
    }

    store.setBusy(true);
    renderProjectsTab();

    let savedProject = null;
    let intendedPayload = null;
    try {
      const currentEditor = store.getState().editor;
      const savePayload = { ...currentEditor };
      if (Object.prototype.hasOwnProperty.call(savePayload, 'mode')) {
        delete savePayload.mode;
      }
      if (!String(savePayload.imageSmall || '').trim()) {
        savePayload.imageSmall = '';
        delete savePayload.imageSmallWidth;
      }
      intendedPayload = savePayload;
      const mediaVerificationToken = getVerifiedImageToken(savePayload.image);
      const mediaVerificationTokens = getVerifiedImageTokens(
        [savePayload.image, savePayload.imageSmall].filter(Boolean)
      );
      const saveOpts = { mode: mutationMode };
      if (mediaVerificationToken) {
        saveOpts.mediaVerificationToken = mediaVerificationToken;
      }
      if (Object.keys(mediaVerificationTokens).length > 0) {
        saveOpts.mediaVerificationTokens = mediaVerificationTokens;
      }
      const res = await saveFn(savePayload, saveOpts);
      savedProject = res.project;
      clearVerifiedImageToken(savedProject.image);
      clearVerifiedImageToken(savedProject.imageSmall);

      const postSaveState = store.getState();
      if (
        !isSameActiveSession(postSaveState, capturedUser, capturedResetSeq) ||
        isProjectMarkedDeleted(postSaveState, saveTargetId) ||
        isProjectMarkedDeleted(postSaveState, savedProject.id) ||
        (postSaveState.editorOpenSeq || 0) !== saveOpenSeq
      ) {
        savedProject = null;
        return;
      }

      if (mutationMode === 'create' && typeof store.setEditorMode === 'function') {
        store.setEditorMode('update');
      }

      const currentProjects = postSaveState.projects;
      const updatedList = [...currentProjects.filter((p) => p.id !== savedProject.id), savedProject].sort(
        (a, b) => Number(a.order ?? 0) - Number(b.order ?? 0) || String(a.title || '').localeCompare(String(b.title || ''))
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
      const shouldReconcile = Boolean(
        err?.isAmbiguous ||
        err?.isNetworkError ||
        err?.code === 'MUTATION_OUTCOME_UNKNOWN' ||
        err?.code === 'UNEXPECTED_INSERT_RESULT' ||
        err?.code === 'UNEXPECTED_UPDATE_RESULT'
      );
      if (shouldReconcile) {
        try {
          const session = await reconcileFn();
          const latestSt = store.getState();
          if (!isSameActiveSession(latestSt, capturedUser, capturedResetSeq)) {
            return;
          }
          if (session && session.authenticated && Array.isArray(session.projects)) {
            const safeList = session.projects.filter((p) => p && !isProjectMarkedDeleted(latestSt, p.id));
            store.setProjects(safeList);
            const isSameEditor = (latestSt.editorOpenSeq || 0) === saveOpenSeq && latestSt.editor?.id === saveTargetId;
            const authoritativeMatch = safeList.find((p) => p && p.id === saveTargetId) || null;
            if (mutationMode === 'create') {
              if (authoritativeMatch) {
                if (canonicalProjectMatches(authoritativeMatch, intendedPayload)) {
                  if (isSameEditor) {
                    if (typeof store.setEditorMode === 'function') store.setEditorMode('update');
                    savedProject = authoritativeMatch;
                    clearVerifiedImageToken(authoritativeMatch.image);
                    clearVerifiedImageToken(authoritativeMatch.imageSmall);
                    store.setEditor(null);
                    store.notice('Project saved and confirmed.');
                  }
                } else {
                  store.notice(
                    'A project with this ID already exists with different data. Refresh and review before retrying.',
                    true
                  );
                }
              } else {
                store.notice(
                  'The project was not created. Your draft is still open — you can try saving again.',
                  true
                );
              }
            } else {
              if (!authoritativeMatch) {
                store.notice('This project no longer exists. Refresh your project list before continuing.', true);
              } else if (canonicalProjectMatches(authoritativeMatch, intendedPayload)) {
                if (isSameEditor) {
                  savedProject = authoritativeMatch;
                  clearVerifiedImageToken(authoritativeMatch.image);
                  clearVerifiedImageToken(authoritativeMatch.imageSmall);
                  store.setEditor(null);
                  store.notice('Project saved and confirmed.');
                }
              } else {
                store.notice(
                  'Could not confirm whether your latest changes were saved. Review the current saved project before retrying.',
                  true
                );
              }
            }
          } else {
            store.notice(
              'Could not confirm whether your changes were saved due to a connection issue. Refresh the workspace before retrying.',
              true
            );
          }
        } catch {
          if (!isSameActiveSession(store.getState(), capturedUser, capturedResetSeq)) {
            return;
          }
          store.notice(
            'Could not confirm whether your changes were saved due to a connection issue. Refresh the workspace before retrying.',
            true
          );
        }
      } else if (mutationMode === 'update' && (err?.status === 404 || err?.code === 'PROJECT_NOT_FOUND')) {
        if (isSameActiveSession(store.getState(), capturedUser, capturedResetSeq)) {
          store.notice('This project no longer exists. Refresh your project list before continuing.', true);
        }
      } else if (isSameActiveSession(store.getState(), capturedUser, capturedResetSeq)) {
        store.notice(err.message || 'Could not save the project.', true);
      }
    } finally {
      store.setBusy(false);
      if (!isSameActiveSession(store.getState(), capturedUser, capturedResetSeq)) {
        return;
      }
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
