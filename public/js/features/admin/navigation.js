import {
  confirmCloseEditorOnTabSwitch,
  confirmSignOutWithUnsavedChanges,
  hasUnsavedProjectChanges
} from './ui/dialogs.js';
import { syncNotices } from './ui/notices.js';
import { handleLogout } from './auth.js';
import { saveSettings as defaultSaveSettings } from '../../shared/api.js';

/**
 * Binds sidebar navigation, sign out, and bottom save bar events.
 *
 * @param {HTMLElement} rootContainer
 * @param {Object} store
 * @param {Object} context
 */
export function bindNavigationEvents(rootContainer, store, context = {}) {
  const saveFn = context.saveSettings || defaultSaveSettings;

  // Sidebar tab buttons
  rootContainer.querySelectorAll('.admin-nav button').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.getAttribute('data-tab');
      const state = store.getState();

      if (!target || target === state.tab) {
        return;
      }

      if (state.deleting) {
        store.notice('Wait until the project deletion completes before switching sections.', true);
        syncNotices(store);
        return;
      }

      if (state.uploading) {
        store.notice('Wait until the active upload completes before switching sections.', true);
        syncNotices(store);
        return;
      }

      if (hasUnsavedProjectChanges(state) && !confirmCloseEditorOnTabSwitch()) {
        return;
      }

      store.setEditor(null);
      if (!state.dirty && state.saveStatus === 'saved' && typeof store.setSaveStatus === 'function') {
        store.setSaveStatus('clean');
      }
      store.setTab(target);
      store.notice('');

      if (typeof context.renderDashboard === 'function') {
        context.renderDashboard();
      }
    });
  });

  // Sign out buttons (desktop sidebar & mobile top utility bar)
  const triggerLogout = async () => {
    const state = store.getState();
    if (state.deleting) {
      store.notice('Wait until the project deletion completes before signing out.', true);
      syncNotices(store);
      return;
    }
    if ((state.dirty || hasUnsavedProjectChanges(state)) && !confirmSignOutWithUnsavedChanges()) {
      return;
    }
    await handleLogout(context);
  };

  rootContainer.querySelector('#sign-out-btn')?.addEventListener('click', triggerLogout);
  rootContainer.querySelector('#mobile-sign-out-btn')?.addEventListener('click', triggerLogout);

  // Save settings action (active in Studio and Packages tabs)
  const triggerSaveSettings = async () => {
    const state = store.getState();
    if (state.busy || !state.dirty) return;

    const startVersion = state.settingsVersion || 0;
    const payloadSnapshot =
      typeof structuredClone === 'function'
        ? structuredClone(state.settings)
        : JSON.parse(JSON.stringify(state.settings));

    store.setBusy(true);
    if (typeof context.renderDashboard === 'function') {
      context.renderDashboard();
    }

    try {
      await saveFn(payloadSnapshot);
      const latestVersion = store.getState().settingsVersion || 0;
      if (latestVersion === startVersion) {
        if (typeof store.setSaveStatus === 'function') {
          store.setSaveStatus('saved');
        }
        store.setDirty(false);
        store.notice('Studio content saved. Your website now uses these changes.');
      } else {
        if (typeof store.setSaveStatus === 'function') {
          store.setSaveStatus('dirty');
        }
        store.notice('Previous changes saved, but newer edits remain unsaved.');
      }
    } catch (err) {
      if (typeof store.setSaveStatus === 'function') {
        store.setSaveStatus('error');
      }
      store.notice(err.message || 'Could not save settings.', true);
    } finally {
      store.setBusy(false);
      if (typeof context.renderDashboard === 'function') {
        context.renderDashboard();
      }
    }
  };

  rootContainer.querySelector('#save-settings-btn')?.addEventListener('click', triggerSaveSettings);
  rootContainer.querySelector('#save-settings-secondary-btn')?.addEventListener('click', triggerSaveSettings);
}
