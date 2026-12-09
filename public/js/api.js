/**
 * MONDO Frontend API Client
 * Root compatibility entry point re-exporting from shared module.
 */

export {
  loadPublicContent,
  track,
  adminLogin,
  checkSession,
  adminLogout,
  saveProject,
  saveSettings,
  uploadMedia
} from './shared/api.js';
