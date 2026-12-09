/**
 * MONDO content operations compatibility facade.
 * Re-exports domain operations from cohesive src/services modules.
 */

export {
  getProjects,
  getProjectBySlug,
  saveProject,
  reorderProjects
} from '../src/services/project.service.js';

export {
  getSettings,
  saveSettings
} from '../src/services/settings.service.js';

export {
  recordEvent
} from '../src/services/activity.service.js';
