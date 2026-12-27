import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import type { TransactWriteItem } from "@aws-sdk/client-dynamodb";
import type { readTogether } from "../shared/read-together";
import { handler } from "./handler";
import { handler as options } from "../get-friendly-match-options/handler";
import { handler as claim } from "../claim-friendly-match/handler";
import { blocksAdHocMatch, fixtureDateRange } from "../shared/list-live-match-participants";

const { client, start, commit, together } = vi.hoisted(() => ({
  together: vi.fn<typeof readTogether>(),
  start: vi.fn(),
  commit: vi.fn<(items: Array<TransactWriteItem>) => Promise<void>>(),
  client: {
    graphql: vi.fn(),
    models: {
      ManagerProfile: { get: vi.fn() },
      GlobalRanking: {
        get: vi.fn(),
        listGlobalRankingsByGlobalRankingPartition: vi.fn(),
      },
      Match: {
        listMatchesByHomeTeamAndDate: vi.fn(),
        listMatchesByAwayTeamAndDate: vi.fn(),
        listMatchesByStatusAndDate: vi.fn(),
      },
      Player: { listPlayersByManagerProfileId: vi.fn() },
    },
  },
}));
vi.mock("aws-amplify", () => ({ Amplify: { configure: vi.fn() } }));
vi.mock("@aws-amplify/backend/function/runtime", () => ({
  getAmplifyDataClientConfig: async () => ({}),
}));
vi.mock("$amplify/env/get-match-menu-availability", () => ({ env: {} }));
vi.mock("$amplify/env/get-friendly-match-options", () => ({ env: {} }));
vi.mock("$amplify/env/claim-friendly-match", () => ({
  env: { MATCH_SIMULATOR_STATE_MACHINE_ARN: "test" },
}));
vi.mock(import("../shared/read-together"), () => ({ readTogether: together }));
vi.mock(import("../shared/onboarding-store"), async (original) => ({
  ...(await original()),
  commit,
  read: vi.fn(),
  table: (model: string) => model,
}));
vi.mock("@aws-sdk/client-sfn", () => ({
  SFNClient: class {
    send = start;
  },
  StartExecutionCommand: class {},
}));
vi.mock("aws-amplify/data", () => ({ generateClient: () => client }));

const { ManagerProfile, GlobalRanking, Match, Player } = client.models;
const rankings = GlobalRanking.listGlobalRankingsByGlobalRankingPartition;
const {
  listMatchesByHomeTeamAndDate: home,
  listMatchesByAwayTeamAndDate: away,
  listMatchesByStatusAndDate: statusQuery,
} = Match;
const own = { id: "own", teamName: "Home", owner: "manager", isSquadInitialized: true };
const other = { id: "other", teamName: "Visitors", isSquadInitialized: true };
const ranks = [
  { teamId: "own", ranking: 3 },
  { teamId: "other", ranking: 2 },
];
const event = { identity: { sub: "manager" }, arguments: { managerProfileId: "own" } };
const menu = () => handler(event);
const opponents = (mode = "friendly") =>
  options({ ...event, arguments: { ...event.arguments, mode } });
const preview = () =>
  options({ ...event, arguments: { ...event.arguments, mode: "friendly", ranking: 2 } });
const play = (slot = 1) =>
  claim({
    ...event,
    arguments: {
      ...event.arguments,
      action: "claim",
      slot,
      ranking: 2,
      expectedTeamName: "Visitors",
    },
  });
