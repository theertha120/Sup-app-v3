// End-of-s'troll summary and s'troll s'updates: highlights and comparison
// (on-device), the previous-s'troll lookup, the session-coach call with
// mode "walk" and its prompts, and the desk screen's useStrollSummary hook.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { computeStrollHighlights, compareStrolls } from '../src/lib/sessionHighlights.ts';
import { eqs, fakeAsyncStorage, fakeClock, fakeSentry, fakeSupabase, flush, loadTs, miniReact, quietConsole } from './helpers/harness.mjs';

const MIN = 60_000;
const T0 = new Date(2026, 11, 20, 9, 0).getTime();
const seg = (state, fromMin, toMin) => ({ state, startMs: T0 + fromMin * MIN, endMs: T0 + toMin * MIN });

// ─── Highlights and comparison ───────────────────────────────────────────────

test('s’troll highlights: walking vs standing, best form streak, longest slouch, corrections', () => {
  const h = Object.fromEntries(computeStrollHighlights([
    seg('upright', 0, 6),
    seg('standing_still', 6, 8),
    seg('upright', 8, 10),       // standing still doesn't break the streak
    seg('slouched', 10, 13),
    seg('upright', 13, 15),
  ]).map((x) => [x.label, x.text]));
  assert.equal(h.Walking, '13 min walking, 2 min standing still');
  assert.equal(h['Best streak'], '8 min walking tall, 9:00-9:10');
  assert.equal(h['Longest slouch'], '3 min, starting 9:10');
  assert.equal(h.Corrections, 'You fixed your form 1 time');
});

test('a s’troll spent standing still only reports the walking line; no timeline gives nothing', () => {
  assert.deepEqual(computeStrollHighlights([seg('standing_still', 0, 3)]), [{ label: 'Walking', text: '1 min walking, 3 min standing still' }]);
  assert.deepEqual(computeStrollHighlights([]), []);
});

test('vs last s’troll: length and walking time as % change, form shares as points of walking time', () => {
  const rows = Object.fromEntries(compareStrolls(
    { durationMs: 30 * MIN, walkingMs: 24 * MIN, stateTotals: { upright: 18 * MIN, slouched: 6 * MIN } },
    { durationMs: 20 * MIN, walkingMs: 20 * MIN, stateTotals: { upright: 10 * MIN, slouched: 10 * MIN } },
  ).map((m) => [m.label, m]));
  assert.deepEqual(rows["s'troll length"], { label: "s'troll length", current: '30 min', previous: '20 min', change: '+50%', improved: true });
  assert.equal(rows['Walking time'].change, '+20%');
  assert.equal(rows['Good alignment'].current, '75%');
  assert.equal(rows['Good alignment'].change, '+25%');
  assert.equal(rows.Slouching.improved, true, 'less slouching is better');
  assert.equal(rows.Tilting.improved, null);
});

// ─── Previous s'troll ─────────────────────────────────────────────────────────

function strollService(respond) {
  const db = fakeSupabase(respond);
  const mod = loadTs('src/services/posture/strollSyncService.ts', {
    mocks: { '@/src/lib/supabase': db.module, '@/src/lib/sentry': fakeSentry().module },
    globals: { console: quietConsole },
  });
  return { ...mod, queries: db.queries };
}

test('the previous s’troll is the latest completed one over a minute that started before this one', async () => {
  const s = strollService(() => ({ data: { started_at: '2026-12-19T08:00:00Z', total_duration_ms: 1_200_000, walking_ms: 900_000, state_totals: { upright: 900_000 } }, error: null }));
  const prev = await s.fetchPreviousStroll('user-1', T0);
  assert.deepEqual(prev, { startedAt: '2026-12-19T08:00:00Z', totalDurationMs: 1_200_000, walkingMs: 900_000, stateTotals: { upright: 900_000 } });
  const [q] = s.queries;
  assert.equal(q.table, 'stroll_sessions');
  assert.deepEqual(eqs(q), { user_id: 'user-1', is_completed_session: true });
  assert.deepEqual(q.ops.find(([m]) => m === 'lt'), ['lt', 'started_at', new Date(T0).toISOString()]);
  assert.deepEqual(q.ops.find(([m]) => m === 'gte'), ['gte', 'total_duration_ms', 60_000]);
});

test('no previous s’troll, an error or no user all give null (nothing to compare with)', async () => {
  assert.equal(await strollService(() => ({ data: null, error: null })).fetchPreviousStroll('u', T0), null);
  assert.equal(await strollService(() => ({ data: null, error: new Error('offline') })).fetchPreviousStroll('u', T0), null);
  assert.equal(await strollService().fetchPreviousStroll(null, T0), null);
});

