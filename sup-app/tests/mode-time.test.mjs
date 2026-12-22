// s'troll and s'quat time in "tracked time" (Daily tab, Stats, Profile):
// modeTimeService reads stroll_daily / squat_daily and adds them next to the
// s'it-only total_desk_ms.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractDeclarations, fakeClock, fakeSupabase, eqs, loadTs } from './helpers/harness.mjs';
import { toLocalDateKey } from '../src/lib/dateKey.ts';

const MIN = 60_000;

function service(respond) {
  const fake = fakeSupabase(respond);
  return { ...loadTs('src/services/posture/modeTimeService.ts', { mocks: { '@/src/lib/supabase': fake.module } }), queries: fake.queries };
}

const posture = (date, patch = {}) => ({
  date, avgScore: null, goodPostureMinutes: null, badPostureMinutes: null, totalMinutes: null,
  totalDeskMs: null, sessionCount: null, interventionCount: null, avgShs: null, minShs: null,
  maxCpl: null, supScore: null, xp: 0, stateTotals: null, ...patch,
});

test('reads s’troll total_ms and s’quat total_duration_ms per day, within the range asked for', async () => {
  const s = service((q) => ({
    data: q.table === 'stroll_daily'
      ? [{ date: '2026-12-18', total_ms: 12 * MIN, state_totals: { upright: 9 * MIN, slouched: 3 * MIN, severe: 0 } }, { date: '2026-12-19', total_ms: 0 }]
      : [{ date: '2026-12-19', total_duration_ms: 4 * MIN, form_counts: { upright: 12, forward_lean: 'x' } }, { date: '2026-12-18', total_duration_ms: 'bad' }],
    error: null,
  }));
  const byDate = await s.fetchModeTimeByDate('user-1', { from: '2026-12-18', to: '2026-12-19' });
  assert.deepEqual([...byDate.entries()].sort(), [
    ['2026-12-18', { strollMs: 12 * MIN, squatMs: 0, strollStates: { upright: 9 * MIN, slouched: 3 * MIN }, squatForms: {} }],
    ['2026-12-19', { strollMs: 0, squatMs: 4 * MIN, strollStates: {}, squatForms: { upright: 12 } }],
  ], 'form totals keep only real, positive numbers');
  const [stroll, squat] = s.queries;
  assert.equal(stroll.table, 'stroll_daily');
  assert.equal(squat.table, 'squat_daily');
  assert.deepEqual(eqs(stroll), { user_id: 'user-1' });
  assert.deepEqual(stroll.ops.find(([m]) => m === 'gte'), ['gte', 'date', '2026-12-18']);
  assert.deepEqual(squat.ops.find(([m]) => m === 'lte'), ['lte', 'date', '2026-12-19']);
});

test('a failed table is skipped, not thrown, so screens still show s’it time', async () => {
  const s = service((q) => q.table === 'stroll_daily'
    ? { data: null, error: new Error('offline') }
    : { data: [{ date: '2026-12-19', total_duration_ms: 2 * MIN }], error: null });
  const byDate = await s.fetchModeTimeByDate('user-1');
  assert.deepEqual(byDate.get('2026-12-19'), { strollMs: 0, squatMs: 2 * MIN, strollStates: {}, squatForms: {} });
  assert.equal((await s.fetchModeTimeByDate(null)).size, 0);
});

test('history merge adds mode time, keeps s’it-only total_desk_ms, and adds mode-only days in order', () => {
  const s = service();
  const rows = s.historyWithModeTime(
    [posture('2026-12-17', { totalDeskMs: 30 * MIN, xp: 15 }), posture('2026-12-19', { totalDeskMs: 10 * MIN })],
    new Map([['2026-12-18', { strollMs: 8 * MIN, squatMs: 0 }], ['2026-12-19', { strollMs: 0, squatMs: 5 * MIN }]]),
  );
  assert.deepEqual(rows.map((r) => r.date), ['2026-12-17', '2026-12-18', '2026-12-19']);
  assert.equal(rows[0].strollMs, undefined);
  assert.equal(rows[1].totalDeskMs, null);
  assert.equal(rows[2].totalDeskMs, 10 * MIN, 'XP still reads s’it time alone');
  assert.equal(s.trackedMsOf(rows[2]), 15 * MIN);
  assert.equal(s.trackedMsOf(rows[1]), 8 * MIN);
});

test('the Daily tab pair gets each day’s mode time; a s’troll-only today is no longer empty', () => {
  const s = service();
  const pair = s.pairWithModeTime(
    { today: null, previous: posture('2026-12-18', { totalDeskMs: 20 * MIN }) },
    '2026-12-19', '2026-12-18',
    new Map([['2026-12-19', { strollMs: 25 * MIN, squatMs: 0 }], ['2026-12-18', { strollMs: 0, squatMs: 6 * MIN }]]),
  );
  assert.equal(s.trackedMsOf(pair.today), 25 * MIN);
  assert.equal(s.trackedMsOf(pair.previous), 26 * MIN);
  assert.equal(s.trackedMsOf(null), 0);
  assert.equal(s.trackedMsOf({ totalDeskMs: null, totalMinutes: 7 }), 7 * MIN, 'old rows fall back to total_minutes');
});

test('Stats s’ession minutes add s’troll and s’quat to s’it', () => {
  const { sessionMinsOf } = extractDeclarations('app/(tabs)/stats.tsx', ['modeMinsOf', 'sessionMinsOf']);
  assert.equal(sessionMinsOf({ totalDeskMs: 10 * MIN, strollMs: 20 * MIN, squatMs: 5 * MIN }), 35);
  assert.equal(sessionMinsOf({ totalDeskMs: null, totalMinutes: 4 }), 4);
  assert.equal(sessionMinsOf(undefined), 0);
});

