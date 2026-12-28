import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeAsyncStorage, flush } from './helpers/harness.mjs';
import { setupImu } from './helpers/imuProvider.mjs';

const clockTime = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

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
  assert.equal(app.alert().visible, false, 'recovery must not block the screen with a modal');
  assert.deepEqual(app.calls.toasts, [], 'a push notification, not an in-app message');
  assert.equal(app.calls.saved.length, 1);
  assert.equal(app.calls.saved[0].title, "your s'it has been saved");
  assert.equal(app.calls.saved[0].body,
    `s'up was closed, so your s'it from ${clockTime(record.startedAt)} ended at ${clockTime(record.savedAt)}. it's been saved.`);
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
  assert.deepEqual(app.calls.toasts, []);
  assert.equal(app.calls.saved.length, 1);
  assert.equal(app.calls.saved[0].title, "your s'quat has been saved");
  assert.match(app.calls.saved[0].body, new RegExp(`from ${clockTime(session.startedAt)} ended at ${clockTime(session.savedAt)}`));
  assert.equal(app.calls.squatSave[0].savedAt, session.savedAt, 'saved with its last save as the end, not the reopen time');
  assert.equal(app.calls.squatSave[0].completed, true);
});

const FULL_SIT_RECORD = (now) => ({ sessionId: 'old-session', userId: 'user-1', startedAt: now - 120000,
  savedAt: now - 30000, watchdogFiresAt: now + 60000, shs: 80, cpl: 5, shsSum: 8000, shsTicks: 100, minShs: 60,
  maxCpl: 12, upperSumScoreMs: 450000, upperSumMs: 5000, gapMs: 10000,
  stateTotals: { upright: 60000, slouched: 20000 }, interventionFired: false });

test('closing the app mid-s’it and reopening it completes the session with its last totals, ended at its last save', async () => {
  const now = new Date(2026, 10, 13, 9, 0).getTime();
  const record = FULL_SIT_RECORD(now);
  const storage = fakeAsyncStorage({ sup_active_session_v1: JSON.stringify(record) });
  const app = setupImu({ storage, autoDesk: false });
  await flush(); app.rerender(); await flush();
  assert.deepEqual(app.calls.orphaned, ['old-session']);
  const final = app.calls.orphanFinal[0];
  assert.equal(final.endedAtMs, record.savedAt, 'ends at the last save, not now');
  assert.equal(final.aggregates.totalDurationMs, 120000 - 30000 - 10000, 'started→last save, minus disconnected time');
  assert.equal(final.aggregates.avgShs, 80);
  assert.equal(final.aggregates.minShs, 60);
  assert.equal(final.aggregates.maxCpl, 12);
  assert.equal(final.aggregates.avgInstantScore, 90);
  assert.deepEqual(final.aggregates.stateTotals, record.stateTotals);
  assert.deepEqual(app.calls.rebuild, [['user-1', '2026-11-13']]);
  assert.ok(app.calls.xp.some(([uid, day]) => uid === 'user-1' && day === '2026-11-13'), 'XP counts the session');
  assert.equal(app.calls.saved.length, 1, 'one push notification, replacing the "session ended" one');
  assert.match(app.calls.saved[0].body, new RegExp(`ended at ${clockTime(record.savedAt)}`));
  assert.equal(storage.store.has('sup_active_session_v1'), false);
});

test('opening the app after a background relaunch with no s’pot data completes the s’it session', async () => {
  const now = new Date(2026, 10, 13, 9, 0).getTime();
  const record = FULL_SIT_RECORD(now);
  const storage = fakeAsyncStorage({ sup_active_session_v1: JSON.stringify(record) });
  const app = setupImu({ storage, autoDesk: false, appState: 'background' });
  await flush(); app.rerender();
  assert.equal(app.ctx().activeMode, 'desk', 'waiting for the s’pots in the background');
  assert.deepEqual(app.calls.orphaned, []);

  app.active();
  await flush(); app.rerender();
  assert.deepEqual(app.calls.orphaned, ['old-session']);
  assert.equal(app.calls.orphanFinal[0].endedAtMs, record.savedAt);
  assert.equal(app.ctx().activeMode, null);
  assert.equal(app.calls.saved.length, 1);
  assert.match(app.calls.saved[0].body, new RegExp(`your s'it from ${clockTime(record.startedAt)} ended at ${clockTime(record.savedAt)}`));
  app.clock.advance(120000); await flush();
  assert.deepEqual(app.calls.orphaned, ['old-session'], 'not closed a second time by the timer');
});

test('iPhone: opening s’up by tapping it ("inactive" at launch) ends the s’it at its last save, never carries it on', async () => {
  const now = new Date(2026, 10, 13, 9, 0).getTime();
  const record = FULL_SIT_RECORD(now);
  const storage = fakeAsyncStorage({ sup_active_session_v1: JSON.stringify(record) });
  const app = setupImu({ storage, autoDesk: false, appState: 'inactive' });
  await flush(); app.rerender(); await flush();
  assert.deepEqual(app.calls.orphaned, ['old-session']);
  assert.equal(app.calls.orphanFinal[0].endedAtMs, record.savedAt, 'ends at the last save, not the reopen time');
  assert.equal(app.ctx().activeMode, null);
  assert.equal(app.calls.saved.length, 1, 'push notification sent');
  // The s'pots reconnect and stream: nothing carries the old session on.
  app.connected('top'); app.connected('bottom');
  app.stream(5000);
  await flush();
  assert.deepEqual(app.calls.orphaned, ['old-session']);
  assert.equal(app.calls.start.length, 0, 'no session runs until the user picks a mode');
});

