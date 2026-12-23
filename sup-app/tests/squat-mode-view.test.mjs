import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadTs, miniReact } from './helpers/harness.mjs';

function text(tree) {
  if (Array.isArray(tree)) return tree.map(text).join('');
  if (tree == null || typeof tree === 'boolean') return '';
  return typeof tree === 'object' ? text(tree.props?.children) : String(tree);
}
function nodes(tree) {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (!tree || typeof tree !== 'object') return [];
  return [tree, ...nodes(tree.props?.children)];
}
function view({ connected = true, baseline = {}, running = false } = {}) {
  const { react, mount } = miniReact();
  const squat = { baseline, available: true, loaded: true, reading: { ready: true, cycles: Array(23).fill({ form: 'upright' }) } };
  const component = loadTs('src/features/squat/SquatModeView.tsx', { mocks: {
    react, 'react-native': { View: 'View', Text: 'Text', StyleSheet: { create: x => x } },
    '../../contexts/IMUContext': { useIMUContext: () => ({ squat, bothConnected: connected, activeMode: running ? 'squat' : null, endMode() {} }) },
    '../../components/ui/PressFeedback': { default: 'Button' },
    './SquatFigure': { default: 'Figure' }, './SquatSessionSummary': { default: 'Summary' }, './SquatUpdate': { default: 'Update' },
  }}).default;
  return mount(() => component({ onStart() {} })).render();
}
test('idle calibrated squat screen shows start guidance; live session still shows its count', () => {
  assert.match(text(view()), /tap ‘start s’quat’ to start tracking your squatting posture/);
  assert.doesNotMatch(text(view()), /23last session/);
  assert.match(text(view()), /start s’quat/);
  assert.match(text(view({ running: true })), /23squats/);
});
test('disconnected squat screen retains its connection guidance', () => {
  for (const baseline of [{}, null]) {
    const tree = view({ connected: false, baseline });
    assert.match(text(tree), /connect both s’pots to begin/);
    assert.equal(nodes(tree).some(node => node.type === 'Button' && text(node).includes('start s’quat')), false);
  }
});
