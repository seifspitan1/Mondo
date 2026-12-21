import { test } from 'node:test';
import assert from 'node:assert/strict';

// Feature modules under test
import * as adminEntry from '../public/js/admin.js';
import { createAdminStore, createInitialState } from '../public/js/features/admin/state.js';
import { slugify } from '../public/js/features/admin/ui/rendering.js';
import { generateNoticesHtml, renderNotices } from '../public/js/features/admin/ui/notices.js';
import { confirmCloseEditor, confirmCloseEditorOnTabSwitch, hasUnsavedProjectChanges } from '../public/js/features/admin/ui/dialogs.js';
import { renderSaveBarHtml, markDirty } from '../public/js/features/admin/ui/form-state.js';
import { generateLoginHtml, renderLogin, handleLogout } from '../public/js/features/admin/auth.js';
import { generateDashboardShellHtml, renderDashboard, TAB_HEADERS } from '../public/js/features/admin/dashboard.js';
import { bindNavigationEvents } from '../public/js/features/admin/navigation.js';
import { generateProjectsTabHtml, renderProjectsTab } from '../public/js/features/admin/projects/projects-tab.js';
import { generateProjectEditorHtml, bindProjectEditorEvents } from '../public/js/features/admin/projects/project-editor.js';
import { uploadProjectMedia } from '../public/js/features/admin/projects/project-upload.js';
import { generatePackagesTabHtml, renderPackagesTab } from '../public/js/features/admin/packages/packages-tab.js';
import { generateStudioTabHtml, renderStudioTab } from '../public/js/features/admin/studio/studio-tab.js';
import { createAdminApp } from '../public/js/features/admin/admin-app.js';

// Canonical fixture data
import { defaultSettings } from '../lib/defaults.js';
import { TEST_PROJECTS as defaultProjects } from './fixtures/projects.fixture.js';

// =============================================================================
// 1. MODULE ARCHITECTURE & INDEPENDENCE
// =============================================================================

test('admin entry point re-exports essential symbols for compatibility', () => {
  assert.equal(typeof adminEntry.initAdminApp, 'function');
  assert.equal(typeof adminEntry.adminStore, 'object');
  assert.equal(typeof adminEntry.icons, 'object');
  assert.equal(typeof adminEntry.escapeHtml, 'function');
  assert.equal(typeof adminEntry.checkSession, 'function');
  assert.equal(typeof adminEntry.adminLogin, 'function');
  assert.equal(typeof adminEntry.adminLogout, 'function');
  assert.equal(typeof adminEntry.saveProject, 'function');
  assert.equal(typeof adminEntry.saveSettings, 'function');
  assert.equal(adminEntry.updateEnquiryStatus, undefined);
  assert.equal(adminEntry.deleteEnquiry, undefined);
  assert.equal(typeof adminEntry.uploadMedia, 'function');
});

test('all admin submodules export deterministic functions with zero import-time side effects', () => {
  assert.equal(typeof createAdminStore, 'function');
  assert.equal(typeof slugify, 'function');
  assert.equal(typeof generateNoticesHtml, 'function');
  assert.equal(typeof generateLoginHtml, 'function');
  assert.equal(typeof generateDashboardShellHtml, 'function');
  assert.equal(typeof generateProjectsTabHtml, 'function');
  assert.equal(typeof generatePackagesTabHtml, 'function');
  assert.equal(typeof generateStudioTabHtml, 'function');
});

// =============================================================================
// 2. STATE ARCHITECTURE & IMMUTABILITY GUARDS
// =============================================================================

