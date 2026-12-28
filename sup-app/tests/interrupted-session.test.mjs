import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeAsyncStorage, flush } from './helpers/harness.mjs';
import { setupImu } from './helpers/imuProvider.mjs';

test('foreground relaunch recovers an interrupted s’it immediately, before the watchdog deadline', async () => {
  const now = new Date(2026, 10, 13, 9, 0).getTime();
  const record = { sessionId: 'old-session', userId: 'user-1', startedAt: now - 60000,
    savedAt: now - 1000, watchdogFiresAt: now + 60000, cpl: 5, stateTotals: { upright: 50000 } };
  const storage = fakeAsyncStorage({ sup_active_session_v1: JSON.stringify(record) });
  const app = setupImu({ storage, autoDesk: false });
  await flush(); app.rerender(); await flush();
  assert.deepEqual(app.calls.orphaned, ['old-session']);
  assert.equal(app.ctx().activeMode, null);
  assert.equal(app.ctx().recoveredDeskSession.startedAt, record.startedAt);
  assert.equal(app.ctx().recoveredDeskSession.stateTotals.upright, 50000);
  assert.ok(app.calls.watchdog.some(([action]) => action === 'disarm'));
  assert.equal(app.alert().visible, false, 'recovery must not block the screen with a modal');
  assert.match(app.calls.toasts[0].message, /interrupted/);
});

test('s’quat recovery reports the interruption without opening a blocking modal', async () => {
  const now = new Date(2026, 10, 13, 9, 0).getTime();
  const day = new Date(now); day.setHours(0, 0, 0, 0);
  const end = new Date(day); end.setDate(end.getDate() + 1);
  const session = { id: '12345678-1234-4234-8234-123456789abc', userId: 'user-1',
    startedAt: now - 60000, savedAt: now - 1000, totalDurationMs: 50000,
    squatCount: 1, formCounts: { upright: 1 }, completed: false,
    date: '2026-11-13', dayStart: day.toISOString(), dayEnd: end.toISOString() };
  const storage = fakeAsyncStorage({ 'sup_squat_outbox_v1:user-1': JSON.stringify({
    version: 1, entries: [{ session, dirty: false }],
  }) });
  const app = setupImu({ storage, autoDesk: false });
  await flush(); app.rerender(); await flush(); app.rerender();
  assert.equal(app.alert().visible, false);
  assert.match(app.calls.toasts[0].message, /interrupted/);
  assert.equal(app.calls.squatSave[0].completed, true);
});
