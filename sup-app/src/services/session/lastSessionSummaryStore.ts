/**
 * lastSessionSummaryStore.ts
 *
 * Persists the Desk screen's end-of-session summary (replay timeline, header,
 * highlights, comparison, s'kipper message) per user in AsyncStorage, so the
 * latest session's summary survives app restarts until a new session starts.
 * s'it ("desk") and s'troll ("walk") each keep their own latest summary.
 */

import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  PostureSegment, SessionComparisonMetric, SessionHighlight,
} from "../../lib/sessionHighlights";
import { captureError } from "../../lib/sentry";

export interface StoredSessionSummary {
  version: 1;
  startMs: number;
  endMs: number;
  score: number | null;
  timeline: PostureSegment[];
  highlights: SessionHighlight[];
  comparison: SessionComparisonMetric[] | null;
  /** null if the app closed before s'kipper replied */
  message: string | null;
  color: "green" | "yellow" | "red";
}

export type SummaryMode = "desk" | "walk";

// s'it keeps its original key, so summaries saved before s'troll had one still load.
const KEY_PREFIX: Record<SummaryMode, string> = {
  desk: "sup_last_session_summary_",
  walk: "sup_last_stroll_summary_",
};

function isStoredSummary(v: any): v is StoredSessionSummary {
  return v && v.version === 1
    && typeof v.startMs === "number" && typeof v.endMs === "number"
    && Array.isArray(v.timeline) && Array.isArray(v.highlights);
}

export async function loadLastSessionSummary(userId: string, mode: SummaryMode = "desk"): Promise<StoredSessionSummary | null> {
  try {
    const raw = await AsyncStorage.getItem(KEY_PREFIX[mode] + userId);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return isStoredSummary(parsed) ? parsed : null;
  } catch (e) {
    captureError(e, "last-session-summary-load");
    return null;
  }
}

export function saveLastSessionSummary(userId: string, summary: StoredSessionSummary, mode: SummaryMode = "desk"): void {
  AsyncStorage.setItem(KEY_PREFIX[mode] + userId, JSON.stringify(summary))
    .catch((e) => captureError(e, "last-session-summary-save"));
}

export function clearLastSessionSummary(userId: string, mode: SummaryMode = "desk"): void {
  AsyncStorage.removeItem(KEY_PREFIX[mode] + userId)
    .catch((e) => captureError(e, "last-session-summary-clear"));
}
