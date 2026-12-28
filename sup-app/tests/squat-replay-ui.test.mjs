import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadTs, miniReact } from './helpers/harness.mjs';

function nodes(tree) {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (!tree || typeof tree !== 'object') return [];
  return [tree, ...nodes(tree.props?.children)];
}
function text(tree) {
  if (Array.isArray(tree)) return tree.map(text).join('');
  if (tree == null || typeof tree === 'boolean') return '';
  return typeof tree === 'object' ? text(tree.props?.children) : String(tree);
}
test('replay shows posture colors, a paused gap, and the selected posture when scrubbed', () => {
  const hooks = miniReact();
  const component = loadTs('src/features/squat/SquatReplay.tsx', { mocks: {
    react: hooks.react,
    'react-native': { View: 'View', Text: 'Text', StyleSheet: { create: x => x }, PanResponder: { create: handlers => ({ panHandlers: handlers }) } },
    '@expo/vector-icons': { Ionicons: 'Icon' },
    '../../components/ui/PressFeedback': { default: 'Button' },
    './SquatFigure': { default: 'Figure' },
  }}).default;
  const replay = { startedAt: 1000, endedAt: 5000, samples: [
    { at: 1000, progress: 0, form: 'upright', reps: 0 },
    { at: 2000, progress: 0.5, form: 'slouched', reps: 0 },
    { at: 3000, progress: 0.5, form: 'slouched', reps: 0, gap: true },
    { at: 4000, progress: 0, form: 'severe', reps: 1 },
    { at: 5000, progress: 0, form: 'upright', reps: 1 },
  ] };
  const dragging = [];
  const view = hooks.mount(() => component({ replay, onScrubbingChange: value => dragging.push(value) }));
  let tree = view.render();
  assert.match(text(tree), /good alignment/);
  for (const color of ['#4CAF50', '#FF9800', '#999999', '#F44336']) {
    assert.ok(nodes(tree).some(n => n.props?.style?.backgroundColor === color), `missing ${color}`);
  }
  let track = nodes(tree).find(n => n.props?.accessibilityLabel === 'squat session replay timeline');
  track.props.onLayout({ nativeEvent: { layout: { width: 100 } } });
  track.props.onPanResponderGrant({ nativeEvent: { locationX: 30 } });
  tree = view.render();
  assert.match(text(tree), /spine rounding/);
  track = nodes(tree).find(n => n.props?.accessibilityLabel === 'squat session replay timeline');
  track.props.onPanResponderMove(null, { dx: 30 });
  tree = view.render();
  assert.match(text(tree), /tracking paused · no readings/);
  track.props.onPanResponderRelease();
  assert.deepEqual(dragging, [true, false]);
  view.unmount();
});
