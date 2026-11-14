import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recordEvent, getActivityMetrics } from '../src/services/activity.service.js';

test('Activity Service: recordEvent validates event types strictly', async () => {
  // Allowed types
  const r1 = await recordEvent('project_open', 'cat-battle');
  assert.equal(r1.ok, true);

  const r2 = await recordEvent('trailer_play', 'dragon-escape');
  assert.equal(r2.ok, true);

  const r3 = await recordEvent('form_start', '');
  assert.equal(r3.ok, true);

  // Rejects invalid types with 400
  await assert.rejects(
    async () => {
      await recordEvent('unknown_event_type', 'slug');
    },
    (err) => {
      assert.equal(err.status, 400);
      assert.match(err.message, /Invalid event payload/);
      return true;
    }
  );

  // Rejects manufactured enquiry_submitted
  await assert.rejects(
    async () => {
      await recordEvent('enquiry_submitted', '');
    },
    (err) => {
      assert.equal(err.status, 400);
      return true;
    }
  );
});

test('Activity Service: getActivityMetrics throws controlled 503 when unconfigured', async () => {
  await assert.rejects(
    async () => {
      await getActivityMetrics();
    },
    (err) => {
      assert.equal(err.status, 503);
      assert.match(err.message, /Database service is not configured/);
      return true;
    }
  );
});
