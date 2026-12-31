// Demo competitors on the "everyone" leaderboard (src/services/social/demoLeaderboardUsers.ts):
// app-only, low XP, stable per day, merged and re-ranked with the real board.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadTs } from './helpers/harness.mjs';

const demo = loadTs('src/services/social/demoLeaderboardUsers.ts');
const DAY = '2026-12-31';

const realEntry = (id, xp, rank) => ({
  user: { id, name: id, username: id, currentStreak: 0, weeklyAvgPoints: 0, lastActivityDate: '' },
  xp, rank, sessionsCounted: xp > 0 ? 1 : 0,
});

/** A fake real source: a ranked board served in pages, recording each call. */
function realSource(entries, { friends = [] } = {}) {
  const calls = [];
  const source = async (query, offset, limit, force) => {
    calls.push({ scope: query.scope, offset, limit, force });
    const list = query.scope === 'friends' ? friends : entries;
    return { entries: list.slice(offset, offset + limit), total: list.length, ownEntry: list.find((e) => e.user.id === 'me') ?? null, friendCount: friends.length };
  };
  return { source, calls };
}
const signal = new AbortController().signal;

test('20 demo users, all marked as demo', () => {
  assert.equal(demo.DEMO_USERS.length, 20);
  assert.equal(new Set(demo.DEMO_USERS.map((u) => u.username)).size, 20);
  assert.ok(demo.DEMO_USERS.every((u) => demo.isDemoUser(u.id)));
  assert.equal(demo.isDemoUser('a1b2c3d4-real-user'), false);
  assert.equal(demo.isDemoUser(null), false);
});

test('every demo user has a valid supsona avatar that stays the same, and they don’t all look alike', () => {
  const supsona = loadTs('src/components/supsona/supsona.ts');
  for (const user of demo.DEMO_USERS) {
    assert.ok(supsona.parseSupsona(user.avatar), `${user.username} has a supsona`);
    assert.equal(demo.demoAvatar(user.id), user.avatar, 'same look every time');
  }
  assert.ok(new Set(demo.DEMO_USERS.map((u) => u.avatar)).size >= 15, 'mostly distinct looks');
});

test('demo XP stays low (0–25 a day, steps of 5), is stable for a day, and changes across days', () => {
  const values = [];
  for (const user of demo.DEMO_USERS) {
    for (let d = 1; d <= 28; d++) {
      const day = `2026-12-${String(d).padStart(2, '0')}`;
      const xp = demo.demoDailyXp(user.id, day);
      assert.ok(xp >= 0 && xp <= 25 && xp % 5 === 0, `${xp}`);
      assert.equal(demo.demoDailyXp(user.id, day), xp, 'same value on every call');
      values.push(xp);
    }
  }
  assert.ok(new Set(values).size > 3, 'varied');
  const week = demo.demoEntries('week', DAY);
  assert.ok(week.every((e) => e.xp <= 7 * 25));
  const day = demo.demoEntries('day', DAY);
  assert.ok(day.every((e) => e.xp === demo.demoDailyXp(e.user.id, DAY)));
});

test('the everyone board merges demo users in and re-ranks, with the viewer’s own rank updated', async () => {
  const real = [realEntry('me', 60, 1), realEntry('pal', 10, 2), realEntry('idle', 0, 3)];
  const { source } = realSource(real);
  const board = demo.withDemoUsers(source, 'me');
  const page = await board({ scope: 'everyone', period: 'day', dateKey: DAY }, 0, 50, false, signal);
  assert.equal(page.total, 23);
  assert.equal(page.entries.length, 23);
  assert.equal(page.entries[0].user.id, 'me', 'a real active user stays on top');
  assert.equal(page.ownEntry.user.id, 'me');
  assert.equal(page.ownEntry.rank, 1);
  for (let i = 1; i < page.entries.length; i++) {
    const [a, b] = [page.entries[i - 1], page.entries[i]];
    assert.ok(a.xp >= b.xp, 'sorted by XP');
    assert.equal(b.rank, a.xp === b.xp ? a.rank : i + 1, 'competition ranks');
  }
  const pal = page.entries.find((e) => e.user.id === 'pal');
  assert.equal(pal.rank, 1 + page.entries.filter((e) => e.xp > 10).length);
});

test('every real page is read so ranks are right; "load more" serves the same merged list', async () => {
  const real = Array.from({ length: 120 }, (_, i) => realEntry(`u${i}`, 200 - i, i + 1));
  const { source, calls } = realSource(real);
  const board = demo.withDemoUsers(source, 'u5');
  const query = { scope: 'everyone', period: 'week', dateKey: DAY };
  const first = await board(query, 0, 50, true, signal);
  assert.deepEqual(calls.map((c) => c.offset), [0, 50, 100], 'whole real board read');
  assert.equal(calls[0].force, true, 'a refresh reaches the real source');
  assert.equal(first.total, 140);
  const second = await board(query, 50, 50, false, signal);
  assert.equal(calls.length, 3, 'load more reuses the merged board');
  const ids = [...first.entries, ...second.entries].map((e) => e.user.id);
  assert.equal(new Set(ids).size, 100, 'no one appears twice across pages');
});

test('the friends board is untouched', async () => {
  const friends = [realEntry('me', 5, 1), realEntry('pal', 0, 2)];
  const { source } = realSource([], { friends });
  const page = await demo.withDemoUsers(source, 'me')({ scope: 'friends', period: 'day', dateKey: DAY }, 0, 50, false, signal);
  assert.deepEqual(page.entries.map((e) => e.user.id), ['me', 'pal']);
  assert.ok(!page.entries.some((e) => demo.isDemoUser(e.user.id)));
});

test('a demo user’s profile card matches the board: week XP, streak, level and month tiles', () => {
  const xpRules = loadTs('src/services/xp/xpRules.ts');
  for (const user of demo.DEMO_USERS) {
    const card = demo.demoProfileSummary(user, DAY);
    assert.equal(card.id, user.id);
    assert.equal(card.username, user.username);
    assert.equal(card.avatar, user.avatar);
    const weekOnBoard = demo.demoEntries('week', DAY).find((e) => e.user.id === user.id).xp;
    assert.equal(card.overview.weekXp, weekOnBoard, 'same week XP as the leaderboard');

    // Streak: consecutive days with XP up to today (or yesterday when today has none).
    const addDays = (k, n) => { const d = new Date(`${k}T12:00:00`); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
    let expected = 0;
    for (let back = demo.demoDailyXp(user.id, DAY) > 0 ? 0 : 1; demo.demoDailyXp(user.id, addDays(DAY, -back)) > 0; back++) expected++;
    assert.equal(card.streak, expected);

    let lifetime = 0;
    for (let back = 0; back < 120; back++) lifetime += demo.demoDailyXp(user.id, addDays(DAY, -back));
    assert.deepEqual(card.level, xpRules.levelFor(lifetime));

    assert.equal(card.overview.daysSoFarThisMonth, 31);
    assert.ok(card.overview.activeDaysThisMonth <= 31);
    assert.ok(card.overview.sessionDaysThisMonth <= card.overview.activeDaysThisMonth);
    assert.equal(card.overview.trackedMsThisMonth % (10 * 60_000), 0, 'whole 10-minute blocks, like real XP');
  }
});
