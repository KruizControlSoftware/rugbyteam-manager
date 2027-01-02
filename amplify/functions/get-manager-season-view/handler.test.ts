import { beforeEach, expect, test, vi } from "vite-plus/test";
import { buildLeagueStandings } from "../shared/championship";
import { handler } from "./handler";

const queries = vi.hoisted(() => ({
  profile: vi.fn(),
  home: vi.fn(),
  away: vi.fn(),
  league: vi.fn(),
  cup: vi.fn(),
  session: vi.fn(),
  standings: vi.fn(),
  archive: vi.fn(),
}));
const listDivisionBots = vi.hoisted(() => vi.fn());
vi.mock("../shared/onboarding-store", () => ({ read: queries.profile }));
vi.mock("aws-amplify", () => ({ Amplify: { configure: vi.fn() } }));
vi.mock("@aws-amplify/backend/function/runtime", () => ({
  getAmplifyDataClientConfig: async () => ({}),
}));
vi.mock("$amplify/env/get-manager-season-view", () => ({ env: {} }));
vi.mock("aws-amplify/data", () => ({
  generateClient: () => ({
    models: {
      MatchSession: { get: queries.session },
      Match: {
        listMatchesBySeasonDivisionAndCompetition: queries.league,
        listMatchesByCupLevelAndSeason: queries.cup,
        listMatchesByHomeTeamAndDate: queries.home,
        listMatchesByAwayTeamAndDate: queries.away,
      },
      BotTeam: { listBotsBySeasonAndDivision: listDivisionBots },
      LeagueStanding: { listStandingsBySeasonAndDivision: queries.standings },
      SeasonArchive: { listArchivesByDivisionAndSeason: queries.archive },
    },
  }),
}));
const event = {
  identity: { sub: "club" },
  arguments: { managerProfileId: "club", division: 1, seasonMonth: "2026-12" },
};
const stored = {
  id: { S: "club" },
  owner: { S: "club::login" },
  division: { N: "1" },
  previousDivision: { N: "3" },
  previousDivisionSeasonMonth: { S: "2026-12" },
};
beforeEach(() => {
  queries.profile.mockResolvedValue(stored);
});
test("an empty first season with paged fixtures uses a sort condition and a scalar archive partition", async () => {
  queries.profile.mockResolvedValueOnce({ ...stored, owner: { S: "club" } });
  queries.home.mockResolvedValueOnce({ data: [], nextToken: "more" }).mockResolvedValueOnce({
    data: [
      {
        id: "fixture",
        homeTeamId: "club",
        seasonMonth: "2026-12",
        competitionType: "league",
        division: 1,
      },
    ],
  });
  for (const query of [queries.away, queries.standings, queries.archive]) {
    query.mockResolvedValue({ data: [] });
  }
  const result = await handler(event);
  expect(queries.standings).toHaveBeenCalledWith(expect.objectContaining({ division: { eq: 1 } }));
  expect(queries.archive).toHaveBeenCalledWith(expect.objectContaining({ division: 1 }));
  expect(queries.home).toHaveBeenLastCalledWith(expect.objectContaining({ nextToken: "more" }));
  expect(result).toMatchObject({
    matches: [{ id: "fixture", division: 1 }],
    standings: [],
    archives: [],
  });
});
test("private season data requires the authenticated owner", async () => {
  vi.clearAllMocks();
  await expect(handler({ ...event, identity: { sub: "different" } })).rejects.toThrow(
    "Not authorized",
  );
  expect(queries.profile).not.toHaveBeenCalled();
  for (const record of [
    undefined,
    { ...stored, id: { S: "other" } },
    { ...stored, owner: { S: "club::" } },
    { ...stored, owner: { S: "login" } },
  ]) {
    queries.profile.mockResolvedValueOnce(record);
    await expect(handler(event)).rejects.toThrow("Not authorized");
  }
  for (const fn of [queries.archive, queries.standings, queries.home, queries.away]) {
    expect(fn).not.toHaveBeenCalled();
  }
});

