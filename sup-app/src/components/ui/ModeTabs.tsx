import React from "react";
import { View, Text, StyleSheet, StyleProp, ViewStyle } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import PressFeedback from "./PressFeedback";
import { colours } from "../../../theme/colours";

// s'it (desk) vs s'troll (walk) — used by the desk screen and the s'pot setup calibration card.
import type { TrackingMode } from "../../contexts/IMUContext";
export type { TrackingMode };

const MODE_TABS: { key: TrackingMode; label: string; icon: string }[] = [
  { key: "desk", label: "s'it", icon: "desktop-outline" },
  { key: "walk", label: "s'troll", icon: "walk-outline" },
];

interface Props {
  mode: TrackingMode;
  onChange: (mode: TrackingMode) => void;
  style?: StyleProp<ViewStyle>;
}

/** Pill-shaped two-tab switch between s'it and s'troll. */
export default function ModeTabs({ mode, onChange, style }: Props) {
  return (
    <View style={[styles.track, style]} accessibilityRole="tablist">
      {MODE_TABS.map(({ key, label, icon }) => {
        const active = key === mode;
        return (
          <PressFeedback
            key={key}
            style={[styles.tab, active && styles.tabActive]}
            onPress={() => onChange(key)}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
          >
            <Ionicons name={icon as any} size={16} color={active ? "#fff" : colours.primary} />
            <Text style={[styles.label, active && styles.labelActive]}>{label}</Text>
          </PressFeedback>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  track: {
    alignSelf: "stretch", flexDirection: "row", gap: 4, padding: 4, marginBottom: 14,
    backgroundColor: colours.primarySoft, borderRadius: 30,
  },
  tab: {
    flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6,
    paddingVertical: 10, borderRadius: 26,
  },
  tabActive:   { backgroundColor: "#AB99FA" },
  label:       { fontSize: 15, color: colours.primary, fontFamily: "Agrandir-Regular" },
  labelActive: { color: "#fff" },
});
