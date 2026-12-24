import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PanResponder, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import PressFeedback from '../../components/ui/PressFeedback';
import { POSTURE_LABELS } from '../../lib/imuParser';
import { clock, formatSessionHeader, REPLAY_GAP_COLOR, REPLAY_STATE_COLORS, replayStyles as s, THUMB } from '../../components/desk/replayPresentation';
import SquatFigure from './SquatFigure';
import type { SquatReplay as Replay } from './useSquatReplay';

const SPEEDS = [1, 2, 4] as const;
export default function SquatReplay({ replay, onScrubbingChange }: { replay?: Replay | null; onScrubbingChange?: (dragging: boolean) => void }) {
  const [position, setPosition] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(0);
  const [trackWidth, setTrackWidth] = useState(0);
  const positionRef = useRef(0), widthRef = useRef(0), dragStart = useRef(0);
  const start = replay?.samples[0]?.at ?? 0;
  const end = replay?.samples.at(-1)?.at ?? start;
  const span = Math.max(1, end - start);
  const spanRef = useRef(span); spanRef.current = span;
  const scrubRef = useRef(onScrubbingChange); scrubRef.current = onScrubbingChange;
  const seek = useCallback((value: number) => {
    const next = Math.max(0, Math.min(spanRef.current, value));
    positionRef.current = next; setPosition(next);
  }, []);
  const pan = useMemo(() => {
    const finish = () => { scrubRef.current?.(false); if (positionRef.current < spanRef.current) setPlaying(true); };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: event => {
        setPlaying(false); scrubRef.current?.(true);
        dragStart.current = event.nativeEvent.locationX;
        if (widthRef.current) seek(dragStart.current / widthRef.current * spanRef.current);
      },
      onPanResponderMove: (_, gesture) => {
        if (widthRef.current) seek((dragStart.current + gesture.dx) / widthRef.current * spanRef.current);
      },
      onPanResponderRelease: finish,
      onPanResponderTerminate: finish,
    });
  }, [seek]);
  useEffect(() => {
    if (!playing) return;
    let last = Date.now();
    const timer = setInterval(() => {
      const now = Date.now(), elapsed = now - last; last = now;
      const next = positionRef.current + elapsed * Math.max(1, span / 30000) * SPEEDS[speed];
      seek(next);
      if (next >= span) setPlaying(false);
    }, 50);
    return () => clearInterval(timer);
  }, [playing, speed, span, seek]);
  // Merge consecutive samples with the same posture so long sessions don't
  // create thousands of native views. Pauses remain visible as grey gaps.
  const segments = useMemo(() => {
    const samples = replay?.samples ?? [];
    const runs: { start: number; end: number; color: string }[] = [];
    for (let i = 0; i < samples.length - 1; i++) {
      const item = samples[i];
      const color = item.gap ? REPLAY_GAP_COLOR : REPLAY_STATE_COLORS[item.form] ?? REPLAY_GAP_COLOR;
      const last = runs[runs.length - 1];
      if (last && last.color === color && last.end === item.at) last.end = samples[i + 1].at;
      else runs.push({ start: item.at, end: samples[i + 1].at, color });
    }
    return runs;
  }, [replay]);
  if (!replay || replay.samples.length < 2) return <Text style={s.emptyText}>not enough recorded movement to replay.</Text>;
  const at = start + position;
  let low = 0, high = replay.samples.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (replay.samples[mid].at <= at) low = mid; else high = mid - 1;
  }
  const sample = replay.samples[low];
  const color = sample.gap ? REPLAY_GAP_COLOR : REPLAY_STATE_COLORS[sample.form] ?? REPLAY_GAP_COLOR;
  const progress = position / span;
  return <View style={s.container}>
    <View style={s.header}>
      <Text style={s.headerText}>{formatSessionHeader(replay.startedAt, replay.endedAt)}</Text>
      <View style={s.scoreBlock}>
        <Text style={s.scoreValue}>{sample.reps}</Text>
        <Text style={s.scoreLabel}>squats</Text>
      </View>
    </View>
    <View style={[s.stateStrip, { backgroundColor: color + '1F' }]}>
      <View style={[s.stateDot, { backgroundColor: color }]}/>
      <Text style={[s.stateText, { color }]}>{sample.gap ? 'tracking paused · no readings' : POSTURE_LABELS[sample.form]}</Text>
      <Text style={s.stateClock}>{clock(at)}</Text>
    </View>
    <View style={s.figureScale}><SquatFigure height={240} progress={sample.progress} state={sample.form} color={color} duration={60}/></View>
    <View style={s.scrubberHit} onLayout={event => { widthRef.current = event.nativeEvent.layout.width; setTrackWidth(widthRef.current); }} {...pan.panHandlers} accessibilityLabel="squat session replay timeline">
      <View style={s.track} pointerEvents="none">
        {segments.map((segment, index) => <View key={index} style={{ position: 'absolute', left: `${(segment.start - start) / span * 100}%`, width: `${(segment.end - segment.start) / span * 100}%`, top: 0, bottom: 0, backgroundColor: segment.color }}/>) }
        <View style={[s.unplayed, { left: `${progress * 100}%` }]}/>
      </View>
      {trackWidth > 0 && <View pointerEvents="none" style={[s.thumb, { left: progress * trackWidth - THUMB / 2, borderColor: color }]}/>}
    </View>
    <View style={s.timeRow}><Text style={s.timeText}>{clock(start)}</Text><Text style={s.timeText}>{clock(end)}</Text></View>
    <View style={s.controls}>
      <PressFeedback accessibilityRole="button" accessibilityLabel={playing ? 'pause replay' : 'play replay'} onPress={() => { if (!playing && positionRef.current >= span) seek(0); setPlaying(!playing); }} style={s.playBtn}><Ionicons name={playing ? 'pause' : 'play'} size={22} color="white"/></PressFeedback>
      <PressFeedback accessibilityRole="button" accessibilityLabel="change replay speed" onPress={() => setSpeed((speed + 1) % SPEEDS.length)} style={s.speedBtn}><Text style={s.speedText}>{SPEEDS[speed]}×</Text></PressFeedback>
    </View>
    <Text style={[s.timeText, { marginTop: 12 }]}>figure is an estimate from back sensors; leg position and squat depth are not measured.</Text>
  </View>;
}
