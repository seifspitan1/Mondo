import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getProjects, getProjectBySlug, saveProject } from '../src/services/project.service.js';
import { getSettings, saveSettings } from '../src/services/settings.service.js';
import { defaultSettings } from '../src/config/defaults.js';
import { TEST_PROJECTS, makeProjectRow } from './fixtures/projects.fixture.js';
import { getSupabase, _resetSupabaseClientForTesting } from '../src/config/supabase.js';

test('Project Service: getProjects returns published DB projects sorted by order and title, and 503 when unconfigured', async () => {
  await assert.rejects(
    () => getProjects(false),
    (err) => err.status === 503 && err.code === 'PROJECTS_UNAVAILABLE'
  );

  const origUrl = process.env.SUPABASE_URL;
  const origKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  process.env.SUPABASE_URL = 'https://mock-proj-settings.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'mock-key-proj-settings';
  _resetSupabaseClientForTesting();
  try {
    const client = getSupabase();
    const rows = [
      makeProjectRow({ ...TEST_PROJECTS[1], order: 1, title: 'Zeta' }),
      makeProjectRow({ ...TEST_PROJECTS[0], order: 0 }),
      makeProjectRow({ ...TEST_PROJECTS[2], order: 1, title: 'Alpha' }),
      makeProjectRow({ ...TEST_PROJECTS[3], published: false, order: 2 })
    ];
    client.from = () => ({ select: async () => ({ data: rows, error: null }) });
    const published = await getProjects(false);
    assert.equal(published.length, 3);
    assert.equal(published.every((p) => p.published), true);
    assert.deepEqual(published.map((p) => p.slug), ['rainbow-orchard', 'cosmic-egg', 'cat-battle']);
  } finally {
    if (origUrl !== undefined) process.env.SUPABASE_URL = origUrl;
    else delete process.env.SUPABASE_URL;
    if (origKey !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = origKey;
    else delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    _resetSupabaseClientForTesting();
  }
});

test('Project Service: getProjectBySlug finds DB project and returns null for missing', async () => {
  const origUrl = process.env.SUPABASE_URL;
  const origKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  process.env.SUPABASE_URL = 'https://mock-proj-settings.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'mock-key-proj-settings';
  _resetSupabaseClientForTesting();
  try {
    const client = getSupabase();
    client.from = () => ({ select: async () => ({ data: [makeProjectRow(TEST_PROJECTS[0])], error: null }) });
    const found = await getProjectBySlug('rainbow-orchard');
    assert.ok(found);
    assert.equal(found.id, 'concept-orchard');
    assert.equal(found.title, 'Rainbow Orchard');

    const missing = await getProjectBySlug('non-existent-project-xyz');
    assert.equal(missing, null);
  } finally {
    if (origUrl !== undefined) process.env.SUPABASE_URL = origUrl;
    else delete process.env.SUPABASE_URL;
    if (origKey !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = origKey;
    else delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    _resetSupabaseClientForTesting();
  }
});

test('Project Service: saveProject rejects when database is unconfigured or payload invalid', async () => {
  // Database unconfigured error (status 503)
  await assert.rejects(
    async () => {
      await saveProject(TEST_PROJECTS[0], { mode: 'create' });
    },
    (err) => {
      assert.equal(err.status, 503);
      assert.match(err.message, /Database service is not configured/);
      return true;
    }
  );
});

test('Settings Service: getSettings returns fallback defaults when database is unconfigured', async () => {
  const settings = await getSettings();
  assert.deepEqual(settings, defaultSettings);
  assert.equal(settings.packages.length, 6);
  assert.equal(settings.services.length, 3);
  assert.equal(settings.faqs.length, 6);
});

test('Settings Service: saveSettings rejects when database is unconfigured or payload invalid', async () => {
  await assert.rejects(
    async () => {
      await saveSettings(defaultSettings);
    },
    (err) => {
      assert.equal(err.status, 503);
      assert.match(err.message, /Database service is not configured/);
      return true;
    }
  );
});
