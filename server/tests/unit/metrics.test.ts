import assert from 'node:assert/strict';
import { it } from 'node:test';
import { activitySchema } from '../../src/metrics/service.js';

const consentId = 'c0a08a6b-0370-4b6a-9c79-799dbdf435c7';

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

it('accepts only fixed usage codes, random delivery keys and bounded lag buckets', async () => {
  const { eventsSchema, kinds, platforms, isManual } = await import('../../src/metrics/events.js');
  const event = { delivery: consentId, day: '2026-03-01', kind: 'income', platform: 'ios', lag: 0 };
  for (const kind of kinds) for (const platform of platforms) {
    const input = { ...event, kind, platform, lag: isManual(kind) ? 4 : null };
    assert.ok(eventsSchema.safeParse({ generation: consentId, events: [input] }).success);
  }
  for (const patch of [{ delivery: 'device' }, { lag: 5 }, { lag: -1 }, { lag: 1.1 }, { lag: undefined },
    { day: '2026-02-29' }, { day: '2026-03-01T22:00:00Z' }, { email: 'a@b.c' }, { amount: 0 }, { name: 'travel' },
    { note: 'memo' }, { platform: 'iPhone17,2' }, { kind: 'tab_add' }, { kind: 'tab_/fund/secret' }, { owner_id: 'a' }]) {
    assert.equal(eventsSchema.safeParse({ generation: consentId, events: [{ ...event, ...patch }] }).success, false);
  }
  for (const events of [[], [event, event], Array(51).fill(event)]) {
    assert.equal(eventsSchema.safeParse({ generation: consentId, events }).success, false);
  }
});
