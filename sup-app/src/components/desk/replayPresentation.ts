import { StyleSheet } from "react-native";
import { formatSessionMins } from "../../lib/formatDuration";
import { colours } from "../../../theme/colours";
import type { PostureState } from "../../lib/imuParser";

export const REPLAY_STATE_COLORS: Record<PostureState, string> = {
  upright: "#4CAF50", transition: "#8BC34A", forward_lean: "#CDDC39",
  slouched: "#FF9800", severe: "#F44336", tilted_left: "#FF9800", tilted_right: "#FF9800",
};
export const REPLAY_GAP_COLOR = "#999999";

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

export function clock(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** "11 nov, 14:20 - 15:40 · 1h 20min" */
export function formatSessionHeader(startMs: number, endMs: number): string {
  const d = new Date(startMs);
  const mins = Math.max(0, (endMs - startMs) / 60_000);
  return `${d.getDate()} ${MONTHS[d.getMonth()]}, ${clock(startMs)} - ${clock(endMs)} · ${formatSessionMins(mins)}`;
}


export const THUMB = 18;

export const replayStyles = StyleSheet.create({
  container:  { alignSelf: "stretch", marginBottom: 12 },
  header:     { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 12, marginBottom: 10 },
  headerText: { flex: 1, fontSize: 14, color: "#333", lineHeight: 20, fontFamily: "Agrandir-Regular" },
  scoreBlock: { alignItems: "flex-end" },
  scoreValue: { fontSize: 28, lineHeight: 32, color: "#999", fontFamily: "Agrandir-GrandHeavy" },
  scoreLabel: { fontSize: 11, color: colours.textSecondary, fontFamily: "Agrandir-Regular" },
  emptyText:  { fontSize: 14, color: colours.textSecondary, textAlign: "center", marginVertical: 12, fontFamily: "Agrandir-Regular" },

  stateStrip: { flexDirection: "row", alignItems: "center", gap: 6, borderRadius: 12, paddingVertical: 6, paddingHorizontal: 10 },
  stateDot:   { width: 8, height: 8, borderRadius: 4 },
  stateText:  { flex: 1, fontSize: 13, fontFamily: "Agrandir-Regular" },
  stateClock: { fontSize: 13, color: "#666", fontFamily: "Agrandir-Regular" },

  figureScale: { alignItems: "center", transform: [{ scale: 0.8 }], marginVertical: -22 },

  scrubberHit: { height: 32, justifyContent: "center", marginTop: 4 },
  track:       { height: 8, borderRadius: 4, overflow: "hidden", backgroundColor: "#F0F0F0" },
  unplayed:    { position: "absolute", top: 0, bottom: 0, right: 0, backgroundColor: "rgba(255,255,255,0.6)" },
  thumb: {
    position: "absolute", width: THUMB, height: THUMB, borderRadius: THUMB / 2,
    backgroundColor: "#fff", borderWidth: 3, top: (32 - THUMB) / 2,
    shadowColor: "#000", shadowOpacity: 0.15, shadowRadius: 3, shadowOffset: { width: 0, height: 1 }, elevation: 2,
  },
  timeRow:  { flexDirection: "row", justifyContent: "space-between" },
  timeText: { fontSize: 11, color: colours.textSecondary, fontFamily: "Agrandir-Regular" },

  controls: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 14, marginTop: 8 },
  playBtn:  { width: 48, height: 48, borderRadius: 24, backgroundColor: "#AB99FA", alignItems: "center", justifyContent: "center" },
  speedBtn: { minWidth: 48, height: 32, borderRadius: 16, borderWidth: 1.5, borderColor: "#AB99FA", alignItems: "center", justifyContent: "center", paddingHorizontal: 10 },
  speedText:{ fontSize: 14, color: "#AB99FA", fontFamily: "Agrandir-Regular" },
});