test('tapping a s’ession bar shows its time split into s’it, s’troll and s’quat', () => {
  const { sessionBreakdown, sumModeMins, modeMinsOf } = extractDeclarations('app/(tabs)/stats.tsx',
    ['modeMinsOf', 'sumModeMins', 'sessionBreakdown'],
    { formatSessionMins: (m) => `${Math.round(m)}min` });
  const week = sumModeMins([
    { totalDeskMs: 30 * MIN, strollMs: 20 * MIN },
    { totalDeskMs: null, totalMinutes: null, squatMs: 6 * MIN },
  ]);
  assert.deepEqual(week, { sit: 30, stroll: 20, squat: 6 });
  assert.deepEqual(sessionBreakdown(week), [
    { label: "s'it", value: '30min' }, { label: "s'troll", value: '20min' }, { label: "s'quat", value: '6min' },
  ]);
  assert.deepEqual(modeMinsOf(undefined), { sit: 0, stroll: 0, squat: 0 });
});

test('Profile counts s’troll / s’quat days as s’ession days and adds their time', () => {
  const { profileOverview } = loadTs('src/lib/profileOverview.ts');
  const o = profileOverview([
    { date: '2026-12-02', xp: 0, totalDeskMs: null, sessionCount: null, strollMs: 9 * MIN },
    { date: '2026-12-05', xp: 5, totalDeskMs: 10 * MIN, sessionCount: 1, squatMs: 3 * MIN },
  ], '2026-12-19');
  assert.equal(o.sessionDaysThisMonth, 2);
  assert.equal(o.trackedMsThisMonth, 22 * MIN);
});

test('the profile popup adds mode time from stroll_daily / squat_daily, including mode-only days', async () => {
  const fake = fakeSupabase((q) => {
    if (q.table === 'profiles') return { data: { id: 'me', name: 'Me', username: null, avatar_url: null, current_streak: 0, last_activity_date: null, xp_total: 0 }, error: null };
    if (q.table === 'posture_daily') return { data: [{ date: '2026-12-10', xp: 5, total_desk_ms: 10 * MIN, session_count: 1 }], error: null };
    if (q.table === 'stroll_daily') return { data: [{ date: '2026-12-11', total_ms: 15 * MIN }], error: null };
    return { data: [{ date: '2026-12-10', total_duration_ms: 2 * MIN }], error: null };
  });
  const { fetchProfileSummary } = loadTs('src/services/user/profileSummaryService.ts', {
    mocks: { '@/src/lib/supabase': fake.module, './profileService': { getLocalSupsona: async () => null } },
  });
  const s = await fetchProfileSummary('me', '2026-12-19');
  assert.equal(s.overview.trackedMsThisMonth, 27 * MIN);
  assert.equal(s.overview.sessionDaysThisMonth, 2);
  const stroll = fake.queries.find((q) => q.table === 'stroll_daily');
  assert.deepEqual(stroll.ops.find(([m]) => m === 'gte'), ['gte', 'date', '2026-12-01']);
});

// ─── Posture breakdown tabs (s'it / s'troll / s'quat) ────────────────────────

test('each day carries its walking form and s’quat form for the breakdown tabs', () => {
  const s = service();
  const rows = s.historyWithModeTime(
    [posture('2026-12-19', { totalDeskMs: 10 * MIN, stateTotals: { upright: 10 * MIN } })],
    new Map([
      ['2026-12-18', { strollMs: 8 * MIN, squatMs: 0, strollStates: { upright: 6 * MIN, slouched: 2 * MIN }, squatForms: {} }],
      ['2026-12-19', { strollMs: 0, squatMs: 2 * MIN, strollStates: {}, squatForms: { upright: 10, forward_lean: 5 } }],
    ]),
  );
  assert.deepEqual(rows[0].strollStateTotals, { upright: 6 * MIN, slouched: 2 * MIN });
  assert.deepEqual(rows[1].squatFormCounts, { upright: 10, forward_lean: 5 });
  assert.deepEqual(rows[1].stateTotals, { upright: 10 * MIN }, 's’it’s own breakdown is untouched');
});

test('Stats pages add up s’it, walking-form and s’quat-form totals separately', () => {
  const { buildPages } = extractDeclarations('app/(tabs)/stats.tsx', [
    'fmt', 'fmtFull', 'getPageCountFromRows', 'toDateKey', 'DAY_LABELS', 'emptyStateTotals',
    'accumulateStateTotals', 'accumulateModeTotals', 'periodScoreOf', 'modeMinsOf', 'sumModeMins', 'sessionMinsOf', 'buildPages',
  ], { Date: fakeClock(new Date(2026, 11, 19, 12).getTime()).Date, toLocalDateKey });
  const history = [
    { ...posture('2026-12-18', { totalDeskMs: 10 * MIN, stateTotals: { upright: 10 * MIN } }), strollStateTotals: { upright: 6 * MIN, slouched: 2 * MIN } },
    { ...posture('2026-12-19'), squatFormCounts: { upright: 10, forward_lean: 5 }, strollStateTotals: { upright: MIN } },
  ];
  const [week] = buildPages(history, 'week');
  assert.equal(week.stateTotals.upright, 10 * MIN);
  assert.equal(week.stateTotals.slouched, 0);
  assert.equal(week.strollStateTotals.upright, 7 * MIN);
  assert.equal(week.strollStateTotals.slouched, 2 * MIN);
  assert.equal(week.squatFormCounts.upright, 10);
  assert.equal(week.squatFormCounts.forward_lean, 5);
  const [year] = buildPages(history, 'year');
  assert.equal(year.squatFormCounts.upright, 10);
  assert.equal(year.strollStateTotals.upright, 7 * MIN);
});
