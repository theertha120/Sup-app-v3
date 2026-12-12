import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { router } from 'expo-router';
import { useIMUContext } from '../../contexts/IMUContext';
import PressFeedback from '../../components/ui/PressFeedback';
import { POSTURE_LABELS } from '../../lib/imuParser';
import { colours } from '../../../theme/colours';
import SquatFigure from './SquatFigure';
import { PHASE_LABELS } from './squatTracker';
export default function SquatModeView({ onStart }: {
    onStart: () => void;
}) {
    const { squat, activeMode, endMode, bothConnected } = useIMUContext();
    const running = activeMode === 'squat', live = running && squat.available && bothConnected;
    const r = squat.reading, state = live && r ? r.form : 'upright';
    const color = state === 'upright' ? '#4CAF50' : state === 'severe' ? '#F44336' : '#FF9800';
    const canStart = bothConnected && squat.available && !!squat.baseline && squat.loaded;
    return <View style={styles.section}>
    <View style={styles.card}>
      <Text style={styles.title}>{running ? (!live ? 'waiting for live readings' : !r?.ready ? 'stand tall to begin' : PHASE_LABELS[r.phase]) : 's’quat'}</Text>
      <SquatFigure progress={live && r ? r.progress : 0} state={state} color={live ? color : colours.primary}/>
      <Text style={styles.count}>{r?.cycles.length ?? 0}</Text>
      <Text style={styles.text}>{running ? 'movement cycles' : 'last session cycles'}</Text>
      {live && r && <Text style={styles.text}>back form · {POSTURE_LABELS[r.form]}</Text>}
      <Text style={styles.note}>experimental · depth isn’t judged yet. bends and sit-to-stands may also count.</Text>
    </View>
    {running ? <>
      <Text style={styles.text}>keep the app open while tracking. after an interruption, stand tall before continuing.</Text>
      <PressFeedback style={styles.button} onPress={endMode}><Text style={styles.buttonText}>end s’quat</Text></PressFeedback>
    </> : squat.baseline ? <>
      <PressFeedback style={[styles.button, !canStart && { opacity: 0.4 }]} disabled={!canStart} onPress={onStart}><Text style={styles.buttonText}>{activeMode ? 'switch to s’quat' : 'start s’quat'}</Text></PressFeedback>
      {!canStart && <Text style={styles.text}>connect both s’pots and wait for live readings.</Text>}
    </> : <PressFeedback style={styles.button} onPress={() => router.push('/sensor-setup')}><Text style={styles.buttonText}>calibrate s’quat in s’pot setup</Text></PressFeedback>}
    {!!r?.cycles.length && <View style={styles.card}>
      <Text style={styles.title}>{running ? 'completed cycles' : 'session summary'}</Text>
      <Text style={styles.note}>back-form labels use the existing posture rules. this summary stays until your next s’quat session or app restart.</Text>
      {r.cycles.slice(-10).map(c => <Text key={c.number} style={styles.text}>#{c.number} · {(c.durationMs / 1000).toFixed(1)}s · {POSTURE_LABELS[c.form]}</Text>)}
      {r.cycles.length > 10 && <Text style={styles.note}>showing the latest 10 cycles</Text>}
    </View>}
  </View>;
}
const styles = StyleSheet.create({ section: { gap: 14, marginBottom: 18 }, card: { padding: 18, borderRadius: 26, backgroundColor: 'white', borderWidth: 1, borderColor: '#E8E1F5', gap: 10 }, title: { fontFamily: 'Agrandir-GrandHeavy', fontSize: 18, color: colours.primary, textAlign: 'center' }, count: { fontSize: 44, fontFamily: 'Agrandir-GrandHeavy', color: colours.primary, textAlign: 'center' }, text: { fontSize: 14, fontFamily: 'Agrandir-Regular', color: colours.textPrimary, lineHeight: 22, textAlign: 'center' }, note: { fontSize: 12, fontFamily: 'Agrandir-Regular', color: colours.textSecondary, lineHeight: 18, textAlign: 'center' }, button: { padding: 16, borderRadius: 24, backgroundColor: colours.primary, alignItems: 'center' }, buttonText: { color: 'white', fontFamily: 'Agrandir-Regular', fontSize: 16 } });
