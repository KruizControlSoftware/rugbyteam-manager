import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { generateClient } from "aws-amplify/data";
import type { Schema } from "../../data/resource";
import { resultFor, saveMatchHistory, legacyHistoryId } from "../shared/match-history";
import { handler } from "./handler";

const db = vi.hoisted(() => ({
  profile: vi.fn(),
  history: vi.fn(),
  home: vi.fn(),
  away: vi.fn(),
  get: vi.fn(),
  create: vi.fn(),
}));
vi.mock("../shared/onboarding-store", () => ({ read: db.profile }));
vi.mock("aws-amplify", () => ({ Amplify: { configure: vi.fn() } }));
vi.mock("@aws-amplify/backend/function/runtime", () => ({
  getAmplifyDataClientConfig: async () => ({}),
}));
vi.mock("$amplify/env/get-manager-match-history", () => ({ env: {} }));
vi.mock("aws-amplify/data", () => ({
  generateClient: () => ({
    models: {
      MatchHistory: {
        get: db.get,
        create: db.create,
        listMatchHistoryByManagerAndDate: db.history,
      },
      Match: { listMatchesByHomeTeamAndDate: db.home, listMatchesByAwayTeamAndDate: db.away },
    },
  }),
}));
const client = generateClient<Schema>();
const event = { identity: { sub: "club" }, arguments: { managerProfileId: "club" } };
const game = {
  id: "game",
  status: "completed" as const,
  homeTeamId: "club",
  awayTeamId: "other",
  homeTeamName: "Home",
  awayTeamName: "Visitors",
  matchDateGmt: "2026-12-26",
  seasonMonth: "2026-12",
  matchTimeGmt: "19:00",
  competitionType: "league",
  division: 1,
  homeScore: 10,
  awayScore: 5,
  homeIsBot: false,
  awayIsBot: true,
  cupLevel: null,
  cupRound: null,
  createdAt: "2026-12-01T10:00:00Z",
  updatedAt: "2026-12-26T19:04:00Z",
  initiatorTeamId: null,
  initiatorFriendlySlot: null,
  initiatorFriendlyWeek: null,
  initiatedByHomeTeam: null,
  liveStartedAtIso: null,
  expiresAt: null,
  matchPartition: "GLOBAL",
};
const saved = resultFor("club", game);
const legacy = { ...saved, id: "history-game-club" };
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-31T23:59:59Z"));
  vi.resetAllMocks();
  db.profile.mockResolvedValue({ id: { S: "club" }, owner: { S: "club::name" } });
  for (const list of [db.history, db.home, db.away]) {
    list.mockResolvedValue({ data: [] });
  }
  db.get.mockResolvedValue({ data: null });
  db.create.mockResolvedValue({ data: saved });
});
afterEach(() => {
  vi.useRealTimers();
});

test("one current result across both history formats and fixture pages, preferring the completed fixture", async () => {
  db.history
    .mockResolvedValueOnce({ data: [legacy], nextToken: "more" })
    .mockResolvedValueOnce({ data: [{ ...saved, opponentTeamName: "Old name", teamScore: 0 }] });
  db.home.mockResolvedValue({ data: [game, game, { ...game, status: "live" }] });
  const results = await handler(event);
  expect(results).toHaveLength(1);
  expect(results[0]).toMatchObject({
    teamScore: 10,
    opponentScore: 5,
    opponentTeamName: "Visitors",
    opponentIsBot: true,
  });
  expect(results[0]).not.toHaveProperty("managerProfileId");
  expect(db.history).toHaveBeenLastCalledWith(
    expect.objectContaining({ managerProfileId: "club", nextToken: "more", sortDirection: "DESC" }),
  );
});

test("rollover with no remaining fixture merges escaped legacy keys but retains separate identical matches", async () => {
  const id = "a:b /α";
  expect(legacyHistoryId("club", id)).toBe("history-a_3Ab_20_2F_CE_B1-club");
  db.history.mockResolvedValue({
    data: [
      { ...saved, id: "club::" + id },
      { ...legacy, id: legacyHistoryId("club", id) },
      legacy,
      saved,
      { ...saved, id: "club::rematch" },
      { ...legacy, id: "history-rematch-club" },
      { ...legacy, id: "history-older-club" },
    ],
  });
  expect((await handler(event)).map((m) => m.id)).toEqual([
    "club::" + id,
    "club::game",
    "club::rematch",
    "history-older-club",
  ]);
});

