import { icons } from '../../shared/icons.js';
import { escapeHtml } from '../../shared/dom.js';
import { renderNotices } from './ui/notices.js';
import { renderSaveBarHtml } from './ui/form-state.js';
import { bindNavigationEvents } from './navigation.js';
import { renderProjectsTab } from './projects/projects-tab.js';
import { renderPackagesTab } from './packages/packages-tab.js';
import { renderStudioTab } from './studio/studio-tab.js';

export const TAB_HEADERS = {
  Projects: {
    title: 'Portfolio Projects',
    description: ''
  },
  Packages: {
    title: 'Service Packages',
    description: ''
  },
  Studio: {
    title: 'Studio Settings',
    description: ''
  }
};

/**
 * Generates the full HTML markup for the dashboard authenticated shell.
 * @param {Object} state
 * @returns {string}
 */
export function generateDashboardShellHtml(state) {
  const activeTab = state.tab === 'Packages' || state.tab === 'Studio' ? state.tab : 'Projects';
  const headerMeta = TAB_HEADERS[activeTab] || TAB_HEADERS.Projects;
  const dirtySections = state.dirtySections || {};
  const hasSectionTracking = Boolean(dirtySections.Packages || dirtySections.Studio);
  const isPackagesDirty = hasSectionTracking
    ? Boolean(dirtySections.Packages)
    : Boolean(state.dirty && activeTab === 'Packages');
  const isStudioDirty = hasSectionTracking
    ? Boolean(dirtySections.Studio)
    : Boolean(state.dirty && activeTab === 'Studio');

  return `
    <div class="admin-shell">
      <aside class="admin-sidebar">
        <div class="admin-sidebar-top">
          <a class="brand" href="/" target="_blank" rel="noopener noreferrer" aria-label="MONDO public website">
            <img src="/assets/mondo-mark.webp" alt="MONDO Mark" class="brand-mark" width="28" height="40" />
            <span class="brand-divider" aria-hidden="true"></span>
            <img src="/assets/mondo-wordmark.svg" alt="MONDO" class="brand-wordmark" width="85" height="18" />
          </a>
          <div class="admin-mobile-actions">
            <a class="admin-mobile-link" href="/" target="_blank" rel="noopener noreferrer">Site ${icons.arrowUpRight(12)}</a>
            <button type="button" class="admin-mobile-signout" id="mobile-sign-out-btn">Sign out</button>
          </div>
        </div>
        <p class="eyebrow">THE STUDIO WORKSPACE</p>

        <nav class="admin-nav" aria-label="Studio sections">
          <button type="button" data-tab="Projects" class="${activeTab === 'Projects' ? 'active' : ''}" aria-current="${activeTab === 'Projects' ? 'page' : 'false'}">
            ${icons.folderOpen(16)}
            <span>Projects</span>
          </button>
          <button type="button" data-tab="Packages" class="${activeTab === 'Packages' ? 'active' : ''}" aria-current="${activeTab === 'Packages' ? 'page' : 'false'}">
            ${icons.layers(16)}
            <span>Packages</span>
            ${isPackagesDirty ? '<span class="admin-unsaved-tag">Unsaved</span>' : ''}
          </button>
          <button type="button" data-tab="Studio" class="${activeTab === 'Studio' ? 'active' : ''}" aria-current="${activeTab === 'Studio' ? 'page' : 'false'}">
            ${icons.settings(16)}
            <span>Studio</span>
            ${isStudioDirty ? '<span class="admin-unsaved-tag">Unsaved</span>' : ''}
          </button>
        </nav>

        <div class="admin-sidebar-bottom">
          <div class="admin-user-meta">
            <span class="admin-user-label">Signed in</span>
            <span class="admin-user-name">${escapeHtml(state.user?.username || 'Studio Administrator')}</span>
          </div>
          <a class="admin-sidebar-link" href="/" target="_blank" rel="noopener noreferrer">Open website ${icons.arrowUpRight(13)}</a>
          <button type="button" id="sign-out-btn" class="admin-signout-btn">
            Sign out
          </button>
        </div>
      </aside>

      <main id="main" class="admin-content">
        <header class="admin-header">
          <div class="admin-header-copy">
            <h1>${headerMeta.title}</h1>
            ${headerMeta.description ? `<p>${headerMeta.description}</p>` : ''}
          </div>
        </header>

        <div id="admin-notices"></div>

        ${renderSaveBarHtml(state)}

        <div id="tab-content"></div>

        ${
          activeTab === 'Packages' || activeTab === 'Studio'
            ? `
        <div class="admin-bottom-actions">
          <span class="admin-bottom-note">Saves Packages and Studio settings together.</span>
          <button type="button" class="admin-btn-secondary" id="save-settings-secondary-btn" ${state.busy || !state.dirty ? 'disabled' : ''}>
            ${state.busy ? 'Saving…' : `${icons.save(14)} Save changes`}
          </button>
        </div>`
            : ''
        }
      </main>
    </div>
  `;
}

/**
 * Dispatches tab rendering to the appropriate workspace controller.
 * @param {HTMLElement} tabContent
 * @param {Object} store
 * @param {Object} context
 */
export function renderCurrentTab(tabContent, store, context = {}) {
  if (!tabContent) return;

  const currentTab = store.getState().tab;
  if (currentTab === 'Packages') {
    renderPackagesTab(tabContent, store, context);
  } else if (currentTab === 'Studio') {
    renderStudioTab(tabContent, store, context);
  } else {
    renderProjectsTab(tabContent, store, context);
  }
}

/**
 * Renders the full authenticated admin dashboard.
 * @param {HTMLElement|string} target
 * @param {Object} store
 * @param {Object} context
 */
export function renderDashboard(target, store, context = {}) {
  const container = typeof target === 'string' ? document.getElementById(target) : target;
  if (!container) return;

  const state = store.getState();
  container.innerHTML = generateDashboardShellHtml(state);

  const noticesEl = container.querySelector('#admin-notices');
  if (noticesEl) {
    renderNotices(noticesEl, state);
  }

  const tabContent = container.querySelector('#tab-content');
  renderCurrentTab(tabContent, store, context);

  bindNavigationEvents(container, store, {
    ...context,
    renderDashboard: () => renderDashboard(container, store, context)
  });
}
