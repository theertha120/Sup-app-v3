import { useCallback, useEffect, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { PostureState } from '../../lib/imuParser';
import type { SquatReading } from './squatTracker';

export type ReplaySample = { at: number; progress: number; form: PostureState; reps: number; gap?: boolean };
export type SquatReplay = { startedAt: number; endedAt: number; samples: ReplaySample[] };

/** Store a compact, account-scoped trace independently of the cloud session outbox. */
export function useSquatReplay(active: boolean, userId: string | null) {
  const key = `sup_squat_replay_v1:${userId ?? 'guest'}`;
  const [replay, setReplay] = useState<SquatReplay | null>(null);
  const current = useRef<SquatReplay | null>(null);
  const revision = useRef(0);
  const lastSample = useRef(0);
  const lastSave = useRef(0);
  const queue = useRef(Promise.resolve());
  const keyRef = useRef(key); keyRef.current = key;
  const save = useCallback((data: SquatReplay, target: string) => {
    const json = JSON.stringify(data);
    queue.current = queue.current.then(() => AsyncStorage.setItem(target, json)).catch(() => {});
  }, []);
  useEffect(() => {
    let cancelled = false;
    const beforeLoad = revision.current;
    setReplay(null);
    if (!active) void AsyncStorage.getItem(key).then(raw => {
      if (cancelled || !raw || current.current || revision.current !== beforeLoad) return;
      const value = JSON.parse(raw);
      if (Array.isArray(value.samples)) setReplay(value);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [key, active]);
  useEffect(() => {
    if (!active) return;
    revision.current++;
    const now = Date.now();
    const trace: SquatReplay = { startedAt: now, endedAt: now, samples: [] };
    current.current = trace; lastSample.current = 0; lastSave.current = now;
    setReplay(null); save(trace, key);
    return () => {
      revision.current++;
      trace.endedAt = Date.now();
      save(trace, key);
      if (keyRef.current === key) setReplay({ ...trace, samples: [...trace.samples] });
      if (current.current === trace) current.current = null;
    };
  }, [active, key, save]);
  const record = useCallback((reading: SquatReading, now: number) => {
    const trace = current.current;
    if (!trace || now - lastSample.current < 200) return;
    lastSample.current = now;
    trace.endedAt = now;
    trace.samples.push({ at: now, progress: reading.progress, form: reading.form, reps: reading.cycles.length });
    // Periodic snapshots bound lost work after a process termination.
    if (now - lastSave.current >= 5000) { lastSave.current = now; save(trace, key); }
  }, [key, save]);
  const interrupt = useCallback(() => {
    const trace = current.current;
    if (!trace || !trace.samples.length || trace.samples[trace.samples.length - 1].gap) return;
    const last = trace.samples[trace.samples.length - 1];
    trace.samples.push({ ...last, at: Date.now(), gap: true });
    trace.endedAt = Date.now(); save(trace, key);
  }, [key, save]);
  return { replay, record, interrupt };
}
