// s'troll (walk mode) session lifecycle through the real IMUProvider — the
// walking counterpart of imu-session.test.mjs: row created on start, saved
// every 20s and on backgrounding, ended + day rebuilt, resumed after a
// relaunch, closed if too late, ended when data stalls, disconnect prompt.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fakeAsyncStorage, flush, imuPacket } from './helpers/harness.mjs';
import { setupImu } from './helpers/imuProvider.mjs';

const SEC = 1000;

// Walk calibration: standing barely moves the bottom s'pot, walking shakes it
// (|accel| std dev ≈ 0.4 g with the packets below) — threshold ≈ 0.155 g.
const WALK_BASELINE = {
  standingNeutral: { topPitch: 0, topRoll: 0, bottomPitch: 0, bottomRoll: 0 },
  walkingNeutral:  { topPitch: 0, topRoll: 0, bottomPitch: 0, bottomRoll: 0 },
  maxForwardDeg: 20, maxBackwardDeg: 10, maxRightDeg: 12, maxLeftDeg: 12,
  sagittalSign: -1, lateralSign: 1,
  stillMotionG: 0.01, walkingMotionG: 0.3,
  capturedAt: '2026-11-01T00:00:00Z',
};

const calibratedStorage = () =>
  fakeAsyncStorage({ sup_walk_baseline_v2: JSON.stringify(WALK_BASELINE) });

async function strolling(storage = calibratedStorage()) {
  const s = setupImu({ autoDesk: false, storage });
  await flush();
  s.connected('top'); s.connected('bottom');
  s.ctx().startMode('walk');
  s.rerender(); // React re-renders right away in the app; the harness needs a nudge
  await flush();
  return s;
}

/** 10 Hz packets for `ms`; walking alternates the vertical accel like footsteps. */
function walk(s, ms, { walking = true } = {}) {
  for (let t = 0, i = 0; t < ms; t += 100, i++) {
    const az = walking ? (i % 2 ? 1.4 : 0.6) : 1;
    s.onData('top', imuPacket({ az }));
    s.onData('bottom', imuPacket({ az }));
    s.clock.advance(100);
  }
  s.rerender();
}

test('starting s\'troll creates one stroll_sessions row, not an s\'it session', async () => {
  const s = await strolling();
  assert.equal(s.calls.strollStart.length, 1);
  assert.equal(s.calls.strollStart[0].uid, 'user-1');
  walk(s, 3 * SEC);
  await flush();
  assert.equal(s.calls.start.length, 0, 'no posture_sessions row');
});

test('walking is counted and saved every 20s, then ended and the day rebuilt', async () => {
  const s = await strolling();
  walk(s, 25 * SEC);
  await flush();
  assert.ok(s.calls.strollSnapshot.length >= 1, 'snapshot at 20s');
  const snap = s.calls.strollSnapshot.at(-1);
  assert.equal(snap.id, 'stroll-1');
  assert.ok(snap.agg.walkingMs > 10 * SEC, `walking counted (${snap.agg.walkingMs})`);

  walk(s, 3 * SEC, { walking: false });
  s.ctx().endMode();
  s.rerender();
  await flush();
  assert.equal(s.ctx().activeMode, null);
  assert.equal(s.calls.strollEnd.length, 1);
  const { id, agg } = s.calls.strollEnd[0];
  assert.equal(id, 'stroll-1');
  assert.ok(agg.walkingMs > 20 * SEC, `walking ${agg.walkingMs}`);
  assert.ok(agg.standingMs > 0, 'standing still counted separately');
  assert.equal(agg.totalDurationMs, agg.walkingMs + agg.standingMs);
  assert.ok((agg.stateTotals.upright ?? 0) > 0, 'walking form recorded');
  assert.ok(agg.avgInstantScore > 0, 'average score filled in');

  s.clock.advance(5 * SEC);
  await flush();
  assert.deepEqual(s.calls.strollRebuild, [['user-1', '2026-11-13']]);
  assert.deepEqual(s.calls.xp, [['user-1', '2026-11-13']], 'that day’s XP synced after the rebuild');
});

