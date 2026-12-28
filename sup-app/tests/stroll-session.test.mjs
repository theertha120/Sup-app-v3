// s'troll (walk mode) session lifecycle through the real IMUProvider — the
// walking counterpart of imu-session.test.mjs: row created on start, saved
// every 20s and on backgrounding, ended + day rebuilt, resumed after a
// relaunch, closed if too late, ended when data stalls, disconnect prompt.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fakeAsyncStorage, flush, imuPacket } from './helpers/harness.mjs';
import { setupImu } from './helpers/imuProvider.mjs';

const clockTime = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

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

test('s’troll calibration is 5 steps: stand, lean forward, lean right, lean left, walk', async () => {
  const s = setupImu({ autoDesk: false });
  await flush();
  s.connected('top'); s.connected('bottom');
  const hold = ({ topRoll = 0, topPitch = 0 } = {}, ms, walking = false) => {
    for (let t = 0, i = 0; t < ms; t += 100, i++) {
      const az = walking ? (i % 2 ? 1.4 : 0.6) : 1;
      s.onData('top', imuPacket({ roll: topRoll, pitch: topPitch, az }));
      s.onData('bottom', imuPacket({ az }));
      s.clock.advance(100);
    }
    s.rerender();
  };
  const step = (n, pose, seconds, walking) => {
    s.ctx().startWalkCalibrationStep(n);
    s.rerender();
    hold(pose, seconds * SEC + 200, walking);
    s.clock.advance(1600);
    s.rerender();
  };
  step(1, {}, 3);
  step(2, { topRoll: -20 }, 3);
  step(3, { topPitch: 12 }, 3);
  step(4, { topPitch: -9 }, 3);
  assert.equal(s.ctx().walkBaseline, null, 'not saved before the walking step');
  step(5, {}, 10, true);
  await flush();

  const cal = s.ctx().walkCalibration;
  assert.deepEqual(cal.stepComplete, [true, true, true, true, true]);
  assert.equal(cal.isComplete, true);
  assert.equal(cal.lowConfidenceStep, null);
  const b = s.ctx().walkBaseline;
  const near = (a, e) => assert.ok(Math.abs(a - e) < 0.05, `${a} ≉ ${e}`);
  near(b.maxForwardDeg, 20); near(b.maxRightDeg, 12); near(b.maxLeftDeg, 9);
  assert.equal(b.sagittalSign, -1);
  assert.equal(b.lateralSign, 1);
  assert.equal('maxBackwardDeg' in b, false, 'the backward lean is no longer captured');
  assert.ok(b.walkingMotionG > b.stillMotionG);
  assert.ok(s.storage.store.has('sup_walk_baseline_v2'));
});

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
  assert.ok(s.calls.strollRebuild.length >= 2, 'snapshot and final save both rebuild the day');
  assert.ok(s.calls.strollRebuild.every(([uid,day])=>uid==='user-1' && day==='2026-11-13'));
  assert.ok(s.calls.xp.length >= 2, 'XP synced after each rebuild');
  assert.ok(s.calls.xp.every(([uid,day])=>uid==='user-1' && day==='2026-11-13'));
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

