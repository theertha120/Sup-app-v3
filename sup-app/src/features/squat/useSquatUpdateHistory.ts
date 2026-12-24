import { useCallback, useEffect, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { sUpdatesService, type SUpdate } from '../../services/posture/s_updatesService';

/** Kept at screen level so switching mode tabs does not restart the history load. */
export function useSquatUpdateHistory(userId: string | null, onError: (message: string, tone: 'error') => void, mode: 'desk' | 'walk' | 'squat' = 'squat') {
  const [data, setData] = useState<{ owner: string | null; history: SUpdate[]; loaded: boolean }>({ owner: null, history: [], loaded: false });
  const lastRequest = useRef(0);
  const owner = useRef(userId); owner.current = userId;
  const queue = useRef(Promise.resolve());
  const flushPending = useCallback((uid: string) => {
    const key = `sup_${mode}_supdate_outbox:${uid}`;
    const run = async () => {
      const entries: SUpdate[] = JSON.parse(await AsyncStorage.getItem(key) ?? '[]');
      while (entries.length && owner.current === uid) {
        const entry = entries[0];
        await sUpdatesService.saveSUpdate(uid, entry.text, entry.color, undefined, mode, entry.id, entry.created_at);
        entries.shift();
        await AsyncStorage.setItem(key, JSON.stringify(entries));
      }
    };
    const result = queue.current.catch(() => {}).then(run);
    queue.current = result;
    return result;
  }, [mode]);
  useEffect(() => {
    let cancelled = false;
    lastRequest.current = 0;
    setData({ owner: userId, history: [], loaded: !userId });
    if (!userId) return;
    void flushPending(userId).catch(() => {});
    const retry = setInterval(() => { void flushPending(userId).catch(() => {}); }, 20_000);
    void Promise.all([
      sUpdatesService.getTodaySUpdates(userId, mode),
      sUpdatesService.getRecentSUpdates(userId, 1, mode),
      AsyncStorage.getItem(`sup_${mode}_supdate_success:${userId}`).catch(() => null),
      AsyncStorage.getItem(`sup_${mode}_supdate_outbox:${userId}`).catch(() => null),
    ]).then(([history, recent, local, rawPending]) => {
      if (cancelled || owner.current !== userId) return;
      lastRequest.current = Math.max(Number(local) || 0, Date.parse(recent[0]?.created_at ?? '') || 0);
      const midnight = new Date(); midnight.setHours(0, 0, 0, 0);
      const pending: SUpdate[] = rawPending ? JSON.parse(rawPending) : [];
      const ids = new Set(history.map(item => item.id));
      const combined = [...pending.filter(item => !ids.has(item.id) && Date.parse(item.created_at ?? '') >= midnight.getTime()), ...history];
      combined.sort((a, b) => Date.parse(b.created_at ?? '') - Date.parse(a.created_at ?? ''));
      setData({ owner: userId, history: combined, loaded: true });
    }).catch(() => {
      if (!cancelled && owner.current === userId) {
        setData({ owner: userId, history: [], loaded: true });
        onError("couldn't load your s'update history.", 'error');
      }
    });
    return () => { cancelled = true; clearInterval(retry); };
  }, [userId, onError, mode, flushPending]);
  const recordAttempt = useCallback((uid: string, now: number) => {
    if (owner.current !== uid) return;
    lastRequest.current = now;
    void AsyncStorage.setItem(`sup_${mode}_supdate_success:${uid}`, String(now)).catch(() => {});
  }, [mode]);
  const addUpdate = useCallback((entry: SUpdate) => {
    if (owner.current !== entry.user_id) return;
    setData(current => current.owner === entry.user_id ? { ...current, history: [entry, ...current.history] } : current);
  }, []);
  const saveUpdate = useCallback((entry: SUpdate) => {
    const key = `sup_${mode}_supdate_outbox:${entry.user_id}`;
    const id = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, char => {
      const n = Math.floor(Math.random() * 16);
      return (char === 'x' ? n : (n & 3) | 8).toString(16);
    });
    const result = queue.current.catch(() => {}).then(async () => {
      const entries: SUpdate[] = JSON.parse(await AsyncStorage.getItem(key) ?? '[]');
      entries.push({ ...entry, id });
      await AsyncStorage.setItem(key, JSON.stringify(entries));
    });
    queue.current = result;
    return result.then(() => flushPending(entry.user_id));
  }, [mode, flushPending]);
  return { history: data.owner === userId ? data.history : [], historyLoaded: data.owner === userId && data.loaded,
    lastRequest, recordAttempt, addUpdate, saveUpdate };
}