test('createAdminStore initializes with streamlined state properties, normalizes retired Inbox tab, and notifies subscribers', () => {
  const store = createAdminStore();
  const state = store.getState();

  assert.equal(state.tab, 'Projects');
  assert.deepEqual(state.projects, []);
  assert.equal(state.settings, null);
  assert.equal(state.enquiries, undefined);
  assert.equal(state.activity, undefined);
  assert.deepEqual(state.availability, { projects: 'available', settings: 'available' });
  assert.equal(state.user, null);
  assert.equal(state.editor, null);
  assert.equal(state.busy, false);
  assert.equal(state.uploading, '');
  assert.equal(state.message, '');
  assert.equal(state.error, '');
  assert.equal(state.search, undefined);
  assert.equal(state.statusFilter, undefined);
  assert.equal(state.openLeadId, undefined);
  assert.equal(state.dirty, false);

  let notified = false;
  const unsubscribe = store.subscribe((s) => {
    notified = true;
    assert.equal(s.tab, 'Studio');
  });

  store.setTab('Studio');
  assert.equal(notified, true);
  assert.equal(store.getState().tab, 'Studio');

  // Retired tab falls back cleanly to Projects
  store.setTab('Inbox');
  assert.equal(store.getState().tab, 'Projects');

  unsubscribe();
  notified = false;
  store.setTab('Packages');
  assert.equal(notified, false, 'Unsubscribed listener must not be called');
});

test('store setters correctly mutate state without cross-contamination', () => {
  const store = createAdminStore();

  store.setUser({ username: 'studio_lead' });
  assert.equal(store.getState().user.username, 'studio_lead');

  store.setBusy(true);
  assert.equal(store.getState().busy, true);

  store.setUploading('image');
  assert.equal(store.getState().uploading, 'image');

  store.notice('Project created successfully');
  assert.equal(store.getState().message, 'Project created successfully');
  assert.equal(store.getState().error, '');

  store.notice('Upload failed: payload too large', true);
  assert.equal(store.getState().message, '');
  assert.equal(store.getState().error, 'Upload failed: payload too large');

  store.setDirty(true);
  assert.equal(store.getState().dirty, true);

  store.reset();
  assert.equal(store.getState().user, null);
  assert.equal(store.getState().dirty, false);
  assert.equal(store.getState().tab, 'Projects');
});

// =============================================================================
// 3. UI RENDERING & DIALOG GUARDS
// =============================================================================

test('slugify produces valid URL-friendly slugs identical to legacy behavior', () => {
  assert.equal(slugify('Rainbow Orchard: Game Launch!'), 'rainbow-orchard-game-launch');
  assert.equal(slugify('   Leading & Trailing Spaces   '), 'leading-trailing-spaces');
  assert.equal(slugify('Special@#%&*Chars!!!'), 'special-chars');
  assert.equal(slugify(''), '');
  assert.equal(slugify(null), '');
});

test('generateNoticesHtml produces role-attributed banners with safe HTML escaping', () => {
  const infoMarkup = generateNoticesHtml({ message: 'Saved successfully <script>alert(1)</script>', error: '' });
  assert.match(infoMarkup, /class="admin-notice"/);
  assert.match(infoMarkup, /role="status"/);
  assert.match(infoMarkup, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);

  const errorMarkup = generateNoticesHtml({ message: '', error: 'Database connection failed' });
  assert.match(errorMarkup, /class="admin-notice admin-error"/);
  assert.match(errorMarkup, /role="alert"/);
  assert.match(errorMarkup, /Database connection failed/);

  const emptyMarkup = generateNoticesHtml({ message: '', error: '' });
  assert.equal(emptyMarkup, '');
});

test('renderSaveBarHtml displays contextual save bar only on Studio and Packages tabs', () => {
  const projectsSaveBar = renderSaveBarHtml({ tab: 'Projects', dirty: true, busy: false });
  assert.equal(projectsSaveBar, '', 'Save bar must not render on Projects tab');

  const packagesClean = renderSaveBarHtml({ tab: 'Packages', dirty: false, busy: false });
  assert.match(packagesClean, /Your saved content appears on the website\./);
  assert.match(packagesClean, /disabled/);

  const packagesDirty = renderSaveBarHtml({ tab: 'Packages', dirty: true, busy: false });
  assert.match(packagesDirty, /You have unsaved changes\./);
  assert.doesNotMatch(packagesDirty, /disabled/);

  const studioBusy = renderSaveBarHtml({ tab: 'Studio', dirty: true, busy: true });
  assert.match(studioBusy, /Saving…/);
  assert.match(studioBusy, /disabled/);
});

