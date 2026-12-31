import React, { createContext, useCallback, useContext, useEffect, useMemo, useState, useId, type ReactNode } from "react";
import { AppState } from "react-native";
import * as Network from "expo-network";
import { useFocusEffect } from "expo-router";
import { useAuth } from "./AuthContext";
import { captureError } from "../lib/sentry";
import { toLocalDateKey } from "../lib/dateKey";
import { createLeaderboardSource } from "../services/social/leaderboardPageService";
import { withDemoUsers } from "../services/social/demoLeaderboardUsers";
import { supabase } from "../lib/supabase";
import { subscribeToFriendChanges } from "../services/social/friendService";
import { subscribeToXpChanges } from "../services/xp/xpService";
import { startCommunityFreshness } from "../services/social/communityFreshness";
import { COMMUNITY_STALE_MS, EMPTY_BOARD, LeaderboardStore } from "../services/social/leaderboardStore";
import { LEADERBOARD_PAGE_SIZE, type LeaderboardScope } from "../services/social/leaderboardData";
import { getLocalSupsona, subscribeToProfileUpdates } from "../services/user/profileService";
import type { LeaderboardEntry, LeaderboardPeriod } from "../services/social/leaderboardPeriodService";
export type { LeaderboardScope } from "../services/social/leaderboardData";

/**
 * Loaded right after login so these open from cache:
 *  - day / 5:   the Community tab's summary (app/(tabs)/leaderboard.tsx)
 *  - week / 50: the full leaderboard's Week view (app/leaderboard-full.tsx),
 *               its slowest view since it adds up 7 days for everyone.
 * Full-leaderboard Day reuses the day summary and loads the rest behind it.
 */
const LOGIN_PREFETCH = [
  { period: "day", size: 5 },
  { period: "week", size: LEADERBOARD_PAGE_SIZE },
] as const;
const PREFETCH_SCOPES = ["everyone", "friends"] as const;

function useAccountBoard() {
  const { userId, isAuthenticated } = useAuth();
  const [, render] = useState(0);
  const [avatar, setAvatar] = useState<{ userId: string; value: string | undefined; override: boolean } | null>(null);
  const store = useMemo(() => userId && isAuthenticated
    ? new LeaderboardStore(withDemoUsers(createLeaderboardSource(userId), userId), () => render((n) => n + 1), Date.now, { reportError: (error) => captureError(error, "community-leaderboard") }) : null, [userId, isAuthenticated]);
  useEffect(() => { store?.activate(); return () => store?.dispose(); }, [store]);
  // Warm the Community summary and the Week board (Everyone and Friends) right
  // after login so they open instantly. Same queries as the screens'
  // useLeaderboard calls, so they reuse these results (or join a request
  // that's still in flight).
  useEffect(() => {
    if (!store) return;
    let cancelled = false;
    // Skip when offline so a launch without signal doesn't log an error;
    // the tab fetches normally when opened.
    void Network.getNetworkStateAsync()
      .then((state) => state.isConnected !== false && state.isInternetReachable !== false)
      .catch(() => true)
      .then((online) => {
        if (cancelled || !online) return;
        const dateKey = toLocalDateKey();
        for (const { period, size } of LOGIN_PREFETCH) {
          for (const scope of PREFETCH_SCOPES) void store.ensure({ scope, period, dateKey }, size);
        }
      });
    return () => { cancelled = true; };
  }, [store]);
  useEffect(() => {
    if (!userId || !isAuthenticated) return;
    let active = true;
    let profileChanged = false;
    // Stored cosmetics never block the leaderboard request.
    void getLocalSupsona(userId).then((value) => {
      if (active && !profileChanged) setAvatar({ userId, value: value ?? undefined, override: value != null });
    });
    const unsubscribe = subscribeToProfileUpdates((profile) => {
      if (profile.id !== userId) return;
      profileChanged = true;
      store?.invalidate();
      setAvatar({ userId, value: profile.avatar ?? undefined, override: true });
    });
    const unsubscribeFriends = subscribeToFriendChanges((changedUserId) => {
      if (changedUserId === userId) store?.invalidate();
    });
    // Rankings are by XP: when your XP changes, refetch what's on screen and mark the rest stale.
    const unsubscribeXp = subscribeToXpChanges((changedUserId) => {
      if (changedUserId === userId) store?.invalidate();
    });
    return () => { active = false; unsubscribe(); unsubscribeFriends(); unsubscribeXp(); };
  }, [userId, isAuthenticated, store]);
  return { store, userId, avatar: avatar?.userId === userId ? avatar : null };
}
const LeaderboardContext = createContext<ReturnType<typeof useAccountBoard> | undefined>(undefined);

