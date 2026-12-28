import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { localDayRange, toLocalDateKey } from '../../lib/dateKey';
import { createSquatOutbox, newSquatSessionId } from '../../services/posture/squatOutbox';
import type { SquatSessionSnapshot } from '../../services/posture/squatSyncService';
import { syncDayXp } from '../../services/xp/xpService';
import type { SquatCycle } from './squatTracker';

interface RunningSession {
  snapshot: SquatSessionSnapshot;
  outbox: ReturnType<typeof createSquatOutbox>;
  lastPacketAt: number | null;
  persistedAt: number;
  syncedAt: number;
}

export function useSquatSessionSync(active: boolean, userId: string | null) {
  const [interrupted, setInterrupted] = useState(false);
  // The latest s'quat the closed app left running: it ends at its last save (savedAt).
  const [interruptedSession, setInterruptedSession] = useState<{ startedAt: number; savedAt: number } | null>(null);
  // A finished s'quat's time counts towards that day's XP once its day row is saved.
  const outbox = useMemo(() => userId
    ? createSquatOutbox(userId, (session) => { void syncDayXp(session.userId, session.date); }, (sessions) => {
      const latest = sessions.reduce((a, b) => (b.savedAt > a.savedAt ? b : a));
      setInterruptedSession({ startedAt: latest.startedAt, savedAt: latest.savedAt });
      setInterrupted(true);
    })
    : null, [userId]);
  const running = useRef<RunningSession | null>(null);
  const currentOutbox = useRef(outbox); currentOutbox.current = outbox;
  const [syncError, setSyncError] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const report = useCallback((box: RunningSession['outbox'], failed: boolean) => {
    if (mounted.current && currentOutbox.current === box) {
      setSyncError(failed ? 'cloud sync pending — we’ll retry automatically.' : null);
    }
  }, []);
  const flush = useCallback((box: RunningSession['outbox']) => {
    void box.flush().then(() => report(box, false)).catch(() => report(box, true));
  }, [report]);
  const save = useCallback((session: RunningSession, sync: boolean) => {
    // Copy now, before asynchronous storage, so a later session cannot alter it.
    const snapshot = { ...session.snapshot, formCounts: { ...session.snapshot.formCounts } };
    session.persistedAt = snapshot.savedAt;
    if (sync) session.syncedAt = snapshot.savedAt;
    void session.outbox.enqueue(snapshot).then(() => {
      if (sync) flush(session.outbox);
    }).catch(() => report(session.outbox, true));
  }, [flush, report]);

  useEffect(() => {
    setSyncError(null);
    if (!outbox) return;
    outbox.resume();
    flush(outbox); // also recovers unfinished sessions from the previous launch
    const timer = setInterval(() => flush(outbox), 20_000);
    return () => { clearInterval(timer); outbox.stop(); };
  }, [outbox, flush]);

  useEffect(() => {
    if (!active || !userId || !outbox) return;
    const now = Date.now(), date = toLocalDateKey(new Date(now));
    const { start, end } = localDayRange(date);
    const session: RunningSession = {
      snapshot: { id: newSquatSessionId(), userId, startedAt: now, savedAt: now,
        date, dayStart: start.toISOString(), dayEnd: end.toISOString(),
        totalDurationMs: 0, squatCount: 0, formCounts: {}, completed: false },
      outbox, lastPacketAt: null, persistedAt: now, syncedAt: now,
    };
    running.current = session;
    save(session, true);
    return () => {
      session.snapshot.completed = true;
      save(session, true);
      if (running.current === session) running.current = null;
    };
  }, [active, userId, outbox, save]);

  const onReading = useCallback((cycles: SquatCycle[], now: number) => {
    const session = running.current;
    if (!session) return;
    const previous = session.lastPacketAt;
    // Only continuous paired packets contribute time, including in the background.
    if (previous !== null && now >= previous && now - previous <= 1000) {
      session.snapshot.totalDurationMs += now - previous;
    }
    session.lastPacketAt = now;
    session.snapshot.savedAt = now;
    const newRep = cycles.length !== session.snapshot.squatCount;
    if (newRep) {
      session.snapshot.squatCount = cycles.length;
      session.snapshot.formCounts = {};
      for (const cycle of cycles) {
        session.snapshot.formCounts[cycle.form] = (session.snapshot.formCounts[cycle.form] ?? 0) + 1;
      }
    }
    const sync = newRep || now - session.syncedAt >= 20_000;
    // Saved on the phone every second, so a closed app's s'quat ends at its true last moment.
    if (sync || now - session.persistedAt >= 1000) save(session, sync);
  }, [save]);
  const interrupt = useCallback(() => {
    const session = running.current;
    if (!session || session.lastPacketAt === null) return;
    session.lastPacketAt = null;
    save(session, true);
  }, [save]);
  const clearInterrupted = useCallback(() => { setInterrupted(false); setInterruptedSession(null); }, []);
  return { onReading, interrupt, syncError, interrupted, interruptedSession, clearInterrupted };
}