test("a promoted team sees the previous division in the archive and no division on a cup match", async () => {
  queries.home.mockResolvedValueOnce({
    data: [
      {
        id: "cup",
        homeTeamId: "club",
        seasonMonth: "2026-12",
        competitionType: "cup",
        division: 0,
        cupLevel: 2,
      },
    ],
  });
  queries.away.mockResolvedValueOnce({ data: [] });
  queries.standings.mockResolvedValueOnce({ data: [{ teamId: "club", division: 1 }] });
  queries.archive.mockResolvedValueOnce({
    data: [{ id: "archive", seasonMonth: "2026-11", division: 3, standings: [] }],
  });
  const result = await handler({
    ...event,
    arguments: { ...event.arguments, archiveSeasonMonth: "2026-11" },
  });
  expect(queries.archive).toHaveBeenLastCalledWith(
    expect.objectContaining({ division: 3, seasonMonth: { eq: "2026-11" } }),
  );
  expect(result).toMatchObject({
    matches: [{ division: null, cupLevel: 2 }],
    standings: [{ division: 1 }],
    archives: [{ division: 3 }],
  });
});

test("a replacement club keeps its own place without inheriting a retired robot's games", async () => {
  for (const query of [queries.home, queries.away, queries.archive]) {
    query.mockResolvedValue({ data: [] });
  }
  const active = "2026-12-L1-bot-9";
  listDivisionBots.mockResolvedValue({ data: [{ id: active }] });
  queries.standings.mockResolvedValue({
    data: [
      { teamId: "initial-2026-12-old-bot-1", rank: 1, isBot: true, played: 12 },
      { teamId: active, rank: 2, isBot: true, played: 16, won: 8 },
      ...Array.from({ length: 9 }, (_, i) => ({ teamId: "team" + i, rank: 3 + i, isBot: i === 0 })),
      { teamId: "club", rank: 12, isBot: false, played: 1, won: 0 },
    ],
  });
  const result = await handler(event);
  expect(result.standings).toHaveLength(11);
  expect(result.standings[0]).toMatchObject({ teamId: active, rank: 1, played: 16, won: 8 });
  expect(result.standings[10]).toMatchObject({ teamId: "club", rank: 11, played: 1, won: 0 });
  expect(listDivisionBots).toHaveBeenCalledWith(expect.objectContaining({ selectionSet: ["id"] }));
});

const fixtures = Array.from({ length: 10 }, (_, i) => ({
  id: "match-" + i,
  homeTeamId: "club",
  homeTeamName: "A",
  awayTeamId: "team-" + i,
  awayTeamName: "Team " + i,
  competitionType: "league",
  division: 1,
  seasonMonth: "2026-12",
  matchDateGmt: "2026-12-29",
  matchTimeGmt: "19:00",
  status: "scheduled",
  homeIsBot: false,
  awayIsBot: true,
  homeScore: null,
  awayScore: null,
}));
test("show all eleven entrants with zero scores before kick-off, or wait for a complete draw", async () => {
  for (const query of [queries.home, queries.away, queries.archive, queries.standings]) {
    query.mockResolvedValue({ data: [] });
  }
  queries.league
    .mockResolvedValueOnce({ data: fixtures })
    .mockResolvedValueOnce({ data: fixtures.slice(0, 4) });
  const input = { ...event, arguments: { ...event.arguments, purpose: "standings" } };
  const { standings } = await handler(input);
  expect(standings).toHaveLength(11);
  for (const row of standings) {
    expect(row).toMatchObject({
      played: 0,
      won: 0,
      lost: 0,
      drawn: 0,
      pointsFor: 0,
      pointsAgainst: 0,
      bonusPoints: 0,
      tablePoints: 0,
    });
  }
  expect((await handler(input)).standings).toEqual([]);
});

function read(purpose: "home" | "standings") {
  return handler({ ...event, arguments: { ...event.arguments, purpose } });
}

