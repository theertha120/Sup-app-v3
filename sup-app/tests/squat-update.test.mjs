import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadTs, miniReact, flush, fakeClock, fakeAsyncStorage, fakeSupabase, eqs } from './helpers/harness.mjs';

function coach() {
  let handler; const prompts = [];
  loadTs('supabase/functions/session-coach/index.ts', { globals: {
    Deno: { env: { get: () => 'test' }, serve: fn => { handler = fn; } },
    fetch: async (_url, init) => {
      prompts.push(JSON.parse(init.body).messages[0].content);
      return new Response(JSON.stringify({ content: [{ text: '{"color":"green","message":"your update"}' }] }));
    },
  }});
  return { prompts, async call(formCounts, previousUpdates = [], kind = 'squat_insight') {
    const response = await handler(new Request('https://example.test', { method: 'POST', body: JSON.stringify({
      kind, data: { formCounts, previousUpdates, dailySummary: null },
    }) }));
    assert.equal(response.status, 200); return response.json();
  }};
}

test('squat coach builds a rep-based prompt and enforces the 30% and 70% boundaries', async () => {
  const c = coach();
  for (const [good, other, color] of [[0, 0, 'yellow'], [0, 4, 'yellow'], [2, 8, 'red'], [3, 7, 'yellow'], [6, 4, 'yellow'], [7, 3, 'green']]) {
    const result = await c.call({ upright: good, tilted_right: other }, ['previous squat update']);
    assert.equal(result.color, color);
  }
  assert.match(c.prompts.at(-1), /Completed squats: 10/);
  assert.match(c.prompts.at(-1), /good alignment: 7 \(70%\)/);
  assert.match(c.prompts.at(-1), /tilting right: 3 squats \(30%\)/);
  assert.match(c.prompts.at(-1), /previous squat update/);
  assert.match(c.prompts.at(-1), /not time spent/);
  assert.match(c.prompts[0], /percentage unavailable/);
});