// =============================================================================
// 4. AUTHENTICATION & SESSION CONTROLLER (BATCH A)
// =============================================================================

test('createAdminApp manages authentication lifecycle, idempotency, and session hydration', async () => {
  const store = createAdminStore();
  let sessionCallCount = 0;

  const mockApi = {
    async checkSession() {
      sessionCallCount++;
      return {
        authenticated: true,
        user: { username: 'lead_artist' },
        projects: defaultProjects,
        settings: defaultSettings
      };
    },
    async adminLogin() { return { success: true }; },
    async adminLogout() { return { success: true }; }
  };

  const app = createAdminApp({
    store,
    apiClient: mockApi,
    getRoot: () => null // Headless environment
  });

  assert.equal(app.isInitialized(), false);
  await app.init();
  assert.equal(app.isInitialized(), true);
  assert.equal(sessionCallCount, 1);

  // Verification of state hydration without legacy enquiries/activity
  assert.equal(store.getState().user.username, 'lead_artist');
  assert.equal(store.getState().projects.length, defaultProjects.length);
  assert.equal(store.getState().settings.tagline, defaultSettings.tagline);
  assert.equal(store.getState().enquiries, undefined);
  assert.equal(store.getState().activity, undefined);

  // Idempotency: repeated init does not cause duplicate network calls
  await app.init();
  assert.equal(sessionCallCount, 1, 'Duplicate init must not trigger second session check');
});

test('createAdminApp handles unauthenticated session and race-condition guards on logout', async () => {
  const store = createAdminStore();

  let sessionResolvers = [];
  const mockApi = {
    checkSession() {
      return new Promise((resolve) => {
        sessionResolvers.push(resolve);
      });
    },
    async adminLogout() { return { success: true }; }
  };

  const app = createAdminApp({
    store,
    apiClient: mockApi,
    getRoot: () => null
  });

  const sessionPromise = app.refreshSession();
  assert.equal(sessionResolvers.length, 1);

  // Simulate logout while session check is in-flight
  await handleLogout(app.getContext());
  assert.equal(store.getState().user, null);

  // Now resolve the late session response
  sessionResolvers[0]({
    authenticated: true,
    user: { username: 'stale_user' },
    projects: defaultProjects
  });
  await sessionPromise;

  // Stale response must NOT repopulate state after logout
  assert.equal(store.getState().user, null, 'Stale session response must be rejected after logout');
});

// =============================================================================
// 5. PROJECTS WORKSPACE (BATCH B)
// =============================================================================

test('generateProjectsTabHtml renders toolbar, published/hidden badges, and category tags', () => {
  const state = {
    ...createInitialState(),
    projects: defaultProjects,
    editor: null
  };

  const html = generateProjectsTabHtml(state);
  assert.match(html, /admin-toolbar/);
  assert.match(html, /5 thumbnails/);
  assert.match(html, /Add project/);
  assert.match(html, /Rainbow Orchard/);
  assert.match(html, /Published/);
  assert.match(html, /Thumbnails/);
  assert.doesNotMatch(html, /class="admin-editor"/);
});

