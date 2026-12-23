import React, { useEffect, useRef, useState } from 'react';
import { PanResponder, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import PressFeedback from '../../components/ui/PressFeedback';
import { POSTURE_LABELS } from '../../lib/imuParser';
import SquatFigure from './SquatFigure';
import type { SquatReplay as Replay } from './useSquatReplay';

const SPEEDS = [1, 2, 4];
export default function SquatReplay({ replay, onScrubbingChange }: { replay?: Replay | null; onScrubbingChange?: (dragging: boolean) => void }) {
  const [position, setPosition] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(0);
  const width = useRef(0);
  const span = Math.max(1, (replay?.samples.at(-1)?.at ?? 0) - (replay?.samples[0]?.at ?? 0));
  const spanRef = useRef(span); spanRef.current = span;
  const scrubRef = useRef(onScrubbingChange); scrubRef.current = onScrubbingChange;
  const pan = useRef(PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderGrant: event => { setPlaying(false); scrubRef.current?.(true); if (width.current) setPosition(Math.max(0, Math.min(1, event.nativeEvent.locationX / width.current)) * spanRef.current); },
    onPanResponderMove: event => { if (width.current) setPosition(Math.max(0, Math.min(1, event.nativeEvent.locationX / width.current)) * spanRef.current); },
    onPanResponderRelease: () => scrubRef.current?.(false),
    onPanResponderTerminate: () => scrubRef.current?.(false),
  })).current;
  useEffect(() => {
    if (!playing) return;
    let last = Date.now();
    const timer = setInterval(() => {
      const now = Date.now(), elapsed = now - last; last = now;
      setPosition(old => {
        const next = old + elapsed * Math.max(1, span / 30000) * SPEEDS[speed];
        if (next >= span) { setPlaying(false); return span; }
        return next;
      });
    }, 50);
    return () => clearInterval(timer);
  }, [playing, speed, span]);
  if (!replay || replay.samples.length < 2) return <Text style={s.note}>not enough recorded movement to replay.</Text>;
  const start = replay.samples[0].at;
  const sample = [...replay.samples].reverse().find(item => item.at <= start + position) ?? replay.samples[0];
  const color = sample.gap ? '#888' : sample.form === 'upright' ? '#4CAF50' : sample.form === 'severe' ? '#F44336' : '#FF9800';
  return <View style={s.container}>
    <Text style={s.note}>{new Date(replay.startedAt).toLocaleString()} · {sample.reps} squats</Text>
    <Text style={[s.label, { color }]}>{sample.gap ? 'tracking paused · no readings' : POSTURE_LABELS[sample.form]}</Text>
    <SquatFigure height={190} progress={sample.progress} state={sample.form} color={color} duration={60}/>
    <View style={s.hit} onLayout={event => { width.current = event.nativeEvent.layout.width; }} {...pan.panHandlers} accessibilityLabel="squat session replay timeline">
      <View style={s.track}><View style={[s.fill, { width: `${position / span * 100}%` }]}/></View>
    </View>
    <View style={s.controls}>
      <PressFeedback accessibilityRole="button" accessibilityLabel={playing ? 'pause replay' : 'play replay'} onPress={() => { if (position >= span) setPosition(0); setPlaying(!playing); }} style={s.button}><Ionicons name={playing ? 'pause' : 'play'} size={20} color="white"/></PressFeedback>
      <PressFeedback accessibilityRole="button" accessibilityLabel="change replay speed" onPress={() => setSpeed((speed + 1) % SPEEDS.length)} style={s.speed}><Text>{SPEEDS[speed]}×</Text></PressFeedback>
    </View>
    <Text style={s.note}>figure is an estimate from back sensors; leg position and squat depth are not measured.</Text>
  </View>;
}
const s = StyleSheet.create({ container: { gap: 8 }, note: { fontSize: 12, color: '#666', lineHeight: 18 }, label: { textAlign: 'center', fontSize: 14 }, hit: { height: 30, justifyContent: 'center' }, track: { height: 6, borderRadius: 3, backgroundColor: '#E8E1F5' }, fill: { height: 6, borderRadius: 3, backgroundColor: '#AB99FA' }, controls: { flexDirection: 'row', justifyContent: 'center', gap: 16 }, button: { backgroundColor: '#5222AE', padding: 10, borderRadius: 30 }, speed: { padding: 10, borderRadius: 20, backgroundColor: '#F0EDF6' } });
