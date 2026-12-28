// Runs the real IMUProvider with fake BLE / Supabase sync / storage /
// notifications, driven by synthetic s'pot packets. Shared by the session and
// calibration tests.
import { fakeAsyncStorage, fakeClock, imuPacket, loadTs, miniReact, quietConsole } from './harness.mjs';

// `autoDesk`: connecting a s'pot also picks s'it, like a user tapping "start s'it"
// straight after connecting — the setup every pre-mode-picker test assumes.
// Pass false to test mode selection itself.
// `appState`: 'background' launches the provider like a Bluetooth relaunch
// with the app not on screen.
// `endFails`: the completed save of a s'it session doesn't reach Supabase.
export function setupImu({ userId = 'user-1', storage = fakeAsyncStorage(), autoDesk = true, appState = 'active', platform = 'ios', endFails = false } = {}) {
  const opts = { endFails };
  const clock = fakeClock(new Date(2026, 10, 13, 9, 0).getTime());
  const { react, mount } = miniReact();
  const calls = { start: [], end: [], snapshot: [], rebuild: [], xp: [], alerts: [], dismissed: [], cancelReconnect: [], confirmReconnect: [],
    tracking: [], watchdog: [], orphaned: [], orphanFinal: [], toasts: [], saved: [],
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
    endSession: async (id, agg) => { calls.end.push({ id, agg: structuredClone(agg) }); return !opts.endFails; },
    snapshotSession: async (id, agg) => { calls.snapshot.push({ id, agg: structuredClone(agg) }); },
    rebuildDailyFromSessions: async (uid, dateKey) => { calls.rebuild.push([uid, dateKey]); },
    closeOrphanedSession: async (id, final) => { calls.orphaned.push(id); calls.orphanFinal.push(final ? structuredClone(final) : null); return true; },
  };
  const strollSync = {
    startStroll: async (uid, startedAt) => { calls.strollStart.push({ uid, startedAt }); return uid ? `stroll-${++strollSeq}` : null; },
    snapshotStroll: async (id, agg) => { calls.strollSnapshot.push({ id, agg: structuredClone(agg) }); return true; },
    endStroll: async (id, agg, endedAt) => { calls.strollEnd.push({ id, agg: structuredClone(agg), endedAt }); return true; },
    rebuildStrollDaily: async (uid, dateKey) => { calls.strollRebuild.push([uid, dateKey]); },
  };
  const appStateListeners = new Set();
  const appClosedListeners = new Set();
  const AppState = { currentState: appState, addEventListener: (_e, cb) => { appStateListeners.add(cb); return { remove() { appStateListeners.delete(cb); } }; } };
  const mod = loadTs('src/contexts/IMUContext.tsx', {
    mocks: {
      react,
      'react-native': { AppState, Platform: { OS: platform } },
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
        addAppClosedListener: (cb) => { appClosedListeners.add(cb); return () => appClosedListeners.delete(cb); },
      },
      '../services/reminder/pushNotificationService': {
        sendBackgroundAlert: async (kind, title, body) => { calls.alerts.push({ kind, title, body }); },
        dismissBackgroundAlerts: async (kind) => { calls.dismissed.push(kind); },
        armSessionWatchdog: async (...args) => { calls.watchdog.push(['arm', ...args]); },
        disarmSessionWatchdog: async () => { calls.watchdog.push(['disarm']); },
        notifySessionSaved: async (title, body) => { calls.saved.push({ title, body }); },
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
    // Android: the user swiped the app away from recent apps.
    // App state changes without an event (an event the app missed).
    setAppState: (state) => { AppState.currentState = state; },
    appClosed: () => { for (const listener of [...appClosedListeners]) listener(); },
    background: () => { AppState.currentState = 'background'; for (const listener of [...appStateListeners]) listener('background'); },
    active: () => { AppState.currentState = 'active'; for (const listener of [...appStateListeners]) listener('active'); } };
}