// ─── App → session-coach ──────────────────────────────────────────────────────

function coachClient() {
  const calls = [];
  const mod = loadTs('src/services/ai/claudeProvider.ts', {
    mocks: {
      '@/src/lib/supabase': { supabase: { functions: { invoke: async (name, opts) => { calls.push({ name, body: opts.body }); return { data: { color: 'green', message: 'walk tall' }, error: null }; } } } },
      '@/src/lib/sentry': fakeSentry().module,
    },
  });
  return { provider: mod.claudeProvider, calls };
}

test('s’troll s’updates and summaries ask session-coach with mode "walk"; s’it requests are unchanged', async () => {
  const { provider, calls } = coachClient();
  assert.deepEqual(await provider.getStrollInsight({ sessionDurationMs: 1 }), { color: 'green', message: 'walk tall' });
  await provider.getStrollSummary({ sessionDurationMs: 2 });
  await provider.getSessionInsight({ sessionDurationMs: 3 });
  await provider.getSquatInsight({ formCounts: { upright: 2 }, previousUpdates: [], dailySummary: null });
  assert.deepEqual(calls.map((c) => c.body), [
    { kind: 'insight', mode: 'walk', data: { sessionDurationMs: 1 } },
    { kind: 'summary', mode: 'walk', data: { sessionDurationMs: 2 } },
    { kind: 'insight', data: { sessionDurationMs: 3 } },
    { kind: 'squat_insight', data: { formCounts: { upright: 2 }, previousUpdates: [], dailySummary: null } },
  ]);
  assert.ok(calls.every((c) => c.name === 'session-coach'));
});

// ─── session-coach prompts ────────────────────────────────────────────────────

function coachFunction() {
  const prompts = [];
  let handler = null;
  const mod = loadTs('supabase/functions/session-coach/index.ts', {
    globals: {
      Deno: { env: { get: () => 'sk-test' }, serve: (h) => { handler = h; } },
      console: quietConsole,
      fetch: async (_url, init) => {
        prompts.push(JSON.parse(init.body).messages[0].content);
        return new Response(JSON.stringify({ content: [{ text: '{"color":"green","message":"nice walk"}' }] }), { status: 200 });
      },
      Response,
    },
  });
  const call = (body) => handler(new Request('https://x/session-coach', { method: 'POST', body: JSON.stringify(body) }));
  return { ...mod, prompts, call };
}

const STROLL = {
  sessionDurationMs: 25 * MIN, walkingMs: 20 * MIN, standingMs: 5 * MIN,
  stateTotals: { upright: 14 * MIN, slouched: 6 * MIN },
  previousUpdates: ['keep your phone away'],
};

