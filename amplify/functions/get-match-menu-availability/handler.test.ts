import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { handler } from "./handler";
import { handler as options } from "../get-friendly-match-options/handler";
import { handler as claim } from "../claim-friendly-match/handler";
import { blocksAdHocMatch, fixtureDateRange } from "../shared/list-live-match-participants";

const { client, start } = vi.hoisted(() => ({
  start: vi.fn(),
  client: {
    graphql: vi.fn(),
    models: {
      ManagerProfile: { get: vi.fn() },
      GlobalRanking: {
        get: async () => ({ data: { ranking: 1 } }),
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
vi.mock("$amplify/env/claim-friendly-match", () => ({ env: {} }));
vi.mock("../shared/start-ad-hoc-match", () => ({ startAdHocMatch: start }));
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
  { teamId: "own", ranking: 1 },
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
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-29T15:36:00Z"));
  vi.resetAllMocks();
  Player.listPlayersByManagerProfileId.mockResolvedValue({ data: [] });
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
afterEach(() => vi.useRealTimers());

test("a free weekday allows a friendly at the actual minute but does not open ranking challenges", async () => {
  await expect(menu()).resolves.toMatchObject({
    hasOtherHumans: true,
    friendlyMatchesRemaining: 5,
  });
  await expect(opponents()).resolves.toMatchObject({ teams: [{ teamName: "Visitors" }] });
  await expect(opponents("challenge")).rejects.toThrow("not available today");
  await expect(play()).resolves.toMatchObject({ matchesRemaining: 4 });
  expect(start).toHaveBeenCalledWith(
    expect.anything(),
    expect.anything(),
    undefined,
    expect.objectContaining({
      competitionType: "friendly",
      matchDateGmt: "2026-12-29",
      matchTimeGmt: "15:36",
      initiatorFriendlyWeek: "2026-12-28",
    }),
  );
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
  expect(client.graphql).not.toHaveBeenCalled();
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
  expect(client.graphql).not.toHaveBeenCalled();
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
  expect(client.graphql).not.toHaveBeenCalled();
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
  expect(client.graphql).not.toHaveBeenCalled();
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
  client.graphql.mockImplementation(
    async ({ variables }: { variables: { input: { friendlyMatchClaimsJson: string } } }) => {
      profile.friendlyMatchClaimsJson = variables.input.friendlyMatchClaimsJson;
      return { data: {} };
    },
  );
  home.mockResolvedValue({ data: [{ competitionType: "friendly", status: "completed" }] });
  for (let slot = 1; slot <= 5; slot++) {
    await expect(play(slot)).resolves.toMatchObject({ slot, matchesRemaining: 5 - slot });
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
    name: "Forward",
    positionGroup: "Front Row",
    status: "active",
    lineupSlot: 1,
    privateData: true,
  };
  Player.listPlayersByManagerProfileId.mockResolvedValue({
    data: [
      { ...player, name: "Reserve", lineupSlot: 25 },
      { ...player, status: "youth" },
      player,
      { ...player, lineupSlot: 26 },
    ],
  });
  const lineup = [
    { name: "Forward", position: "Front Row", lineupSlot: 1 },
    { name: "Reserve", position: "Front Row", lineupSlot: 25 },
  ];
  expect((await preview()).lineup).toEqual(lineup);
  const result = await play();
  expect("lineup" in result && result.lineup).toEqual(lineup);
  Player.listPlayersByManagerProfileId.mockResolvedValue({
    errors: [{ message: "Lineup failed" }],
  });
  await expect(preview()).rejects.toThrow("Lineup failed");
  await expect(play()).resolves.toMatchObject({ kind: "claim", lineup: [] });
});
