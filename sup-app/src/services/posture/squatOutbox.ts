import AsyncStorage from '@react-native-async-storage/async-storage';
import { POSTURE_LABELS } from '../../lib/imuParser';
import { saveSquatSession, rebuildSquatDaily, logSquatWorkout, type SquatSessionSnapshot } from './squatSyncService';

interface Entry { session: SquatSessionSnapshot; dirty: boolean }
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// Identifiers only, not authentication tokens. Allocated once and persisted
// before any network request; retries never generate a second session ID.
export function newSquatSessionId(): string {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, char => {
    const value = Math.floor(Math.random() * 16);
    return (char === 'x' ? value : (value & 3) | 8).toString(16);
  });
}
function validSession(s: SquatSessionSnapshot, userId: string): boolean {
  return !!s && typeof s.id === 'string' && uuidPattern.test(s.id) && s.userId === userId
    && Number.isFinite(s.startedAt) && Number.isFinite(s.savedAt) && s.savedAt >= s.startedAt
    && Number.isFinite(s.totalDurationMs) && s.totalDurationMs >= 0
    && Number.isInteger(s.squatCount) && s.squatCount >= 0 && typeof s.completed === 'boolean'
    && /^\d{4}-\d{2}-\d{2}$/.test(s.date) && Number.isFinite(Date.parse(s.dayStart))
    && Number.isFinite(Date.parse(s.dayEnd)) && Date.parse(s.dayStart) <= s.startedAt
    && Date.parse(s.dayEnd) > s.startedAt && !!s.formCounts && typeof s.formCounts === 'object'
    && Object.entries(s.formCounts).every(([state, n]) => Object.hasOwn(POSTURE_LABELS, state) && Number.isInteger(n) && n >= 0)
    && Object.values(s.formCounts).reduce((sum, n) => sum + n, 0) === s.squatCount;
}

/**
 * One owner-scoped durable queue; all network writes are serialized.
 * `onCompletedSaved` runs once a finished session and its day are saved (used to sync XP).
 */
export function createSquatOutbox(userId: string, onCompletedSaved?: (session: SquatSessionSnapshot) => void,
  onInterrupted?: (sessions: SquatSessionSnapshot[]) => void) {
  const storageKey = `sup_squat_outbox_v1:${userId}`;
  let entries: Record<string, Entry> = {};
  let loading: Promise<void> | null = null;
  let diskChain = Promise.resolve();
  let inFlight: Promise<void> | null = null;
  let stopped = false;
  const persist = () => {
    const payload = JSON.stringify({ version: 1, entries: Object.values(entries) });
    diskChain = diskChain.catch(() => {}).then(() => AsyncStorage.setItem(storageKey, payload));
    return diskChain;
  };
  const load = () => loading ??= (async () => {
    const raw = await AsyncStorage.getItem(storageKey);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (saved?.version !== 1 || !Array.isArray(saved.entries)
      || !saved.entries.every((entry: Entry) => entry && typeof entry.dirty === 'boolean' && validSession(entry.session, userId))) {
      throw new Error('Invalid saved squat sync queue');
    }
    const unfinished = saved.entries.filter((entry: Entry) => !entry.session.completed).map((entry: Entry) => entry.session);
    if (unfinished.length) onInterrupted?.(unfinished);
    entries = Object.fromEntries(saved.entries.map((entry: Entry) => [entry.session.id, {
      // A previous process cannot still track this session. Close at its last
      // recorded packet, never include time while the app was not running.
      session: { ...entry.session, completed: true }, dirty: entry.dirty || !entry.session.completed,
    }]));
    await persist();
  })().catch(error => { loading = null; throw error; });

  async function enqueue(session: SquatSessionSnapshot) {
    if (!validSession(session, userId)) throw new Error('Invalid squat session');
    await load();
    entries[session.id] = { session: { ...session, formCounts: { ...session.formCounts } }, dirty: true };
    await persist();
  }
  async function drain() {
    await load();
    await persist();
    while (!stopped) {
      const entry = Object.values(entries).find(item => item.dirty);
      if (!entry) return;
      await saveSquatSession(entry.session);
      if (stopped) return;
      // Wait for the session write before rebuilding its day, including retries.
      await rebuildSquatDaily(entry.session);
      if (entry.session.completed) await logSquatWorkout(entry.session);
      if (entry.session.completed) onCompletedSaved?.(entry.session);
      if (entries[entry.session.id] === entry) {
        if (entry.session.completed) delete entries[entry.session.id];
        else entries[entry.session.id] = { ...entry, dirty: false };
        await persist();
      }
      // If a new snapshot arrived during the request, its newer entry remains
      // dirty and is sent next. An old snapshot cannot overwrite a final save.
    }
  }
  function flush() {
    if (stopped) return Promise.resolve();
    if (!inFlight) inFlight = drain().finally(() => { inFlight = null; });
    return inFlight;
  }
  return { enqueue, flush, stop: () => { stopped = true; }, resume: () => { stopped = false; } };
}