test('mode "walk" gets the s’troll prompts: walking data, walking fixes, no s’train', async () => {
  const c = coachFunction();
  const res = await c.call({ kind: 'insight', mode: 'walk', data: {
    ...STROLL, currentActivity: 'walking', currentState: 'slouched', timeInCurrentStateMs: 3 * MIN, dailySummary: null,
  } });
  assert.deepEqual(await res.json(), { color: 'green', message: 'nice walk' });
  const insight = c.prompts[0];
  assert.match(insight, /mid-walk update/);
  assert.match(insight, /20 min walking, 5 min standing still, 80% walking/);
  assert.match(insight, /walking with slouched, held for 3 minutes/);
  assert.match(insight, /good alignment: 70%/);
  assert.match(insight, /keep your phone away/);
  assert.match(insight, /bag/);
  assert.doesNotMatch(insight, /Cumulative s'train/);

  await c.call({ kind: 'summary', mode: 'walk', data: { ...STROLL, comparison: null, highlights: [{ label: 'Walking', text: '20 min walking' }] } });
  const summary = c.prompts[1];
  assert.match(summary, /just ended a s'troll/);
  assert.match(summary, /no previous s'troll to compare with/);
  assert.match(summary, /Walking: 20 min walking/);
});

test('requests without a mode still get the s’it prompts (older app builds)', () => {
  const c = coachFunction();
  const prompt = c.buildPrompt({ kind: 'summary', data: { sessionDurationMs: 30 * MIN, cpl: 400, sessionStats: { upright: 30 * MIN }, previousUpdates: [] } });
  assert.match(prompt, /just ended their session/);
  assert.match(prompt, /Final s'train: 400/);
});

// ─── useStrollSummary (desk screen) ───────────────────────────────────────────

function strollSummary({ previous = null, ai = async () => ({ color: 'green', message: 'nice walk' }), storage = fakeAsyncStorage() } = {}) {
  const hooks = miniReact();
  const imu = { activeMode: null, registerStrollEnded: (fn) => { imu.ended = fn; } };
  const aiCalls = [];
  const mod = loadTs('src/features/stroll/useStrollSummary.ts', {
    globals: fakeClock(T0 + 30 * MIN),
    mocks: {
      react: hooks.react,
      '@/src/contexts/IMUContext': { useIMUContext: () => imu },
      '@/src/contexts/AuthContext': { useAuth: () => ({ userId: 'user-1' }) },
      '@/src/services/ai': { aiProvider: { getStrollSummary: (d) => { aiCalls.push(d); return ai(d); } } },
      '@/src/services/posture/strollSyncService': { fetchPreviousStroll: async () => previous },
      '@react-native-async-storage/async-storage': storage,
      '../../lib/sentry': fakeSentry().module,
    },
  });
  const mounted = hooks.mount(() => mod.useStrollSummary());
  let out;
  const render = async () => { out = mounted.render(); await flush(); out = mounted.render(); };
  return { imu, aiCalls, storage, render, value: () => out, mod };
}

const ENDED = {
  startedAt: T0, endedAt: T0 + 25 * MIN, trackedMs: 25 * MIN, walkingMs: 20 * MIN, standingMs: 5 * MIN,
  stateMs: { upright: 14 * MIN, slouched: 6 * MIN }, scoreSumMs: 0, currentSince: T0,
  timeline: [seg('upright', 0, 14), seg('standing_still', 14, 19), seg('slouched', 19, 25)],
};

test('an ended s’troll becomes a summary: replay, XP, highlights, comparison and s’kipper’s message', async () => {
  const h = strollSummary({ previous: { startedAt: '2026-12-19T08:00:00Z', totalDurationMs: 20 * MIN, walkingMs: 20 * MIN, stateTotals: { upright: 10 * MIN, slouched: 10 * MIN } } });
  await h.render();
  h.value().addUpdate('look ahead, not down');
  h.imu.ended(ENDED);
  await h.render();
  const s = h.value().summary;
  assert.equal(s.replay.score, 10, '25 min = 2 full blocks of 10 = 10 xp');
  assert.equal(s.replay.timeline.length, 3);
  assert.equal(s.highlights[0].label, 'Walking');
  assert.equal(s.comparison[0].label, "s'troll length");
  assert.equal(s.message, 'nice walk');
  assert.equal(s.loading, false);
  assert.equal(h.aiCalls[0].walkingMs, 20 * MIN);
  assert.deepEqual(h.aiCalls[0].previousUpdates, ['look ahead, not down'], 'this s’troll’s s’updates go to s’kipper');
  assert.ok(h.storage.store.has('sup_last_stroll_summary_user-1'), 'kept on the phone');
  assert.ok(!h.storage.store.has('sup_last_session_summary_user-1'), 'separate from the s’it summary');
});

test('if s’kipper can’t be reached the card still shows, with the fallback message', async () => {
  const h = strollSummary({ ai: async () => { throw new Error('offline'); } });
  await h.render();
  h.imu.ended(ENDED);
  await h.render();
  assert.equal(h.value().summary.message, h.mod.STROLL_SUMMARY_FALLBACK);
  assert.equal(h.value().summary.comparison, null, 'no previous s’troll: no comparison');
});

test('starting a new s’troll clears the last summary; a saved one comes back after a restart', async () => {
  const h = strollSummary();
  await h.render();
  h.imu.ended(ENDED);
  await h.render();
  h.imu.activeMode = 'walk'; await h.render();
  assert.equal(h.value().summary.replay, null);
  assert.ok(!h.storage.store.has('sup_last_stroll_summary_user-1'));

  const storage = fakeAsyncStorage({ 'sup_last_stroll_summary_user-1': JSON.stringify({
    version: 1, startMs: T0, endMs: T0 + 25 * MIN, score: 10, timeline: ENDED.timeline, highlights: [], comparison: null, message: 'saved', color: 'green',
  }) });
  const restarted = strollSummary({ storage });
  await restarted.render(); await restarted.render();
  assert.equal(restarted.value().summary.message, 'saved');
  assert.equal(restarted.value().summary.replay.score, 10);
});
