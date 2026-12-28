// Runs the real IMUProvider with fake BLE / Supabase sync / storage /
// notifications, driven by synthetic s'pot packets. Shared by the session and
// calibration tests.
import { fakeAsyncStorage, fakeClock, imuPacket, loadTs, miniReact, quietConsole } from './harness.mjs';

// `autoDesk`: connecting a s'pot also picks s'it, like a user tapping "start s'it"
// straight after connecting — the setup every pre-mode-picker test assumes.
// Pass false to test mode selection itself.
export function setupImu({ userId = 'user-1', storage = fakeAsyncStorage(), autoDesk = true } = {}) {
  const clock = fakeClock(new Date(2026, 10, 13, 9, 0).getTime());
  const { react, mount } = miniReact();
  const calls = { start: [], end: [], snapshot: [], rebuild: [], xp: [], alerts: [], dismissed: [], cancelReconnect: [], confirmReconnect: [],
    tracking: [], watchdog: [], orphaned: [], toasts: [],
    strollStart: [], strollSnapshot: [], strollEnd: [], strollRebuild: [], squatSave: [], squatRebuild: [] };
  let strollSeq = 0;
  let sessionSeq = 0;
  const showToast = (message, tone) => calls.toasts.push({ message, tone });
  const ble = { callbacks: null };
  const bleService = {
    setCallbacks: (...cbs) => { ble.callbacks = cbs; },
    stopScan() {}, scan: async () => true, connectDevice: async () => {},
    disconnectSlot: async (slot) => { ble.callbacks[1](slot, { connected: false, deviceId: null, deviceName: null }); },
    disconnectAll: async () => {},
    cancelReconnect: (slot) => calls.cancelReconnect.push(slot),
    confirmReconnect: (device, slot) => calls.confirmReconnect.push(slot),
    calibrate: async () => {},
    requestPermissions: async () => true,
    sendHapticPulse: async () => {},
  };
  const postureSync = {
    startSession: async (uid) => { calls.start.push(uid); return `sess-${++sessionSeq}`; },
    endSession: async (id, agg) => { calls.end.push({ id, agg: structuredClone(agg) }); },
    snapshotSession: async (id, agg) => { calls.snapshot.push({ id, agg: structuredClone(agg) }); },
    rebuildDailyFromSessions: async (uid, dateKey) => { calls.rebuild.push([uid, dateKey]); },
    closeOrphanedSession: async (id) => { calls.orphaned.push(id); return true; },
  };
  const strollSync = {
    startStroll: async (uid, startedAt) => { calls.strollStart.push({ uid, startedAt }); return uid ? `stroll-${++strollSeq}` : null; },
    snapshotStroll: async (id, agg) => { calls.strollSnapshot.push({ id, agg: structuredClone(agg) }); return true; },
    endStroll: async (id, agg, endedAt) => { calls.strollEnd.push({ id, agg: structuredClone(agg), endedAt }); return true; },
    rebuildStrollDaily: async (uid, dateKey) => { calls.strollRebuild.push([uid, dateKey]); },
  };
  const appStateListeners = new Set();
  const mod = loadTs('src/contexts/IMUContext.tsx', {
    mocks: {
      react,
      'react-native': { AppState: { currentState: 'active', addEventListener: (_e, cb) => { appStateListeners.add(cb); return { remove() { appStateListeners.delete(cb); } }; } } },
      '../components/ui/BrandAlert': { BrandAlert: 'BrandAlert' },
      '@react-native-async-storage/async-storage': storage,
      'react-native-ble-plx': {},
      '../services/BLEService': { bleService },
      './AuthContext': { useAuth: () => ({ userId }) },
      './ToastContext': { useToast: () => ({ showToast }) },
      '../services/posture/postureSyncService': postureSync,
      '../services/posture/strollSyncService': strollSync,
      './squatSyncService': {
        saveSquatSession: async snapshot => { calls.squatSave.push(structuredClone(snapshot)); },
        rebuildSquatDaily: async snapshot => { calls.squatRebuild.push(structuredClone(snapshot)); },
        logSquatWorkout: async () => {},
      },
      '../../services/ai/claudeProvider': { claudeProvider: { getSquatSummary: async () => ({ message: 'squat summary', color: 'yellow' }) } },
      '../services/xp/xpService': { syncDayXp: async (uid, dateKey) => { calls.xp.push([uid, dateKey]); return null; } },
      // Same fake, as imported by the s'quat sync hook (src/features/squat).
      '../../services/xp/xpService': { syncDayXp: async (uid, dateKey) => { calls.xp.push([uid, dateKey]); return null; } },
      '../lib/sentry': { sentryBreadcrumb() {}, captureError() {} },
      // Android foreground service (v2 background service work)
      '../../modules/sup-foreground-service': {
        startTrackingService: (...args) => { calls.tracking.push(['start', ...args]); },
        stopTrackingService: () => { calls.tracking.push(['stop']); },
      },
      '../services/reminder/pushNotificationService': {
        sendBackgroundAlert: async (kind, title, body) => { calls.alerts.push({ kind, title, body }); },
        dismissBackgroundAlerts: async (kind) => { calls.dismissed.push(kind); },
        armSessionWatchdog: async (...args) => { calls.watchdog.push(['arm', ...args]); },
        disarmSessionWatchdog: async () => { calls.watchdog.push(['disarm']); },
      },
    },
    globals: {
      Date: clock.Date, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
      setInterval: clock.setInterval, clearInterval: clock.clearInterval, console: quietConsole,
    },
  });

  const provider = mount(() => mod.IMUProvider({ children: null }));
  let tree = provider.render();
  const ctx = () => tree.props.value;
  const alert = () => tree.props.children.find((c) => c?.type === 'BrandAlert')?.props;
  const rerender = () => { tree = provider.render(); };

  const [onData, onStatus, onUnexpected] = [0, 1, 2].map((i) => (...args) => ble.callbacks[i](...args));
  const connected = (slot) => {
    onStatus(slot, { connected: true, deviceId: `${slot}-id`, deviceName: slot });
    if (autoDesk) ctx().startMode('desk');
  };
  const dropped = (slot) => onStatus(slot, { connected: false, deviceId: null, deviceName: null });
  // Forward lean in degrees (default mounting: forward = negative top roll).
  const packets = (forward = 0) => {
    onData('top', imuPacket({ roll: -forward }));
    onData('bottom', imuPacket({ roll: 0 }));
  };
  // Stream at 10 Hz for `ms`, letting interval timers run in between.
  const stream = (ms, forward = 0) => {
    for (let t = 0; t < ms; t += 100) { packets(forward); clock.advance(100); }
    rerender();
  };

  return { mod, ctx, alert, rerender, clock, calls, storage, onData, onUnexpected, connected, dropped, packets, stream,
    background: () => { for (const listener of [...appStateListeners]) listener('background'); }, active: () => { for (const listener of [...appStateListeners]) listener('active'); } };
}

