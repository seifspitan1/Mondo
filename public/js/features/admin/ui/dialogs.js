/**
 * MONDO Admin Dialog & Confirmation Guards
 * Encapsulates modal confirmations for consistent behavior and test mocking.
 */

export function confirmCloseEditor() {
  if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
    return window.confirm('Close this project without saving?');
  }
  return true;
}

export function confirmCloseEditorOnTabSwitch() {
  if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
    return window.confirm('Close this project editor without saving your changes?');
  }
  return true;
}

export function confirmSignOutWithUnsavedChanges() {
  if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
    return window.confirm('You have unsaved changes. Sign out and discard them?');
  }
  return true;
}

const EDITABLE_PROJECT_FIELDS = [
  'title',
  'slug',
  'category',
  'order',
  'image',
  'imageSmall',
  'imageWidth',
  'imageHeight',
  'imageSmallWidth',
  'video',
  'description',
  'objective',
  'hook',
  'role',
  'published',
  'featured',
  'concept'
];

const DEFAULT_NEW_ROLE = 'Creative direction · GFX';
const BOOLEAN_PROJECT_FIELDS = new Set(['published', 'featured', 'concept']);

/**
 * Checks whether the currently open project editor has unsaved modifications
 * compared to the stored project (or non-empty/non-default fields for a new draft).
 *
 * @param {Object} state
 * @returns {boolean}
 */
export function hasUnsavedProjectChanges(state) {
  const editor = state?.editor;
  if (!editor) return false;

  const projects = Array.isArray(state?.projects) ? state.projects : [];
  const original = projects.find((p) => p.id === editor.id);

  if (!original) {
    const defaultCategory = state?.projectCategoryTab === 'Trailers' ? 'Trailers' : 'Thumbnails';
    return Boolean(
      editor.title ||
      editor.slug ||
      editor.image ||
      editor.imageSmall ||
      editor.video ||
      editor.description ||
      editor.objective ||
      editor.hook ||
      editor.published ||
      editor.featured ||
      editor.concept ||
      (editor.category && editor.category !== defaultCategory) ||
      (Boolean(editor.role) && editor.role !== DEFAULT_NEW_ROLE)
    );
  }

  return EDITABLE_PROJECT_FIELDS.some((field) => {
    if (BOOLEAN_PROJECT_FIELDS.has(field)) {
      return Boolean(editor[field]) !== Boolean(original[field]);
    }
    if (field === 'order') {
      return Number(editor.order ?? 0) !== Number(original.order ?? 0);
    }
    return String(editor[field] ?? '') !== String(original[field] ?? '');
  });
}