test("Home and Standings apply the same season draw to previously published exact ties", async () => {
  const match = { ...fixtures[0], status: "completed", homeScore: 10, awayScore: 5 };
  const games = [match, ...fixtures.slice(1)];
  const teams = [
    { id: "club", name: "A", isBot: false },
    ...fixtures.map((m) => ({ id: m.awayTeamId, name: m.awayTeamName, isBot: true })),
  ];
  const expected = buildLeagueStandings("2026-12", 1, teams, [match]);
  // The bottom nine clubs are level on every sporting criterion.
  const legacy = expected.map((r) => ({ ...r, rank: r.rank < 3 ? r.rank : 14 - r.rank }));
  queries.home.mockResolvedValue({ data: games });
  queries.away.mockResolvedValue({ data: [] });
  queries.standings.mockResolvedValue({ data: legacy });
  queries.league.mockClear().mockResolvedValue({ data: games });
  const home = await read("home");
  expect(home.status?.standingsPending).toBe(false);
  expect(home.status?.position).toBe(1);
  expect(home.standings).toEqual(expected);
  expect((await read("standings")).standings).toEqual(expected);
  expect(queries.league).toHaveBeenCalledTimes(1);

  // The same played count and rank can still hide an outdated score.
  queries.standings.mockResolvedValueOnce({
    data: legacy.map((r) => ({ ...r, pointsFor: r.rank === 1 ? 15 : r.pointsFor })),
  });
  expect((await read("home")).status?.standingsPending).toBe(true);
  const mixed = legacy.map((r) => ({ ...r, rank: r.rank === 4 ? 3 : r.rank }));
  queries.standings.mockResolvedValue({ data: mixed });
  expect((await read("home")).status?.standingsPending).toBe(true);
  expect((await read("standings")).standings).toEqual(mixed);
});

test("Home looks up only the last finished Challenge, including an earlier day and away perspective", async () => {
  const first = {
    ...fixtures[0],
    id: "first",
    matchDateGmt: "2026-12-06",
    competitionType: "challenge",
    status: "completed",
    homeScore: 5,
    awayScore: 10,
  };
  const last = {
    ...first,
    id: "last",
    matchDateGmt: "2026-12-13",
    homeTeamId: "other",
    awayTeamId: "club",
  };
  const live = { ...first, id: "later", matchDateGmt: "2026-12-20", status: "live" };
  queries.home.mockResolvedValue({ data: [live, first] });
  queries.away.mockResolvedValue({ data: [last] });
  for (const query of [queries.league, queries.standings, queries.archive]) {
    query.mockResolvedValue({ data: [] });
  }
  queries.session.mockClear().mockResolvedValueOnce({ data: { challengeHomeDelta: 3 } });
  expect((await read("home")).status?.challengeMovement).toBe(-3);
  expect(queries.session).toHaveBeenCalledTimes(1);
  expect(queries.session).toHaveBeenCalledWith(
    { id: "last" },
    { selectionSet: ["challengeHomeDelta"] },
  );
  queries.session.mockResolvedValueOnce({ data: null, errors: [{ message: "unavailable" }] });
  expect((await read("home")).status?.challengeMovement).toBeNull();
  queries.away.mockResolvedValue({ data: [] });
  queries.session.mockResolvedValueOnce({ data: { challengeHomeDelta: 0 } });
  expect((await read("home")).status?.challengeMovement).toBe(0);
  await read("standings");
  expect(queries.session).toHaveBeenCalledTimes(3);
});

test("Home counts only the authorized division and bracket and never returns unrelated match detail", async () => {
  const base = { ...fixtures[0], competitionType: "cup", cupLevel: 2, cupRound: 3, division: 0 };
  const other = {
    ...base,
    id: "other",
    homeTeamId: "elsewhere",
    homeTeamName: "private",
    awayTeamId: "also-elsewhere",
  };
  queries.home.mockResolvedValue({ data: [base] });
  for (const q of [queries.away, queries.standings]) {
    q.mockResolvedValue({ data: [] });
  }
  queries.archive.mockClear();
  queries.league.mockResolvedValue({
    data: [...fixtures, { ...fixtures[0], id: "wrong", division: 3 }],
  });
  queries.cup.mockResolvedValue({
    data: [base, other, { ...other, id: "unrelated", cupLevel: 3 }],
  });
  const result = await handler({ ...event, arguments: { ...event.arguments, purpose: "home" } });
  expect(result.status?.season).toMatchObject({
    league: { expected: 10, received: 0 },
    cup: { expected: 3, received: 0 },
  });
  expect(queries.cup).toHaveBeenCalledWith(
    expect.objectContaining({ cupLevel: 2, seasonMonth: { eq: "2026-12" } }),
  );
  expect(queries.archive).not.toHaveBeenCalled();
  expect(result.matches).toHaveLength(1);
  expect(JSON.stringify(result)).not.toContain("private");
  await expect(
    handler({ ...event, arguments: { ...event.arguments, purpose: "home", division: 3 } }),
  ).rejects.toThrow("division");
});
