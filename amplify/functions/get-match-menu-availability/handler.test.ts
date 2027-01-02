import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { PRIORITY_ATTRIBUTE_KEYS } from "@rugbyteam-manager/schemas";
import type { TransactWriteItem } from "@aws-sdk/client-dynamodb";
import type { readTogether } from "../shared/read-together";
import { opponentReference } from "../shared/opponent-reference";
import { handler } from "./handler";
import { handler as options } from "../get-friendly-match-options/handler";
import { handler as claim } from "../claim-friendly-match/handler";
import { blocksAdHocMatch, fixtureDateRange } from "../shared/list-live-match-participants";

const { client, start, commit, together, owners } = vi.hoisted(() => ({
  owners: vi.fn<typeof readTogether>(),
  together: vi.fn<typeof readTogether>(),
  start: vi.fn(),
  commit: vi.fn<(items: Array<TransactWriteItem>) => Promise<void>>(),
  client: {
    graphql: vi.fn(),
    models: {
      ManagerProfile: { get: vi.fn(), listManagersBySquadState: vi.fn() },
      MatchHistory: { listMatchHistoryByManagerAndDate: vi.fn() },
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
vi.mock(import("../shared/read-together"), () => ({
  readTogether: (items) =>
    items[0]?.model === "ManagerProfile" && items[0].fields.join(",") === "id,owner"
      ? owners(items)
      : together(items),
}));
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
const history = client.models.MatchHistory.listMatchHistoryByManagerAndDate;
const {
  listMatchesByHomeTeamAndDate: home,
  listMatchesByAwayTeamAndDate: away,
  listMatchesByStatusAndDate: statusQuery,
} = Match;
const own = { id: "own", teamName: "Home", owner: "own", isSquadInitialized: true };
const other = { id: "other", teamName: "Visitors", isSquadInitialized: true };
const ranks = [
  { teamId: "own", ranking: 3 },
  { teamId: "other", ranking: 2 },
];
const played = {
  slot: 1,
  opponentTeamId: "other",
  teamName: "Visitors",
  ranking: 2,
  division: 1,
  botControlled: false,
  seed: 33,
  status: "played",
};
function weeklyProfile(claims: unknown, week: unknown = "2026-12-28") {
  ManagerProfile.get.mockImplementation(async ({ id }: { id: string }) => ({
    data:
      id === own.id
        ? { ...own, friendlyMatchGmtWeek: week, friendlyMatchClaimsJson: claims }
        : other,
  }));
}
const event = { identity: { sub: "own" }, arguments: { managerProfileId: "own" } };
const menu = () => handler(event);
const opponents = (mode = "friendly") =>
  options({ ...event, arguments: { ...event.arguments, mode } });
function requirePreview(result: Awaited<ReturnType<typeof options>>) {
  if (result.kind !== "preview" || !("lineup" in result)) {
    throw new Error("Expected an opponent preview.");
  }
  return result;
}
const requestPreview = () =>
  options({
    ...event,
    arguments: {
      ...event.arguments,
      mode: "friendly",
      ranking: 2,
      expectedTeamName: other.teamName,
      expectedOpponentRef: opponentReference(own.id, other.id),
    },
  });
const preview = () => requestPreview().then(requirePreview);
const play = (slot = 1) =>
  claim({
    ...event,
    arguments: {
      ...event.arguments,
      action: "claim",
      slot,
      ranking: 2,
      expectedTeamName: "Visitors",
      expectedOpponentRef: opponentReference(own.id, other.id),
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
  ManagerProfile.listManagersBySquadState.mockResolvedValue({ data: [own, other] });
  GlobalRanking.get.mockResolvedValue({ data: ranks[0] });
  Player.listPlayersByManagerProfileId.mockResolvedValue({ data: [] });
  owners.mockImplementation(async (items) =>
    items.map(({ id }) => ({ id: { S: id }, owner: { S: id + "::username" } })),
  );
  together.mockImplementation(async ([club, ...players]) => [
    {
      id: { S: club.id },
      owner: { S: club.id },
      isSquadInitialized: { BOOL: true },
      playersRolledCount: { N: String(players.length) },
    },
    ...players.map(({ id }) => ({
      id: { S: id },
      owner: { S: club.id + "::name" },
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
  for (const fn of [home, away, statusQuery, history]) {
    fn.mockResolvedValue({ data: [] });
  }
  client.graphql.mockResolvedValue({ data: {} });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const scoreboard = {
  competitionType: "league",
  matchDateGmt: "2026-12-26",
  matchTimeGmt: "18:00",
  isHome: false,
  teamName: "Visitors",
  opponentTeamName: "Rovers",
  teamScore: 15,
  opponentScore: 5,
  opponentIsBot: true,
};
const archived = {
  ...scoreboard,
  managerProfileId: other.id,
  id: "other::away",
  seasonMonth: "2026-12",
};

const directoryIndex = ManagerProfile.listManagersBySquadState;
function friendlyPage(
  args: { page?: number; sortBy?: string; search?: string; reuseDirectory?: boolean } = {},
) {
  return options({ ...event, arguments: { ...event.arguments, mode: "friendly", ...args } });
}

function batch<T>(items: Array<T>, nextToken?: string) {
  const start = Number(nextToken ?? 0);
  return {
    data: items.slice(start, start + 500),
    nextToken: start + 500 < items.length ? String(start + 500) : null,
  };
}

test("10,000 indexed clubs use projected pages and return at most 25 names even with 1,000 matches", async () => {
  const clubs = Array.from({ length: 10_000 }, (_, i) => ({
    ...other,
    id: i === 0 ? own.id : "id-" + i,
    teamName: "Team " + String(10_000 - i).padStart(5, "0"),
  }));
  const ranked = clubs.map(({ id }, i) => ({ teamId: id, ranking: i + 1 }));
  directoryIndex.mockImplementation(async ({ nextToken }: { nextToken?: string }) =>
    batch(clubs, nextToken),
  );
  rankings.mockImplementation(async ({ nextToken }: { nextToken?: string }) =>
    batch(ranked, nextToken),
  );
  const first = await friendlyPage({ page: 0, sortBy: "name" });
  expect(first).toEqual({
    kind: "teams",
    page: 0,
    pageCount: 400,
    friendlyMatchesRemaining: 5,
    teams: Array.from({ length: 25 }, (_, i) => ({
      teamName: clubs[9999 - i].teamName,
      opponentRef: opponentReference(own.id, clubs[9999 - i].id),
      ranking: 10_000 - i,
    })),
  });
  expect(directoryIndex).toHaveBeenCalledWith(
    expect.objectContaining({
      squadState: "active",
      limit: 500,
      selectionSet: ["id", "teamName", "isSquadInitialized", "deletionStartedAt"],
    }),
  );
  expect(rankings).toHaveBeenCalledWith(
    expect.objectContaining({
      globalRankingPartition: "GLOBAL",
      limit: 500,
      selectionSet: ["teamId", "ranking"],
    }),
  );
  expect(directoryIndex).toHaveBeenCalledTimes(20);
  expect(rankings).toHaveBeenCalledTimes(20);
  const games = Array.from({ length: 1000 }, (_, i) => ({
    status: "live",
    homeTeamId: clubs[1 + 2 * i].id,
    awayTeamId: clubs[2 + 2 * i].id,
  }));
  statusQuery.mockImplementation(
    async ({ status, nextToken }: { status: string; nextToken?: string }) =>
      batch(status === "live" ? games : [], nextToken),
  );
  await expect(friendlyPage({ page: 1, sortBy: "ranking", reuseDirectory: true })).resolves.toEqual(
    {
      kind: "teams",
      page: 1,
      pageCount: 320,
      friendlyMatchesRemaining: 5,
      teams: Array.from({ length: 25 }, (_, i) => ({
        teamName: clubs[2026 + i].teamName,
        opponentRef: opponentReference(own.id, clubs[2026 + i].id),
        ranking: 2027 + i,
      })),
    },
  );
  await expect(
    friendlyPage({ search: "  tEAm 00001  ", page: 399, reuseDirectory: true }),
  ).resolves.toEqual({
    kind: "teams",
    page: 0,
    pageCount: 1,
    friendlyMatchesRemaining: 5,
    teams: [
      {
        teamName: "Team 00001",
        ranking: 10_000,
        opponentRef: opponentReference(own.id, clubs[9999].id),
      },
    ],
  });
  await expect(friendlyPage({ page: 399, reuseDirectory: true })).resolves.toMatchObject({
    page: 319,
    pageCount: 320,
    teams: expect.arrayContaining([
      {
        teamName: "Team 00001",
        ranking: 10_000,
        opponentRef: opponentReference(own.id, clubs[9999].id),
      },
    ]),
  });
  expect(directoryIndex).toHaveBeenCalledTimes(20);
  expect(rankings).toHaveBeenCalledTimes(20);
  expect(ManagerProfile.get).toHaveBeenCalledTimes(4);
  for (const [args] of ManagerProfile.get.mock.calls) {
    expect(args).toEqual({ id: own.id });
  }
  expect(together).not.toHaveBeenCalled();
  expect(history).not.toHaveBeenCalled();
  expect(Player.listPlayersByManagerProfileId).not.toHaveBeenCalled();
  expect(commit).not.toHaveBeenCalled();
});

test("only club names and ranks are shared between page reads, never exclusions, allowances or previews", async () => {
  await friendlyPage();
  ManagerProfile.get.mockResolvedValueOnce({
    data: {
      ...other,
      owner: "other",
      friendlyMatchGmtWeek: "2026-12-28",
      friendlyMatchClaimsJson: JSON.stringify([{ ...played, opponentTeamId: "unrelated" }]),
    },
  });
  await expect(
    options({
      identity: { sub: "other" },
      arguments: { managerProfileId: other.id, mode: "friendly", reuseDirectory: true },
    }),
  ).resolves.toEqual({
    kind: "teams",
    page: 0,
    pageCount: 1,
    friendlyMatchesRemaining: 4,
    teams: [{ teamName: "Home", ranking: 3, opponentRef: opponentReference(other.id, own.id) }],
  });
  expect(directoryIndex).toHaveBeenCalledTimes(1);
  await expect(
    options({
      identity: { sub: "other" },
      arguments: { ...event.arguments, mode: "friendly", reuseDirectory: true },
    }),
  ).rejects.toThrow("Not authorized");
  directoryIndex.mockResolvedValue({ data: [own, { ...other, teamName: "New name" }] });
  vi.advanceTimersByTime(15_001);
  await expect(friendlyPage({ reuseDirectory: true })).resolves.toMatchObject({
    teams: [{ teamName: "New name" }],
  });
  directoryIndex.mockResolvedValue({ data: [own, { ...other, deletionStartedAt: "today" }] });
  await expect(friendlyPage()).resolves.toMatchObject({ teams: [], page: 0, pageCount: 1 });
  expect(together).not.toHaveBeenCalled();
});

test("profile index excludes inactive and deleting teams, preserves pending clubs and resolves identical names by rank", async () => {
  const clubs = [
    own,
    { ...other, isSquadInitialized: false },
    { ...other, id: "deleting", deletionStartedAt: "today" },
    { ...other, id: "pending", deletionDate: "2027-01-01" },
    { ...other, id: "same-name" },
    { ...other, id: "unranked" },
  ];
  directoryIndex.mockResolvedValue({ data: clubs });
  rankings.mockResolvedValue({
    data: clubs
      .slice(0, -1)
      .reverse()
      .map(({ id }, i) => ({ teamId: id, ranking: i + 1 })),
  });
  await expect(friendlyPage({ sortBy: "name" })).resolves.toMatchObject({
    teams: [
      { teamName: "Visitors", ranking: 1 },
      { teamName: "Visitors", ranking: 2 },
    ],
  });
  await expect(friendlyPage({ search: "missing", page: 2 })).resolves.toMatchObject({
    teams: [],
    page: 0,
    pageCount: 1,
  });
  expect(together).not.toHaveBeenCalled();
});

test("pre-index clubs are checked in projected transactions, without exposing incomplete clubs", async () => {
  directoryIndex.mockResolvedValue({ data: [own] });
  rankings.mockResolvedValue({
    data: Array.from({ length: 101 }, (_, i) => ({ teamId: "older-" + i, ranking: i + 1 })),
  });
  together.mockImplementation(async (items) =>
    items.map(({ id }) => ({
      id: { S: id },
      isSquadInitialized: { BOOL: id !== "older-0" },
      teamName: { S: id },
      deletionStartedAt: id === "older-100" ? { NULL: true } : { S: "today" },
    })),
  );
  await expect(friendlyPage()).resolves.toMatchObject({
    teams: [{ teamName: "older-100", ranking: 101 }],
  });
  expect(together.mock.calls.map(([items]) => items.length)).toEqual([100, 1]);
  expect(together.mock.calls[0][0][0]).toEqual({
    model: "ManagerProfile",
    id: "older-0",
    fields: ["id", "teamName", "isSquadInitialized", "deletionStartedAt"],
  });
  together.mockResolvedValueOnce([]);
  await expect(friendlyPage()).rejects.toThrow("verify ranked clubs");
});

test("failed, looping and ambiguous index reads never produce a partial or cached page", async () => {
  directoryIndex.mockResolvedValue({ data: [own], nextToken: "repeat" });
  await expect(friendlyPage()).rejects.toThrow("repeated continuation token");
  directoryIndex.mockResolvedValue({ errors: [{ message: "Index unavailable" }] });
  await expect(friendlyPage({ reuseDirectory: true })).rejects.toThrow("Index unavailable");
  directoryIndex.mockResolvedValue({ data: [own, other] });
  rankings.mockResolvedValue({ data: [...ranks, { teamId: "changed", ranking: 2 }] });
  await expect(friendlyPage()).rejects.toThrow("ranking changed");
  rankings.mockResolvedValue({ data: [...ranks, { teamId: "other", ranking: 1 }] });
  await expect(friendlyPage()).rejects.toThrow("ranking changed");
  rankings.mockResolvedValue({ data: [...ranks, ranks[1]] });
  await expect(friendlyPage({ reuseDirectory: true })).resolves.toMatchObject({
    teams: [{ teamName: "Visitors", ranking: 2 }],
  });
});

test("invalid pages, sorts and oversized searches are rejected before directory and fixture reads", async () => {
  for (const args of [
    { page: -1 },
    { page: 1.5 },
    { sortBy: "unknown" },
    { search: "x".repeat(65) },
  ]) {
    await expect(friendlyPage(args)).rejects.toThrow("Invalid friendly opponent");
  }
  expect(statusQuery).not.toHaveBeenCalled();
  expect(directoryIndex).not.toHaveBeenCalled();
  expect(rankings).not.toHaveBeenCalled();
});

test("the paged selector checks its own fixtures and weekly allowance before loading any directory", async () => {
  home.mockResolvedValueOnce({ data: [{ competitionType: "league", status: "scheduled" }] });
  await expect(friendlyPage()).rejects.toThrow("already has a match");
  ManagerProfile.get.mockResolvedValueOnce({
    data: { ...own, friendlyMatchGmtWeek: "2026-12-28", friendlyMatchClaimsJson: "broken" },
  });
  await expect(friendlyPage()).resolves.toEqual({
    kind: "teams",
    page: 0,
    pageCount: 1,
    friendlyMatchesRemaining: 0,
    friendlySlotsInvalid: true,
    teams: [],
  });
  expect(directoryIndex).not.toHaveBeenCalled();
  expect(rankings).not.toHaveBeenCalled();
});

test.each(["friendly", "challenge"] as const)(
  "%s keeps each same-named club distinct from list to preview, including after a rank swap",
  async (mode) => {
    vi.setSystemTime(new Date("2026-12-27T15:00:00Z"));
    const second = { ...other, id: "another-club" };
    directoryIndex.mockResolvedValue({ data: [own, other, second] });
    ManagerProfile.get.mockImplementation(async ({ id }: { id: string }) => ({
      data: id === own.id ? own : id === second.id ? second : other,
    }));
    let swapped = false;
    rankings.mockImplementation(async ({ ranking }: { ranking?: { eq?: number; lt?: number } }) => {
      const pair = [
        { teamId: swapped ? second.id : other.id, ranking: 2 },
        { teamId: swapped ? other.id : second.id, ranking: 1 },
      ];
      return {
        data: ranking?.eq
          ? pair.filter((row) => row.ranking === ranking.eq)
          : ranking?.lt
            ? pair
            : [...ranks.slice(0, 1), ...pair],
      };
    });
    async function atRankTwo() {
      const page = await opponents(mode);
      const row = page.teams?.find((team) => team.ranking === 2);
      if (!row) {
        throw new Error("Missing second rank.");
      }
      return row;
    }
    const selected = await atRankTwo();
    expect(selected).toEqual({
      teamName: other.teamName,
      ranking: 2,
      opponentRef: opponentReference(own.id, other.id),
    });
    const inspect = (expectedOpponentRef?: string) =>
      options({
        ...event,
        arguments: {
          ...event.arguments,
          mode,
          ranking: selected.ranking,
          expectedTeamName: selected.teamName,
          expectedOpponentRef,
        },
      });
    await expect(inspect()).rejects.toThrow("ranking changed");
    await expect(inspect(opponentReference("different-viewer", other.id))).rejects.toThrow(
      "ranking changed",
    );
    expect(history).not.toHaveBeenCalled();
    await expect(inspect(selected.opponentRef)).resolves.toMatchObject({
      kind: "preview",
      ...selected,
    });
    swapped = true;
    history.mockClear();
    Player.listPlayersByManagerProfileId.mockClear();
    await expect(inspect(selected.opponentRef)).rejects.toThrow("ranking changed");
    expect(history).not.toHaveBeenCalled();
    expect(Player.listPlayersByManagerProfileId).not.toHaveBeenCalled();
    const updated = await atRankTwo();
    expect(updated.opponentRef).not.toEqual(selected.opponentRef);
    await expect(inspect(updated.opponentRef)).resolves.toMatchObject({
      kind: "preview",
      ...updated,
    });
    expect(history).toHaveBeenCalledWith(expect.objectContaining({ managerProfileId: second.id }));
    expect(commit).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  },
);

test("the selected friendly preview merges home, away and archive pages without disclosing internal fields", async () => {
  const game = {
    id: "away",
    competitionType: "league",
    matchDateGmt: scoreboard.matchDateGmt,
    matchTimeGmt: "18:00",
    homeTeamId: "robot",
    homeTeamName: "Rovers",
    homeIsBot: true,
    homeScore: 5,
    awayScore: 15,
    awayTeamId: other.id,
    awayTeamName: "Visitors",
    status: "completed",
  };
  history
    .mockResolvedValueOnce({
      data: [
        { ...archived, id: "other::future", matchDateGmt: "2026-12-30" },
        { ...archived, teamScore: 10 },
        { ...archived, id: "history-away-other" },
        { ...archived, id: "other::live" },
        { ...archived, id: "other::incomplete", teamScore: null },
        { ...archived, id: "foreign", managerProfileId: "unrelated" },
      ],
      nextToken: "older",
    })
    .mockResolvedValueOnce({
      data: [
        {
          ...archived,
          matchDateGmt: "2026-10-01",
          id: "other::older",
          owner: "private",
          seasonMonth: "2026-10",
        },
        { ...archived, matchDateGmt: "2026-09-30", id: "other::expired" },
      ],
    });
  await expect(opponents()).resolves.toMatchObject({ kind: "teams" });
  expect(history).not.toHaveBeenCalled();
  away.mockResolvedValue({
    data: [
      game,
      { ...game, id: "live", status: "live" },
      { ...game, id: "scheduled", status: "scheduled" },
    ],
  });
  home.mockResolvedValue({
    data: [
      {
        ...game,
        id: "cup",
        competitionType: "cup",
        cupRound: 2,
        homeTeamId: other.id,
        homeTeamName: "Visitors",
        awayTeamId: "robot",
        awayTeamName: "Rovers",
        awayIsBot: true,
        matchTimeGmt: "19:00",
      },
    ],
  });
  const result = await preview();
  expect(result.kind).toBe("preview");
  expect(result.previousResults).toEqual([
    {
      ...scoreboard,
      competitionType: "cup",
      cupRound: 2,
      isHome: true,
      teamScore: 5,
      opponentScore: 15,
      matchTimeGmt: "19:00",
    },
    scoreboard,
    { ...scoreboard, matchDateGmt: "2026-10-01" },
  ]);
  expect(history).toHaveBeenLastCalledWith(
    expect.objectContaining({
      managerProfileId: other.id,
      matchDateGmt: { between: ["2026-10-01", "2026-12-29"] },
      nextToken: "older",
      sortDirection: "DESC",
    }),
  );
  expect(home).toHaveBeenCalledWith(expect.objectContaining({ homeTeamId: other.id }));
  expect(away).toHaveBeenCalledWith(expect.objectContaining({ awayTeamId: other.id }));
});

test("a Challenge selection can show more than one owner history page, with no reads for stale or unauthorized selections", async () => {
  sundayRanking(2, [1]);
  await expect(
    options({
      ...event,
      identity: { sub: "stranger" },
      arguments: { ...event.arguments, mode: "challenge", ranking: 1 },
    }),
  ).rejects.toThrow("Not authorized");
  await expect(challengePreview(1, "Old name")).rejects.toThrow("ranking changed");
  expect(history).not.toHaveBeenCalled();
  const data = Array.from({ length: 26 }, (_, index) => ({
    ...archived,
    managerProfileId: "club-1",
    id: "club-1::" + index,
    teamName: "Team 1",
    matchDateGmt: "2026-12-" + String(26 - index).padStart(2, "0"),
  }));
  history
    .mockResolvedValueOnce({ data: data.slice(0, 25), nextToken: "last" })
    .mockResolvedValueOnce({ data: data.slice(25) });
  const result = await challengePreview(1);
  expect(result.previousResults).toHaveLength(26);
  expect(result.previousResults?.at(-1)).toEqual({
    ...scoreboard,
    teamName: "Team 1",
    matchDateGmt: "2026-12-01",
  });
  expect(history).toHaveBeenCalledWith(expect.objectContaining({ managerProfileId: "club-1" }));
});

test("restoring a Challenge reads only the verified opponent without claiming a match again", async () => {
  sundayRanking(2, [1]);
  const claimedMatchId = "existing";
  const query = () =>
    options({
      ...event,
      arguments: { ...event.arguments, mode: "challenge", claimedMatchId },
    });
  const match = {
    id: claimedMatchId,
    homeTeamId: "own",
    initiatorTeamId: "own",
    awayTeamId: "other",
    competitionType: "challenge",
    matchDateGmt: "2026-12-27",
    status: "live",
  };
  home.mockResolvedValueOnce({
    data: [
      { ...match, initiatorTeamId: "foreign" },
      { ...match, matchDateGmt: "2026-12-26" },
      { ...match, homeTeamId: "foreign" },
      { ...match, competitionType: "friendly" },
    ],
  });
  await expect(query()).rejects.toThrow("verify");
  expect(history).not.toHaveBeenCalled();
  home.mockResolvedValueOnce({ data: [match] });
  history.mockResolvedValueOnce({ data: [archived] });
  await expect(query()).resolves.toEqual({ kind: "results", previousResults: [scoreboard] });
  expect(history).toHaveBeenCalledWith(expect.objectContaining({ managerProfileId: "other" }));
  expect(rankings).not.toHaveBeenCalled();
  expect(commit).not.toHaveBeenCalled();
  expect(start).not.toHaveBeenCalled();
});

test.each(["challenge", "friendly"])(
  "a reopened %s waits for full time when the opponent index lags behind the history write",
  async (mode) => {
    sundayRanking(2, [1]);
    const match = {
      id: "in-progress",
      homeTeamId: own.id,
      homeTeamName: own.teamName,
      initiatorTeamId: own.id,
      awayTeamId: other.id,
      awayTeamName: other.teamName,
      competitionType: mode,
      matchDateGmt: "2026-12-27",
      matchTimeGmt: "14:56",
      status: "live",
    };
    const score = {
      ...scoreboard,
      competitionType: mode,
      matchDateGmt: match.matchDateGmt,
      matchTimeGmt: match.matchTimeGmt,
      opponentTeamName: own.teamName,
      opponentIsBot: false,
    };
    const query = () =>
      options({
        ...event,
        arguments: { ...event.arguments, mode, claimedMatchId: match.id },
      });
    home.mockResolvedValueOnce({ data: [match] }).mockResolvedValueOnce({ data: [] });
    history.mockResolvedValue({
      data: [
        { ...archived, ...score, id: "other::in-progress" },
        { ...archived, ...score, id: "history-in-progress-other" },
        archived,
      ],
    });
    await expect(query()).resolves.toEqual({ kind: "results", previousResults: [scoreboard] });
    const completed = { ...match, status: "completed", homeScore: 5, awayScore: 15 };
    home.mockResolvedValueOnce({ data: [completed] });
    away.mockResolvedValueOnce({ data: [match] });
    await expect(query()).resolves.toEqual({
      kind: "results",
      previousResults: [score, scoreboard],
    });
    expect(commit).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  },
);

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
test.each([
  ["first slot is 2", [{ ...played, slot: 2 }]],
  ["duplicate", [played, played]],
  ["gap", [played, { ...played, slot: 3 }]],
  ["out of order", [{ ...played, slot: 2 }, played]],
  ["zero", [{ ...played, slot: 0 }]],
  ["fractional", [{ ...played, slot: 1.5 }]],
  ["over limit", Array.from({ length: 6 }, (_, i) => ({ ...played, slot: i + 1 }))],
  ["missing opponent details", [{ slot: 1, opponentTeamId: "other", status: "played" }]],
  ["missing club", [{ ...played, opponentTeamId: "" }]],
  ["unknown status", [{ ...played, status: "pending" }]],
  ["non-integer seed", [{ ...played, seed: 0.1 }]],
  ["multiple reservations", [1, 2].map((slot) => ({ ...played, slot, status: "claimed" }))],
  [
    "reservation before a result",
    [
      { ...played, status: "claimed" },
      { ...played, slot: 2 },
    ],
  ],
] as const)(
  "malformed slots (%s) cannot be offered, previewed, spent or completed",
  async (_, claims) => {
    weeklyProfile(JSON.stringify(claims));
    await expect(menu()).resolves.toMatchObject({
      friendlyMatchesRemaining: 0,
      friendlySlotsInvalid: true,
    });
    await expect(friendlyPage({ reuseDirectory: true })).resolves.toMatchObject({
      teams: [],
      friendlyMatchesRemaining: 0,
      friendlySlotsInvalid: true,
    });
    await expect(requestPreview()).rejects.toThrow("support");
    await expect(play(2)).rejects.toThrow("support");
    await expect(
      claim({ ...event, arguments: { ...event.arguments, action: "complete", slot: 1 } }),
    ).rejects.toThrow("support");
    expect(directoryIndex).not.toHaveBeenCalled();
    expect(together).not.toHaveBeenCalled();
    expect(commit).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  },
);

test.each([42, "{", "{}", "false", "", null])(
  "unreadable current week data %j blocks listings and writes",
  async (raw) => {
    weeklyProfile(raw);
    await expect(menu()).resolves.toMatchObject({ friendlyMatchesRemaining: 0 });
    await expect(friendlyPage()).resolves.toMatchObject({ teams: [], friendlyMatchesRemaining: 0 });
    await expect(play()).rejects.toThrow("support");
    expect(commit).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  },
);

test.each([null, "2026-12-29", "2026-12-00", "2027-01-04", 5])(
  "an unsafe week key %j cannot reset existing claims",
  async (week) => {
    weeklyProfile(JSON.stringify([played]), week);
    await expect(menu()).resolves.toMatchObject({ friendlyMatchesRemaining: 0 });
    await expect(friendlyPage()).resolves.toMatchObject({ teams: [], friendlyMatchesRemaining: 0 });
    await expect(play()).rejects.toThrow("support");
    expect(commit).not.toHaveBeenCalled();
  },
);

test("a broken Friendly counter leaves Sunday Challenges available and expires at Monday GMT", async () => {
  vi.setSystemTime(new Date("2027-01-03T23:59:59.999Z"));
  weeklyProfile(JSON.stringify([{ ...played, slot: 2 }]));
  await expect(menu()).resolves.toMatchObject({
    friendlyMatchesRemaining: 0,
    hasHigherRankedHumans: true,
  });
  await expect(opponents("challenge")).resolves.toMatchObject({
    teams: [{ teamName: "Visitors" }],
  });
  vi.setSystemTime(new Date("2027-01-04T00:00:00Z"));
  await expect(menu()).resolves.toMatchObject({ friendlyMatchesRemaining: 5 });
  await expect(friendlyPage()).resolves.toMatchObject({ friendlyMatchesRemaining: 5 });
  await expect(play()).resolves.toMatchObject({ slot: 1, matchesRemaining: 4 });
  expect(commit).toHaveBeenCalledTimes(1);
});

test("an anonymised opponent still spends one slot and a repeated opponent is valid", async () => {
  weeklyProfile(
    JSON.stringify([
      {
        ...played,
        opponentTeamId: "__deleted_team__",
        teamName: "Unavailable team",
        botControlled: true,
      },
      { ...played, slot: 2 },
      { ...played, slot: 3 },
    ]),
  );
  await expect(menu()).resolves.toMatchObject({ friendlyMatchesRemaining: 2 });
  await expect(friendlyPage()).resolves.toMatchObject({ friendlyMatchesRemaining: 2 });
  await expect(play(4)).resolves.toMatchObject({ slot: 4, matchesRemaining: 1 });
});

test("a stale slot request reports the next slot without reserving it", async () => {
  weeklyProfile(JSON.stringify([played]));
  await expect(play(3)).resolves.toEqual({ kind: "stale", expectedSlot: 2, matchesRemaining: 4 });
  expect(start).not.toHaveBeenCalled();
  expect(commit).not.toHaveBeenCalled();
});

test.each(["played", "claimed"])(
  "a fifth %s slot returns a structured limit without reading an opponent",
  async (status) => {
    const slots = Array.from({ length: 5 }, (_, i) => ({
      ...played,
      slot: i + 1,
      status: i === 4 ? status : "played",
    }));
    weeklyProfile(JSON.stringify(slots));
    await expect(friendlyPage()).resolves.toMatchObject({ teams: [], friendlyMatchesRemaining: 0 });
    await expect(requestPreview()).resolves.toEqual({ kind: "limit", matchesRemaining: 0 });
    expect(rankings).not.toHaveBeenCalled();
    expect(together).not.toHaveBeenCalled();
    expect(history).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
    expect(commit).not.toHaveBeenCalled();
  },
);
test("a completed fifth Friendly remains spent when confirmed again", async () => {
  weeklyProfile(JSON.stringify(Array.from({ length: 5 }, (_, i) => ({ ...played, slot: i + 1 }))));
  await expect(play(5)).resolves.toMatchObject({ status: "played", alreadyClaimed: true });
  expect(start).not.toHaveBeenCalled();
  expect(commit).not.toHaveBeenCalled();
});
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
        Array.from({ length: 5 }, (_, i) => ({ ...played, slot: i + 1 })),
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

test("opponents see the effective starting role's Quality band without exposing the underlying score", async () => {
  const forward = {
    ...Object.fromEntries(PRIORITY_ATTRIBUTE_KEYS.map((key) => [key, 0])),
    strength: 100,
    tackling: 100,
    rucking: 100,
    discipline: 100,
    age: 24,
    height: 2,
    constitution: 30,
    energy: 31,
    morale: 75,
    name: "Forward",
    positionGroup: "Front Row",
    status: "active",
    templatePosition: 1,
  };
  // Identical props fill the temporary XV and bench. Their winger and prop
  // ratings differ even though neither player has a saved jersey.
  Player.listPlayersByManagerProfileId.mockResolvedValue({
    data: Array.from({ length: 16 }, (_, index) => ({ ...forward, id: "p" + index })),
  });
  const { lineup } = await preview();
  expect(lineup).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        lineupSlot: 1,
        ratings: expect.objectContaining({ quality: "emerald" }),
      }),
      expect.objectContaining({
        lineupSlot: 11,
        ratings: expect.objectContaining({ quality: "rose" }),
      }),
      expect.objectContaining({
        lineupSlot: 16,
        ratings: expect.objectContaining({ quality: "emerald" }),
      }),
    ]),
  );
});

test("preview and claim share the ordered public lineup but handle a failed read differently", async () => {
  const player = {
    ...Object.fromEntries(PRIORITY_ATTRIBUTE_KEYS.map((key) => [key, 74])),
    age: 24,
    height: 2,
    constitution: 30,
    energy: 31,
    morale: 75,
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
            { ...player, id: "other", name: "Hooker", templatePosition: 2, handling: 100 },
            { ...player, id: "academy", status: "youth", lineupSlot: 3 },
          ],
          nextToken: "second-page",
        },
  );
  const details = {
    age: 24,
    height: "Tall",
    constitution: "rose",
    energy: "amber",
    morale: "emerald",
  };
  const skills = {
    strength: "sky",
    stamina: "sky",
    handling: "sky",
    tackling: "sky",
    rucking: "sky",
    composure: "sky",
    discipline: "sky",
  };
  const lineup = [
    {
      name: "Forward",
      position: "Front Row",
      lineupSlot: 1,
      ratings: { ...details, template: "LHP", quality: "sky", skills },
    },
    {
      name: "Hooker",
      position: "Front Row",
      lineupSlot: 2,
      ratings: {
        ...details,
        template: "HK",
        quality: "emerald",
        skills: { ...skills, agility: "sky", vision: "sky", handling: "emerald" },
      },
    },
  ];
  expect((await preview()).lineup).toEqual(lineup);
  expect(Player.listPlayersByManagerProfileId.mock.calls[0][1].selectionSet).toEqual(
    expect.arrayContaining([
      "age",
      "height",
      "constitution",
      "energy",
      "morale",
      ...PRIORITY_ATTRIBUTE_KEYS,
    ]),
  );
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
      owner: { S: "other::name" },
      isSquadInitialized: { BOOL: true },
      playersRolledCount: { N: "15" },
      lineupRevision: { N: "9" },
    },
    ...members.map(({ id }, index) => ({
      id: { S: id },
      owner: { S: index % 2 ? "other" : "other::name" },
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
  ManagerProfile.listManagersBySquadState.mockResolvedValue({
    data: [own, ...others.map(({ teamId }) => ({ ...other, id: teamId, teamName: teamId }))],
  });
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
    arguments: {
      ...event.arguments,
      mode: "challenge",
      ranking,
      expectedTeamName,
      expectedOpponentRef: opponentReference(own.id, "club-" + ranking),
    },
  }).then(requirePreview);
test("the published status keeps youth out of every public lineup despite a stale active slot", async () => {
  const member = {
    ...Object.fromEntries(PRIORITY_ATTRIBUTE_KEYS.map((key) => [key, 59])),
    age: 18,
    height: 0,
    constitution: 55,
    energy: 56,
    morale: 57,
    status: "active",
    templatePosition: 1,
    templateApplied: false,
    positionGroup: "Front Row",
  };
  Player.listPlayersByManagerProfileId.mockResolvedValue({
    data: [
      { ...member, id: "academy", name: "Private youth", lineupSlot: 1 },
      { ...member, id: "member", name: "Eligible player", lineupSlot: 2 },
    ],
  });
  const expected = [
    {
      name: "Eligible player",
      position: "Front Row",
      lineupSlot: expect.any(Number),
      ratings: {
        template: null,
        age: 18,
        height: "Short",
        quality: "amber",
        constitution: "amber",
        energy: "amber",
        morale: "amber",
        skills: Object.fromEntries(PRIORITY_ATTRIBUTE_KEYS.map((key) => [key, "amber"])),
      },
    },
  ];
  expect((await preview()).lineup).toEqual(expected);
  const claimed = await play();
  expect("lineup" in claimed && claimed.lineup).toEqual(expected);
  sundayRanking(2, [1]);
  expect((await challengePreview(1)).lineup).toEqual(expected);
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
      teams: expected.map((ranking) => ({
        ranking,
        teamName: "Team " + ranking,
        opponentRef: opponentReference(own.id, "club-" + ranking),
      })),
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

test("menu and preview verify the stored identity before loading opponents", async () => {
  owners.mockResolvedValue([{ id: { S: own.id }, owner: { S: "other::own" } }]);
  await expect(menu()).rejects.toThrow("verify");
  await expect(preview()).rejects.toThrow("verify");
  expect(rankings).not.toHaveBeenCalled();
  expect(together).not.toHaveBeenCalled();
  expect(history).not.toHaveBeenCalled();
});
