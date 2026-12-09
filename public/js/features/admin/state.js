/**
 * MONDO Admin State Store
 * Clean, predictable state container with explicit updater operations.
 */

const VALID_TABS = new Set(['Projects', 'Packages', 'Studio']);
const VALID_PROJECT_CATEGORY_TABS = new Set(['Thumbnails', 'Trailers']);

export function normalizeAdminTab(tab) {
  return VALID_TABS.has(tab) ? tab : 'Projects';
}

export function normalizeProjectCategoryTab(category) {
  return VALID_PROJECT_CATEGORY_TABS.has(category) ? category : 'Thumbnails';
}

export function createInitialState() {
  return {
    tab: 'Projects',
    projectCategoryTab: 'Thumbnails',
    packageTab: 'one-off',
    projects: [],
    settings: null,
    availability: {
      projects: 'available',
      settings: 'available'
    },
    user: null,
    editor: null,
    busy: false,
    reordering: false,
    uploading: '',
    uploadProgress: null,
    message: '',
    error: '',
    dirty: false,
    dirtySections: {
      Packages: false,
      Studio: false
    },
    saveStatus: 'clean',
    settingsVersion: 0
  };
}

export function createAdminStore(initialState = {}) {
  const base = createInitialState();
  let state = {
    ...base,
    ...initialState,
    tab: normalizeAdminTab(initialState?.tab ?? base.tab),
    projectCategoryTab: normalizeProjectCategoryTab(initialState?.projectCategoryTab ?? base.projectCategoryTab)
  };

  const listeners = new Set();

  function notify() {
    for (const listener of listeners) {
      try {
        listener(state);
      } catch (err) {
        console.error('State listener error:', err);
      }
    }
  }

  return {
    getState() {
      return state;
    },

    setState(partial) {
      const next = typeof partial === 'function' ? partial(state) : partial;
      state = { ...state, ...next };
      notify();
      return state;
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    setTab(tab) {
      state.tab = normalizeAdminTab(tab);
      notify();
    },

    setProjectCategoryTab(category) {
      state.projectCategoryTab = normalizeProjectCategoryTab(category);
      notify();
    },

    setPackageTab(packageTab) {
      state.packageTab = packageTab === 'monthly' ? 'monthly' : 'one-off';
      notify();
    },

    setUser(user) {
      state.user = user;
      notify();
    },

    setProjects(projects) {
      state.projects = Array.isArray(projects) ? projects : [];
      notify();
    },

    setSettings(settings) {
      state.settings = settings;
      notify();
    },

    setAvailability(availability) {
      state.availability = {
        projects: availability?.projects || 'available',
        settings: availability?.settings || 'available'
      };
      notify();
    },

    setEditor(editor) {
      state.editor = editor ? { ...editor } : null;
      if (!editor) {
        state.uploadProgress = null;
      }
      notify();
    },

    updateEditor(patch) {
      if (!state.editor) return;
      state.editor = { ...state.editor, ...patch };
      notify();
    },

    setBusy(busy) {
      state.busy = Boolean(busy);
      notify();
    },

    setReordering(reordering) {
      state.reordering = Boolean(reordering);
      notify();
    },

    setUploading(uploading) {
      state.uploading = uploading || '';
      notify();
    },

    setUploadProgress(uploadProgress) {
      state.uploadProgress = uploadProgress ? { ...uploadProgress } : null;
      notify();
    },

    notice(msg, isErr = false) {
      state.message = isErr ? '' : (msg || '');
      state.error = isErr ? (msg || '') : '';
      notify();
    },

    setDirty(dirty, section = null) {
      if (!dirty) {
        if (section === 'Packages' || section === 'Studio') {
          state.dirtySections = { ...state.dirtySections, [section]: false };
          state.dirty = Boolean(state.dirtySections.Packages || state.dirtySections.Studio);
        } else {
          state.dirtySections = { Packages: false, Studio: false };
          state.dirty = false;
        }
        if (!state.dirty && state.saveStatus !== 'saved') {
          state.saveStatus = 'clean';
        }
      } else {
        if (section === 'Packages' || section === 'Studio') {
          state.dirtySections = { ...state.dirtySections, [section]: true };
        }
        state.dirty = true;
        state.saveStatus = 'dirty';
        state.settingsVersion = (state.settingsVersion || 0) + 1;
      }
      notify();
    },

    markSectionDirty(section) {
      if (section === 'Packages' || section === 'Studio') {
        state.dirtySections = { ...state.dirtySections, [section]: true };
      }
      state.dirty = true;
      state.saveStatus = 'dirty';
      state.settingsVersion = (state.settingsVersion || 0) + 1;
      notify();
    },

    setSaveStatus(saveStatus) {
      state.saveStatus = saveStatus || 'clean';
      notify();
    },

    reset() {
      state = createInitialState();
      notify();
    }
  };
}

export const adminStore = createAdminStore();
