import { CommunityText as Text, CommunityFonts } from "@/src/components/ui/CommunityTypography";
import PressFeedback from "@/src/components/ui/PressFeedback";
import TutorialActions from "@/src/components/onboarding/TutorialActions";
import {
  View,
  StyleSheet,
  ScrollView,
  Image,
} from "react-native";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "expo-router";
import { useFonts } from "expo-font";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import HeaderBar from "@/src/components/ui/HeaderBar";
import RefreshButton from "@/src/components/ui/RefreshButton";
import BackgroundBlobs from "@/src/components/ui/BackgroundBlobs";
import { useAuth } from "@/src/contexts/AuthContext";
import { useLeaderboard } from "@/src/contexts/LeaderboardContext";
import { useTutorial } from "@/src/contexts/TutorialContext";
import { colours } from "@/theme/colours";
import type { LeaderboardEntry } from "../../src/services/social/leaderboardPeriodService";
import { displayName } from "@/src/utils/displayName";
import { UserSupsonaAvatar } from "../../src/components/supsona/SupsonaAvatar";
import UserProfilePopup, { type PopupUser } from "@/src/components/social/UserProfilePopup";

type Scope = "everyone" | "friends";

export { default as ErrorBoundary } from "@/src/components/ui/ScreenErrorBoundary";

const PRIMARY_TEXT = "#1D014A";

// Matches the floating tab bar (LiquidGlass): height 72, offset 25 from the
// bottom, plus the device's safe-area inset — see stats.tsx for the same pattern.
const NAV_BAR_HEIGHT = 72;
const NAV_BOTTOM_OFFSET = 25;

// Fixed window for the at-a-glance summary screen. The full, filterable
// leaderboard (Day / Week / Month / All time) lives on /leaderboard-full.
const SUMMARY_PERIOD = "day" as const;

const BADGE_COLORS = {
  gold: "#F5C242",
  silver: "#B9B9C5",
  bronze: "#7C6A3F",
  default: "#3F2159",
  currentUser: "#4C6FFF",
};

