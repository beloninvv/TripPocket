import assert from 'node:assert/strict';
import { it } from 'node:test';
import { activitySchema, consentSchema } from '../../src/metrics/service.js';

const consentId = 'c0a08a6b-0370-4b6a-9c79-799dbdf435c7';

it('requires explicit boolean consent without account, tracking or personal fields', () => {
  for (const enabled of [false, true]) assert.deepEqual(consentSchema.parse({ enabled }), { enabled });
  for (const invalid of [{}, { enabled: 1 }, { enabled: 'true' }, { enabled: null },
    { enabled: true, owner_id: 'a' }, { enabled: false, email: 'demo@example.com' }]) {
    assert.equal(consentSchema.safeParse(invalid).success, false);
  }
});

it('limits activity to an opaque consent UUID and one to ninety exact calendar days', () => {
  const valid = { consentId, days: ['2024-02-29'] };
  assert.deepEqual(activitySchema.parse(valid), valid);
  assert.ok(activitySchema.safeParse({ consentId, days: Array(90).fill('2026-01-01') }).success);
  for (const day of ['2026-02-29', '2026-13-01', '2026-04-31', '2026-1-01', '2026-01-01T10:00:00Z',
    ' 2026-01-01', null, 1700000000000, { day: '2026-01-01' }]) {
    assert.equal(activitySchema.safeParse({ consentId, days: [day] }).success, false);
  }
  for (const patch of [{ consentId: 'owner' }, { days: [] }, { days: Array(91).fill('2026-01-01') },
    { name: 'Example' }, { email: 'demo@example.com' }, { amount: 100 }, { note: 'Example' }, { spent_at: 1700000000000 }]) {
    assert.equal(activitySchema.safeParse({ ...valid, ...patch }).success, false);
  }
});
