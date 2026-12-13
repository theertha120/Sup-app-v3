import React, { useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import PressFeedback from '../../components/ui/PressFeedback';
import { POSTURE_LABELS, type PostureState } from '../../lib/imuParser';
import { colours } from '../../../theme/colours';
import type { SquatCycle } from './squatTracker';

function formStyle(form: PostureState) {
  if (form === 'upright') return { color: '#2E7D32', background: '#EDF8EF', icon: 'checkmark' as const };
  if (form === 'severe') return { color: '#B3261E', background: '#FDEDEC', icon: 'alert' as const };
  return { color: '#98600A', background: '#FFF5E3', icon: 'remove' as const };
}

export default function SquatSessionSummary({ cycles }: { cycles: SquatCycle[] }) {
  const [selected, setSelected] = useState(0);
  const [expanded, setExpanded] = useState(false);
  if (!cycles.length) return null;
  const rep = cycles[selected] ?? cycles[0];
  const appearance = formStyle(rep.form);
  const average = cycles.reduce((sum, cycle) => sum + cycle.durationMs, 0) / cycles.length / 1000;
  return <View style={s.card}>
    <PressFeedback accessibilityRole="button" accessibilityLabel="last session summary"
      accessibilityState={{ expanded }} onPress={() => setExpanded(!expanded)} style={s.summaryToggle}>
      <View style={s.detailText}>
        <Text style={s.title}>last session</Text>
        <Text style={s.label}>{cycles.length} squats · {average.toFixed(1)} s average</Text>
      </View>
      <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} size={20} color={colours.primary}/>
    </PressFeedback>
    {expanded && <>
    <View style={s.heading}>
      <Text style={s.subtitle}>your squats</Text>
      <Text style={s.hint}>tap to review</Text>
    </View>
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.reps}>
      {cycles.map((cycle, index) => {
        const tone = formStyle(cycle.form);
        return <PressFeedback key={cycle.number} accessibilityRole="button"
          accessibilityState={{ selected: rep.number === cycle.number }}
          accessibilityLabel={`squat ${cycle.number}, ${POSTURE_LABELS[cycle.form]}, ${(cycle.durationMs / 1000).toFixed(1)} seconds`}
          onPress={() => setSelected(index)}
          style={[s.rep, { backgroundColor: tone.background, borderColor: rep.number === cycle.number ? tone.color : 'transparent' }]}>
          <Ionicons name={tone.icon} size={20} color={tone.color}/>
          <Text style={[s.repNumber, { color: tone.color }]}>{cycle.number}</Text>
        </PressFeedback>;
      })}
    </ScrollView>
    <View style={[s.detail, { backgroundColor: appearance.background }]}>
      <View style={s.detailText}>
        <Text style={s.subtitle}>squat {rep.number} · {(rep.durationMs / 1000).toFixed(1)} s</Text>
        <Text style={[s.label, { color: appearance.color }]}>back form · {POSTURE_LABELS[rep.form]}</Text>
      </View>
      <Ionicons name={appearance.icon} size={24} color={appearance.color}/>
    </View>
    </>}
  </View>;
}

const s = StyleSheet.create({
  card: { padding: 14, borderRadius: 20, backgroundColor: 'white', borderWidth: 1, borderColor: colours.border, gap: 12 },
  title: { fontFamily: 'Agrandir-GrandHeavy', fontSize: 16, color: colours.primary },
  summaryToggle: { flexDirection: 'row', alignItems: 'center', minHeight: 44, gap: 10 },
  label: { fontFamily: 'Agrandir-Regular', fontSize: 13, lineHeight: 19, color: colours.textSecondary },
  heading: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 },
  subtitle: { fontFamily: 'Agrandir-Regular', fontSize: 15, color: colours.textPrimary },
  hint: { fontFamily: 'Agrandir-Regular', fontSize: 12, color: colours.textSecondary },
  reps: { gap: 8, paddingVertical: 2 },
  rep: { minWidth: 56, minHeight: 68, borderRadius: 16, borderWidth: 2, alignItems: 'center', justifyContent: 'center', gap: 4, padding: 8 },
  repNumber: { fontSize: 16, fontWeight: '600', fontVariant: ['tabular-nums'] },
  detail: { borderRadius: 16, padding: 14, flexDirection: 'row', alignItems: 'center', gap: 10 },
  detailText: { flex: 1, gap: 4 },
});