/** Login creates a cache and warms the daily summary and the Week board; anything else loads when a screen asks. */
export function LeaderboardProvider({ children }: { children: ReactNode }) {
  const value = useAccountBoard();
  return <LeaderboardContext.Provider value={value}>{children}</LeaderboardContext.Provider>;
}

/** Marks every cached board stale and refetches the ones on screen. */
export function useInvalidateLeaderboards() {
  const store = useContext(LeaderboardContext)?.store;
  return useCallback(() => store?.invalidate(), [store]);
}

export function useLeaderboard(scope: LeaderboardScope, period: LeaderboardPeriod, size = LEADERBOARD_PAGE_SIZE) {
  const account = useContext(LeaderboardContext);
  if (!account) throw new Error("useLeaderboard must be used within a LeaderboardProvider");
  const { store, userId, avatar } = account;
  const observerId = useId();
  const [dateKey, setDateKey] = useState(toLocalDateKey());
  useFocusEffect(useCallback(() => {
    if (!store || !userId) return;
    let stopObserving = () => {};
    let observedDay: string | null = null;
    const check = (read = true) => {
      const today = toLocalDateKey();
      setDateKey(today);
      const query = { scope, period, dateKey: today };
      if (observedDay !== today) {
        stopObserving();
        stopObserving = store.observe(query, size);
        observedDay = today;
      }
      if (read) void store.ensure(query, size);
    };
    const stop = startCommunityFreshness({
      check,
      invalidate: () => { check(false); store.invalidate(); },
      isActive: () => !AppState.currentState || AppState.currentState === "active",
      pollMs: COMMUNITY_STALE_MS,
      onResume: (callback) => {
        const subscription = AppState.addEventListener("change", (state) => { if (state === "active") callback(); });
        return () => subscription.remove();
      },
      connect: (changed) => {
        const channel = supabase.channel(`community:${userId}:${observerId}`)
          .on("postgres_changes", { event: "*", schema: "public", table: "posture_daily" }, changed)
          .on("postgres_changes", { event: "*", schema: "public", table: "profiles" }, changed)
          .on("postgres_changes", { event: "*", schema: "public", table: "friend_requests", filter: `from_user_id=eq.${userId}` }, changed)
          .on("postgres_changes", { event: "*", schema: "public", table: "friend_requests", filter: `to_user_id=eq.${userId}` }, changed)
          .subscribe();
        return () => { void supabase.removeChannel(channel); };
      },
    });
    return () => { stop(); stopObserving(); };
  }, [store, userId, observerId, scope, period, size]));

  const query = useMemo(() => ({ scope, period, dateKey }), [scope, period, dateKey]);
  const view = store?.get(query) ?? EMPTY_BOARD;
  const refresh = useCallback(() => store?.ensure(query, size, true) ?? Promise.resolve(), [store, query, size]);
  const loadMore = useCallback(() => store?.more(query) ?? Promise.resolve(), [store, query]);
  const decorate = useCallback((entry: LeaderboardEntry | null) => entry && avatar?.override && entry.user.id === avatar.userId
    ? { ...entry, user: { ...entry.user, avatar: avatar.value } } : entry, [avatar]);
  const entries = useMemo(() => view.entries.map((entry) => decorate(entry)!), [view.entries, decorate]);
  return { ...view, entries, ownEntry: decorate(view.ownEntry), refresh, loadMore,
    isLoading: !!store && view.updatedAt === null && !view.error,
    isRefreshing: view.pending && !view.loadingMore && view.updatedAt !== null,
    lastUpdatedAt: view.updatedAt };
}
