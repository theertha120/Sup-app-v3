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
      {running && <Text style={styles.title}>{!live ? 'waiting for live readings' : !r?.ready ? 'stand tall to begin' : PHASE_LABELS[r.phase]}</Text>}
      <SquatFigure height={240} progress={live && r ? r.progress : 0} state={state} color={live ? color : colours.primary}/>
      <View style={styles.counter}>
        <Text style={styles.count}>{r?.cycles.length ?? 0}</Text>
        <Text style={styles.text}>{!running && r ? 'last session' : 'squats'}</Text>
      </View>
      {live && !r?.ready && <PressFeedback style={styles.button} onPress={squat.setStandingPosition}>
        <Text style={styles.buttonText}>set standing position</Text>
      </PressFeedback>}
      {live && r && <Text style={styles.text}>back form · {POSTURE_LABELS[r.form]}</Text>}
    </View>
    {running ? <>
      <PressFeedback style={styles.button} onPress={endMode}><Text style={styles.buttonText}>end s’quat</Text></PressFeedback>
    </> : squat.baseline ? <>
      <PressFeedback style={[styles.button, !canStart && { opacity: 0.4 }]} disabled={!canStart} onPress={onStart}><Text style={styles.buttonText}>{activeMode ? 'switch to s’quat' : 'start s’quat'}</Text></PressFeedback>
      {!canStart && <Text style={styles.text}>connect both s’pots and wait for live readings.</Text>}
    </> : <PressFeedback style={styles.button} onPress={() => router.push('/sensor-setup')}><Text style={styles.buttonText}>calibrate s’quat in s’pot setup</Text></PressFeedback>}
    {!running && !!r?.cycles.length && <View style={styles.card}>
      <Text style={styles.title}>session summary</Text>
      {r.cycles.slice(-10).map(c => <Text key={c.number} style={styles.text}>#{c.number} · {(c.durationMs / 1000).toFixed(1)}s · {POSTURE_LABELS[c.form]}</Text>)}
      {r.cycles.length > 10 && <Text style={styles.note}>latest 10 squats</Text>}
    </View>}
  </View>;
}
const styles = StyleSheet.create({ section: { alignSelf: 'stretch', gap: 14, marginBottom: 18 }, card: { padding: 18, borderRadius: 26, backgroundColor: 'white', borderWidth: 1, borderColor: '#E8E1F5', gap: 10 }, title: { fontFamily: 'Agrandir-GrandHeavy', fontSize: 18, color: colours.primary, textAlign: 'center' }, counter: { alignItems: 'center', gap: 0 }, count: { fontSize: 36, lineHeight: 38, fontWeight: '600', fontVariant: ['tabular-nums'], color: colours.primary, textAlign: 'center' }, text: { fontSize: 14, fontFamily: 'Agrandir-Regular', color: colours.textPrimary, lineHeight: 22, textAlign: 'center' }, note: { fontSize: 12, fontFamily: 'Agrandir-Regular', color: colours.textSecondary, lineHeight: 18, textAlign: 'center' }, button: { padding: 16, borderRadius: 24, backgroundColor: colours.primary, alignItems: 'center' }, buttonText: { color: 'white', fontFamily: 'Agrandir-Regular', fontSize: 16 } });