test('iPhone: s’pot data arriving after the user opened the app does not carry on a session from a background relaunch', async () => {
  const now = new Date(2026, 10, 13, 9, 0).getTime();
  const record = FULL_SIT_RECORD(now);
  const storage = fakeAsyncStorage({ sup_active_session_v1: JSON.stringify(record) });
  const app = setupImu({ storage, autoDesk: false, appState: 'background' });
  await flush(); app.rerender();
  assert.equal(app.ctx().activeMode, 'desk');
  // The app came to the front but its "active" event was missed.
  app.setAppState('active');
  app.connected('top'); app.connected('bottom');
  app.stream(2000);
  await flush(); app.rerender();
  assert.deepEqual(app.calls.orphaned, ['old-session']);
  assert.equal(app.calls.orphanFinal[0].endedAtMs, record.savedAt);
  assert.equal(app.ctx().activeMode, null, 'not carried on');
  assert.equal(app.calls.saved.length, 1);
});

test('Android: swiping s’up away mid-s’it ends and saves it at that moment, with one push notification', async () => {
  const app = setupImu({ platform: 'android' });
  await flush();
  app.connected('top'); app.connected('bottom');
  app.stream(30000);
  await flush();
  const startedAt = app.ctx().sessionStartTimeMs;
  const closedAt = app.clock.Date.now();
  app.appClosed();
  await flush(); app.rerender();
  assert.equal(app.calls.end.length, 1, 'session ended');
  assert.equal(app.calls.end[0].id, 'sess-1');
  assert.ok(Math.abs(app.calls.end[0].agg.totalDurationMs - (closedAt - startedAt)) < 1000, 'tracked up to the close');
  assert.equal(app.ctx().activeMode, null);
  assert.equal(app.calls.saved.length, 1);
  assert.equal(app.calls.saved[0].title, "your s'it has been saved");
  assert.match(app.calls.saved[0].body, new RegExp(`from ${clockTime(startedAt)} ended at ${clockTime(closedAt)}`));
  app.stream(5000);
  assert.equal(app.calls.start.length, 1, 'no new session from packets still draining in');
});

test('no "app closed" notification is scheduled while tracking; the session is saved on the phone every second', async () => {
  const app = setupImu();
  await flush();
  app.connected('top'); app.connected('bottom');
  app.stream(10000);
  await flush();
  assert.equal(app.calls.watchdog.filter(([action]) => action === 'arm').length, 0);
  const rec = JSON.parse(app.storage.store.get('sup_active_session_v1'));
  assert.ok(app.clock.Date.now() - rec.savedAt <= 1100, 'last save at most ~1s old');
});

test('going to the background saves the session on the phone at that moment', async () => {
  const app = setupImu();
  await flush();
  app.connected('top'); app.connected('bottom');
  app.stream(10500);
  await flush();
  app.background();
  await flush();
  const rec = JSON.parse(app.storage.store.get('sup_active_session_v1'));
  assert.equal(rec.savedAt, app.clock.Date.now());
});

test('ending a s’it forgets it on the phone only once the completed save reached Supabase', async () => {
  const app = setupImu();
  await flush();
  app.connected('top'); app.connected('bottom');
  app.stream(10000);
  await flush();
  assert.ok(app.storage.store.has('sup_active_session_v1'));
  app.ctx().disconnectAll();
  await flush();
  assert.equal(app.calls.end.length, 1);
  assert.equal(app.storage.store.has('sup_active_session_v1'), false);
});

test('if the completed save of a s’it fails (app closed right then), the next launch still completes it', async () => {
  const storage = fakeAsyncStorage();
  const first = setupImu({ storage, endFails: true });
  await flush();
  first.connected('top'); first.connected('bottom');
  first.stream(10000);
  await flush();
  first.ctx().disconnectAll();
  await flush();
  const rec = JSON.parse(storage.store.get('sup_active_session_v1'));
  assert.equal(rec.sessionId, 'sess-1', 'kept on the phone');

  const second = setupImu({ storage });
  second.clock.set(first.clock.Date.now() + 60000);
  await flush(); second.rerender(); await flush();
  assert.deepEqual(second.calls.orphaned, ['sess-1']);
  assert.equal(second.calls.orphanFinal[0].endedAtMs, rec.savedAt);
  assert.equal(storage.store.has('sup_active_session_v1'), false);
});

test('Android: closing from recent apps keeps the tracking service up until the final save is done', async () => {
  const app = setupImu({ platform: 'android' });
  await flush();
  app.connected('top'); app.connected('bottom');
  app.stream(10000);
  await flush(); app.rerender();
  const stopsBefore = app.calls.tracking.filter(([a]) => a === 'stop').length;
  app.appClosed();
  await flush(); app.rerender();
  assert.equal(app.calls.end.length, 1, 'final save sent right away');
  assert.equal(app.calls.tracking.filter(([a]) => a === 'stop').length, stopsBefore, 'service still up while saving');
  app.clock.advance(5000);
  await flush(); app.rerender();
  assert.equal(app.calls.tracking.filter(([a]) => a === 'stop').length, stopsBefore + 1, 'then stopped');
});