test("an away result uses the manager's perspective and is listed only once", async () => {
  db.away.mockResolvedValue({
    data: [{ ...game, homeTeamId: "other", awayTeamId: "club", homeIsBot: true }],
  });
  db.history.mockResolvedValue({ data: [legacy] });
  const matches = await handler(event);
  expect(matches).toHaveLength(1);
  expect(matches[0]).toMatchObject({
    teamName: "Visitors",
    teamScore: 5,
    opponentTeamName: "Home",
    opponentScore: 10,
    opponentIsBot: true,
  });
});

test("a completed fixture without both scores keeps the saved result", async () => {
  db.history.mockResolvedValue({ data: [legacy] });
  db.home.mockResolvedValue({ data: [{ ...game, awayScore: null }] });
  expect(await handler(event)).toMatchObject([{ teamScore: 10, opponentScore: 5 }]);
});

test("a worker checkpoint does not expose a live match, even on a retry", async () => {
  db.history.mockResolvedValue({ data: [legacy, saved] });
  db.home.mockResolvedValue({
    data: [
      { ...game, status: "live" },
      { ...game, id: "next", status: "scheduled" },
    ],
  });
  expect(await handler(event)).toEqual([]);
});

test("games stay newest first, keeping the last date together across index pages", async () => {
  const rows = Array.from({ length: 25 }, (_, index) => ({
    ...saved,
    id: "club::" + index,
    matchDateGmt: "2026-12-" + String(31 - index).padStart(2, "0"),
  }));
  db.history.mockResolvedValueOnce({ data: rows, nextToken: "more" }).mockResolvedValueOnce({
    data: [
      { ...saved, id: "club::tie", matchDateGmt: "2026-12-07", matchTimeGmt: "20:00" },
      { ...saved, id: "club::old", matchDateGmt: "2026-12-06" },
    ],
  });
  db.away.mockResolvedValueOnce({
    data: [
      {
        ...game,
        id: "tie",
        homeTeamId: "other",
        awayTeamId: "club",
        matchDateGmt: "2026-12-07",
        matchTimeGmt: "20:00",
      },
    ],
  });
  const first = await handler(event);
  expect(first).toHaveLength(26);
  expect(first.slice(-2).map((m) => m.matchTimeGmt)).toEqual(["20:00", "19:00"]);
  await handler({
    ...event,
    arguments: { ...event.arguments, beforeDate: first.at(-1)?.matchDateGmt },
  });
  for (const list of [db.history, db.home, db.away]) {
    expect(list).toHaveBeenLastCalledWith(
      expect.objectContaining({ matchDateGmt: { between: ["2026-10-01", "2026-12-06"] } }),
    );
  }
});

test("verifies the caller before each page and filters unrelated results", async () => {
  await expect(handler({ ...event, identity: { sub: "" } })).rejects.toThrow("Unauthorized");
  expect(db.profile).not.toHaveBeenCalled();
  await expect(handler({ ...event, identity: { sub: "own" } })).rejects.toThrow("Not authorized");
  expect(db.profile).not.toHaveBeenCalled();
  for (const owner of ["other::club", "club::name::extra", "name"]) {
    db.profile.mockResolvedValueOnce({ id: { S: "club" }, owner: { S: owner } });
    await expect(handler(event)).rejects.toThrow("Not authorized");
  }
  expect(db.history).not.toHaveBeenCalled();
  db.profile.mockResolvedValueOnce({ id: { S: "club" }, owner: { S: "club" } });
  db.history.mockResolvedValue({ data: [{ ...saved, managerProfileId: "other" }] });
  db.away.mockResolvedValue({ data: [{ ...game, homeTeamId: "unrelated" }] });
  expect(await handler(event)).toEqual([]);
});

