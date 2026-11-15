/**
 * MONDO Admin Panel — Entry Point
 * Orchestrates Admin bootstrap, session management, and feature controllers.
 */

import { initAdminApp } from './features/admin/admin-app.js';
import { adminStore } from './features/admin/state.js';
import { icons as sharedIcons } from './shared/icons.js';
import { adminIcons } from './features/admin/admin-icons.js';

const icons = {
  ...sharedIcons,
  ...adminIcons
};
import {
  checkSession,
  adminLogin,
  adminLogout,
  saveProject,
  saveSettings,
  updateEnquiryStatus,
  deleteEnquiry,
  uploadMedia
} from './shared/api.js';
import { escapeHtml } from './shared/dom.js';
import { renderServerError, generateServerErrorHtml } from './features/admin/auth.js';

export {
  initAdminApp,
  adminStore,
  icons,
  checkSession,
  adminLogin,
  adminLogout,
  saveProject,
  saveSettings,
  updateEnquiryStatus,
  deleteEnquiry,
  uploadMedia,
  escapeHtml,
  renderServerError,
  generateServerErrorHtml
};

// Automatic bootstrap on DOM ready
if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => initAdminApp());
  } else {
    initAdminApp();
  }
}
