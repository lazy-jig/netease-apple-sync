import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeNextRunAt,
  evaluateScheduleTick,
  nextRetryState,
  normalizeScheduleConfig,
} from '../src/services/scheduler.js';

test('normalizeScheduleConfig clamps invalid values and defaults cleanly', () => {
  const cfg = normalizeScheduleConfig({ enabled: true, hour: 99, minute: -5, retentionMode: 'bogus' });
  assert.equal(cfg.hour, 23);
  assert.equal(cfg.minute, 0);
  assert.equal(cfg.retentionMode, 'archive_daily');
  assert.equal(cfg.catchUpOnStart, true);
});

test('evaluateScheduleTick triggers scheduled run once per day after target time', () => {
  const schedule = { enabled: true, hour: 6, minute: 30, catchUpOnStart: true };
  // 06:29 Asia/Shanghai (22:29 UTC previous day) -> should NOT trigger
  const before = new Date('2026-12-13T22:29:00Z');
  assert.equal(evaluateScheduleTick({ now: before, schedule, lastScheduledDate: '2026-12-13', timeZone: 'Asia/Shanghai' }).shouldRun, false);

  // 06:30 Asia/Shanghai (22:30 UTC previous day) -> SHOULD trigger
  const atTime = new Date('2026-12-13T22:30:00Z');
  const res = evaluateScheduleTick({ now: atTime, schedule, lastScheduledDate: '2026-12-13', timeZone: 'Asia/Shanghai' });
  assert.equal(res.shouldRun, true);
  assert.equal(res.reason, 'scheduled');
  assert.equal(res.dateStr, '2026-12-14');

  // Already ran today -> should NOT trigger again
  assert.equal(evaluateScheduleTick({ now: atTime, schedule, lastScheduledDate: '2026-12-14', timeZone: 'Asia/Shanghai' }).shouldRun, false);
});

test('startup catch-up respects catchUpOnStart flag', () => {
  const scheduleOn = { enabled: true, hour: 6, minute: 30, catchUpOnStart: true };
  const scheduleOff = { enabled: true, hour: 6, minute: 30, catchUpOnStart: false };
  const morning = new Date('2026-12-14T01:00:00Z'); // 09:00 Shanghai

  const r1 = evaluateScheduleTick({ now: morning, schedule: scheduleOn, lastScheduledDate: '2026-12-13', isStartup: true, timeZone: 'Asia/Shanghai' });
  assert.equal(r1.shouldRun, true);
  assert.equal(r1.reason, 'startup-catchup');

  const r2 = evaluateScheduleTick({ now: morning, schedule: scheduleOff, lastScheduledDate: '2026-12-13', isStartup: true, timeZone: 'Asia/Shanghai' });
  assert.equal(r2.shouldRun, false);
});

test('retry backoff caps at 3 attempts and triggers when nextAt is reached', () => {
  const t0 = new Date('2026-12-14T00:00:00Z');
  const r1 = nextRetryState('2026-12-14', null, t0);
  const r2 = nextRetryState('2026-12-14', r1, t0);
  const r3 = nextRetryState('2026-12-14', r2, t0);
  const r4 = nextRetryState('2026-12-14', r3, t0);
  assert.equal(r1.attempt, 1);
  assert.equal(r2.attempt, 2);
  assert.equal(r3.attempt, 3);
  assert.equal(r4, null);

  const schedule = { enabled: true, hour: 6, minute: 30 };
  const afterBackoff = new Date(Date.parse(r1.nextAt) + 1000);
  const tick = evaluateScheduleTick({ now: afterBackoff, schedule, lastScheduledDate: '2026-12-14', retryState: r1, timeZone: 'Asia/Shanghai' });
  assert.equal(tick.shouldRun, true);
  assert.equal(tick.reason, 'retry-1');
});

test('computeNextRunAt returns null when paused and next slot when enabled', () => {
  assert.equal(computeNextRunAt(new Date('2026-12-14T00:00:00Z'), { enabled: false }), null);
  // 09:00 Shanghai -> next 06:30 is tomorrow 2026-12-15 06:30 Shanghai (= 2026-12-14T22:30:00.000Z)
  const nextIso = computeNextRunAt(new Date('2026-12-14T01:00:00Z'), { enabled: true, hour: 6, minute: 30 }, '', 'Asia/Shanghai');
  assert.equal(nextIso, '2026-12-14T22:30:00.000Z');
});
