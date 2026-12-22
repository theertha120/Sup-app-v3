import React, { useEffect, useRef, useState } from 'react';
import { Image, Modal, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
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
import { SKIPPER_BORDERS, SKIPPER_MASCOTS } from './skipMascots';

const COOLDOWN_MS = 2 * 60 * 60 * 1000;

export default function SquatUpdate({ cycles, active, onUpdate, onEnd, sensorReadings, summary }: {
  cycles: SquatCycle[]; active: boolean; onUpdate: (message: string) => void; onEnd: () => void;
  sensorReadings?: React.ReactNode; summary?: React.ReactNode;
}) {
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
    {active && <View style={styles.actionRow}>
      <PressFeedback accessibilityRole="button" accessibilityLabel="s'update" accessibilityState={{ disabled: !historyLoaded }} disabled={!historyLoaded} style={styles.button} onPress={() => void open()}>
        <Text style={styles.buttonText}>s'update</Text>
      </PressFeedback>
      <PressFeedback accessibilityRole="button" accessibilityLabel="end s'quat" style={styles.endButton} onPress={onEnd}>
        <Text style={styles.endButtonText}>end s'quat</Text>
      </PressFeedback>
    </View>}
    {sensorReadings}
    {(!!summary || history.length > 0) && <View style={styles.historySection}>
      <Text style={styles.historyHeading}>recent history</Text>
      {summary}
      {history.length > 0 && <View style={styles.history}>
      <PressFeedback accessibilityRole="button" accessibilityLabel="s'quat s'update history" accessibilityState={{ expanded }} onPress={() => setExpanded(!expanded)} style={styles.historyToggle}>
        <Text style={styles.historyTitle}>s'update history</Text>
        <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} size={20} color="#1D014A" />
      </PressFeedback>
      {expanded && history.map((entry, index) => <View key={entry.id ?? `${entry.created_at}-${index}`} style={styles.historyItem}>
        <Image source={SKIPPER_MASCOTS[entry.color] ?? SKIPPER_MASCOTS.yellow} style={styles.historyMascot} resizeMode="contain" />
        <View style={[styles.historyEntry, { borderColor: SKIPPER_BORDERS[entry.color] ?? SKIPPER_BORDERS.yellow }]}>
          <Text style={styles.historyText}>{entry.text}</Text>
          <Text style={styles.historyTime}>{entry.created_at ? `today, ${new Date(entry.created_at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}` : ''}</Text>
        </View>
      </View>)}
      </View>}
    </View>}
    <Modal visible={visible} transparent animationType="fade" onRequestClose={close}>
      <View style={styles.overlay}><View style={[styles.card, { borderColor: SKIPPER_BORDERS[color] }]} accessibilityViewIsModal>
        <View style={styles.header}>
          <PressFeedback accessibilityRole="button" accessibilityLabel="about s'kipper" onPress={() => setShowInfo(!showInfo)}><Text style={styles.control}>ⓘ</Text></PressFeedback>
          <PressFeedback accessibilityRole="button" accessibilityLabel="close s'update" onPress={close}><Text style={styles.control}>×</Text></PressFeedback>
        </View>
        <Text style={styles.title}>{showInfo ? SKIPPER_DISCLAIMER.title : "s'update!"}</Text>
        {!showInfo && <Image source={SKIPPER_MASCOTS[color]} style={styles.mascot} resizeMode="contain" />}
        <Text style={styles.body}>{showInfo ? SKIPPER_DISCLAIMER.body : loading ? "s'kipper is thinking..." : message}</Text>
      </View></View>
    </Modal>
  </>;
}

const styles = StyleSheet.create({
  actionRow: { flexDirection: 'row', gap: 12, alignSelf: 'stretch' },
  button: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 14, borderRadius: 30, backgroundColor: '#AB99FA' },
  buttonText: { color: 'white', fontFamily: 'Agrandir-Regular', fontSize: 15 },
  endButton: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 14, borderRadius: 30, borderWidth: 1.5, borderColor: '#D32F2F', backgroundColor: 'white' },
  endButtonText: { color: '#D32F2F', fontFamily: 'Agrandir-Regular', fontSize: 15 },
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)', justifyContent: 'center', padding: 28 },
  card: { backgroundColor: 'white', borderRadius: 24, borderWidth: 2.5, padding: 24, alignItems: 'center' },
  header: { alignSelf: 'stretch', flexDirection: 'row', justifyContent: 'space-between' },
  control: { color: colours.primary, fontSize: 24, paddingHorizontal: 8 },
  title: { color: '#AB99FA', fontFamily: 'Agrandir-GrandHeavy', fontSize: 22, textAlign: 'center', marginBottom: 12 },
  mascot: { width: 160, height: 160, marginBottom: 8 },
  body: { color: '#333', fontFamily: 'Agrandir-Regular', fontSize: 17, lineHeight: 25, textAlign: 'center', marginBottom: 12 },
  historySection: { alignSelf: 'stretch', marginTop: 24, marginBottom: 8, gap: 12 },
  historyHeading: { fontSize: 28, fontFamily: 'Agrandir-GrandHeavy', color: '#1D014A' },
  history: { backgroundColor: 'white', padding: 16, borderRadius: 20, gap: 12 },
  historyToggle: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6 },
  historyTitle: { color: '#1D014A', fontFamily: 'Agrandir-GrandHeavy', fontSize: 18 },
  historyItem: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  historyMascot: { width: 70, height: 70 },
  historyEntry: { flex: 1, borderWidth: 2, borderRadius: 16, padding: 12, gap: 5 },
  historyText: { fontFamily: 'Agrandir-Regular', fontSize: 13, lineHeight: 19, color: '#333' },
  historyTime: { fontFamily: 'Agrandir-Regular', fontSize: 11, color: '#AB99FA' },
});