export default function LeaderboardScreen() {
  const router = useRouter();
  const { userId } = useAuth();
  const { tutorialStep, setTutorialStep } = useTutorial();
  const scrollRef = useRef<ScrollView>(null);

  useEffect(() => {
    if (tutorialStep === "community-tip" || tutorialStep === "add-friends-tip") {
      scrollRef.current?.scrollTo({ y: 0, animated: true });
    }
  }, [tutorialStep]);
  // Later tips scroll themselves into view, just above what they point at.
  const scrollToTip = (y: number) => scrollRef.current?.scrollTo({ y: Math.max(0, y - 12), animated: true });
  const { bottom: bottomInset } = useSafeAreaInsets();
  const scrollPaddingBottom = NAV_BAR_HEIGHT + NAV_BOTTOM_OFFSET + bottomInset + 16;

  const [fontsLoaded] = useFonts({
    "Agrandir-Regular": require("../../assets/fonts/Agrandir-Regular.otf"),
    "Agrandir-GrandHeavy": require("../../assets/fonts/Agrandir-GrandHeavy.otf"),
  });

  const [scope, setScope] = useState<Scope>("everyone");
  // The user whose profile popup is open (tap a podium slot or rank chip).
  const [profileUser, setProfileUser] = useState<PopupUser | null>(null);
  const openProfile = useCallback((user: PopupUser) => setProfileUser(user), []);
  const {
    entries,
    ownEntry,
    isLoading,
    isRefreshing,
    lastUpdatedAt,
    friendCount,
    error,
    refresh,
  } = useLeaderboard(scope, SUMMARY_PERIOD, 5);

  const top3 = entries.slice(0, 3);
  const nextTwo = entries.slice(3, 5);
  const showOwnRankCard = !!ownEntry && !entries.slice(0, 5).some((entry) => entry.user.id === ownEntry.user.id);
  const showLeaderboard = !isLoading && entries.length > 0
    && (scope !== "friends" || (friendCount ?? 0) > 0);

  return (
    <CommunityFonts.Provider value={fontsLoaded}>
    <View style={{ flex: 1, backgroundColor: "rgba(211, 193, 231, 0.64)" }}>
      <BackgroundBlobs />

      <ScrollView
        ref={scrollRef}
        style={styles.container}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: scrollPaddingBottom }}
      >
        <HeaderBar />

        {tutorialStep === "community-tip" && (
          <TutorialTip
            text="see how your xp stacks up against the community!"
            onNext={() => setTutorialStep("community-scope-tip")}
          />
        )}

        <RefreshButton
          onPress={refresh}
          isRefreshing={isRefreshing}
          lastUpdatedAt={lastUpdatedAt}
        />
        {tutorialStep === "community-scope-tip" && (
          <TutorialTip
            text="switch between everyone and just your friends."
            onNext={() => setTutorialStep("community-podium-tip")}
            onLayout={scrollToTip}
          />
        )}
        {/* Scope toggle — everyone vs friends only */}
        <View style={[styles.scopeToggle, tutorialStep === "community-scope-tip" && styles.scopeToggleHighlighted]}>
          {(["everyone", "friends"] as Scope[]).map((s) => (
            <PressFeedback
              key={s}
              style={[styles.scopeButton, scope === s && styles.scopeButtonActive]}
              onPress={() => setScope(s)}
            >
              <Text
                style={[
                  styles.scopeButtonText,
                  scope === s && styles.scopeButtonTextActive,
                ]}
              >
                {s === "everyone" ? "Everyone" : "Friends"}
              </Text>
            </PressFeedback>
          ))}
        </View>

        {tutorialStep === "community-podium-tip" && (
          <TutorialTip
            text="these are today's top xp earners. tap anyone to see their profile!"
            // The full leaderboard button only shows when there's a leaderboard.
            onNext={() => setTutorialStep(showLeaderboard ? "community-full-tip" : "go-profile-tip")}
            onLayout={scrollToTip}
          />
        )}

        {error && entries.length > 0 && <Text style={styles.loadingText}>{error}</Text>}
        {isLoading ? (
          <Text style={styles.loadingText}>Loading leaderboard…</Text>
        ) : error && !entries.length ? (
          <Text style={styles.loadingText}>{error}</Text>
        ) : scope === "friends" && (friendCount ?? 0) === 0 ? (
          <Text style={styles.loadingText}>
            you haven&apos;t added any friends yet — add some from the profile menu to see them here.
          </Text>
        ) : entries.length === 0 ? (
          <Text style={styles.loadingText}>No posture data for today yet.</Text>
        ) : (
          <>
            {/* ── Podium (top 3) ── */}
            <View style={styles.podium}>
              {top3[2] && (
                <PodiumSlot
                  entry={top3[2]}
                  rank={top3[2].rank}
                  size={70}
                  badgeColor={BADGE_COLORS.bronze}
                  style={styles.podiumThird}
                  isCurrentUser={userId === top3[2].user.id}
                  onPress={() => openProfile(top3[2].user)}
                />
              )}
              {top3[1] && (
                <PodiumSlot
                  entry={top3[1]}
                  rank={top3[1].rank}
                  size={90}
                  badgeColor={BADGE_COLORS.silver}
                  style={styles.podiumSecond}
                  isCurrentUser={userId === top3[1].user.id}
                  onPress={() => openProfile(top3[1].user)}
                />
              )}
              {top3[0] && (
                <PodiumSlot
                  entry={top3[0]}
                  rank={top3[0].rank}
                  size={150}
                  badgeColor={BADGE_COLORS.gold}
                  style={styles.podiumFirst}
                  nameStyle={styles.podiumFirstName}
                  isCurrentUser={userId === top3[0].user.id}
                  onPress={() => openProfile(top3[0].user)}
                />
              )}
            </View>

            {/* ── 4th & 5th ── */}
            {nextTwo.length > 0 && (
              <View style={styles.list}>
                {nextTwo.map((entry) => (
                  <LeaderboardChip
                    key={entry.user.id}
                    rank={entry.rank}
                    entry={entry}
                    isCurrentUser={userId ? entry.user.id === userId : false}
                    onPress={() => openProfile(entry.user)}
                  />
                ))}
              </View>
            )}

            {/* ── your rank ── */}
            {showOwnRankCard && ownEntry && (
              <View style={[styles.list, styles.ownRankList]}>
                <LeaderboardChip rank={ownEntry.rank} entry={ownEntry} isCurrentUser onPress={() => openProfile(ownEntry.user)} />
              </View>
            )}
          </>
        )}

        {/* ── See full leaderboard ── */}
        {tutorialStep === "community-full-tip" && (
          <TutorialTip
            text="tap here to see everyone's rank for today or this week."
            onNext={() => setTutorialStep("go-profile-tip")}
            onLayout={scrollToTip}
            style={styles.tutorialTipAboveButton}
          />
        )}
        {showLeaderboard && (
          <PressFeedback
            style={[
              styles.fullLeaderboardButton,
              tutorialStep === "community-full-tip" && styles.fullLeaderboardButtonHighlighted,
            ]}
            onPress={() =>
              router.push({ pathname: "/leaderboard-full", params: { period: SUMMARY_PERIOD } })
            }
          >
            <Text style={styles.fullLeaderboardButtonText}>see full leaderboard</Text>
          </PressFeedback>
        )}
      </ScrollView>
      <UserProfilePopup
        user={profileUser}
        isCurrentUser={!!profileUser && profileUser.id === userId}
        onClose={() => setProfileUser(null)}
      />
    </View>
    </CommunityFonts.Provider>
  );
}

