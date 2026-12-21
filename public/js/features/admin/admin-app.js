import { adminStore } from './state.js';
import { renderLogin, renderServerError } from './auth.js';
import { renderDashboard } from './dashboard.js';
import * as defaultApiClient from '../../shared/api.js';
import { deleteProject as defaultDeleteProject } from './projects/project-delete-api.js';
import { saveProject as defaultSaveProject } from './projects/project-save-api.js';
import { reorderProjects as defaultReorderProjects } from './projects/project-reorder-api.js';

/**
 * Factory for creating an Admin Application Controller instance.
 * Allows deterministic isolation in automated tests while running
 * the single production instance in the browser.
 *
 * @param {Object} options
 * @returns {Object}
 */
export function createAdminApp(options = {}) {
  const store = options.store || adminStore;
  const apiClient = options.apiClient || defaultApiClient;
  const getRoot = typeof options.getRoot === 'function'
    ? options.getRoot
    : () => (typeof document !== 'undefined' ? document.getElementById('admin-root') : null);

  let initialized = false;
  let sessionSequence = 0;

  const context = {
    store,
    adminLogin: apiClient.adminLogin,
    adminLogout: apiClient.adminLogout,
    saveProject: options.apiClient?.saveProject || defaultSaveProject,
    deleteProject: options.apiClient?.deleteProject || defaultDeleteProject,
    reorderProjects: options.apiClient?.reorderProjects || defaultReorderProjects,
    checkSession: apiClient.checkSession,
    saveSettings: apiClient.saveSettings,
    uploadMedia: apiClient.uploadMedia,
    requestImageUploadUrl: apiClient.requestImageUploadUrl,
    confirmImageUpload: apiClient.confirmImageUpload,
    refreshSession: () => refreshSession(),
    renderDashboard: () => {
      const root = getRoot();
      if (root) renderDashboard(root, store, context);
    },
    onLoginSuccess: async () => {
      await refreshSession();
    },
    onLogoutSuccess: () => {
      sessionSequence++; // Invalidate any pending session responses
      const root = getRoot();
      if (root) renderLogin(root, '', context);
    }
  };

  /**
   * Refreshes the active authentication session with async race-condition safety.
   */
  async function refreshSession() {
    const currentSeq = ++sessionSequence;
    const root = getRoot();

    try {
      const session = await apiClient.checkSession();

      // Guard: If logout or a newer checkSession occurred in-flight, discard stale response
      if (currentSeq !== sessionSequence) {
        return;
      }

      if (session && session.authenticated) {
        const currentState = store.getState();
        store.setUser(session.user);
        store.setProjects(session.projects || []);
        if (!currentState.dirty || !currentState.settings) {
          store.setSettings(session.settings || null);
        }
        if (session.availability) {
          store.setAvailability(session.availability);
        } else {
          store.setAvailability({
            projects: 'available',
            settings: 'available'
          });
        }

        if (root) {
          renderDashboard(root, store, context);
        }
      } else {
        store.reset();
        if (root) {
          renderLogin(root, '', context);
        }
      }
    } catch (err) {
      if (currentSeq !== sessionSequence) return;

      // DO NOT reset user or clear cookie on server/network failure
      // Provide a clean recoverable server error view with Retry action
      if (root) {
        const hasActiveDashboard = Boolean(root.querySelector('.admin-shell'));
        if (hasActiveDashboard) {
          store.notice(err.message || 'Connection lost. Please retry.', true);
          renderDashboard(root, store, context);
        } else {
          renderServerError(root, err.message, context, () => refreshSession());
        }
      }
    }
  }

  /**
   * Bootstraps the admin application once.
   */
  function init() {
    if (initialized) {
      return;
    }
    initialized = true;
    return refreshSession();
  }

  return {
    init,
    refreshSession,
    getContext: () => context,
    getStore: () => store,
    isInitialized: () => initialized
  };
}

let defaultAppInstance = null;

/**
 * Production bootstrap function invoked by public/js/admin.js.
 */
export function initAdminApp() {
  if (!defaultAppInstance) {
    defaultAppInstance = createAdminApp();
  }
  return defaultAppInstance.init();
}
