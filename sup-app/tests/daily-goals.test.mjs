// Daily goals: the hardcoded bank, daily offer picks, auto-completion rules,
// and daily_goals / goal-data queries.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadTs, fakeSupabase, eqs, opArg } from './helpers/harness.mjs';

const { GOAL_BANK } = loadTs('src/lib/goals/goalBank.ts');
const { dailyOffers, goalSetFor, sectionsFor, groupByDate } = loadTs('src/lib/goals/dailyGoals.ts');
const { evaluateRule, ruleFeasible, ruleSources, dayPartOf } = loadTs('src/lib/goals/goalRules.ts');

const ON = { notificationsAllowed: true, yesterdaySupScore: null, yesterdayDeskMs: null };
const ALL_ON = { ...ON, frequency: 'active', presets: ['morning', 'afternoon', 'evening', 'late_night'] };
const at = (h, m = 0) => new Date(2026, 10, 20, h, m).getTime();
const MIN = 60_000;
const emptyDay = () => ({ checkIns: [], sessions: [], workouts: [], strolls: [], squats: [], supScore: null, yesterdaySupScore: null, yesterdayDeskMs: null });
const day = (patch) => ({ ...emptyDay(), ...patch });
const evalRule = (rule, patch) => evaluateRule(rule, day(patch));

test('bank has 50 unique, evaluable goals per difficulty per section, with the right sections per set', () => {
  assert.deepEqual(Object.keys(GOAL_BANK.hardware), ['posture', 'exercise', 'sitting', 'stroll', 'squat']);
  assert.deepEqual(Object.keys(GOAL_BANK.no_hardware), ['posture', 'exercise']);
  for (const [set, sections] of Object.entries(GOAL_BANK)) {
    for (const [section, tiers] of Object.entries(sections)) {
      assert.deepEqual(Object.keys(tiers), ['easy', 'medium', 'hard']);
      const rules = [];
      for (const [difficulty, goals] of Object.entries(tiers)) {
        assert.equal(goals.length, 50, `${set}.${section}.${difficulty}`);
        for (const g of goals) {
          assert.ok(g.text.trim() && g.text.length <= 200 && g.rule.length <= 64, g.rule);
          const result = evaluateRule(g.rule, emptyDay());
          assert.notEqual(result.blocked, 'unknown goal', g.rule);
          assert.equal(result.done, false, `${g.rule} is done with no data`);
        }
        rules.push(...goals.map((g) => g.rule));
      }
      assert.deepEqual(rules.filter((r, i) => rules.indexOf(r) !== i), [], `${set}.${section} duplicates`);
    }
  }
});

test('sections draw on the right data: no-hardware posture is check-ins only; one section per mode', () => {
  const sources = (set, section) => new Set(Object.values(GOAL_BANK[set][section]).flat().flatMap((g) => ruleSources(g.rule)));
  assert.deepEqual([...sources('no_hardware', 'posture')], ['checkIns']);
  assert.deepEqual([...sources('no_hardware', 'exercise')], ['workouts']);
  // Hardware posture: check-ins plus posture across every mode together.
  assert.deepEqual([...sources('hardware', 'posture')].sort(), ['checkIns', 'sessions', 'squats', 'strolls']); // squats: all_modes only
  assert.ok([...sources('hardware', 'sitting')].every((s) => s === 'sessions' || s === 'daily'));
  assert.deepEqual([...sources('hardware', 'stroll')], ['strolls']);
  assert.deepEqual([...sources('hardware', 'squat')], ['squats']);
});

