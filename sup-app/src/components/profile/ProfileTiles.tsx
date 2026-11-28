// Level and overview tiles shared by the profile tab and the profile popup
// (UserProfilePopup). "card" tiles sit on the page background with a shadow;
// "inset" tiles sit inside a white card (the popup) on a light tint.
import React from "react";
import { View, Text, StyleSheet } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import type { LevelProgress } from "@/src/services/xp/xpRules";
import type { ProfileOverview } from "@/src/lib/profileOverview";
import { formatSessionMins } from "@/src/lib/formatDuration";

const PRIMARY_TEXT = "#1D014A";
const ACCENT = "#5222AE";

type Variant = "card" | "inset";

/** 1234567 → "1,234,567" (no Intl dependency). */
export const formatNumber = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/** Level, total XP and a progress bar to the next level. */
export function LevelTile({ level, variant = "card" }: { level: LevelProgress | null; variant?: Variant }) {
  const pct = level ? Math.min(100, (level.xpIntoLevel / level.xpForNextLevel) * 100) : 0;
  return (
    <View style={[styles.tile, variant === "card" ? styles.cardTile : styles.insetTile, styles.levelTile]}>
      <View style={styles.levelRow}>
        <Text style={styles.levelText}>level {level ? level.level : "–"}</Text>
        <Text style={styles.totalXp}>{level ? `${formatNumber(level.totalXp)} xp total` : ""}</Text>
      </View>
      <View style={styles.progressTrack}>
        <View style={[styles.progressFill, { width: `${pct}%` }]} />
      </View>
      <Text style={styles.tileSub}>
        {level
          ? `${formatNumber(level.xpIntoLevel)} / ${formatNumber(level.xpForNextLevel)} xp to level ${level.level + 1}`
          : "loading…"}
      </Text>
    </View>
  );
}

/** XP this week, active days, s'ession days and tracked time this month. "–" until loaded. */
export function OverviewTiles({ overview, loaded, variant = "card" }: {
  overview: ProfileOverview;
  loaded: boolean;
  variant?: Variant;
}) {
  const value = (v: string) => (loaded ? v : "–");
  return (
    <>
      <View style={styles.tileRow}>
        <Tile variant={variant} icon="flash" value={value(`${formatNumber(overview.weekXp)} xp`)}
          label="xp this week" sub="last 7 days" />
        <Tile variant={variant} icon="calendar" value={value(String(overview.activeDaysThisMonth))}
          label="active days" sub={`of ${overview.daysSoFarThisMonth} this month`} />
      </View>
      <View style={styles.tileRow}>
        <Tile variant={variant} icon="body" value={value(String(overview.sessionDaysThisMonth))}
          label="s'ession days" sub="this month" />
        <Tile variant={variant} icon="time" value={value(formatSessionMins(overview.trackedMsThisMonth / 60_000))}
          label="tracked" sub="this month" />
      </View>
    </>
  );
}

function Tile({ icon, value, label, sub, variant }: {
  icon: React.ComponentProps<typeof Ionicons>["name"];
  value: string;
  label: string;
  sub: string;
  variant: Variant;
}) {
  return (
    <View style={[styles.tile, variant === "card" ? styles.cardTile : styles.insetTile, styles.halfTile]}>
      <View style={[styles.tileIcon, variant === "inset" && styles.tileIconInset]}>
        <Ionicons name={icon} size={16} color={ACCENT} />
      </View>
      <Text style={styles.tileValue} numberOfLines={1} adjustsFontSizeToFit>{value}</Text>
      <Text style={styles.tileLabel}>{label}</Text>
      <Text style={styles.tileSub}>{sub}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  tile: { borderRadius: 22, padding: 14 },
  cardTile: {
    backgroundColor: "#FFFFFF",
    shadowColor: "#1D014A",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.1,
    shadowRadius: 10,
    elevation: 5,
  },
  insetTile: { backgroundColor: "rgba(82, 34, 174, 0.06)", borderRadius: 18, padding: 12 },
  levelTile: { marginBottom: 12, paddingVertical: 16 },
  levelRow: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 8 },
  levelText: { fontFamily: "Agrandir-GrandHeavy", fontSize: 22, color: PRIMARY_TEXT },
  totalXp: { fontFamily: "Agrandir-GrandHeavy", fontSize: 14, color: ACCENT },
  progressTrack: {
    height: 10,
    borderRadius: 5,
    backgroundColor: "rgba(82, 34, 174, 0.12)",
    marginTop: 12,
    marginBottom: 8,
    overflow: "hidden",
  },
  progressFill: { height: "100%", borderRadius: 5, backgroundColor: ACCENT },
  tileRow: { flexDirection: "row", gap: 12, marginBottom: 12 },
  halfTile: { flex: 1 },
  tileIcon: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: "rgba(82, 34, 174, 0.1)",
    justifyContent: "center",
    alignItems: "center",
    marginBottom: 10,
  },
  tileIconInset: { backgroundColor: "#FFFFFF" },
  tileValue: { fontFamily: "Agrandir-GrandHeavy", fontSize: 20, color: PRIMARY_TEXT },
  tileLabel: { fontFamily: "Agrandir-GrandHeavy", fontSize: 12, color: PRIMARY_TEXT, opacity: 0.75, marginTop: 4 },
  tileSub: { fontFamily: "Agrandir-Regular", fontSize: 11, color: PRIMARY_TEXT, opacity: 0.6, marginTop: 2 },
});
