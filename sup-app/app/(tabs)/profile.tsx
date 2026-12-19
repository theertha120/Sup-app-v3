// Profile tab: the user's avatar (s'upsona) and username, both editable here,
// their streak, and overview tiles (level / total XP, XP this week, active and
// s'ession days this month, tracked time this month).
// Total XP and level come from profiles.xp_total (same as the header dropdown);
// the other tiles are worked out from PostureHistoryContext's posture_daily rows.
import PressFeedback from "@/src/components/ui/PressFeedback";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { View, Text, StyleSheet, ScrollView, TextInput, ActivityIndicator, Image } from "react-native";
import { router, useFocusEffect } from "expo-router";
import { useFonts } from "expo-font";
import { Ionicons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import HeaderBar from "@/src/components/ui/HeaderBar";
import TutorialActions from "@/src/components/onboarding/TutorialActions";
import BackgroundBlobs from "@/src/components/ui/BackgroundBlobs";
import RefreshButton from "@/src/components/ui/RefreshButton";
import { InfoButton, InfoModal, type InfoModalEntry } from "@/src/components/ui/InfoModal";
import { UserSupsonaAvatar } from "@/src/components/supsona/SupsonaAvatar";
import { useAuth } from "@/src/contexts/AuthContext";
import { useToast } from "@/src/contexts/ToastContext";
import { useTutorial } from "@/src/contexts/TutorialContext";
import { colours } from "@/theme/colours";
import { usePostureHistory } from "@/src/contexts/PostureHistoryContext";
import {
  fetchCurrentUserProfileWithStats,
  isUsernameTaken,
  profileSaveErrorMessage,
  subscribeToProfileUpdates,
  updateCurrentUserProfile,
  type UserProfile,
} from "@/src/services/user/profileService";
import { fetchLevelProgress, subscribeToXpChanges } from "@/src/services/xp/xpService";
import type { LevelProgress } from "@/src/services/xp/xpRules";
import { profileOverview } from "@/src/lib/profileOverview";
import { LevelTile, OverviewTiles } from "@/src/components/profile/ProfileTiles";
import { toLocalDateKey } from "@/src/lib/dateKey";
import { displayName, normalizeUsername } from "@/src/utils/displayName";
import { captureError } from "@/src/lib/sentry";

export { default as ErrorBoundary } from "@/src/components/ui/ScreenErrorBoundary";

const PRIMARY_TEXT = "#1D014A";
const ACCENT = "#5222AE";
const STREAK_COLOUR = "#EC555E"; // same as the header's streak badge
const NAV_BAR_HEIGHT = 72;
const NAV_BOTTOM_OFFSET = 25;
const AVATAR_SIZE = 104;
const USERNAME_MAX = 30; // same limit as the header's username editor

const PROFILE_INFO: Record<string, InfoModalEntry> = {
  streak: {
    title: "streak",
    body: "the number of days in a row you've opened s'up. open the app every day to keep it going. miss a day and it starts again from 1.",
  },
  overview: {
    title: "overview",
    body:
      "• level & total xp: all the xp you've ever earned. xp never goes down, and it sets your level.\n" +
      "• xp this week: xp earned in the last 7 days, including today (the same week as the leaderboard).\n" +
      "• active days: days this month you earned any xp, from a s'ession, a check-in, a workout or a daily goal.\n" +
      "• s'ession days: days this month with at least one tracked s'it, s'troll or s'quat s'ession.\n" +
      "• tracked this month: your total s'it, s'troll and s'quat time this month.",
  },
};

export default function ProfileScreen() {
  const [fontsLoaded] = useFonts({
    "Agrandir-Regular": require("../../assets/fonts/Agrandir-Regular.otf"),
    "Agrandir-GrandHeavy": require("../../assets/fonts/Agrandir-GrandHeavy.otf"),
  });
  const { userId, streakVersion } = useAuth();
  const { showToast } = useToast();
  const { tutorialStep, setTutorialStep } = useTutorial();
  const scrollRef = useRef<ScrollView>(null);
  const { bottom: bottomInset } = useSafeAreaInsets();
  const scrollPaddingBottom = NAV_BAR_HEIGHT + NAV_BOTTOM_OFFSET + bottomInset + 16;
  const {
    rows, isRefreshing, lastUpdatedAt, error: historyError, refresh: refreshHistory, ensureFreshForToday,
  } = usePostureHistory();

  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [level, setLevel] = useState<LevelProgress | null>(null);
  const [profileError, setProfileError] = useState(false);
  const [activeInfo, setActiveInfo] = useState<string | null>(null);

  // Username editing
  const [editingName, setEditingName] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [nameError, setNameError] = useState("");
  const [savingName, setSavingName] = useState(false);

  // Bumped per load and account switch; stale responses are dropped.
  const loadIdRef = useRef(0);
  const profileRef = useRef<UserProfile | null>(null);
  profileRef.current = profile;

  const loadProfile = useCallback(async () => {
    if (!userId) return;
    const loadId = ++loadIdRef.current;
    const [p, lvl] = await Promise.allSettled([fetchCurrentUserProfileWithStats(), fetchLevelProgress(userId)]);
    if (loadId !== loadIdRef.current) return;
    if (p.status === "fulfilled" && p.value) {
      setProfile(p.value);
      setProfileError(false);
    } else if (!profileRef.current) {
      // Keep what's on screen if a refresh fails; only show the error with nothing to show.
      setProfileError(true);
    }
    if (lvl.status === "fulfilled") setLevel(lvl.value);
    else captureError(lvl.reason, "profile-tab-level");
  }, [userId]);

  // A different account starts clean.
  useEffect(() => {
    loadIdRef.current++;
    setProfile(null);
    setLevel(null);
    setProfileError(false);
    setEditingName(false);
  }, [userId]);

  // On every visit (e.g. back from the s'upsona builder) and when the streak changes.
  useFocusEffect(useCallback(() => {
    void loadProfile();
    ensureFreshForToday();
  }, [loadProfile, ensureFreshForToday]));
  const seenStreakVersion = useRef(streakVersion);
  useEffect(() => {
    if (seenStreakVersion.current === streakVersion) return; // the focus load covers the first one
    seenStreakVersion.current = streakVersion;
    void loadProfile();
  }, [streakVersion, loadProfile]);

  // Avatar / username saved anywhere (here, the s'upsona builder, the header).
  useEffect(() => subscribeToProfileUpdates((updated) => {
    if (updated.id !== userId) return;
    setProfile((prev) => (prev ? { ...prev, ...updated, avatar: updated.avatar ?? prev.avatar } : updated));
  }), [userId]);

  // Level / total XP after a session, check-in, workout or goal.
  useEffect(() => {
    if (!userId) return;
    return subscribeToXpChanges((changedUserId) => {
      if (changedUserId !== userId) return;
      fetchLevelProgress(userId)
        .then(setLevel)
        .catch((err) => captureError(err, "profile-tab-level"));
    });
  }, [userId]);

  // Tutorial (the last page): the profile tip and the header tour after the
  // overview tip sit at the top; the overview tip scrolls itself into view
  // (onLayout below).
  useEffect(() => {
    if (tutorialStep === "profile-tip" || tutorialStep === "header-settings-tip") {
      scrollRef.current?.scrollTo({ y: 0, animated: true });
    }
  }, [tutorialStep]);

  const refreshAll = useCallback(async () => {
    await Promise.all([loadProfile(), refreshHistory()]);
  }, [loadProfile, refreshHistory]);

  const today = toLocalDateKey();
  const overview = useMemo(() => profileOverview(rows, today), [rows, today]);
  const hasHistory = lastUpdatedAt != null;

  const name = displayName(profile, "you");
  const streak = profile?.currentStreak ?? 0;
  const streakColour = streak > 1 ? STREAK_COLOUR : PRIMARY_TEXT;

  const startEditName = () => {
    setDraftName(displayName(profile));
    setNameError("");
    setEditingName(true);
  };

  const cancelEditName = () => {
    setEditingName(false);
    setNameError("");
  };

  // Same rules as the header's editor: non-empty, at most 30 characters, and
  // not taken by someone else (checked only if the name actually changed).
  const saveName = async () => {
    const trimmed = draftName.trim();
    if (!trimmed) { setNameError("username can't be empty"); return; }
    const current = displayName(profile);
    if (trimmed === current) { setEditingName(false); return; }
    setSavingName(true);
    setNameError("");
    try {
      // A change of case only ("sam" → "Sam") is still this user's own handle.
      if (normalizeUsername(trimmed) !== normalizeUsername(current) && await isUsernameTaken(trimmed)) {
        setNameError("that username is taken, try another one");
        return;
      }
      const updated = await updateCurrentUserProfile({ username: trimmed });
      if (!updated) throw new Error("No profile returned");
      setProfile((prev) => (prev ? { ...prev, ...updated, avatar: updated.avatar ?? prev.avatar } : updated));
      setEditingName(false);
      showToast("username updated", "success");
    } catch (err) {
      // The database's unique index catches a name claimed since the check
      // above (code 23505); offline gets its own message. Nothing was saved.
      const e = err as { code?: string; kind?: string } | null;
      if (e?.code !== "23505" && e?.kind !== "network") captureError(err, "profile-tab-username");
      setNameError(profileSaveErrorMessage(err, "username"));
    } finally {
      setSavingName(false);
    }
  };

  const editAvatar = () => router.push("/supsona-builder");

  if (!fontsLoaded) return null;

  return (
    <View style={{ flex: 1, backgroundColor: "rgba(211, 193, 231, 0.64)" }}>
      <BackgroundBlobs />
      <InfoModal
        metricKey={activeInfo}
        onClose={() => setActiveInfo(null)}
        metricInfo={PROFILE_INFO}
        accentColor={PRIMARY_TEXT}
      />
      <ScrollView
        ref={scrollRef}
        style={styles.scroll}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingVertical: 8, paddingBottom: scrollPaddingBottom }}
      >
        <HeaderBar />
        <RefreshButton onPress={refreshAll} isRefreshing={isRefreshing} lastUpdatedAt={lastUpdatedAt} />

        {tutorialStep === "profile-tip" && (
          <TutorialTip
            text="this is your profile. tap your avatar or username to change them."
            onNext={() => setTutorialStep("profile-overview-tip")}
          />
        )}

        {/* Avatar + username */}
        <View style={[
          styles.card, styles.shadow, styles.identityCard,
          styles.highlightable, tutorialStep === "profile-tip" && styles.highlighted,
        ]}>
          {!profile && !profileError ? (
            <ActivityIndicator color={ACCENT} style={styles.loading} />
          ) : !profile ? (
            <PressFeedback feedback="link" onPress={() => void loadProfile()} style={styles.loading}>
              <Text style={styles.mutedText}>{"couldn't load your profile. tap to try again."}</Text>
            </PressFeedback>
          ) : (
            <>
              <PressFeedback
                feedback="scale"
                onPress={editAvatar}
                accessibilityRole="button"
                accessibilityLabel="edit your avatar"
                style={styles.avatarWrap}
              >
                <UserSupsonaAvatar
                  avatar={profile.avatar}
                  name={name}
                  size={AVATAR_SIZE}
                  style={styles.avatar}
                  textStyle={styles.avatarInitials}
                />
                <View style={styles.editBadge}>
                  <Ionicons name="pencil" size={14} color="#FFFFFF" />
                </View>
              </PressFeedback>

              {editingName ? (
                <View style={styles.nameEditor}>
                  <TextInput
                    style={styles.nameInput}
                    value={draftName}
                    onChangeText={(t) => { setDraftName(t); setNameError(""); }}
                    autoFocus
                    selectTextOnFocus
                    autoCapitalize="none"
                    autoCorrect={false}
                    maxLength={USERNAME_MAX}
                    placeholder="your username"
                    placeholderTextColor="#CBCBF7"
                    returnKeyType="done"
                    onSubmitEditing={() => void saveName()}
                    editable={!savingName}
                    accessibilityLabel="username"
                  />
                  {!!nameError && <Text style={styles.errorText}>{nameError}</Text>}
                  <View style={styles.nameActions}>
                    <PressFeedback style={styles.cancelButton} onPress={cancelEditName} disabled={savingName}>
                      <Text style={styles.cancelText}>cancel</Text>
                    </PressFeedback>
                    <PressFeedback
                      style={[styles.saveButton, savingName && styles.disabled]}
                      onPress={() => void saveName()}
                      disabled={savingName}
                    >
                      {savingName
                        ? <ActivityIndicator size="small" color="#FFFFFF" />
                        : <Text style={styles.saveText}>save</Text>}
                    </PressFeedback>
                  </View>
                </View>
              ) : (
                <PressFeedback
                  feedback="link"
                  onPress={startEditName}
                  style={styles.nameRow}
                  accessibilityRole="button"
                  accessibilityLabel={`username ${name}, tap to edit`}
                >
                  <Text style={styles.username} numberOfLines={1}>{name}</Text>
                  <Ionicons name="pencil-outline" size={16} color={PRIMARY_TEXT} />
                </PressFeedback>
              )}
            </>
          )}
        </View>

        {tutorialStep === "profile-overview-tip" && (
          <TutorialTip
            text="your streak, level and this month's activity. tap anyone on the leaderboard or in your friends list to see theirs!"
            onNext={() => setTutorialStep("header-settings-tip")}
            onLayout={(y) => scrollRef.current?.scrollTo({ y: Math.max(0, y - 12), animated: true })}
          />
        )}

        {/* Streak */}
        <View style={[
          styles.card, styles.shadow, styles.streakCard,
          styles.highlightable, tutorialStep === "profile-overview-tip" && styles.highlighted,
        ]}>
          <InfoButton onPress={() => setActiveInfo("streak")} color={PRIMARY_TEXT} />
          <View style={[styles.streakIcon, { backgroundColor: `${streakColour}1F` }]}>
            <Ionicons name="flame" size={30} color={streakColour} />
          </View>
          <View style={styles.streakText}>
            <Text style={[styles.streakCount, { color: streakColour }]}>
              {profile ? streak : "–"}
              <Text style={styles.streakUnit}> day{streak === 1 ? "" : "s"}</Text>
            </Text>
            <Text style={styles.streakLabel}>
              {!profile ? "your streak"
                : streak > 1 ? "streak! open s'up tomorrow to keep it going."
                : streak === 1 ? "day one! come back tomorrow to build your streak."
                : "open s'up every day to start a streak."}
            </Text>
          </View>
        </View>

        {/* Overview tiles */}
        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>overview</Text>
          <InfoButton onPress={() => setActiveInfo("overview")} color={PRIMARY_TEXT} style={styles.inlineInfo} />
        </View>
        {historyError && !hasHistory && (
          <Text style={[styles.mutedText, styles.sectionNote]}>{historyError}</Text>
        )}

        <View style={styles.tiles}>
          <LevelTile level={level} />
          <OverviewTiles overview={overview} loaded={hasHistory} />
        </View>
      </ScrollView>
    </View>
  );
}

