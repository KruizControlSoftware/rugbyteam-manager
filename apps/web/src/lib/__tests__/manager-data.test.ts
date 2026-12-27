import { afterEach, expect, test, vi } from "vite-plus/test";
import { z } from "zod";
import { classifyFailure } from "../recovery";
import {
  assertServiceResult,
  cleanEstablishedClubCache,
  clearRetiredClub,
  clubScope,
  invalidateChallengeRanking,
  rankingCache,
  matchHistoryCache,
  listManagerRows,
  readDailyCache,
  readManagerCache,
  writeManagerCache,
} from "../manager-data";
afterEach(() => vi.unstubAllGlobals());

const club = { id: "club", createdAt: "2026-01-01T10:00:00.000Z" };
const deny = () => {
  throw new Error("blocked");
};
test("a completed challenge discards only this club's ranking cache, even off the Ranking tab", () => {
  const removeItem = vi.fn();
  vi.stubGlobal("localStorage", { removeItem });
  const scope = clubScope(club);
  invalidateChallengeRanking(scope, "friendly-home-2026-12-27");
  invalidateChallengeRanking(scope, "championship-round-3");
  expect(removeItem).not.toHaveBeenCalled();
  invalidateChallengeRanking(scope, "challenge-other-2026-12-27");
  expect(removeItem.mock.calls).toEqual([[rankingCache(scope, new Date()).key]]);
});
test("a denied storage read or write leaves the dashboard usable", () => {
  vi.stubGlobal("localStorage", { getItem: deny, setItem: deny, removeItem: deny });
  expect(readManagerCache("team", z.array(z.string()))).toBeUndefined();
  expect(readDailyCache("ranking:", "ranking:today", z.array(z.string()))).toBeUndefined();
  expect(() => writeManagerCache("team", ["fresh"])).not.toThrow();
  expect(() => cleanEstablishedClubCache("owner", club)).not.toThrow();
});
test("after registration on another device only obsolete copies for this manager are removed", () => {
  const { prefix, key } = matchHistoryCache(club, new Date());
  const keep = [
    key,
    "rugby:club:other",
    "rugby:squad:owner",
    "rugbyteam:match-history:other:v4:2026-01-01",
  ];
  const keys = [...keep, "rugby:club:owner", prefix + "v4:2026-01-01", prefix + "v5:2025-01-01"];
  vi.stubGlobal("localStorage", {
    get length() {
      return keys.length;
    },
    key: (i: number) => keys[i],
    removeItem: (name: string) => {
      const index = keys.indexOf(name);
      if (index >= 0) {
        keys.splice(index, 1);
      }
    },
  });
  cleanEstablishedClubCache("owner", club);
  cleanEstablishedClubCache("owner", club);
  expect(keys).toEqual(keep);
});
test("a broken leaderboard cache is discarded without clearing another view's data", () => {
  const keys = ["ranking:yesterday", "other:today", "ranking:today"];
  const removeItem = vi.fn();
  vi.stubGlobal("localStorage", {
    length: keys.length,
    key: (i: number) => keys[i],
    getItem: () => "{",
    removeItem,
  });
  expect(readDailyCache("ranking:", "ranking:today", z.array(z.string()))).toBeUndefined();
  expect(removeItem.mock.calls).toEqual([["ranking:yesterday"], ["ranking:today"]]);
});
test.each(["{", '{"matches":true}'])("evicts unusable season data %s", (raw) => {
  const removeItem = vi.fn();
  vi.stubGlobal("localStorage", { getItem: () => raw, removeItem });
  expect(readManagerCache("season", z.object({ matches: z.array(z.string()) }))).toBeUndefined();
  expect(removeItem).toHaveBeenCalledWith("season");
});
test("dashboard paging discards foreign rows and fails on partial or looping responses", async () => {
  const own = { managerProfileId: "club" };
  const first = { data: [own, { managerProfileId: "other" }], nextToken: "next" };
  await expect(
    listManagerRows("club", "squad", async (token) => (token ? { data: [own] } : first)),
  ).resolves.toEqual([own, own]);
  await expect(listManagerRows("club", "squad", async () => first)).rejects.toThrow(
    "load your squad",
  );
  await expect(
    listManagerRows("club", "squad", async (token) => (token ? { data: [], errors: [{}] } : first)),
  ).rejects.toThrow("load your squad");
});

test("service checks reject missing confirmations and preserve partial response errors", () => {
  expect(() => assertServiceResult([], "Missing confirmation", true)).not.toThrow();
  expect(() => assertServiceResult(undefined, "Missing confirmation", false)).toThrow(
    "Missing confirmation",
  );
  const errors = [{ message: "Request failed", errorType: "ConditionalCheckFailedException" }];
  const check = () => assertServiceResult(errors, "Unknown failure", true);
  expect(check).toThrow("Request failed");
  try {
    check();
  } catch (error) {
    expect(classifyFailure(error)).toBe("conflict");
  }
});

test("only the retired manager's local and tab data are removed and late reads preserve newer drafts", () => {
  const keys = (profile: typeof club) =>
    [
      "dashboard:teamName",
      "dashboard:lineup",
      "squad",
      "chemistry",
      "season-view:v3:today",
      "today-match:today",
      "challenge-match:today",
      "match-history:today",
      "season-review:last:closed",
      "global-ranking:today",
    ].map((field) => clubScope(profile) + field);
  const newer = keys({ ...club, createdAt: "2026-02-01T10:00:00.000Z" });
  const keep = [
    ...keys({ ...club, id: "club2" }),
    "rugby:club:club2",
    "rugby:squad:club2",
    "rugby:dashboard:club2:alias",
    "theme",
  ];
  const stores = ["localStorage", "sessionStorage"].map((area) => {
    const names = new Set([
      ...keep,
      ...newer,
      ...keys(club),
      "rugby:club:club",
      "rugby:dashboard:club:alias",
      "rugby:chemistry:club",
      "rugby:squad:club",
      "rugbyteam:season-view:v3:club:today",
      "rugbyteam:match-history:club:today",
    ]);
    vi.stubGlobal(area, {
      get length() {
        return names.size;
      },
      key: (i: number) => [...names][i],
      removeItem: (k: string) => names.delete(k),
    });
    return names;
  });
  cleanEstablishedClubCache(club.id, club);
  for (const store of stores) {
    expect(store.has(newer[0])).toBe(true);
    expect(store.has(clubScope(club) + "season-view:v3:today")).toBe(false);
    expect(store.has(clubScope(club) + "today-match:today")).toBe(false);
    expect(store.has(clubScope(club) + "dashboard:lineup")).toBe(true);
    expect(store.has(clubScope({ ...club, id: "club2" }) + "today-match:today")).toBe(true);
  }
  cleanEstablishedClubCache(club.id, { ...club, createdAt: "2026-02-01T10:00:00.000Z" });
  for (const store of stores) {
    expect(store.has(keys(club)[0])).toBe(false);
  }
  clearRetiredClub(club.id);
  clearRetiredClub(club.id);
  for (const store of stores) {
    expect([...store]).toEqual(keep);
  }
});
