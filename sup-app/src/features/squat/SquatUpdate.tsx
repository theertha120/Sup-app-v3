import React, { useEffect, useRef, useState } from 'react';
import { Modal, StyleSheet, Text, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import PressFeedback from '../../components/ui/PressFeedback';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../../contexts/ToastContext';
import { supabase } from '../../lib/supabase';
import { toLocalDateKey } from '../../lib/dateKey';
import { claudeProvider } from '../../services/ai/claudeProvider';
import { SKIPPER_DISCLAIMER, type InsightColor } from '../../services/ai/aiProvider';
import { sUpdatesService, type SUpdate } from '../../services/posture/s_updatesService';
import { colours } from '../../../theme/colours';
import type { SquatCycle } from './squatTracker';

const borders: Record<InsightColor, string> = { green: '#55A96C', yellow: '#D6A43A', red: '#D96969' };
const COOLDOWN_MS = 2 * 60 * 60 * 1000;

export default function SquatUpdate({ cycles, active, onUpdate }: { cycles: SquatCycle[]; active: boolean; onUpdate: (message: string) => void }) {
  const { userId } = useAuth();
  const { showToast } = useToast();
  const [visible, setVisible] = useState(false);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState('');
  const [color, setColor] = useState<InsightColor>('yellow');
  const [showInfo, setShowInfo] = useState(false);
  const [history, setHistory] = useState<SUpdate[]>([]);
  const [expanded, setExpanded] = useState(false);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const previous = useRef<string[]>([]);
  const request = useRef(0);
  const pending = useRef(false);
  const lastRequest = useRef(0);
  useEffect(() => () => { request.current++; }, []);
  useEffect(() => { previous.current = []; request.current++; pending.current = false; setVisible(false); setLoading(false); }, [active, userId]);
  useEffect(() => {
    let cancelled = false;
    setHistory([]); setHistoryLoaded(false); lastRequest.current = 0;
    if (!userId) { setHistoryLoaded(true); return; }
    const key = `sup_squat_supdate_last:${userId}`;
    void Promise.all([
      sUpdatesService.getTodaySUpdates(userId, 'squat'),
      sUpdatesService.getRecentSUpdates(userId, 1, 'squat'),
      AsyncStorage.getItem(key).catch(() => null),
    ]).then(([today, recent, local]) => {
      if (cancelled) return;
      setHistory(today);
      lastRequest.current = Math.max(Number(local) || 0, Date.parse(recent[0]?.created_at ?? '') || 0);
    }).catch(() => { if (!cancelled) showToast("couldn't load your s'update history.", 'error'); })
      .finally(() => { if (!cancelled) setHistoryLoaded(true); });
    return () => { cancelled = true; };
  }, [userId, showToast]);

  const open = async () => {
    if (pending.current || !active || !historyLoaded) return;
    if (!userId) { showToast("sign in to use s'update.", 'error'); return; }
    const now = Date.now();
    if (now < lastRequest.current + COOLDOWN_MS) {
      const next = new Date(lastRequest.current + COOLDOWN_MS).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
      showToast(`you can s'update again at ${next}`, 'error');
      return;
    }
    lastRequest.current = now;
    void AsyncStorage.setItem(`sup_squat_supdate_last:${userId}`, String(now)).catch(() => {});
    pending.current = true;
    const current = ++request.current;
    const formCounts: Record<string, number> = {};
    for (const cycle of cycles) formCounts[cycle.form] = (formCounts[cycle.form] ?? 0) + 1;
    setVisible(true); setLoading(true); setMessage(''); setColor('yellow');
    try {
      let dailySummary: string | null = null;
      try {
        const { data: { user } } = await supabase.auth.getUser();
        if (user) {
          const { data } = await supabase.from('daily_ai_summary').select('concised_summary')
            .eq('user_id', user.id).eq('date', toLocalDateKey()).maybeSingle();
          dailySummary = data?.concised_summary ?? null;
        }
      } catch { /* The update can still use session data. */ }
      const result = await claudeProvider.getSquatInsight({ formCounts, previousUpdates: [...previous.current], dailySummary });
      if (current !== request.current) return;
      setMessage(result.message); setColor(result.color);
      if (result.message) {
        previous.current.push(result.message);
        onUpdate(result.message);
        const saved: SUpdate = { user_id: userId, text: result.message, color: result.color, mode: 'squat', created_at: new Date().toISOString() };
        setHistory(rows => [saved, ...rows]);
        void sUpdatesService.saveSUpdate(userId, result.message, result.color, undefined, 'squat')
          .catch(() => showToast("couldn't save your s'update history.", 'error'));
      }
    } catch {
      if (current === request.current) setMessage("couldn't reach s'kipper right now, try again in a moment!");
    } finally {
      if (current === request.current) { pending.current = false; setLoading(false); }
    }
  };
  const close = () => { request.current++; pending.current = false; setVisible(false); setShowInfo(false); setLoading(false); };
  return <>
    {active && <PressFeedback accessibilityRole="button" accessibilityLabel="s'update" accessibilityState={{ disabled: !historyLoaded }} disabled={!historyLoaded} style={styles.button} onPress={() => void open()}>
      <Text style={styles.buttonText}>s'update</Text>
    </PressFeedback>}
    {history.length > 0 && <View style={styles.history}>
      <PressFeedback accessibilityRole="button" accessibilityLabel="s'quat s'update history" accessibilityState={{ expanded }} onPress={() => setExpanded(!expanded)}>
        <Text style={styles.historyTitle}>s'update history {expanded ? '−' : '+'}</Text>
      </PressFeedback>
      {expanded && history.map((entry, index) => <View key={entry.id ?? `${entry.created_at}-${index}`} style={[styles.historyEntry, { borderColor: borders[entry.color] }]}>
        <Text style={styles.historyTime}>{entry.created_at ? new Date(entry.created_at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : ''}</Text>
        <Text style={styles.body}>{entry.text}</Text>
      </View>)}
    </View>}
    <Modal visible={visible} transparent animationType="fade" onRequestClose={close}>
      <View style={styles.overlay}><View style={[styles.card, { borderColor: borders[color] }]} accessibilityViewIsModal>
        <View style={styles.header}>
          <PressFeedback accessibilityRole="button" accessibilityLabel="about s'kipper" onPress={() => setShowInfo(!showInfo)}><Text style={styles.control}>ⓘ</Text></PressFeedback>
          <PressFeedback accessibilityRole="button" accessibilityLabel="close s'update" onPress={close}><Text style={styles.control}>×</Text></PressFeedback>
        </View>
        <Text style={styles.title}>{showInfo ? SKIPPER_DISCLAIMER.title : "s'update!"}</Text>
        <Text style={styles.body}>{showInfo ? SKIPPER_DISCLAIMER.body : loading ? "s'kipper is thinking..." : message}</Text>
      </View></View>
    </Modal>
  </>;
}

const styles = StyleSheet.create({
  button: { padding: 16, borderRadius: 24, alignItems: 'center', borderWidth: 1, borderColor: colours.primary, backgroundColor: 'white' },
  buttonText: { color: colours.primary, fontFamily: 'Agrandir-Regular', fontSize: 16 },
  overlay: { flex: 1, backgroundColor: 'rgba(29,1,74,0.35)', justifyContent: 'center', padding: 24 },
  card: { backgroundColor: 'white', borderRadius: 24, borderWidth: 2, padding: 20, gap: 14 },
  header: { flexDirection: 'row', justifyContent: 'space-between' },
  control: { color: colours.primary, fontSize: 24, paddingHorizontal: 8 },
  title: { color: colours.primary, fontFamily: 'Agrandir-GrandHeavy', fontSize: 22, textAlign: 'center' },
  body: { color: colours.textPrimary, fontFamily: 'Agrandir-Regular', fontSize: 16, lineHeight: 24 },
  history: { backgroundColor: 'white', padding: 16, borderRadius: 20, gap: 12 },
  historyTitle: { color: colours.primary, fontFamily: 'Agrandir-GrandHeavy', fontSize: 16 },
  historyEntry: { borderWidth: 1, borderRadius: 14, padding: 12, gap: 5 },
  historyTime: { fontFamily: 'Agrandir-Regular', fontSize: 12, color: colours.textSecondary },
});
