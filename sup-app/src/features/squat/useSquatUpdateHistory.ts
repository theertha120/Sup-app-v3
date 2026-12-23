import { useCallback, useEffect, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { sUpdatesService, type SUpdate } from '../../services/posture/s_updatesService';

/** Kept at screen level so switching mode tabs does not restart the history load. */
export function useSquatUpdateHistory(userId: string | null, onError: (message: string, tone: 'error') => void) {
  const [data, setData] = useState<{ owner: string | null; history: SUpdate[]; loaded: boolean }>({ owner: null, history: [], loaded: false });
  const lastRequest = useRef(0);
  const owner = useRef(userId); owner.current = userId;
  useEffect(() => {
    let cancelled = false;
    lastRequest.current = 0;
    setData({ owner: userId, history: [], loaded: !userId });
    if (!userId) return;
    void Promise.all([
      sUpdatesService.getTodaySUpdates(userId, 'squat'),
      sUpdatesService.getRecentSUpdates(userId, 1, 'squat'),
      AsyncStorage.getItem(`sup_squat_supdate_last:${userId}`).catch(() => null),
    ]).then(([history, recent, local]) => {
      if (cancelled || owner.current !== userId) return;
      lastRequest.current = Math.max(Number(local) || 0, Date.parse(recent[0]?.created_at ?? '') || 0);
      setData({ owner: userId, history, loaded: true });
    }).catch(() => {
      if (!cancelled && owner.current === userId) {
        setData({ owner: userId, history: [], loaded: true });
        onError("couldn't load your s'update history.", 'error');
      }
    });
    return () => { cancelled = true; };
  }, [userId, onError]);
  const recordAttempt = useCallback((uid: string, now: number) => {
    if (owner.current !== uid) return;
    lastRequest.current = now;
    void AsyncStorage.setItem(`sup_squat_supdate_last:${uid}`, String(now)).catch(() => {});
  }, []);
  const addUpdate = useCallback((entry: SUpdate) => {
    if (owner.current !== entry.user_id) return;
    setData(current => current.owner === entry.user_id ? { ...current, history: [entry, ...current.history] } : current);
  }, []);
  return { history: data.owner === userId ? data.history : [], historyLoaded: data.owner === userId && data.loaded,
    lastRequest, recordAttempt, addUpdate };
}