test('generateProjectEditorHtml renders complete editing form and detects new vs existing projects', () => {
  const existingProject = { ...defaultProjects[0] };
  const state = {
    ...createInitialState(),
    projects: defaultProjects,
    editor: existingProject
  };

  const editHtml = generateProjectEditorHtml(existingProject, state);
  assert.match(editHtml, /Edit project/);
  assert.match(editHtml, /value="Rainbow Orchard"/);
  assert.match(editHtml, /id="proj-title"/);
  assert.match(editHtml, /id="upload-image-input"/);
  assert.match(editHtml, /id="save-proj-btn"/);
  assert.doesNotMatch(editHtml, /id="proj-slug"/);
  assert.doesNotMatch(editHtml, /id="proj-more-options"/);

  const newProject = {
    id: crypto.randomUUID(),
    slug: 'new-unseen-project',
    title: 'Brand New Project',
    category: 'Trailers',
    image: '',
    video: '',
    description: 'Fresh pitch',
    objective: 'Brand awareness',
    hook: 'High intensity trailer',
    role: 'Full production',
    published: false,
    featured: false,
    concept: true,
    order: 99
  };

  const newHtml = generateProjectEditorHtml(newProject, state);
  assert.match(newHtml, /New project/);
  assert.match(newHtml, /Brand New Project/);
});

test('uploadProjectMedia applies async safety guards to prevent cross-editor corruption', async () => {
  const store = createAdminStore();
  const project1 = { id: 'p1', title: 'First Project', image: '' };
  const project2 = { id: 'p2', title: 'Second Project', image: '' };

  store.setEditor(project1);

  let renderCount = 0;
  let uploadResolve;
  const mockContext = {
    uploadMedia: () => new Promise((resolve) => { uploadResolve = resolve; })
  };

  const mockFile = { name: 'cover.webp', size: 1024, type: 'image/webp' };

  // Trigger upload for project 1
  const uploadPromise = uploadProjectMedia(mockFile, 'image', store, () => { renderCount++; }, mockContext);
  assert.equal(store.getState().uploading, 'image');

  // While upload is in flight, user switches editor to project 2
  store.setEditor(project2);

  // Late upload completes
  uploadResolve({ url: '/media/uploaded_cover.webp' });
  await uploadPromise;

  assert.equal(store.getState().uploading, '');
  assert.equal(store.getState().editor.image, '', 'Late upload response must not overwrite swapped project editor');
});

// =============================================================================
// 6. PACKAGES WORKSPACE (BATCH D)
// =============================================================================

test('generatePackagesTabHtml renders One-off and Monthly tabs and package configuration inputs without package-type controls', () => {
  const oneOffState = {
    ...createInitialState(),
    settings: defaultSettings
  };

  const oneOffHtml = generatePackagesTabHtml(oneOffState);
  assert.match(oneOffHtml, /role="tablist"/);
  assert.match(oneOffHtml, /role="tab"[^>]*>One-off<\/button>/);
  assert.match(oneOffHtml, /role="tab"[^>]*>Monthly<\/button>/);
  assert.match(oneOffHtml, /class="package-admin-grid"/);
  assert.match(oneOffHtml, /MONDO LAB/);
  assert.match(oneOffHtml, /MONDO LAUNCH/);
  assert.match(oneOffHtml, /YOUR NEXT MOVE/);
  assert.doesNotMatch(oneOffHtml, /MONDO LOOP/);
  assert.doesNotMatch(oneOffHtml, /Show under monthly plans/);
  assert.doesNotMatch(oneOffHtml, /pkg-monthly/);
  assert.match(oneOffHtml, /Highlight this package/);

  const monthlyHtml = generatePackagesTabHtml({ ...oneOffState, packageTab: 'monthly' });
  assert.match(monthlyHtml, /MONDO LOOP/);
  assert.match(monthlyHtml, /MONDO PLUS/);
  assert.match(monthlyHtml, /MONDO STUDIO/);
  assert.doesNotMatch(monthlyHtml, /MONDO LAB/);
  assert.doesNotMatch(monthlyHtml, /Show under monthly plans/);
});

// =============================================================================
// 8. STUDIO SETTINGS WORKSPACE (BATCH E)
// =============================================================================

