import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recordEvent } from '../src/services/activity.service.js';

test('Activity Service: recordEvent validates active event types strictly and rejects retired form events', async () => {
  // Allowed types
  const r1 = await recordEvent('project_open', 'cat-battle');
  assert.equal(r1.ok, true);

  const r2 = await recordEvent('trailer_play', 'dragon-escape');
  assert.equal(r2.ok, true);

  // Rejects retired form_start event type with 400
  await assert.rejects(
    async () => {
      await recordEvent('form_start', '');
    },
    (err) => {
      assert.equal(err.status, 400);
      assert.match(err.message, /Invalid event payload/);
      return true;
    }
  );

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

  // Rejects retired/manufactured enquiry_submitted with 400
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
