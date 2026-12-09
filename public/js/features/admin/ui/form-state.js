import { icons } from '../../../shared/icons.js';

/**
 * Derives static save-bar display state metadata from current admin state.
 * @param {Object} state
 * @returns {{ key: 'clean'|'dirty'|'saving'|'saved'|'error', badge: string, label: string, buttonDisabled: boolean }}
 */
export function resolveSaveStateMeta(state) {
  if (state.busy) {
    return {
      key: 'saving',
      badge: 'Saving',
      label: 'Saving… Updating website settings.',
      buttonDisabled: true
    };
  }
  if (state.dirty) {
    if (state.saveStatus === 'error') {
      return {
        key: 'error',
        badge: 'Save failed',
        label: 'Save failed. Your unsaved changes are still in place — try saving again.',
        buttonDisabled: false
      };
    }
    return {
      key: 'dirty',
      badge: 'Unsaved changes',
      label: 'You have unsaved changes.',
      buttonDisabled: false
    };
  }
  if (state.saveStatus === 'saved') {
    return {
      key: 'saved',
      badge: 'Saved successfully',
      label: 'Saved successfully. Your saved content appears on the website.',
      buttonDisabled: true
    };
  }
  return {
    key: 'clean',
    badge: 'All changes saved',
    label: 'Your saved content appears on the website.',
    buttonDisabled: true
  };
}

/**
 * Generates HTML for the non-overlapping settings save bar.
 * Active for Studio and Packages tabs.
 * @param {Object} state
 * @returns {string}
 */
export function renderSaveBarHtml(state) {
  if (state.tab !== 'Studio' && state.tab !== 'Packages') {
    return '';
  }

  const dirtySections = Object.entries(state.dirtySections || {})
    .filter(([, isDirty]) => Boolean(isDirty))
    .map(([name]) => name);
  const meta = resolveSaveStateMeta(state);

  return `
    <div class="admin-save-bar" id="admin-save-bar" data-dirty="${state.dirty ? 'true' : 'false'}" data-save-state="${meta.key}" data-dirty-sections="${dirtySections.join(',')}">
      <div class="save-bar-status">
        <span class="save-status-pill" id="save-status-pill">${meta.badge}</span>
        <span id="save-bar-label">${meta.label}</span>
      </div>
      <button type="button" class="button button-small" id="save-settings-btn" ${meta.buttonDisabled ? 'disabled' : ''}>
        ${state.busy ? 'Saving…' : `${icons.save(14)} Save changes`}
      </button>
    </div>
  `;
}

/**
 * Updates existing save bar elements and section nav dirty badges directly in the DOM
 * without re-rendering form inputs, preserving active focus and caret position.
 * @param {Object} store
 * @param {string} [section]
 */
export function markDirty(store, section) {
  const targetSection = section || store.getState().tab;
  if (typeof store.markSectionDirty === 'function') {
    store.markSectionDirty(targetSection);
  } else {
    store.setDirty(true);
  }

  if (typeof document === 'undefined') return;

  const currentSections = Object.entries(store.getState().dirtySections || {})
    .filter(([, isDirty]) => Boolean(isDirty))
    .map(([name]) => name);

  const bar = document.querySelector('.admin-save-bar');
  if (bar) {
    bar.setAttribute('data-dirty', 'true');
    bar.setAttribute('data-save-state', 'dirty');
    bar.setAttribute('data-dirty-sections', currentSections.join(','));
  }
  const pill = document.getElementById('save-status-pill');
  if (pill) {
    pill.textContent = 'Unsaved changes';
  }
  const btn = document.getElementById('save-settings-btn');
  if (btn) {
    btn.removeAttribute('disabled');
  }
  const secondaryBtn = document.getElementById('save-settings-secondary-btn');
  if (secondaryBtn) {
    secondaryBtn.removeAttribute('disabled');
  }
  const label = document.getElementById('save-bar-label') || document.querySelector('.admin-save-bar span:last-child');
  if (label) {
    label.textContent = 'You have unsaved changes.';
  }

  if (targetSection === 'Packages' || targetSection === 'Studio') {
    const navBtn = document.querySelector(`.admin-nav button[data-tab="${targetSection}"]`);
    if (navBtn && !navBtn.querySelector('.admin-unsaved-tag') && typeof document.createElement === 'function') {
      const tag = document.createElement('span');
      tag.className = 'admin-unsaved-tag';
      tag.textContent = 'Unsaved';
      navBtn.appendChild(tag);
    }
  }
}