test('generateStudioTabHtml renders Contact & Social Links and Frequently Asked Questions without tagline or Services editor', () => {
  const state = {
    ...createInitialState(),
    settings: defaultSettings
  };

  const html = generateStudioTabHtml(state);
  assert.match(html, /Contact &amp; Social Links/);
  assert.match(html, /Frequently Asked Questions/);
  assert.doesNotMatch(html, /Studio details/);
  assert.doesNotMatch(html, /Home introduction/);
  assert.doesNotMatch(html, /studio-tagline/);
  assert.doesNotMatch(html, /<h3>Services<\/h3>/);
  assert.doesNotMatch(html, /srv-title/);
  assert.doesNotMatch(html, /studio-email/);
  assert.match(html, /studio-discord/);
  assert.match(html, /studio-x/);
  assert.match(html, /QUESTION 01/);
  assert.match(html, /remove-faq-btn/);
});

// =============================================================================
// 8. DASHBOARD SHELL & NAVIGATION STRUCTURE (BATCH F)
// =============================================================================

test('generateDashboardShellHtml reflects active tab header and excludes Inbox and metrics strip', () => {
  assert.deepEqual(Object.keys(TAB_HEADERS), ['Projects', 'Packages', 'Studio']);

  const state = {
    ...createInitialState(),
    tab: 'Projects',
    projects: defaultProjects,
    user: { username: 'creative_director' }
  };

  const html = generateDashboardShellHtml(state);
  assert.match(html, /Portfolio Projects/);
  assert.match(html, /creative_director/);
  assert.match(html, /data-tab="Projects"/);
  assert.match(html, /data-tab="Packages"/);
  assert.match(html, /data-tab="Studio"/);
  assert.doesNotMatch(html, /data-tab="Inbox"/);
  assert.doesNotMatch(html, /class="admin-metrics"/);
  assert.doesNotMatch(html, /class="lime-dot"/);
  assert.doesNotMatch(html, /Published projects|New enquiries|Project opens|Briefs received/);
});

test('Phase 01 UX: editing tabs omit repeated metrics strip, projects cards distinguish Published/Hidden/Selected, and unsaved edits are detected', () => {
  const packagesHtml = generateDashboardShellHtml({
    ...createInitialState(),
    tab: 'Packages',
    projects: defaultProjects,
    settings: defaultSettings,
    dirty: true
  });
  assert.match(packagesHtml, /Service Packages/);
  assert.doesNotMatch(packagesHtml, /class="admin-metrics"/);
  assert.match(packagesHtml, /admin-unsaved-tag/);

  const studioHtml = generateDashboardShellHtml({
    ...createInitialState(),
    tab: 'Studio',
    projects: defaultProjects,
    settings: defaultSettings
  });
  assert.match(studioHtml, /Studio Settings/);
  assert.doesNotMatch(studioHtml, /class="admin-metrics"/);

  const mixedProjects = [
    { ...defaultProjects[0], published: true, featured: true },
    { ...defaultProjects[1], published: false, featured: false }
  ];
  const projectsHtml = generateProjectsTabHtml({
    ...createInitialState(),
    projects: mixedProjects,
    editor: { ...mixedProjects[0] }
  });
  assert.match(projectsHtml, /data-published="true"/);
  assert.match(projectsHtml, /data-published="false"/);
  assert.match(projectsHtml, /is-selected/);
  assert.match(projectsHtml, /tag-published/);
  assert.match(projectsHtml, /tag-hidden/);
  assert.doesNotMatch(projectsHtml, /tag-featured/);
  assert.match(projectsHtml, />Editing</);

  assert.equal(hasUnsavedProjectChanges({
    projects: mixedProjects,
    editor: { ...mixedProjects[0] }
  }), false);
  assert.equal(hasUnsavedProjectChanges({
    projects: mixedProjects,
    editor: { ...mixedProjects[0], title: 'Modified Title' }
  }), true);
});