test('a background relaunch carries on the same s\'troll with its totals', async () => {
  const storage = calibratedStorage();
  const first = await strolling(storage);
  walk(first, 25 * SEC);
  await flush();
  const walkedBefore = JSON.parse(storage.store.get('sup_active_stroll_v1')).walkingMs;
  assert.ok(walkedBefore > 0);

  // iOS killed the app and Bluetooth relaunched it in the background (same phone storage).
  const second = setupImu({ autoDesk: false, storage, appState: 'background' });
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

test('closing the app mid-s\'troll and reopening it ends the s\'troll at its last save, even before the notification', async () => {
  const storage = calibratedStorage();
  const first = await strolling(storage);
  walk(first, 25 * SEC);
  await flush();
  const rec = JSON.parse(storage.store.get('sup_active_stroll_v1'));

  // The user closes the app and opens it again 10s later (well before the watchdog).
  const second = setupImu({ autoDesk: false, storage });
  second.clock.set(rec.savedAt + 10 * SEC);
  await flush();
  second.rerender();
  assert.equal(second.ctx().activeMode, null, 'not carried on');
  assert.equal(second.calls.strollStart.length, 0, 'no new row');
  assert.equal(second.calls.strollEnd.length, 1);
  assert.equal(second.calls.strollEnd[0].id, 'stroll-1');
  assert.equal(second.calls.strollEnd[0].endedAt, rec.savedAt, 'ends at the last save, not now');
  assert.equal(second.calls.strollEnd[0].agg.totalDurationMs, rec.trackedMs);
  assert.deepEqual(second.calls.strollRebuild, [['user-1', '2026-11-13']]);
  assert.ok(second.calls.xp.some(([uid, day]) => uid === 'user-1' && day === '2026-11-13'));
  assert.deepEqual(second.calls.toasts, []);
  assert.equal(second.calls.saved.length, 1, 'one push notification, replacing the pending "session ended" one');
  assert.equal(second.calls.saved[0].title, "your s'troll has been saved");
  assert.match(second.calls.saved[0].body, new RegExp(`from ${clockTime(rec.startedAt)} ended at ${clockTime(rec.savedAt)}`));
  assert.equal(storage.store.has('sup_active_stroll_v1'), false);
});

test('opening the app after a background relaunch with no s\'pot data ends the s\'troll at its last save', async () => {
  const storage = calibratedStorage();
  const first = await strolling(storage);
  walk(first, 25 * SEC);
  await flush();
  const rec = JSON.parse(storage.store.get('sup_active_stroll_v1'));

  const second = setupImu({ autoDesk: false, storage, appState: 'background' });
  second.clock.set(rec.savedAt + 10 * SEC);
  await flush();
  second.rerender();
  assert.equal(second.ctx().activeMode, 'walk', 'waiting for the s\'pots in the background');

  second.active();
  await flush();
  second.rerender();
  assert.equal(second.ctx().activeMode, null);
  assert.equal(second.calls.strollEnd.length, 1, 'ended once, not also by the normal end');
  assert.equal(second.calls.strollEnd[0].endedAt, rec.savedAt);
  assert.equal(second.calls.saved.length, 1);
  assert.match(second.calls.saved[0].body, new RegExp(`ended at ${clockTime(rec.savedAt)}`));
});

test('a s\'troll whose row was never created is still saved when it is recovered', async () => {
  const now = new Date(2026, 10, 13, 9, 0).getTime();
  const storage = calibratedStorage();
  storage.store.set('sup_active_stroll_v1', JSON.stringify({ strollId: null, userId: 'user-1',
    startedAt: now - 60 * SEC, savedAt: now - 5 * SEC, watchdogFiresAt: now - SEC,
    trackedMs: 55 * SEC, walkingMs: 50 * SEC, standingMs: 5 * SEC, stateMs: { upright: 50 * SEC }, scoreSumMs: 0 }));
  const s = setupImu({ autoDesk: false, storage });
  await flush();
  assert.equal(s.calls.strollStart.length, 1);
  assert.equal(s.calls.strollStart[0].startedAt, now - 60 * SEC, 'row starts when the s\'troll did');
  assert.equal(s.calls.strollEnd[0].endedAt, now - 5 * SEC);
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

test('a s\'pot data stall ends the s\'troll with one notification, and nothing is ever scheduled ahead', async () => {
  const s = await strolling();
  walk(s, 30 * SEC);
  await flush();
  s.clock.advance(66 * SEC);
  s.rerender();
  await flush();
  assert.equal(s.ctx().activeMode, null, 'ended by the stall check');
  assert.equal(s.calls.watchdog.filter(([action]) => action === 'arm').length, 0, 'no "app closed" notification scheduled');
  const stopped = s.calls.alerts.filter((a) => a.kind === 'session-stopped');
  assert.equal(stopped.length, 1);
  assert.match(stopped[0].body, /stopped sending data, so we ended your s'ession and saved it/);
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

// ─── End-of-s'troll summary hand-off ──────────────────────────────────────────

test('a s’troll records a walking / standing timeline and hands it over once when it ends', async () => {
  const s = await strolling();
  const ended = [];
  s.ctx().registerStrollEnded((e) => ended.push(e));
  walk(s, 20 * SEC);
  walk(s, 5 * SEC, { walking: false });
  walk(s, 10 * SEC);
  s.ctx().endMode();
  s.rerender();
  await flush();

  assert.equal(ended.length, 1, 'once');
  const e = ended[0];
  assert.ok(e.endedAt >= e.startedAt);
  const states = e.timeline.map((seg) => seg.state);
  assert.ok(states.includes('upright'), 'walking form');
  assert.ok(states.includes('standing_still'), 'standing still');
  assert.ok(states.indexOf('standing_still') > states.indexOf('upright'), 'in order');
  const timelineMs = e.timeline.reduce((sum, seg) => sum + seg.endMs - seg.startMs, 0);
  assert.equal(timelineMs, e.trackedMs, 'the timeline covers exactly the tracked time');
  assert.equal(e.trackedMs, s.calls.strollEnd[0].agg.totalDurationMs, 'same totals as the saved row');
  for (let i = 1; i < e.timeline.length; i++) {
    assert.notEqual(e.timeline[i].state, e.timeline[i - 1].state, 'neighbouring stretches differ');
  }
});

test('switching from s’troll to s’it also hands the s’troll over for its summary', async () => {
  const s = await strolling();
  const ended = [];
  s.ctx().registerStrollEnded((e) => ended.push(e));
  walk(s, 5 * SEC);
  s.ctx().startMode('desk');
  s.rerender();
  await flush();
  assert.equal(ended.length, 1);
  s.ctx().registerStrollEnded(null);
});

test('BLE disconnect status snapshots stroll before render and refreshes daily totals without ending',async()=>{
 const s=await strolling();walk(s,5*SEC);await flush();
 const before=s.calls.strollSnapshot.length;
 s.dropped('top');await flush();
 assert.equal(s.calls.strollSnapshot.length,before+1);
 assert.equal(s.calls.strollRebuild.at(-1)[0],'user-1');
 assert.equal(s.ctx().activeMode,'walk');
 s.onUnexpected('top',{id:'top-id'});s.rerender();
 assert.equal(s.calls.strollSnapshot.length,before+1,'the prompt does not duplicate the disconnect snapshot');
 assert.deepEqual(s.alert().buttons.map(b=>b.text),["end s'troll","reconnect s'pot"]);
});