test('squat summary uses the end-of-session prompt and the same color boundaries', async () => {
  const c = coach();
  assert.equal((await c.call({ upright: 3, tilted_right: 7 }, ['earlier update'], 'squat_summary')).color, 'yellow');
  assert.match(c.prompts[0], /just ended a s'quat session/);
  assert.match(c.prompts[0], /end-of-session summary in 2–4 short sentences/);
  assert.match(c.prompts[0], /cue for the next session/);
  assert.match(c.prompts[0], /earlier update/);
  assert.equal((await c.call({ upright: 2, tilted_right: 8 }, [], 'squat_summary')).color, 'red');
  assert.equal((await c.call({}, [], 'squat_summary')).color, 'yellow');
});

test('ending a squat sends the finished session and ignores a late reply after a new session starts', async () => {
  const hooks = miniReact(), calls = []; let finish;
  const mod = loadTs('src/features/squat/useSquatCoachSummary.ts', { mocks: {
    react: hooks.react,
    '../../services/ai/claudeProvider': { claudeProvider: { getSquatSummary: data => { calls.push(data); return new Promise(resolve => { finish = resolve; }); } } },
  }});
  let active = false;
  const mounted = hooks.mount(() => mod.useSquatCoachSummary(active, 'user-1', () => {}));
  mounted.render(); active = true; let result = mounted.render();
  result.recordCycles([{ form: 'upright' }, { form: 'tilted_right' }]);
  result.recordUpdate('earlier squat update');
  active = false; mounted.render();
  assert.deepEqual(calls[0], { formCounts: { upright: 1, tilted_right: 1 }, previousUpdates: ['earlier squat update'], dailySummary: null });
  active = true; mounted.render();
  finish({ color: 'yellow', message: 'old summary' }); await flush();
  result = mounted.render(); assert.equal(result.summary, null);
  active = false; mounted.render();
  assert.deepEqual(calls[1].formCounts, {});
  finish({ color: 'yellow', message: 'no reps yet' }); await flush();
  result = mounted.render(); assert.equal(result.summary.message, 'no reps yet');
  mounted.unmount();
});

function nodes(tree) {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (!tree || typeof tree !== 'object') return [];
  return [tree, ...nodes(tree.props?.children)];
}

test('squat update sends only current reps and previous successful squat updates', async () => {
  const hooks = miniReact(), calls = [], saved = [], toasts = [], clock = fakeClock(Date.UTC(2026, 11, 20));
  const showToast = message => toasts.push(message);
  const storage = fakeAsyncStorage();
  const updateService = {
    getTodaySUpdates: async () => [], getRecentSUpdates: async () => [],
    saveSUpdate: async (...args) => saved.push(args),
  };
  const historyHook = loadTs('src/features/squat/useSquatUpdateHistory.ts', { globals: clock, mocks: {
    react: hooks.react, '@react-native-async-storage/async-storage': storage,
    '../../services/posture/s_updatesService': { sUpdatesService: updateService },
  }}).useSquatUpdateHistory;
  const mod = loadTs('src/features/squat/SquatUpdate.tsx', { globals: clock, mocks: {
    react: hooks.react,
    'react-native': { Image: 'Image', Modal: 'Modal', Text: 'Text', View: 'View', StyleSheet: { create: x => x } },
    '@expo/vector-icons': { Ionicons: 'Icon' },
    '../../components/ui/PressFeedback': { default: 'Button' },
    './skipMascots': { SKIPPER_MASCOTS: { green: 'green', yellow: 'yellow', red: 'red' }, SKIPPER_BORDERS: { green: 'green', yellow: 'yellow', red: 'red' } },
    '../../contexts/AuthContext': { useAuth: () => ({ userId: 'user-1' }) },
    '../../contexts/ToastContext': { useToast: () => ({ showToast }) },
    '../../lib/supabase': { supabase: { auth: { getUser: async () => ({ data: { user: null } }) } } },
    '../../services/ai/claudeProvider': { claudeProvider: { getSquatInsight: async data => { calls.push(data); return { message: `update ${calls.length}`, color: 'yellow' }; } } },
    '../../services/posture/s_updatesService': { sUpdatesService: updateService },
  }});
  const mounted = hooks.mount(() => mod.default({ active: true, onUpdate() {}, onEnd() {}, updateHistory: historyHook('user-1', showToast), sensorReadings: { type: 'Sensors', props: {} }, summary: { type: 'Summary', props: {} }, cycles: [{ form: 'upright' }, { form: 'tilted_right' }] }));
  let tree = mounted.render(); await flush(); tree = mounted.render();
  const press = label => nodes(tree).find(n => n.props?.accessibilityLabel === label).props.onPress();
  press("s'update"); await flush(); tree = mounted.render();
  assert.deepEqual(calls[0], { formCounts: { upright: 1, tilted_right: 1 }, previousUpdates: [], dailySummary: null });
  assert.deepEqual(saved[0].slice(0, 5), ['user-1', 'update 1', 'yellow', undefined, 'squat']);
  assert.match(saved[0][5], /^[0-9a-f-]{36}$/);
  assert.ok(nodes(tree).some(n => n.props?.accessibilityLabel === "s'quat s'update history"));
  const all = nodes(tree);
  assert.ok(all.findIndex(n => n.type === 'Sensors') < all.findIndex(n => n.type === 'Summary'));
  assert.ok(all.findIndex(n => n.type === 'Summary') < all.findIndex(n => n.props?.accessibilityLabel === "s'quat s'update history"));
  assert.ok(all.some(n => n.type === 'Image' && n.props.source === 'yellow'));
  assert.ok(all.some(n => n.type === 'View' && n.props.style?.flexDirection === 'row'
    && nodes(n).some(child => child.props?.accessibilityLabel === "s'update")
    && nodes(n).some(child => child.props?.accessibilityLabel === "end s'quat")));
  press("close s'update"); tree = mounted.render();
  press("s'update"); await flush(); tree = mounted.render();
  assert.equal(calls.length, 1); assert.match(toasts[0], /you can s'update again at/);
  clock.advance(2 * 60 * 60 * 1000);
  press("s'update"); await flush(); tree = mounted.render();
  assert.deepEqual(calls[1].previousUpdates, ['update 1']);
  mounted.unmount();
});

test('saved update history filters squat, walk and desk records by account and mode', async () => {
  const fake = fakeSupabase(() => ({ data: [], error: null }));
  const { sUpdatesService } = loadTs('src/services/posture/s_updatesService.ts', { mocks: { '@/src/lib/supabase': fake.module } });
  await sUpdatesService.getTodaySUpdates('user-1', 'squat');
  await sUpdatesService.getTodaySUpdates('user-1');
  await sUpdatesService.getRecentSUpdates('user-1', 1, 'squat');
  await sUpdatesService.getTodaySUpdates('user-1', 'walk');
  assert.deepEqual(fake.queries.map(q => eqs(q)), [
    { user_id: 'user-1', mode: 'squat' }, { user_id: 'user-1', mode: 'desk' }, { user_id: 'user-1', mode: 'squat' },
    { user_id: 'user-1', mode: 'walk' },
  ]);
  await sUpdatesService.saveSUpdate('user-1', 'walk update', 'green', undefined, 'walk');
  assert.equal(fake.queries.at(-1).ops.find(op => op[0] === 'insert')[1].mode, 'walk');
});

test('tracking screen preloads squat history before the squat tab opens and keeps it across tab switches', async () => {
  const hooks = miniReact(), calls = [];
  const row = { user_id: 'user-1', text: 'previous squat update', color: 'green' };
  const storage = fakeAsyncStorage();
  const hook = loadTs('src/features/squat/useSquatUpdateHistory.ts', { mocks: {
    react: hooks.react, '@react-native-async-storage/async-storage': storage,
    '../../services/posture/s_updatesService': { sUpdatesService: {
      getTodaySUpdates: async (user, mode) => { calls.push(['today', user, mode]); return [row]; },
      getRecentSUpdates: async (user, _limit, mode) => { calls.push(['recent', user, mode]); return []; },
    } },
  }}).useSquatUpdateHistory;
  const showToast = () => {}; let mode = 'desk', user = 'user-1';
  const mounted = hooks.mount(() => ({ mode, data: hook(user, showToast) }));
  mounted.render(); await flush(); let state = mounted.render();
  assert.equal(state.mode, 'desk'); assert.equal(state.data.history[0].text, 'previous squat update');
  mode = 'squat'; state = mounted.render(); assert.equal(state.data.history[0].text, 'previous squat update');
  mode = 'desk'; mounted.render(); mode = 'squat'; mounted.render(); assert.equal(calls.length, 2);
  user = 'user-2'; state = mounted.render(); assert.equal(state.data.history.length, 0);
  mounted.unmount();
});