test('backgrounding (e.g. screen off) saves the s\'troll but does not end it', async () => {
  const s = await strolling();
  walk(s, 5 * SEC);
  await flush();
  const before = s.calls.strollSnapshot.length;
  s.background();
  await flush();
  assert.equal(s.calls.strollSnapshot.length, before + 1);
  assert.equal(s.calls.strollEnd.length, 0);
  walk(s, 3 * SEC); // packets keep it counting in the background
  assert.equal(s.ctx().activeMode, 'walk');
});

test('s\'troll keeps the tracking service / live activity running', async () => {
  const s = await strolling();
  s.rerender();
  const starts = s.calls.tracking.filter(([kind]) => kind === 'start');
  assert.ok(starts.length >= 1);
  assert.equal(starts[0][2], "starting your s'troll…");
  s.ctx().endMode();
  s.rerender();
  assert.deepEqual(s.calls.tracking.at(-1), ['stop']);
});

test('a relaunch carries on the same s\'troll with its totals', async () => {
  const storage = calibratedStorage();
  const first = await strolling(storage);
  walk(first, 25 * SEC);
  await flush();
  const walkedBefore = JSON.parse(storage.store.get('sup_active_stroll_v1')).walkingMs;
  assert.ok(walkedBefore > 0);

  // The app is killed and relaunched (same phone storage).
  const second = setupImu({ autoDesk: false, storage });
  second.clock.set(first.clock.Date.now());
  await flush();
  second.rerender();
  assert.equal(second.ctx().activeMode, 'walk', 'resumed straight into s\'troll');
  assert.equal(second.calls.strollStart.length, 0, 'no new row');
  assert.ok(second.ctx().walkSession.walkingMs >= walkedBefore);

  second.connected('top'); second.connected('bottom');
  walk(second, 3 * SEC);
  second.ctx().endMode();
  await flush();
  assert.equal(second.calls.strollEnd.length, 1);
  assert.equal(second.calls.strollEnd[0].id, 'stroll-1', 'same row finished');
  assert.ok(second.calls.strollEnd[0].agg.walkingMs > walkedBefore);
});

test('a relaunch after the "session ended" notification closes the s\'troll at its last save', async () => {
  const storage = calibratedStorage();
  const first = await strolling(storage);
  walk(first, 25 * SEC);
  await flush();
  const rec = JSON.parse(storage.store.get('sup_active_stroll_v1'));

  const second = setupImu({ autoDesk: false, storage });
  second.clock.set(rec.watchdogFiresAt + 60 * SEC);
  await flush();
  second.rerender();
  assert.equal(second.ctx().activeMode, null, 'not resumed');
  assert.equal(second.calls.strollEnd.length, 1);
  assert.equal(second.calls.strollEnd[0].id, 'stroll-1');
  assert.equal(second.calls.strollEnd[0].endedAt, rec.savedAt, 'ends at the last save, not now');
  assert.equal(storage.store.has('sup_active_stroll_v1'), false);
});

test('s\'pot data stopping with no disconnect event ends and saves the s\'troll', async () => {
  const s = await strolling();
  walk(s, 10 * SEC);
  await flush();
  s.clock.advance(90 * SEC);
  s.rerender();
  await flush();
  assert.equal(s.ctx().activeMode, null);
  assert.equal(s.calls.strollEnd.length, 1);
  assert.ok(s.calls.alerts.some((a) => a.kind === 'session-stopped'));
});

test('an unexpected drop mid-s\'troll saves it and asks to reconnect or end', async () => {
  const s = await strolling();
  walk(s, 5 * SEC);
  await flush();
  const before = s.calls.strollSnapshot.length;
  s.onUnexpected('top', { id: 'top-id' });
  s.rerender();
  assert.equal(s.calls.strollSnapshot.length, before + 1, 'saved right away');
  assert.equal(s.alert().title, "top s'pot disconnected");
  assert.deepEqual(s.alert().buttons.map((b) => b.text), ["end s'troll", "reconnect s'pot"]);
  // The prompt covers it — the stall check must not end it meanwhile.
  s.clock.advance(90 * SEC);
  s.rerender();
  assert.equal(s.ctx().activeMode, 'walk');

  s.alert().buttons[0].onPress();
  s.rerender();
  assert.equal(s.ctx().activeMode, null);
  assert.equal(s.calls.strollEnd.length, 1);
});