test('s\'it has time and posture goals, half each; hardware posture is half check-ins, half all-mode posture', () => {
  const kinds = (section, difficulty) => GOAL_BANK.hardware[section][difficulty].map((g) => g.rule.split(':')[0]);
  for (const difficulty of ['easy', 'medium', 'hard']) {
    const sit = kinds('sitting', difficulty);
    assert.equal(sit.filter((k) => k.startsWith('dk_')).length, 25, `s'it ${difficulty} time goals`);
    assert.equal(sit.filter((k) => /^(up_|sev_|slo_|fwd_|tilt_)/.test(k)).length, 25, `s'it ${difficulty} posture goals`);
    const posture = kinds('posture', difficulty);
    assert.equal(posture.filter((k) => k.startsWith('ci_')).length, 25, `posture ${difficulty} check-ins`);
    assert.equal(posture.filter((k) => k.startsWith('all_')).length, 25, `posture ${difficulty} all-mode goals`);
  }
  // s'it's posture goals say they're about s'it, so they don't read like the all-mode ones.
  const sitShare = Object.values(GOAL_BANK.hardware.sitting).flat().filter((g) => /^(up_pct|up_sess|sev_|slo_|fwd_|tilt_)/.test(g.rule));
  assert.ok(sitShare.length > 0 && sitShare.every((g) => g.text.startsWith("have a s'it session of ")), 'posture-share goals name one s\'it session');
  const allShare = Object.values(GOAL_BANK.hardware.posture).flat().filter((g) => /^all_(pct|slo|sev|fwd|tilt)/.test(g.rule));
  assert.ok(allShare.length > 0 && allShare.every((g) => g.text.startsWith("have a s'it session or s'troll of ")), 'all-mode share goals name one session');
  // Posture-share goals in every section are about one session, not the day's total.
  const shareGoals = Object.values(GOAL_BANK.hardware).flatMap((sec) => Object.values(sec).flat())
    .filter((g) => /% (or more|of them)|under \d/.test(g.text));
  assert.deepEqual(shareGoals.filter((g) => !/^have a s'(it|troll|quat) (session )?/.test(g.text) || / overall\b/.test(g.text)).map((g) => g.text), []);
});

test('goal set follows hardware; the mode sections are only for hardware users', () => {
  assert.equal(goalSetFor(true), 'hardware');
  assert.equal(goalSetFor(false), 'no_hardware');
  assert.deepEqual(sectionsFor('hardware'), ['posture', 'exercise', 'sitting', 'stroll', 'squat']);
  assert.deepEqual(sectionsFor('no_hardware'), ['posture', 'exercise']);
});

test('offers are one easy/medium/hard per section, stable within a day, and vary across days', () => {
  const offers = dailyOffers('user-1', '2026-11-20', 'hardware', ALL_ON);
  assert.deepEqual(offers.map((s) => s.section), ['posture', 'exercise', 'sitting', 'stroll', 'squat']);
  for (const { section, offers: list } of offers) {
    assert.deepEqual(list.map((o) => o.difficulty), ['easy', 'medium', 'hard']);
    for (const o of list) {
      const def = GOAL_BANK.hardware[section][o.difficulty].find((g) => g.rule === o.goalId);
      assert.equal(o.text, def.text);
    }
  }
  assert.deepEqual(dailyOffers('user-1', '2026-11-20', 'hardware', ALL_ON), offers);
  const ids = (userId, date) => dailyOffers(userId, date, 'no_hardware', ALL_ON).flatMap((s) => s.offers.map((o) => o.goalId)).join();
  const days = new Set(Array.from({ length: 30 }, (_, i) => ids('user-1', `2026-11-${String(i + 1).padStart(2, '0')}`)));
  assert.ok(days.size >= 28, `only ${days.size} distinct days of offers`);
  assert.notEqual(ids('user-1', '2026-11-20'), ids('user-2', '2026-11-20'));
});

test('check-in goals respect the daily cap and active presets', () => {
  const light = { ...ON, frequency: 'light', presets: ['morning'] };
  assert.equal(ruleFeasible('ci_done:3', light), true);
  assert.equal(ruleFeasible('ci_done:4', light), false);
  assert.equal(ruleFeasible('ci_part:morning:2', light), true);
  assert.equal(ruleFeasible('ci_part:evening:1', light), false);
  assert.equal(ruleFeasible('ci_parts:2', light), false);
  assert.equal(ruleFeasible('ci_rate:100:6', { ...ON, frequency: 'medium', presets: ['morning'] }), true);
  assert.equal(ruleFeasible('ci_done:1', { ...ON, frequency: null, presets: [] }), false);
  assert.equal(ruleFeasible('dk_total:30', { ...ON, frequency: null, presets: [] }), true);

  for (const settings of [light, { ...ON, frequency: 'light', presets: ['late_night'] }]) {
    for (const { section, offers } of dailyOffers('user-1', '2026-11-20', 'no_hardware', settings)) {
      if (section === 'posture') assert.equal(offers.length, 3, 'a light-reminder user still gets every tier');
      for (const o of offers) assert.ok(ruleFeasible(o.goalId, settings), o.goalId);
    }
  }
  const off = dailyOffers('user-1', '2026-11-20', 'hardware', { ...ON, frequency: null, presets: [] });
  assert.equal(off.find((s) => s.section === 'posture').offers.length, 3, 'hardware users keep posture-quality goals');
  assert.equal(dailyOffers('user-1', '2026-11-20', 'no_hardware', { ...ON, frequency: null, presets: [] })[0].offers.length, 0);
});

test('check-in rules count responses, speed, parts of the day and runs; dismissals never count', () => {
  const ci = (sentH, sentM, delayMin, action) => ({
    sentAt: at(sentH, sentM),
    interactedAt: delayMin == null ? null : at(sentH, sentM) + delayMin * MIN,
    action: action ?? null,
  });
  const checkIns = [ci(9, 0, 5, 'DONE'), ci(10, 0, 40, 'expo.modules.notifications.actions.DEFAULT'),
    ci(13, 0, null), ci(14, 0, 2, 'DISMISS'), ci(18, 0, 8, 'DONE')];
  assert.equal(evalRule('ci_done:2', { checkIns }).done, true);
  assert.equal(evalRule('ci_done:3', { checkIns }).current, 2);
  assert.equal(evalRule('ci_resp:3', { checkIns }).done, true);
  assert.equal(evalRule('ci_resp:4', { checkIns }).done, false);
  assert.equal(evalRule('ci_fast:2:10', { checkIns }).done, true);
  assert.equal(evalRule('ci_fast:3:10', { checkIns }).done, false);
  assert.equal(evalRule('ci_dfast:2:10', { checkIns }).done, true);
  assert.equal(evalRule('ci_first:5', { checkIns }).done, true);
  assert.equal(evalRule('ci_first:4', { checkIns }).blocked, "today's first check-in was missed");
  assert.equal(evalRule('ci_part:morning:2', { checkIns }).done, true);
  assert.equal(evalRule('ci_part:afternoon:1', { checkIns }).done, false);
  assert.equal(evalRule('ci_parts:2', { checkIns }).done, true);
  assert.equal(evalRule('ci_parts:3', { checkIns }).done, false);
  assert.equal(evalRule('ci_run:2', { checkIns }).done, true);
  assert.equal(evalRule('ci_run:3', { checkIns }).done, false);
  assert.equal(evalRule('ci_rate:60:5', { checkIns }).done, true); // 3 of 5
  assert.equal(evalRule('ci_rate:75:5', { checkIns }).done, false);
  const clean = evalRule('ci_clean:2', { checkIns });
  assert.equal(clean.done, false);
  assert.match(clean.blocked, /dismissed/);
  assert.equal(evalRule('ci_clean:2', { checkIns: [checkIns[0], checkIns[4]] }).done, true);
  assert.equal(dayPartOf(at(0, 30)), 'late_night');
  assert.equal(dayPartOf(at(4, 0)), null);
});

test('posture-quality rules use s\'it sessions and the s\'core; "under X%" goals need one session of the minimum length', () => {
  const session = (startH, mins, totals) => ({ startedAt: at(startH), endedAt: at(startH) + mins * MIN, durationMs: mins * MIN, stateTotals: totals });
  const sessions = [
    session(9, 40, { upright: 24 * MIN, slouched: 10 * MIN, severe: 2 * MIN, forward_lean: 4 * MIN, transition: 9 * MIN }),
    session(14, 20, { upright: 6 * MIN, slouched: 10 * MIN, severe: 4 * MIN }),
  ];
  assert.equal(evalRule('up_min:30', { sessions }).done, true);
  // Per session (transition excluded): 9am 40 min, 60% upright; 2pm 20 min, 30% upright.
  assert.equal(evalRule('up_pct:60:40', { sessions }).done, true);
  assert.equal(evalRule('up_pct:30:20', { sessions }).done, true);
  const up = evalRule('up_pct:50:45', { sessions });
  assert.deepEqual([up.done, up.current], [false, 40], 'needs one session of the minimum length, not the day\'s total');
  assert.equal(evalRule('up_pct:61:20', { sessions }).current, 0);
  assert.equal(evalRule('up_sess:60:30', { sessions }).done, true);
  assert.equal(evalRule('up_sess:60:45', { sessions }).done, false);
  // Per session (transition excluded): 9am 40 min, 5% severe; 2pm 20 min, 20% severe.
  assert.equal(evalRule('sev_max:12:40', { sessions }).done, true);
  assert.equal(evalRule('sev_max:10:20', { sessions }).done, true, 'a session over the limit doesn\'t stop another');
  const sev = evalRule('sev_max:5:20', { sessions });
  assert.deepEqual([sev.done, sev.current, sev.blocked], [false, 0, undefined], 'not blocked: a later session can still meet it');
  const short = evalRule('sev_max:12:45', { sessions });
  assert.deepEqual([short.done, short.current], [false, 40], 'needs one session of the minimum length, not the day\'s total');
  assert.equal(evalRule('sc_score:60', { supScore: 61 }).done, true);
  assert.equal(evalRule('sc_score:55', {}).done, false, 'no tracking stays at the daily 50 start');
  assert.equal(evalRule('sc_beat:3', { supScore: 64, yesterdaySupScore: 62 }).done, false);
  assert.equal(evalRule('sc_beat:3', { supScore: 65, yesterdaySupScore: 62 }).done, true);
});

test('desk rules use session time, counts, parts of the day and yesterday', () => {
  const session = (startH, mins) => ({ startedAt: at(startH), endedAt: at(startH) + mins * MIN, durationMs: mins * MIN, stateTotals: null });
  const sessions = [session(8, 50), session(13, 25), session(18, 10)];
  assert.equal(evalRule('dk_total:85', { sessions }).done, true);
  assert.equal(evalRule('dk_total:90', { sessions }).current, 85);
  assert.equal(evalRule('dk_count:2:20', { sessions }).done, true);
  assert.equal(evalRule('dk_count:3:20', { sessions }).done, false);
  assert.equal(evalRule('dk_long:50', { sessions }).done, true);
  assert.equal(evalRule('dk_part:afternoon:20', { sessions }).done, true);
  assert.equal(evalRule('dk_part:evening:20', { sessions }).done, false);
  assert.equal(evalRule('dk_parts:3:10', { sessions }).done, true);
  assert.equal(evalRule('dk_ptotal:morning:45', { sessions }).done, true);
  assert.equal(evalRule('dk_beat:20', { sessions, yesterdayDeskMs: 60 * MIN }).done, true);
  assert.equal(evalRule('dk_beat:30', { sessions, yesterdayDeskMs: 60 * MIN }).done, false);
});

test('exercise rules read logged sets, reps, holds, minutes, names, ratings and desk timing', () => {
  const workouts = [
    { id: 'w1', performed_on: '2026-11-20', back_feeling: 4, created_at: new Date(at(12)).toISOString(), exercises: [
      { name: 'Plank', category: 'strength', unit: 'seconds', values: [30, 30] },
      { name: 'Glute bridge', category: 'strength', unit: 'reps', values: [12, 12, 12] },
      { name: 'Yoga', category: 'other', unit: 'minutes', values: [20] },
    ] },
    { id: 'w2', performed_on: '2026-11-20', back_feeling: 2, created_at: new Date(at(8)).toISOString(), exercises: [
      { name: 'Wall sit', category: 'strength', unit: 'seconds', values: [45] },
    ] },
  ];
  const sessions = [{ startedAt: at(9), endedAt: at(10), durationMs: 60 * MIN, stateTotals: null }];
  assert.equal(evalRule('ex_log:2', { workouts }).done, true);
  assert.equal(evalRule('ex_kinds:4', { workouts }).done, true);
  assert.equal(evalRule('ex_one:3', { workouts }).done, true);
  assert.equal(evalRule('ex_one:4', { workouts }).done, false);
  assert.equal(evalRule('ex_sets:6', { workouts }).done, true);
  assert.equal(evalRule('ex_reps:36', { workouts }).done, true);
  assert.equal(evalRule('ex_hold:105', { workouts }).done, true);
  assert.equal(evalRule('ex_named:plank:60', { workouts }).done, true);
  assert.equal(evalRule('ex_named:plank:61', { workouts }).done, false);
  assert.equal(evalRule('ex_named:glute:36', { workouts }).done, true);
  assert.equal(evalRule('ex_named:yoga:20', { workouts }).done, true);
  assert.equal(evalRule('ex_min:25', { workouts }).done, false);
  assert.equal(evalRule('ex_mix', { workouts }).done, true);
  assert.equal(evalRule('ex_feel:4', { workouts }).done, true);
  assert.equal(evalRule('ex_feel:5', { workouts }).done, false);
  assert.equal(evalRule('ex_custom:1', { workouts }).done, true); // "Wall sit"
  assert.equal(evalRule('ex_acts:1', { workouts }).done, true);
  assert.equal(evalRule('ex_desk:1', { workouts, sessions }).done, true); // w1 saved after the 10am session ended
  assert.equal(evalRule('ex_desk:2', { workouts, sessions }).done, false);
  assert.equal(evalRule('ex_dmin:20', { workouts, sessions }).done, true);
  assert.equal(evalRule('ex_desk:1', { workouts }).done, false, 'no desk session, nothing counts');
  assert.equal(evalRule('ex_desk:1', { workouts, sessions: sessions.map((x) => ({ ...x, running: true })) }).done, false,
    'a running s\'it session isn\'t finished yet');
});

test('s\'troll rules use walking time (not standing still), sessions, parts of the day and walking posture', () => {
  const stroll = (startH, walkMin, totals = { upright: walkMin * MIN }) =>
    ({ startedAt: at(startH), endedAt: at(startH) + (walkMin + 5) * MIN, walkingMs: walkMin * MIN, stateTotals: totals });
  const strolls = [
    stroll(8, 30, { upright: 18 * MIN, forward_lean: 6 * MIN, slouched: 3 * MIN, severe: 1 * MIN, tilted_left: 2 * MIN }),
    stroll(13, 12),
    stroll(19, 6, { upright: 2 * MIN, slouched: 4 * MIN }),
  ];
  assert.equal(evalRule('wk_total:48', { strolls }).done, true);
  assert.equal(evalRule('wk_total:50', { strolls }).current, 48, 'standing still is not walking');
  assert.equal(evalRule('wk_count:2:10', { strolls }).done, true);
  assert.equal(evalRule('wk_count:3:10', { strolls }).done, false);
  assert.equal(evalRule('wk_long:30', { strolls }).done, true);
  assert.equal(evalRule('wk_long:31', { strolls }).done, false);
  assert.equal(evalRule('wk_part:afternoon:12', { strolls }).done, true);
  assert.equal(evalRule('wk_part:evening:10', { strolls }).done, false);
  assert.equal(evalRule('wk_ptotal:morning:30', { strolls }).done, true);
  assert.equal(evalRule('wk_parts:3:5', { strolls }).done, true);
  assert.equal(evalRule('wk_parts:3:10', { strolls }).done, false);
  assert.equal(evalRule('wk_up:32', { strolls }).done, true); // 18 + 12 + 2
  // Upright per s'troll: 60% of 30 min, 100% of 12 min, 33% of 6 min.
  assert.equal(evalRule('wk_pct:60:30', { strolls }).done, true);
  assert.deepEqual([evalRule('wk_pct:65:30', { strolls }).done, evalRule('wk_pct:65:30', { strolls }).current], [false, 12]);
  assert.equal(evalRule('wk_pct:65:12', { strolls }).done, true);
  // Per s'troll: 8am 30 min walked, 13% slouched or severe, 20% forward, 7% tilted, 3% severe;
  // 1pm 12 min all upright; 7pm 6 min, 67% slouched.
  assert.equal(evalRule('wk_slo:15:30', { strolls }).done, true);
  const slo = evalRule('wk_slo:13:30', { strolls });
  assert.deepEqual([slo.done, slo.current, slo.blocked], [false, 12, undefined], 'best s\'troll still under 13% walked 12 min');
  assert.equal(evalRule('wk_slo:13:12', { strolls }).done, true, 'a shorter s\'troll under the limit is enough');
  assert.equal(evalRule('wk_fwd:25:30', { strolls }).done, true);
  assert.equal(evalRule('wk_tilt:7:30', { strolls }).done, true);
  assert.equal(evalRule('wk_sev:3:30', { strolls }).done, false); // 3.3%
  assert.equal(evalRule('wk_slo:20:31', { strolls }).done, false, 'needs one s\'troll of the minimum walking time');
});

test('s\'quat rules count squats, sessions, parts of the day (by session start) and back form', () => {
  const session = (h, m, counts) => ({ startedAt: at(h, m), squatCount: Object.values(counts).reduce((a, b) => a + b, 0), formCounts: counts });
  const squats = [session(9, 0, { upright: 12 }), session(9, 1, { forward_lean: 3 }), session(18, 0, { slouched: 5 })];
  assert.equal(evalRule('sq_reps:20', { squats }).done, true);
  assert.equal(evalRule('sq_reps:21', { squats }).current, 20);
  assert.equal(evalRule('sq_sess:2:5', { squats }).done, true);
  assert.equal(evalRule('sq_sess:3:3', { squats }).done, true);
  assert.equal(evalRule('sq_sess:2:6', { squats }).done, false);
  assert.equal(evalRule('sq_set:12', { squats }).done, true);
  assert.equal(evalRule('sq_set:13', { squats }).done, false);
  assert.equal(evalRule('sq_good:12', { squats }).done, true);
  assert.equal(evalRule('sq_pct:60:12', { squats }).done, true); // the all-upright session of 12
  const pct = evalRule('sq_pct:60:20', { squats });
  assert.deepEqual([pct.done, pct.current], [false, 12], 'needs one session of 20, not 20 across the day');
  assert.equal(evalRule('sq_part:morning:15', { squats }).done, true);
  assert.equal(evalRule('sq_part:evening:6', { squats }).done, false);
  assert.equal(evalRule('sq_parts:2:5', { squats }).done, true);
  assert.equal(evalRule('sq_parts:2:6', { squats }).done, false);
  // "Under X%" goals go by one session: 12 upright, 3 leaning forward, 5 slouched.
  assert.equal(evalRule('sq_slo:10:12', { squats }).done, true);
  assert.equal(evalRule('sq_slo:50:5', { squats }).done, true, 'the 100% slouched session doesn\'t stop the others');
  const slo = evalRule('sq_slo:10:13', { squats });
  assert.deepEqual([slo.done, slo.current, slo.blocked], [false, 12, undefined], 'needs one session of 13, not 20 across the day');
  assert.equal(evalRule('sq_fwd:50:12', { squats }).done, true);
  assert.equal(evalRule('sq_fwd:50:15', { squats }).done, false);
  assert.equal(evalRule('sq_tilt:5:12', { squats }).done, true);
  // A session started at 11:58 counts all its squats for the morning, even ones after noon.
  assert.equal(evalRule('sq_part:morning:4', { squats: [session(11, 58, { upright: 4 })] }).done, true);
  assert.equal(evalRule('sq_reps:1', { squats: [session(9, 0, {})] }).done, false, 'a session with no squats yet');
});

test('all-mode posture rules add s\'it and s\'troll walking time by posture state; s\'quat only counts as a mode', () => {
  const sessions = [{ startedAt: at(9), endedAt: at(10), durationMs: 60 * MIN,
    stateTotals: { upright: 20 * MIN, slouched: 5 * MIN, transition: 5 * MIN } }];
  const strolls = [{ startedAt: at(12), endedAt: at(12, 30), walkingMs: 20 * MIN,
    stateTotals: { upright: 14 * MIN, forward_lean: 4 * MIN, transition: 2 * MIN } }];
  const squats = [{ startedAt: at(18), squatCount: 20, formCounts: { upright: 15, severe: 5 } }];
  // Tracked: 25 s'it + 18 s'troll = 43 min (transition left out). Upright: 20 + 14 = 34.
  assert.equal(evalRule('all_min:43', { sessions, strolls, squats }).done, true);
  assert.equal(evalRule('all_min:44', { sessions, strolls, squats }).current, 43, 'squats add no posture time');
  assert.equal(evalRule('all_up:34', { sessions, strolls, squats }).done, true);
  assert.equal(evalRule('all_up:35', { sessions, strolls, squats }).done, false);
  // Upright per session: the s'it session 80% of 60 min, the s'troll 70% of 20 min walked.
  assert.equal(evalRule('all_pct:80:60', { sessions, strolls, squats }).done, true);
  assert.equal(evalRule('all_pct:81:60', { sessions, strolls, squats }).done, false);
  assert.equal(evalRule('all_pct:70:20', { sessions, strolls, squats }).done, true, 'the s\'troll alone is enough');
  // "Under X%" goals: one s'it session (60 min, 20% slouched, 0% forward) or one s'troll (20 min walked, 0% slouched, 20% forward).
  assert.equal(evalRule('all_slo:15:20', { sessions, strolls, squats }).done, true, 'the s\'troll is under 15% slouched');
  const slo = evalRule('all_slo:15:21', { sessions, strolls, squats });
  assert.deepEqual([slo.done, slo.current, slo.blocked], [false, 20, undefined]);
  assert.equal(evalRule('all_slo:25:60', { sessions, strolls, squats }).done, true, 'the s\'it session is under 25%');
  assert.equal(evalRule('all_sev:1:60', { sessions, strolls, squats }).done, true, 'severe squats are not posture time');
  assert.equal(evalRule('all_fwd:10:60', { sessions, strolls, squats }).done, true);
  assert.equal(evalRule('all_fwd:10:61', { sessions, strolls, squats }).done, false);
  assert.equal(evalRule('all_tilt:1:20', { sessions, strolls, squats }).done, true);
  assert.equal(evalRule('all_pct:75:61', { sessions, strolls, squats }).done, false, 'needs one session of the minimum length');
  assert.equal(evalRule('all_modes:3', { sessions, strolls, squats }).done, true);
  assert.equal(evalRule('all_modes:3', { sessions, strolls }).current, 2);
  assert.equal(evalRule('all_modes:3', { sessions, strolls, squats: [{ startedAt: at(18), squatCount: 0, formCounts: {} }] }).current, 2,
    'a s\'quat session with no squats is not a mode used');
  assert.equal(evalRule('all_modes:2', { squats }).done, false);
  assert.equal(evalRule('all_up:20', { sessions }).done, true, 'one mode is enough for the time goals');
});

test('groupByDate puts newest day first and keeps order within a day', () => {
  const g = (id, goal_date) => ({ id, goal_date });
  const grouped = groupByDate([g('a', '2026-11-18'), g('b', '2026-11-20'), g('c', '2026-11-18'), g('d', '2026-11-19')]);
  assert.deepEqual(grouped.map((d) => [d.date, d.goals.map((x) => x.id)]),
    [['2026-11-20', ['b']], ['2026-11-19', ['d']], ['2026-11-18', ['a', 'c']]]);
});

function loadService(respond) {
  const sb = fakeSupabase(respond);
  const service = loadTs('src/services/goals/dailyGoalsService.ts', { mocks: { '@/src/lib/supabase': sb.module } });
  return { ...sb, service };
}

test('hardware check looks for any posture session of this user only', async () => {
  const { service, queries } = loadService(() => ({ data: [{ id: 's1' }], error: null }));
  assert.equal(await service.hasLoggedPostureSession('user-1'), true);
  assert.equal(queries[0].table, 'posture_sessions');
  assert.deepEqual(eqs(queries[0]), { user_id: 'user-1' });
  assert.equal(opArg(queries[0], 'limit'), 1);
  const none = loadService(() => ({ data: [], error: null }));
  assert.equal(await none.service.hasLoggedPostureSession('user-1'), false);
  assert.deepEqual(none.queries.map((q) => q.table), ['posture_sessions', 'stroll_sessions', 'squat_sessions']);
  assert.deepEqual(eqs(none.queries[1]), { user_id: 'user-1' });
  const strollOnly = loadService((q) => ({ data: q.table === 'stroll_sessions' ? [{ id: 'w1' }] : [], error: null }));
  assert.equal(await strollOnly.service.hasLoggedPostureSession('user-1'), true, 's\'troll-only users get the mode sections too');
  const squatOnly = loadService((q) => ({ data: q.table === 'squat_sessions' ? [{ id: 'q1' }] : [], error: null }));
  assert.equal(await squatOnly.service.hasLoggedPostureSession('user-1'), true, 's\'quat-only users get the mode sections too');
  const failing = loadService((q) => (q.table === 'stroll_sessions' ? { data: null, error: new Error('offline') } : { data: [], error: null }));
  await assert.rejects(failing.service.hasLoggedPostureSession('user-1'), /offline/);
});

test('picking stores the rule as goal_id with the text, set and local day', async () => {
  const { service, queries } = loadService(() => ({ data: { id: 'g1' }, error: null }));
  const offer = { goalId: 'ci_done:2', set: 'no_hardware', section: 'posture', difficulty: 'easy', text: 'x' };
  await service.pickGoal('user-1', '2026-11-20', offer);
  assert.equal(queries[0].table, 'daily_goals');
  assert.deepEqual(opArg(queries[0], 'insert'), {
    user_id: 'user-1', goal_date: '2026-11-20', goal_set: 'no_hardware', section: 'posture',
    difficulty: 'easy', goal_id: 'ci_done:2', goal_text: 'x',
  });
});

test('un-picking never deletes a completed goal; completing never overwrites an earlier completion', async () => {
  const { service, queries } = loadService(() => ({ data: [{ id: 'g1' }], error: null }));
  await service.unpickGoal('user-1', 'g1');
  assert.deepEqual(eqs(queries[0]), { id: 'g1', user_id: 'user-1' });
  assert.deepEqual(queries[0].ops.find(([m]) => m === 'is'), ['is', 'completed_at', null]);

  assert.deepEqual(await service.markGoalsCompleted('user-1', []), []);
  assert.equal(queries.length, 1, 'no write when nothing completed');
  await service.markGoalsCompleted('user-1', ['g1', 'g2']);
  assert.deepEqual(eqs(queries[1]), { user_id: 'user-1' });
  assert.deepEqual(queries[1].ops.find(([m]) => m === 'in'), ['in', 'id', ['g1', 'g2']]);
  assert.deepEqual(queries[1].ops.find(([m]) => m === 'is'), ['is', 'completed_at', null]);
  assert.equal(typeof opArg(queries[1], 'update').completed_at, 'string');
});

test('goal data queries are scoped to the user and the local day', async () => {
  const { service, queries } = loadService((q) => {
    if (q.table === 'reminder_log') return { data: [
      { sent_at: '2026-11-20T01:00:00Z', interaction_at: '2026-11-20T01:05:00Z', interaction_action: 'DONE', user_interacted: true },
      { sent_at: '2026-11-20T02:00:00Z', interaction_at: null, interaction_action: null, user_interacted: false },
    ], error: null };
    if (q.table === 'user_profile') return { data: { reminder_frequency: 'light', active_time_presets: ['morning'] }, error: null };
    return { data: [], error: null };
  });
  const checkIns = await service.fetchCheckInsForDay('user-1', '2026-11-20');
  assert.deepEqual(checkIns.map((c) => [c.interactedAt != null, c.action]), [[true, 'DONE'], [false, null]]);
  assert.deepEqual(eqs(queries[0]), { user_id: 'user-1' });
  assert.deepEqual(queries[0].ops.find(([m]) => m === 'neq'), ['neq', 'reminder_type', 're_engagement']);
  assert.equal(opArg(queries[0], 'gte'), 'sent_at');

  await service.fetchSessionsForDay('user-1', '2026-11-20');
  assert.deepEqual(eqs(queries[1]), { user_id: 'user-1' }, 'running s\'it sessions count too');
  const rows = loadService(() => ({ data: [
    { started_at: new Date(at(9)).toISOString(), ended_at: new Date(at(9, 20)).toISOString(), total_duration_ms: 20 * MIN, state_totals: null, is_completed_session: false },
    { started_at: new Date(at(7)).toISOString(), ended_at: new Date(at(8)).toISOString(), total_duration_ms: 60 * MIN, state_totals: null, is_completed_session: true },
  ], error: null }));
  assert.deepEqual((await rows.service.fetchSessionsForDay('user-1', '2026-11-20')).map((x) => x.running), [true, false]);
  await service.fetchWorkoutsForDay('user-1', '2026-11-20');
  assert.deepEqual(eqs(queries[2]), { user_id: 'user-1', performed_on: '2026-11-20' });
  await service.fetchStrollsForDay('user-1', '2026-11-20');
  assert.equal(queries[3].table, 'stroll_sessions');
  assert.deepEqual(eqs(queries[3]), { user_id: 'user-1' }, 'running s\'trolls count too');
  assert.equal(opArg(queries[3], 'gte'), 'started_at');
  assert.deepEqual(await service.fetchCheckInSettings('user-1'), { frequency: 'light', presets: ['morning'] });
});

test('completed history pages past the row limit and surfaces errors', async () => {
  const pages = [Array.from({ length: 500 }, (_, i) => ({ id: `a${i}` })), [{ id: 'b0' }]];
  const { service, queries } = loadService(() => ({ data: pages.shift(), error: null }));
  const rows = await service.fetchCompletedGoals('user-1');
  assert.equal(rows.length, 501);
  assert.deepEqual(queries.map((q) => q.ops.find(([m]) => m === 'range').slice(1)), [[0, 499], [500, 999]]);
  assert.deepEqual(queries[0].ops.find(([m]) => m === 'not'), ['not', 'completed_at', 'is', null]);
  const failing = loadService(() => ({ data: null, error: new Error('boom') }));
  await assert.rejects(failing.service.fetchCompletedGoals('user-1'), /boom/);
});

test('no goal is about the retired s’up s’core, and times read naturally (no “1.33333 hours”)', () => {
  const all = Object.values(GOAL_BANK).flatMap((sections) => Object.values(sections))
    .flatMap((tiers) => Object.values(tiers).flat());
  assert.equal(all.length, 1050);
  // The s'core isn't shown anywhere since XP replaced it (docs/xp.md), so goals can't use it.
  assert.deepEqual(all.filter((g) => /s'core|^sc_/.test(g.text + ' ' + g.rule)).map((g) => g.rule), []);
  // Whole or half hours ("2 hours", "1.5 hours"), otherwise hours and minutes ("1 hour 20 minutes").
  assert.deepEqual(all.filter((g) => /\d\.(?!5 hours)\d+ hours?/.test(g.text)).map((g) => g.text), []);
  assert.ok(all.some((g) => g.text === "track 1 hour 45 minutes in s'it"));
  assert.ok(all.some((g) => g.text === "walk 1 hour 40 minutes in s'troll"));
  // The s'it section and its goals are named after the mode, not "desk mode".
  assert.deepEqual(all.filter((g) => /desk/.test(g.text)).map((g) => g.text), []);
});

test('s\'quat goals read squat_sessions that started on the local day, running ones included', async () => {
  const { service, queries } = loadService(() => ({ data: [
    { started_at: new Date(at(9)).toISOString(), squat_count: 7, form_counts: { upright: 5, slouched: 2 } },
    { started_at: new Date(at(18)).toISOString(), squat_count: 0, form_counts: null },
  ], error: null }));
  assert.deepEqual(await service.fetchSquatSessionsForDay('user-1', '2026-11-20'), [
    { startedAt: at(9), squatCount: 7, formCounts: { upright: 5, slouched: 2 } },
    { startedAt: at(18), squatCount: 0, formCounts: {} },
  ]);
  assert.equal(queries[0].table, 'squat_sessions');
  assert.deepEqual(eqs(queries[0]), { user_id: 'user-1' }, 'not limited to completed sessions');
  assert.deepEqual(queries[0].ops.find(([m]) => m === 'gte'), ['gte', 'started_at', new Date(2026, 10, 20).toISOString()]);
  assert.deepEqual(queries[0].ops.find(([m]) => m === 'lt'), ['lt', 'started_at', new Date(2026, 10, 21).toISOString()]);
  const broken = loadService(() => ({ data: null, error: new Error('offline') }));
  await assert.rejects(broken.service.fetchSquatSessionsForDay('user-1', '2026-11-20'), /offline/, 'a failed read is reported, not shown as 0');
});
