// Profile tab overview tiles: XP this week, active / s'ession days and tracked
// time this month, worked out from posture_daily rows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadTs, fakeSupabase, eqs, opArg } from './helpers/harness.mjs';

const { profileOverview } = loadTs('src/lib/profileOverview.ts');

const row = (date, patch = {}) => ({ date, xp: 0, totalDeskMs: null, sessionCount: null, ...patch });
const MIN = 60_000;

test('xp this week is the last 7 days including today, across a month boundary', () => {
  const rows = [
    row('2026-11-25', { xp: 999 }), // 8 days back: outside the week
    row('2026-11-26', { xp: 10 }),  // 7th day back counts
    row('2026-11-30', { xp: 20 }),
    row('2026-12-02', { xp: 30 }),  // today
  ];
  assert.equal(profileOverview(rows, '2026-12-02').weekXp, 60);
});

test('active days count days this month that earned any xp; s\'ession days need tracked time', () => {
  const rows = [
    row('2026-10-31', { xp: 50, totalDeskMs: 30 * MIN, sessionCount: 1 }), // last month
    row('2026-11-01', { xp: 10 }),                                          // check-in only
    row('2026-11-05', { xp: 0, totalDeskMs: 0, sessionCount: 0 }),          // empty row
    row('2026-11-10', { xp: 25, totalDeskMs: 52 * MIN, sessionCount: 2 }),
    row('2026-11-12', { xp: 0, totalDeskMs: 4 * MIN, sessionCount: 1 }),    // under 10 min: no xp, still a s'ession day
    row('2026-11-26', { xp: 40 }),
  ];
  const o = profileOverview(rows, '2026-11-26');
  assert.equal(o.activeDaysThisMonth, 3);
  assert.equal(o.sessionDaysThisMonth, 2);
  assert.equal(o.trackedMsThisMonth, 56 * MIN);
  assert.equal(o.daysSoFarThisMonth, 26);
});

test('future-dated rows and bad numbers are ignored; no rows gives zeros', () => {
  const rows = [
    row('2026-11-27', { xp: 100, totalDeskMs: 60 * MIN, sessionCount: 1 }), // tomorrow
    row('2026-11-20', { xp: NaN, totalDeskMs: -5, sessionCount: null }),
  ];
  assert.deepEqual(profileOverview(rows, '2026-11-26'), {
    weekXp: 0, activeDaysThisMonth: 0, sessionDaysThisMonth: 0, trackedMsThisMonth: 0, daysSoFarThisMonth: 26,
  });
  assert.equal(profileOverview([], '2026-11-01').daysSoFarThisMonth, 1);
});

// ─── Other users' profile popup ─────────────────────────────────────────────

const { liveStreak, overviewStartDate } = loadTs('src/lib/profileOverview.ts');

test('a stored streak only counts if that user opened the app today or yesterday', () => {
  assert.equal(liveStreak(12, '2026-11-26', '2026-11-26'), 12);
  assert.equal(liveStreak(12, '2026-11-25', '2026-11-26'), 12); // can still extend it today
  assert.equal(liveStreak(12, '2026-11-24', '2026-11-26'), 0);  // missed yesterday: run is over
  assert.equal(liveStreak(12, '2026-11-30', '2026-12-01'), 12); // across a month boundary
  assert.equal(liveStreak(5, null, '2026-11-26'), 0);
  assert.equal(liveStreak(null, '2026-11-26', '2026-11-26'), 0);
});

test('the overview reads from the start of the week or month, whichever is earlier', () => {
  assert.equal(overviewStartDate('2026-11-26'), '2026-11-01'); // month start is earlier
  assert.equal(overviewStartDate('2026-12-03'), '2026-11-27'); // the week reaches into last month
});

function loadSummary(respond, localAvatar = null) {
  const fake = fakeSupabase(respond);
  const mod = loadTs('src/services/user/profileSummaryService.ts', {
    mocks: {
      '@/src/lib/supabase': fake.module,
      './profileService': { getLocalSupsona: async () => localAvatar },
    },
  });
  return { ...mod, queries: fake.queries };
}

const PROFILE_ROW = {
  id: 'friend-1', name: 'Sam', username: 'sammy', avatar_url: '{"face":"round"}',
  current_streak: 4, last_activity_date: '2026-11-25', xp_total: 650,
};

test('a profile summary reads that user\'s profile and only the posture_daily dates it needs', async () => {
  const { fetchProfileSummary, queries } = loadSummary((q) => q.table === 'profiles'
    ? { data: PROFILE_ROW, error: null }
    : { data: [
      { date: '2026-11-20', xp: 30, total_desk_ms: 30 * MIN, session_count: 1 },
      { date: '2026-11-26', xp: 10, total_desk_ms: null, session_count: 0 },
    ], error: null });
  const s = await fetchProfileSummary('friend-1', '2026-11-26');

  const [profile, daily] = queries;
  assert.deepEqual(eqs(profile), { id: 'friend-1' });
  assert.deepEqual(eqs(daily), { user_id: 'friend-1' });
  assert.equal(opArg(daily, 'gte'), 'date');
  assert.deepEqual(daily.ops.find(([m]) => m === 'gte'), ['gte', 'date', '2026-11-01']);
  assert.deepEqual(daily.ops.find(([m]) => m === 'lte'), ['lte', 'date', '2026-11-26']);

  assert.equal(s.username, 'sammy');
  assert.equal(s.avatar, '{"face":"round"}');
  assert.equal(s.streak, 4);
  assert.equal(s.level.level, 3);       // 650 total XP = level 3 (from 600)
  assert.equal(s.level.xpIntoLevel, 50);
  assert.equal(s.overview.weekXp, 40);
  assert.equal(s.overview.activeDaysThisMonth, 2);
  assert.equal(s.overview.sessionDaysThisMonth, 1);
  assert.equal(s.overview.trackedMsThisMonth, 30 * MIN);
});

test('a stale streak shows 0, and the signed-in user\'s phone-saved avatar wins', async () => {
  const { fetchProfileSummary } = loadSummary((q) => q.table === 'profiles'
    ? { data: { ...PROFILE_ROW, last_activity_date: '2026-11-20' }, error: null }
    : { data: [], error: null }, '{"face":"oval"}');
  const s = await fetchProfileSummary('friend-1', '2026-11-26');
  assert.equal(s.streak, 0);
  assert.equal(s.avatar, '{"face":"oval"}');
});

test('a failed or missing read throws (the popup shows an error, not zeros)', async () => {
  const failing = loadSummary((q) => q.table === 'posture_daily'
    ? { data: null, error: new Error('offline') }
    : { data: PROFILE_ROW, error: null });
  await assert.rejects(failing.fetchProfileSummary('friend-1', '2026-11-26'), /offline/);
  const missing = loadSummary((q) => ({ data: q.table === 'profiles' ? null : [], error: null }));
  await assert.rejects(missing.fetchProfileSummary('nobody', '2026-11-26'), /not found/);
});