const cup = {
  competitionType: "cup",
  status: "scheduled",
  matchTimeGmt: "18:00",
  homeTeamId: "other",
  awayTeamId: "bot",
};
beforeEach(() => {
  vi.stubEnv("ONBOARDING_ProfileDeletionRun", "ProfileDeletionRun");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-29T15:36:00Z"));
  vi.resetAllMocks();
  GlobalRanking.get.mockResolvedValue({ data: ranks[0] });
  Player.listPlayersByManagerProfileId.mockResolvedValue({ data: [] });
  together.mockImplementation(async ([club, ...players]) => [
    {
      id: { S: club.id },
      owner: { S: club.id },
      isSquadInitialized: { BOOL: true },
      playersRolledCount: { N: String(players.length) },
    },
    ...players.map(({ id }) => ({
      id: { S: id },
      owner: { S: club.id },
      managerProfileId: { S: club.id },
      status: { S: id === "academy" ? "youth" : "active" },
    })),
  ]);
  ManagerProfile.get.mockImplementation(async ({ id }: { id: string }) => ({
    data: id === "own" ? own : other,
  }));
  rankings.mockImplementation(async ({ ranking }: { ranking?: unknown }) => ({
    data: ranking ? [ranks[1]] : ranks,
  }));
  for (const fn of [home, away, statusQuery]) {
    fn.mockResolvedValue({ data: [] });
  }
  client.graphql.mockResolvedValue({ data: {} });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

test("a free weekday allows a friendly at the actual minute but does not open ranking challenges", async () => {
  await expect(menu()).resolves.toMatchObject({
    hasOtherHumans: true,
    friendlyMatchesRemaining: 5,
  });
  await expect(opponents()).resolves.toMatchObject({ teams: [{ teamName: "Visitors" }] });
  await expect(opponents("challenge")).rejects.toThrow("not available today");
  await expect(play()).resolves.toMatchObject({ matchesRemaining: 4 });
  expect(start).toHaveBeenCalledTimes(1);
  expect(commit.mock.calls[0][0][0].Put?.Item).toMatchObject({
    competitionType: { S: "friendly" },
    matchDateGmt: { S: "2026-12-29" },
    matchTimeGmt: { S: "15:36" },
    initiatorFriendlyWeek: { S: "2026-12-28" },
    "division#competitionType": { S: "0#friendly" },
  });
});
test.each([42, "{", "{}", "false"])(
  "a malformed weekly counter %j blocks friendlies",
  async (raw) => {
    ManagerProfile.get.mockResolvedValueOnce({
      data: { ...own, friendlyMatchGmtWeek: "2026-12-28", friendlyMatchClaimsJson: raw },
    });
    await expect(menu()).resolves.toMatchObject({ friendlyMatchesRemaining: 0 });
  },
);
test("a completed championship match on a second page keeps the whole date reserved", async () => {
  away
    .mockResolvedValueOnce({ data: [], nextToken: "more" })
    .mockResolvedValue({ data: [{ competitionType: "league", status: "completed" }] });
  await expect(menu()).resolves.toMatchObject({ hasOtherHumans: false });
  expect(rankings).not.toHaveBeenCalled();
  await expect(play()).rejects.toThrow("championship or cup");
  expect(commit).not.toHaveBeenCalled();
});
test("opponents with a match are excluded and a changed schedule blocks a stale claim before it spends a slot", async () => {
  statusQuery.mockImplementation(async ({ status }: { status: string }) => ({
    data: status === "scheduled" ? [cup] : [],
  }));
  await expect(menu()).resolves.toMatchObject({ hasOtherHumans: false });
  await expect(opponents()).resolves.toMatchObject({ teams: [] });
  home.mockImplementation(async ({ homeTeamId }: { homeTeamId: string }) => ({
    data: homeTeamId === "other" ? [cup] : [],
  }));
  await expect(play()).rejects.toThrow("championship or cup");
  expect(commit).not.toHaveBeenCalled();
});
test("the outgoing limit survives the extra dates and resets on Monday", async () => {
  ManagerProfile.get.mockResolvedValue({
    data: {
      ...own,
      friendlyMatchGmtWeek: "2026-12-28",
      friendlyMatchClaimsJson: JSON.stringify(
        Array.from({ length: 5 }, (_, i) => ({
          slot: i + 1,
          opponentTeamId: "other",
          status: "played",
        })),
      ),
    },
  });
  await expect(menu()).resolves.toMatchObject({ friendlyMatchesRemaining: 0 });
  vi.setSystemTime(new Date("2027-01-04T00:00:00Z"));
  await expect(menu()).resolves.toMatchObject({ friendlyMatchesRemaining: 5 });
});
test("Sunday cup participants can play either type before the kick-off buffer and after the game", async () => {
  vi.setSystemTime(new Date("2027-02-07T17:44:59.999Z"));
  statusQuery.mockImplementation(async ({ status }: { status: string }) => ({
    data: status === "scheduled" ? [cup] : [],
  }));
  for (const mode of ["friendly", "challenge"]) {
    await expect(opponents(mode)).resolves.toMatchObject({ teams: [{ teamName: "Visitors" }] });
  }
  vi.setSystemTime(new Date("2027-02-07T17:45:00Z"));
  await expect(menu()).resolves.toMatchObject({ hasOtherHumans: false });
  for (const mode of ["friendly", "challenge"]) {
    await expect(opponents(mode)).resolves.toMatchObject({ teams: [] });
  }
  away.mockResolvedValue({ data: [cup] });
  await expect(play()).rejects.toThrow("championship or cup");
  expect(commit).not.toHaveBeenCalled();
  vi.setSystemTime(new Date("2027-02-07T18:05:00Z"));
  away.mockResolvedValue({ data: [{ ...cup, status: "completed" }] });
  statusQuery.mockImplementation(async ({ status }: { status: string }) => ({
    data: status === "completed" ? [{ ...cup, status }] : [],
  }));
  await expect(menu()).resolves.toMatchObject({ hasOtherHumans: true });
  await expect(play()).resolves.toMatchObject({ matchesRemaining: 4 });
  expect(blocksAdHocMatch({ ...cup, status: "live" }, new Date())).toBe(true);
  expect(blocksAdHocMatch({ ...cup, status: "completed" }, new Date())).toBe(false);
  expect(blocksAdHocMatch({ competitionType: "friendly", status: "completed" }, new Date())).toBe(
    false,
  );
});
test("a live match still blocks both sides, even across midnight", async () => {
  statusQuery.mockResolvedValue({
    data: [{ homeTeamId: "other", awayTeamId: "own", status: "live", competitionType: "friendly" }],
  });
  await expect(play()).rejects.toThrow("already playing");
  expect(commit).not.toHaveBeenCalled();
});

test("a midnight Sunday cup reserves the last fifteen minutes of Saturday", () => {
  const midnight = { ...cup, matchDateGmt: "2027-02-07", matchTimeGmt: "00:00" };
  const before = new Date("2027-02-06T23:44:59.999Z");
  const cutoff = new Date("2027-02-06T23:45:00Z");
  expect(fixtureDateRange(before)).toEqual({ eq: "2027-02-06" });
  expect(fixtureDateRange(cutoff)).toEqual({ between: ["2027-02-06", "2027-02-07"] });
  expect(blocksAdHocMatch(midnight, before)).toBe(false);
  expect(blocksAdHocMatch(midnight, cutoff)).toBe(true);
  expect(blocksAdHocMatch({ ...midnight, matchTimeGmt: "01:00" }, cutoff)).toBe(false);
});

test("five consecutive outgoing friendlies can use one free day, but no sixth slot can be claimed", async () => {
  const profile = { ...own, friendlyMatchGmtWeek: "2026-12-28", friendlyMatchClaimsJson: "[]" };
  ManagerProfile.get.mockImplementation(async ({ id }: { id: string }) => ({
    data: id === own.id ? profile : other,
  }));
  commit.mockImplementation(async (items) => {
    const row = items.find((item) => item.Update?.Key?.id.S === "own")?.Update;
    const field = Object.entries(row?.ExpressionAttributeNames ?? {}).find(
      ([key, name]) => key.startsWith("#c") && name === "friendlyMatchClaimsJson",
    );
    const claims = row?.ExpressionAttributeValues?.[":v" + field?.[0].slice(2)]?.S;
    if (!claims) {
      throw new Error("Missing outgoing slot.");
    }
    profile.friendlyMatchClaimsJson = claims;
  });
  home.mockResolvedValue({ data: [{ competitionType: "friendly", status: "completed" }] });
  for (let slot = 1; slot <= 5; slot++) {
    await expect(play(slot)).resolves.toMatchObject({ slot, matchesRemaining: 5 - slot });
    await expect(
      claim({ ...event, arguments: { ...event.arguments, action: "complete", slot } }),
    ).rejects.toThrow("being finalized");
    // Simulate the worker marking the claim played at full time.
    profile.friendlyMatchClaimsJson = profile.friendlyMatchClaimsJson.replace(
      '"claimed"',
      '"played"',
    );
    await expect(
      claim({ ...event, arguments: { ...event.arguments, action: "complete", slot } }),
    ).resolves.toMatchObject({ kind: "completed" });
    await expect(menu()).resolves.toMatchObject({ friendlyMatchesRemaining: 5 - slot });
  }
  await expect(play(6)).rejects.toThrow("valid weekly friendly-match slot");
  expect(start).toHaveBeenCalledTimes(5);
  vi.setSystemTime(new Date("2026-12-30T12:00:00Z"));
  await expect(menu()).resolves.toMatchObject({ friendlyMatchesRemaining: 0 });
});

test("the menu and selector find opponents on later ranking pages and reject a repeating token", async () => {
  vi.setSystemTime(new Date("2026-12-27T15:00:00Z"));
  rankings.mockImplementation(async ({ nextToken }: { nextToken?: string }) =>
    nextToken ? { data: [ranks[1]] } : { data: [ranks[0]], nextToken: "next" },
  );
  await expect(menu()).resolves.toMatchObject({ hasHigherRankedHumans: true });
  await expect(opponents()).resolves.toMatchObject({
    teams: [{ teamName: "Visitors", ranking: 2 }],
  });
  rankings.mockResolvedValue({ data: [], nextToken: "loop" });
  await expect(menu()).rejects.toThrow("repeated continuation token");
  rankings.mockResolvedValue({ errors: [{ message: "Ranking read failed" }] });
  await expect(menu()).rejects.toThrow("Ranking read failed");
});

test("preview and claim share the ordered public lineup but handle a failed read differently", async () => {
  const player = {
    id: "first",
    name: "Forward",
    positionGroup: "Front Row",
    status: "active",
    templatePosition: 1,
    lineupSlot: null,
    privateData: true,
  };
  Player.listPlayersByManagerProfileId.mockImplementation(({ nextToken }: { nextToken?: string }) =>
    nextToken
      ? { data: [player] }
      : {
          data: [
            { ...player, id: "second", name: "Hooker", templatePosition: 2 },
            { ...player, id: "academy", status: "youth", lineupSlot: 3 },
          ],
          nextToken: "second-page",
        },
  );
  const lineup = [
    { name: "Forward", position: "Front Row", lineupSlot: 1 },
    { name: "Hooker", position: "Front Row", lineupSlot: 2 },
  ];
  expect((await preview()).lineup).toEqual(lineup);
  expect(together).toHaveBeenCalledTimes(1);
  expect(together.mock.calls[0][0][0].fields).not.toContain("lineupEditDraft");
  const result = await play();
  expect("lineup" in result && result.lineup).toEqual(lineup);
  Player.listPlayersByManagerProfileId.mockResolvedValue({
    errors: [{ message: "Lineup failed" }],
  });
  await expect(preview()).rejects.toThrow("Lineup failed");
  await expect(play()).resolves.toMatchObject({ kind: "claim", lineup: [] });
});

test("a mixed index cannot change the matching preview or expose private fields", async () => {
  const members = Array.from({ length: 15 }, (_, i) => ({
    id: "member-" + i,
    name: "Player " + i,
    positionGroup: "Front Row",
    status: "active",
    lineupSlot: i + 1,
    templatePosition: i + 1,
    createdAt: "2026-12-01",
  }));
  Player.listPlayersByManagerProfileId.mockResolvedValue({ data: members });
  together.mockResolvedValue([
    {
      id: { S: other.id },
      owner: { S: "owner" },
      isSquadInitialized: { BOOL: true },
      playersRolledCount: { N: "15" },
      lineupRevision: { N: "9" },
    },
    ...members.map(({ id }, index) => ({
      id: { S: id },
      owner: { S: "owner" },
      managerProfileId: { S: other.id },
      status: { S: "active" },
      lineupSlot: { N: String(15 - index) },
    })),
  ]);
  const lineup = [...members].reverse().map(({ name, positionGroup }, index) => ({
    name,
    position: positionGroup,
    lineupSlot: index + 1,
  }));
  expect((await preview()).lineup).toEqual(lineup);
  expect(await play()).toMatchObject({ kind: "claim", lineup });
  expect(together).toHaveBeenCalledTimes(2);
});

function sundayRanking(current: number, positions: Array<number>) {
  vi.setSystemTime(new Date("2026-12-27T15:00:00Z"));
  const me = { teamId: own.id, ranking: current };
  const others = positions.map((ranking) => ({ teamId: "club-" + ranking, ranking }));
  GlobalRanking.get.mockResolvedValue({ data: me });
  rankings.mockImplementation(
    async ({
      ranking,
      nextToken,
      limit,
      sortDirection,
    }: {
      ranking?: { lt: number };
      nextToken?: string;
      limit: number;
      sortDirection?: string;
    }) => {
      if (!ranking) {
        return { data: [...others, me] };
      }
      expect(ranking).toEqual({ lt: current });
      expect(sortDirection).toBe("DESC");
      const start = Number(nextToken ?? 0);
      const sorted = others
        .filter((entry) => entry.ranking < current)
        .sort((a, b) => b.ranking - a.ranking);
      return {
        data: sorted.slice(start, start + limit),
        nextToken: start + limit < sorted.length ? String(start + limit) : undefined,
      };
    },
  );
  ManagerProfile.get.mockImplementation(async ({ id }: { id: string }) => ({
    data:
      id === own.id
        ? own
        : {
            id,
            teamName: "Team " + id.slice(5),
            isSquadInitialized: id !== "club-9",
            deletionStartedAt: id === "club-8" ? "started" : null,
            deletionDate: id === "club-6" ? "2027-02-01" : null,
          },
  }));
}
const challengePreview = (ranking: number, expectedTeamName = "Team " + ranking) =>
  options({
    ...event,
    arguments: { ...event.arguments, mode: "challenge", ranking, expectedTeamName },
  });
test("number one has no challenge, with friendlies still available", async () => {
  sundayRanking(1, [2, 3]);
  await expect(menu()).resolves.toMatchObject({
    hasHigherRankedHumans: false,
    hasOtherHumans: true,
  });
  rankings.mockClear();
  await expect(opponents("challenge")).resolves.toEqual({ kind: "teams", teams: [] });
  expect(rankings).not.toHaveBeenCalled();
  await expect(challengePreview(2)).rejects.toThrow("higher-ranked");
  expect(Player.listPlayersByManagerProfileId).not.toHaveBeenCalled();
  await expect(opponents()).resolves.toMatchObject({ teams: [{ ranking: 2 }, { ranking: 3 }] });
});
test.each([
  [2, [1, 3], [1]],
  [4, [1, 2, 3], [3, 2, 1]],
  [8, [7, 6, 5, 4, 3, 2, 1, 10], [7, 6, 5, 4, 3]],
] as const)(
  "rank %i sees only the closest available better positions in order",
  async (current, positions, expected) => {
    sundayRanking(current, [...positions]);
    await expect(menu()).resolves.toMatchObject({ hasHigherRankedHumans: true });
    await expect(opponents("challenge")).resolves.toEqual({
      kind: "teams",
      teams: expected.map((ranking) => ({ ranking, teamName: "Team " + ranking })),
    });
  },
);
test("skip busy, uninitialized and retiring teams across pages but keep robot-controlled managers", async () => {
  sundayRanking(11, [10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
  statusQuery.mockImplementation(async ({ status }: { status: string }) => ({
    data: status === "live" ? [{ status, homeTeamId: "club-10" }] : [],
  }));
  await expect(opponents("challenge")).resolves.toMatchObject({
    teams: [7, 6, 5, 4, 3].map((ranking) => ({ ranking })),
  });
  expect(rankings).toHaveBeenCalledTimes(2);
  await expect(challengePreview(10)).rejects.toThrow("already playing");
  await expect(challengePreview(2)).rejects.toThrow("ranking changed");
  await expect(challengePreview(6, "Different name")).rejects.toThrow("ranking changed");
  expect(Player.listPlayersByManagerProfileId).not.toHaveBeenCalled();
  await expect(challengePreview(6)).resolves.toMatchObject({
    kind: "preview",
    botControlled: true,
    teamName: "Team 6",
  });
});
test("no challenge option if the only better teams cannot play", async () => {
  sundayRanking(10, [9, 8, 11]);
  await expect(menu()).resolves.toMatchObject({ hasHigherRankedHumans: false });
  await expect(opponents("challenge")).resolves.toMatchObject({ teams: [] });
});
test("a duplicate position across pages fails closed before any lineup read", async () => {
  sundayRanking(8, [7, 6, 5, 4, 3, 2, 1]);
  rankings
    .mockResolvedValueOnce({ data: [{ teamId: "club-7", ranking: 7 }], nextToken: "more" })
    .mockResolvedValueOnce({ data: [{ teamId: "other", ranking: 7 }] });
  await expect(challengePreview(7)).rejects.toThrow("ranking changed");
  expect(Player.listPlayersByManagerProfileId).not.toHaveBeenCalled();
});
test("a repeated challenge page token does not loop or expose a partial list", async () => {
  sundayRanking(8, [7]);
  rankings.mockResolvedValue({ data: [], nextToken: "loop" });
  await expect(opponents("challenge")).rejects.toThrow("repeated continuation token");
});
