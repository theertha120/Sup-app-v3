import { useCallback, useEffect, useRef, useState } from 'react';
import { claudeProvider } from '../../services/ai/claudeProvider';
import type { InsightColor } from '../../services/ai/aiProvider';
import type { SquatCycle } from './squatTracker';

export type SquatCoachSummary =
  | { status: 'loading' }
  | { status: 'ready'; message: string; color: InsightColor }
  | { status: 'error' };

/** Lives in the tracking context, so switching screens cannot end or duplicate a request. */
export function useSquatCoachSummary(active: boolean, userId: string | null, onCompleted: (cycles: SquatCycle[], result: { message: string; color: InsightColor }) => void) {
  const [summary, setSummary] = useState<SquatCoachSummary | null>(null);
  const session = useRef<{ owner: string | null; cycles: SquatCycle[]; updates: string[] } | null>(null);
  const revision = useRef(0);
  const completedCallback = useRef(onCompleted); completedCallback.current = onCompleted;
  const ownerRef = useRef(userId); ownerRef.current = userId;
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; revision.current++; }; }, []);
  useEffect(() => {
    if (active) {
      revision.current++;
      session.current = { owner: userId, cycles: [], updates: [] };
      setSummary(null);
      return;
    }
    const finished = session.current;
    session.current = null;
    if (!finished || !userId || finished.owner !== userId) { setSummary(null); return; }
    const current = ++revision.current;
    const formCounts: Record<string, number> = {};
    for (const cycle of finished.cycles) formCounts[cycle.form] = (formCounts[cycle.form] ?? 0) + 1;
    setSummary({ status: 'loading' });
    void claudeProvider.getSquatSummary({ formCounts, previousUpdates: [...finished.updates], dailySummary: null })
      .then(result => {
        if (mounted.current && revision.current === current) {
          setSummary({ status: 'ready', ...result });
          completedCallback.current(finished.cycles, result);
        }
      }).catch(() => {
        if (mounted.current && revision.current === current) setSummary({ status: 'error' });
      });
  }, [active, userId]);
  const recordCycles = useCallback((cycles: SquatCycle[]) => {
    if (session.current) session.current.cycles = cycles.slice();
  }, []);
  const recordUpdate = useCallback((message: string) => {
    if (session.current) session.current.updates.push(message);
  }, []);
  const restoreSummary = useCallback((result: { message: string; color: InsightColor }) => {
    if (!session.current) setSummary({ status: 'ready', ...result });
  }, []);
  const recoverSummary = useCallback((cycles: SquatCycle[], owner: string) => {
    if (session.current || !cycles.length) return;
    const current = ++revision.current;
    const formCounts: Record<string, number> = {};
    for (const cycle of cycles) formCounts[cycle.form] = (formCounts[cycle.form] ?? 0) + 1;
    setSummary({ status: 'loading' });
    void claudeProvider.getSquatSummary({ formCounts, previousUpdates: [], dailySummary: null })
      .then(result => {
        if (mounted.current && revision.current === current && !session.current && ownerRef.current === owner) {
          setSummary({ status: 'ready', ...result });
          completedCallback.current(cycles, result);
        }
      }).catch(() => {
        if (mounted.current && revision.current === current && ownerRef.current === owner) setSummary({ status: 'error' });
      });
  }, []);
  return { summary, recordCycles, recordUpdate, restoreSummary, recoverSummary };
}