/** Same look as the other pages' tutorial tips. */
function TutorialTip({ text, onNext, onLayout }: {
  text: string;
  onNext: () => void;
  onLayout?: (y: number) => void;
}) {
  return (
    <View style={styles.tutorialTip} onLayout={onLayout && ((e) => onLayout(e.nativeEvent.layout.y))}>
      <Image
        source={require("../../assets/images/mascot_tutorial.png")}
        style={styles.tutorialTipMascot}
        resizeMode="contain"
      />
      <View style={styles.tutorialTipTextWrap}>
        <Text style={styles.tutorialTipText}>{text}</Text>
        <TutorialActions>
          <PressFeedback feedback="link" onPress={onNext}>
            <Text style={styles.tutorialTipNext}>next {">>"}</Text>
          </PressFeedback>
        </TutorialActions>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1 },
  card: {
    backgroundColor: "#FFFFFF",
    marginHorizontal: 20,
    marginBottom: 16,
    padding: 18,
    paddingTop: 16,
    borderRadius: 28,
  },
  shadow: {
    shadowColor: "#1D014A",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.1,
    shadowRadius: 10,
    elevation: 5,
  },
  loading: { paddingVertical: 40, alignItems: "center" },
  mutedText: {
    fontFamily: "Agrandir-Regular",
    fontSize: 14,
    color: PRIMARY_TEXT,
    opacity: 0.75,
    textAlign: "center",
  },

  // Avatar + username
  identityCard: { alignItems: "center", paddingTop: 24, paddingBottom: 20 },
  avatarWrap: { width: AVATAR_SIZE, height: AVATAR_SIZE },
  avatar: {
    width: AVATAR_SIZE,
    height: AVATAR_SIZE,
    borderRadius: AVATAR_SIZE / 2,
    justifyContent: "center",
    alignItems: "center",
  },
  avatarInitials: { fontFamily: "Agrandir-GrandHeavy", color: "#FFFFFF" },
  editBadge: {
    position: "absolute",
    right: 2,
    bottom: 2,
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: ACCENT,
    borderWidth: 3,
    borderColor: "#FFFFFF",
    justifyContent: "center",
    alignItems: "center",
  },
  nameRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginTop: 14,
    maxWidth: "100%",
    paddingHorizontal: 8,
  },
  username: {
    fontFamily: "Agrandir-GrandHeavy",
    fontSize: 20,
    color: PRIMARY_TEXT,
    flexShrink: 1,
  },
  nameEditor: { alignSelf: "stretch", marginTop: 14 },
  nameInput: {
    fontFamily: "Agrandir-Regular",
    borderWidth: 1.5,
    borderColor: PRIMARY_TEXT,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
    color: PRIMARY_TEXT,
    textAlign: "center",
  },
  errorText: {
    fontFamily: "Agrandir-Regular",
    fontSize: 12,
    color: "#CC0F55",
    textAlign: "center",
    marginTop: 8,
  },
  nameActions: { flexDirection: "row", justifyContent: "center", gap: 12, marginTop: 12 },
  cancelButton: { paddingHorizontal: 18, paddingVertical: 9 },
  cancelText: { fontFamily: "Agrandir-Regular", fontSize: 14, color: PRIMARY_TEXT },
  saveButton: {
    backgroundColor: PRIMARY_TEXT,
    borderRadius: 10,
    paddingHorizontal: 22,
    paddingVertical: 9,
    minWidth: 76,
    alignItems: "center",
  },
  saveText: { fontFamily: "Agrandir-GrandHeavy", fontSize: 14, color: "#FFFFFF" },
  disabled: { opacity: 0.7 },

  // Streak
  streakCard: { flexDirection: "row", alignItems: "center", gap: 14, paddingVertical: 18 },
  streakIcon: {
    width: 56,
    height: 56,
    borderRadius: 28,
    justifyContent: "center",
    alignItems: "center",
  },
  streakText: { flex: 1, paddingRight: 16 },
  streakCount: { fontFamily: "Agrandir-GrandHeavy", fontSize: 28 },
  streakUnit: { fontFamily: "Agrandir-GrandHeavy", fontSize: 16 },
  streakLabel: {
    fontFamily: "Agrandir-Regular",
    fontSize: 13,
    color: PRIMARY_TEXT,
    opacity: 0.75,
    lineHeight: 18,
    marginTop: 2,
  },

  // Overview
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginHorizontal: 24,
    marginTop: 4,
    marginBottom: 10,
  },
  sectionTitle: { fontFamily: "Agrandir-GrandHeavy", fontSize: 16, color: PRIMARY_TEXT },
  // Overrides InfoButton's absolute top-right placement to sit after the title.
  inlineInfo: { position: "relative", top: 0, right: 0 },
  sectionNote: { marginHorizontal: 24, marginBottom: 10 },
  tiles: { marginHorizontal: 20 },

  // Tutorial (same as Home / Stats)
  highlightable: { borderWidth: 3, borderColor: "transparent" },
  highlighted: {
    borderColor: ACCENT,
    shadowColor: ACCENT,
    shadowOpacity: 0.45,
    shadowRadius: 14,
    elevation: 10,
  },
  tutorialTip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    backgroundColor: "rgba(30, 24, 46, 0.94)",
    borderRadius: 18,
    paddingVertical: 12,
    paddingHorizontal: 16,
    marginHorizontal: 20,
    marginBottom: 16,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.2,
    shadowRadius: 10,
    elevation: 6,
  },
  tutorialTipMascot: { width: 34, height: 34 },
  tutorialTipTextWrap: { flex: 1 },
  tutorialTipText: {
    fontFamily: "Agrandir-Regular",
    fontSize: 15,
    color: "#FFFFFF",
    lineHeight: 20,
    marginBottom: 4,
  },
  tutorialTipNext: {
    fontFamily: "Agrandir-Regular",
    fontSize: 15,
    fontWeight: "700",
    color: colours.primary,
    textDecorationLine: "underline",
  },
});
