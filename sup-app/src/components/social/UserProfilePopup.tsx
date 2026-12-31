// Profile summary popup for any user, opened by tapping them on the
// leaderboard (summary and full) or in the friends list. Shows the same
// things as the profile tab, read-only: avatar, username, streak, level and
// the overview tiles. Render it next to the list and pass the tapped user;
// `user = null` keeps it closed.
import PressFeedback from "@/src/components/ui/PressFeedback";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Modal, View, Text, StyleSheet, Pressable, ActivityIndicator, ScrollView, Dimensions } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { UserSupsonaAvatar } from "@/src/components/supsona/SupsonaAvatar";
import { LevelTile, OverviewTiles } from "@/src/components/profile/ProfileTiles";
import { fetchProfileSummary, type ProfileSummary } from "@/src/services/user/profileSummaryService";
import { displayName } from "@/src/utils/displayName";
import { captureError } from "@/src/lib/sentry";
import { toLocalDateKey } from "@/src/lib/dateKey";
import { demoProfileSummary, isDemoUser } from "@/src/services/social/demoLeaderboardUsers";

const PRIMARY_TEXT = "#1D014A";
const ACCENT = "#5222AE";
const STREAK_COLOUR = "#EC555E"; // same as the header's streak badge
const { height: SCREEN_H } = Dimensions.get("window");

/** What the list already knows, shown straight away while the rest loads. */
export interface PopupUser {
  id: string;
  name: string;
  username?: string;
  avatar?: string;
}

export default function UserProfilePopup({ user, isCurrentUser = false, onClose }: {
  user: PopupUser | null;
  isCurrentUser?: boolean;
  onClose: () => void;
}) {
  const [summary, setSummary] = useState<ProfileSummary | null>(null);
  const [error, setError] = useState(false);
  // Bumped per load and per user; a late answer for someone else is dropped.
  const loadIdRef = useRef(0);
  const userId = user?.id ?? null;
  const userRef = useRef(user);
  userRef.current = user;

  const load = useCallback(() => {
    if (!userId) return;
    const loadId = ++loadIdRef.current;
    setError(false);
    // Demo leaderboard users have a made-up card; nothing to load.
    if (isDemoUser(userId) && userRef.current) {
      setSummary(demoProfileSummary(userRef.current, toLocalDateKey()));
      return;
    }
    fetchProfileSummary(userId)
      .then((result) => { if (loadId === loadIdRef.current) setSummary(result); })
      .catch((err) => {
        captureError(err, "profile-popup");
        if (loadId === loadIdRef.current) setError(true);
      });
  }, [userId]);

  useEffect(() => {
    loadIdRef.current++;
    setSummary(null);
    setError(false);
    load();
  }, [load]);

  if (!user) return null;

  const shown = summary ?? user;
  const name = displayName(shown, "unknown user");
  const streak = summary?.streak ?? 0;
  const streakColour = streak > 1 ? STREAK_COLOUR : PRIMARY_TEXT;

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.overlay}>
        {/* Backdrop behind the card, so it never steals the card's touches. */}
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="close profile" />
        <View style={styles.card}>
          <PressFeedback onPress={onClose} hitSlop={10} style={styles.close} accessibilityLabel="close">
            <Ionicons name="close" size={22} color={PRIMARY_TEXT} />
          </PressFeedback>
          <ScrollView bounces={false} showsVerticalScrollIndicator={false} contentContainerStyle={styles.content}>
            <UserSupsonaAvatar
              avatar={shown.avatar}
              name={name}
              size={84}
              style={styles.avatar}
              textStyle={styles.avatarInitials}
            />
            <Text style={styles.name} numberOfLines={1}>{name}</Text>
            {isCurrentUser && <Text style={styles.youTag}>you</Text>}

            <View style={styles.streakRow}>
              <Ionicons name="flame" size={18} color={streakColour} />
              <Text style={[styles.streakText, { color: streakColour }]}>
                {summary ? `${streak} day streak` : "– day streak"}
              </Text>
            </View>

            {error ? (
              <PressFeedback feedback="link" onPress={load} style={styles.status}>
                <Text style={styles.statusText}>{"couldn't load this profile. tap to try again."}</Text>
              </PressFeedback>
            ) : !summary ? (
              <ActivityIndicator color={ACCENT} style={styles.status} />
            ) : (
              <View style={styles.tiles}>
                <LevelTile level={summary.level} variant="inset" />
                <OverviewTiles overview={summary.overview} loaded variant="inset" />
              </View>
            )}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.35)",
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 20,
  },
  card: {
    width: "100%",
    maxWidth: 420,
    maxHeight: SCREEN_H * 0.85,
    backgroundColor: "#FFFFFF",
    borderRadius: 28,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.18,
    shadowRadius: 16,
    elevation: 10,
  },
  close: { position: "absolute", top: 14, right: 14, zIndex: 2, padding: 4 },
  content: { alignItems: "center", paddingTop: 28, paddingHorizontal: 18, paddingBottom: 8 },
  avatar: {
    width: 84,
    height: 84,
    borderRadius: 42,
    justifyContent: "center",
    alignItems: "center",
  },
  avatarInitials: { fontFamily: "Agrandir-GrandHeavy", color: "#FFFFFF" },
  name: {
    fontFamily: "Agrandir-GrandHeavy",
    fontSize: 20,
    color: PRIMARY_TEXT,
    marginTop: 12,
    maxWidth: "85%",
  },
  youTag: { fontFamily: "Agrandir-Regular", fontSize: 12, color: PRIMARY_TEXT, opacity: 0.6, marginTop: 2 },
  streakRow: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 8, marginBottom: 16 },
  streakText: { fontFamily: "Agrandir-GrandHeavy", fontSize: 14 },
  status: { paddingVertical: 32, alignItems: "center" },
  statusText: {
    fontFamily: "Agrandir-Regular",
    fontSize: 14,
    color: PRIMARY_TEXT,
    opacity: 0.75,
    textAlign: "center",
  },
  tiles: { alignSelf: "stretch" },
});