function TutorialTip({ text, onNext, onLayout, style }: {
  text: string;
  onNext: () => void;
  onLayout?: (y: number) => void;
  style?: any;
}) {
  return (
    <View style={[styles.tutorialTip, style]} onLayout={onLayout && ((e) => onLayout(e.nativeEvent.layout.y))}>
      <Image
        source={require("../../assets/images/mascot_tutorial.png")}
        style={styles.tutorialTipMascot}
        resizeMode="contain"
      />
      <View style={styles.tutorialTipTextWrap}>
        <Text style={styles.tutorialTipText}>{text}</Text>
        <TutorialActions>
          <PressFeedback feedback="link" onPress={onNext}>
            <Text style={styles.tutorialTipNext}>next {'>>'}</Text>
          </PressFeedback>
        </TutorialActions>
      </View>
    </View>
  );
}

interface PodiumSlotProps {
  entry: LeaderboardEntry;
  rank: number;
  size: number;
  badgeColor: string;
  style?: any;
  nameStyle?: any;
  isCurrentUser: boolean;
  onPress: () => void;
}

function PodiumSlot({ entry, rank, size, badgeColor, style, nameStyle, isCurrentUser, onPress }: PodiumSlotProps) {
  return (
    <PressFeedback
      feedback="scale"
      onPress={onPress}
      style={[styles.podiumSlot, style]}
      accessibilityRole="button"
      accessibilityLabel={`see ${isCurrentUser ? "your" : `${displayName(entry.user)}'s`} profile`}
    >
      <View style={{ width: size, height: size }}>
        <UserSupsonaAvatar
          avatar={entry.user.avatar}
          name={displayName(entry.user)}
          size={size}
          defaultAvatarBackgroundColor="#D9D9D9"
        />
        <View style={[styles.podiumBadge, { backgroundColor: badgeColor }]}>
          <Text style={styles.podiumBadgeText} numberOfLines={1}>{rank}</Text>
        </View>
      </View>
      <Text
        style={[styles.podiumName, nameStyle, isCurrentUser && styles.podiumNameCurrentUser]}
        numberOfLines={1}
      >
        {isCurrentUser ? "You" : displayName(entry.user)}
      </Text>
    </PressFeedback>
  );
}

interface LeaderboardChipProps {
  rank: number;
  entry: LeaderboardEntry;
  isCurrentUser: boolean;
  onPress: () => void;
}

function LeaderboardChip({ rank, entry, isCurrentUser, onPress }: LeaderboardChipProps) {
  const badgeColor = isCurrentUser ? BADGE_COLORS.currentUser : BADGE_COLORS.default;
  return (
    <PressFeedback
      feedback="scale"
      onPress={onPress}
      style={styles.chip}
      accessibilityRole="button"
      accessibilityLabel={`see ${isCurrentUser ? "your" : `${displayName(entry.user)}'s`} profile`}
    >
      <View style={styles.chipAvatarWrap}>
        <UserSupsonaAvatar
          avatar={entry.user.avatar}
          name={displayName(entry.user)}
          size={40}
          defaultAvatarBackgroundColor="#D9D9D9"
        />
        <View style={[styles.chipBadge, { backgroundColor: badgeColor }]}>
          <Text style={styles.chipBadgeText} numberOfLines={1}>{rank}</Text>
        </View>
      </View>
      <Text style={[styles.chipName, isCurrentUser && styles.chipNameCurrentUser]}>
        {isCurrentUser ? "You" : displayName(entry.user)}
      </Text>
    </PressFeedback>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  loadingText: {
    fontFamily: "Agrandir-Regular",
    fontSize: 14,
    color: PRIMARY_TEXT,
    opacity: 0.6,
    textAlign: "center",
    marginTop: 40,
  },
  scopeToggle: {
    flexDirection: "row",
    marginHorizontal: 20,
    marginBottom: 14,
    backgroundColor: "rgba(63, 36, 131, 0.08)",
    borderRadius: 18,
    padding: 4,
  },
  // Same size as the toggle: the border takes the place of its padding.
  scopeToggleHighlighted: {
    padding: 1,
    borderWidth: 3,
    borderColor: "#5222AE",
  },
  scopeButton: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 14,
    alignItems: "center",
  },
  scopeButtonActive: {
    backgroundColor: "#FFFFFF",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.08,
    shadowRadius: 3,
    elevation: 2,
  },
  scopeButtonText: {
    fontFamily: "Agrandir-Regular",
    fontSize: 12,
    color: PRIMARY_TEXT,
    opacity: 0.6,
  },
  scopeButtonTextActive: {
    fontFamily: "Agrandir-GrandHeavy",
    opacity: 1,
  },

  /* Tutorial tip */
  tutorialTip: {
    alignSelf: "stretch",
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    backgroundColor: "rgba(30, 24, 46, 0.94)",
    borderRadius: 18,
    paddingVertical: 12,
    paddingHorizontal: 16,
    marginHorizontal: 16,
    marginBottom: 14,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.2,
    shadowRadius: 10,
    elevation: 6,
  },
  tutorialTipMascot: {
    width: 34,
    height: 34,
  },
  tutorialTipTextWrap: {
    flex: 1,
  },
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

  /* Podium */
  podium: {
    height: 260,
    marginBottom: 28,
  },
  podiumSlot: {
    position: "absolute",
    alignItems: "center",
  },
  podiumThird: {
    top: 20,
    left: "6%",
  },
  podiumSecond: {
    top: 0,
    right: "6%",
  },
  podiumFirst: {
    top: 50,
    left: "50%",
    marginLeft: -75, // half of size (150)
  },
  // Grows into a pill for 2+ digit ranks instead of clipping them.
  podiumBadge: {
    position: "absolute",
    top: -4,
    left: -4,
    minWidth: 26,
    height: 26,
    paddingHorizontal: 5,
    borderRadius: 13,
    justifyContent: "center",
    alignItems: "center",
    borderWidth: 2,
    borderColor: "#FFFFFF",
  },
  podiumBadgeText: {
    fontFamily: "Agrandir-GrandHeavy",
    fontSize: 12,
    color: "#FFFFFF",
    includeFontPadding: false,
    textAlign: "center",
  },
  podiumName: {
    fontFamily: "Agrandir-GrandHeavy",
    fontSize: 13,
    color: PRIMARY_TEXT,
    marginTop: 8,
    maxWidth: 100,
    textAlign: "center",
  },
  podiumFirstName: {
    fontSize: 16,
    marginTop: 12,
    maxWidth: 160,
  },
  podiumNameCurrentUser: {
    color: BADGE_COLORS.currentUser,
  },

  /* Rank chips (4th, 5th, your rank) */
  list: {
    marginHorizontal: 24,
    gap: 14,
  },
  ownRankList: {
    marginTop: 22,
  },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#FFFFFF",
    borderRadius: 999,
    height: 56,
    marginLeft: 16,
    paddingLeft: 34,
    paddingRight: 20,
    shadowColor: "#1D014A",
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.08,
    shadowRadius: 8,
    elevation: 3,
  },
  chipAvatarWrap: {
    position: "absolute",
    left: -16,
    top: "50%",
    marginTop: -20,
    width: 40,
    height: 40,
  },
  // Grows into a pill for 2+ digit ranks instead of clipping them.
  chipBadge: {
    position: "absolute",
    top: -6,
    left: -8,
    minWidth: 22,
    height: 22,
    paddingHorizontal: 4,
    borderRadius: 11,
    justifyContent: "center",
    alignItems: "center",
    borderWidth: 2,
    borderColor: "#FFFFFF",
  },
  chipBadgeText: {
    fontFamily: "Agrandir-GrandHeavy",
    fontSize: 11,
    color: "#FFFFFF",
    includeFontPadding: false,
    textAlign: "center",
  },
  chipName: {
    fontFamily: "Agrandir-GrandHeavy",
    fontSize: 14,
    color: PRIMARY_TEXT,
  },
  chipNameCurrentUser: {
    color: BADGE_COLORS.currentUser,
  },

  /* CTA */
  fullLeaderboardButton: {
    alignSelf: "center",
    marginTop: 28,
    paddingHorizontal: 24,
    paddingVertical: 12,
    borderRadius: 999,
    backgroundColor: "rgba(255,255,255,0.55)",
  },
  fullLeaderboardButtonHighlighted: {
    paddingHorizontal: 21,
    paddingVertical: 9,
    borderWidth: 3,
    borderColor: "#5222AE",
  },
  tutorialTipAboveButton: {
    marginTop: 28,
    marginBottom: -14, // the button's own marginTop then leaves a 14px gap
  },
  fullLeaderboardButtonText: {
    fontFamily: "Agrandir-Regular",
    fontSize: 13,
    color: PRIMARY_TEXT,
  },
});