test("partial data or a repeated continuation token cannot return incomplete history", async () => {
  db.home.mockResolvedValueOnce({ data: [game], errors: [{ message: "offline" }] });
  await expect(handler(event)).rejects.toThrow("offline");
  db.history.mockResolvedValue({ data: [saved], nextToken: "stuck" });
  await expect(handler(event)).rejects.toThrow("repeated");
});

test("the two writers race and retry using a single key per participant", async () => {
  const rows = new Map<string, typeof saved>();
  db.get.mockImplementation(async ({ id }: { id: string }) => ({ data: rows.get(id) ?? null }));
  db.create.mockImplementation(async (row: typeof saved) => {
    if (rows.has(row.id)) {
      return { errors: [{ message: "already exists" }] };
    }
    rows.set(row.id, row);
    throw new Error("lost acknowledgement");
  });
  await Promise.all([
    saveMatchHistory(client, "club", game),
    saveMatchHistory(client, "club", game),
  ]);
  await saveMatchHistory(client, "club", game);
  await saveMatchHistory(client, "other", game);
  expect([...rows.keys()]).toEqual(["club::game", "other::game"]);
  expect(rows.get("other::game")).toMatchObject({ isHome: false, teamScore: 5, opponentScore: 10 });
});

test("a legacy row is reused without writing a second row", async () => {
  db.get.mockResolvedValueOnce({ data: null }).mockResolvedValueOnce({ data: legacy });
  await saveMatchHistory(client, "club", game);
  expect(db.create).not.toHaveBeenCalled();
});

test("the current and previous two months are enforced before expiry cleanup on all indexes", async () => {
  vi.setSystemTime(new Date("2027-01-01T00:00:00Z"));
  const expired = { ...game, matchDateGmt: "2026-10-31", seasonMonth: "2026-10" };
  const oldest = { ...legacy, matchDateGmt: "2026-11-01", seasonMonth: "2026-11", expiresAt: 1 };
  db.history.mockResolvedValue({ data: [oldest, { ...saved, matchDateGmt: "2026-10-30" }] });
  db.home.mockResolvedValue({ data: [expired] });
  db.away.mockResolvedValue({
    data: [{ ...expired, id: "away", homeTeamId: "other", awayTeamId: "club" }],
  });
  const results = await handler(event);
  expect(results.map((m) => m.matchDateGmt)).toEqual(["2026-11-01"]);
  expect(results[0]).not.toHaveProperty("historyExpiresAt");
  expect(results[0]).not.toHaveProperty("expiresAt");
  for (const list of [db.history, db.home, db.away]) {
    expect(list).toHaveBeenCalledWith(
      expect.objectContaining({ matchDateGmt: { between: ["2026-11-01", "2027-01-31"] } }),
    );
  }
  await expect(
    handler({ ...event, arguments: { ...event.arguments, beforeDate: "2026-11-01" } }),
  ).resolves.toEqual([]);
  expect(db.profile).toHaveBeenCalledTimes(2);
  for (const list of [db.history, db.home, db.away]) {
    expect(list).toHaveBeenCalledTimes(1);
  }
});

test.each([
  ["2026-12-31", "2027-03-01"],
  ["2028-02-29", "2028-05-01"],
  ["2027-11-01", "2028-02-01"],
])("the original game date %s anchors expiry for either participant", async (day, expiry) => {
  const fixture = { ...game, matchDateGmt: day, seasonMonth: day.slice(0, 7) };
  for (const team of ["club", "other"]) {
    await saveMatchHistory(client, team, fixture);
    const row = db.create.mock.lastCall?.[0];
    expect(row.historyExpiresAt).toBe(Date.parse(expiry) / 1000);
    expect(row).not.toHaveProperty("expiresAt");
  }
});

test("a conflicting or unconfirmed save must stop cleanup", async () => {
  db.get.mockResolvedValueOnce({ data: { ...saved, teamScore: 0 } });
  await expect(saveMatchHistory(client, "club", game)).rejects.toThrow("conflicts");
  db.create.mockResolvedValue({ data: null });
  await expect(saveMatchHistory(client, "club", game)).rejects.toThrow("persist");
});
