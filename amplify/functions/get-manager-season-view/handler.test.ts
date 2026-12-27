import { expect, test, vi } from "vite-plus/test";
import { handler } from "./handler";

const queries = vi.hoisted(() => ({
  home: vi.fn(),
  away: vi.fn(),
  standings: vi.fn(),
  archive: vi.fn(),
}));
const listDivisionBots = vi.hoisted(() => vi.fn());
vi.mock("aws-amplify", () => ({ Amplify: { configure: vi.fn() } }));
vi.mock("@aws-amplify/backend/function/runtime", () => ({
  getAmplifyDataClientConfig: async () => ({}),
}));
vi.mock("$amplify/env/get-manager-season-view", () => ({ env: {} }));
vi.mock("aws-amplify/data", () => ({
  generateClient: () => ({
    models: {
      ManagerProfile: {
        get: async () => ({
          data: {
            id: "club",
            owner: "owner",
            division: 1,
            previousDivision: 3,
            previousDivisionSeasonMonth: "2026-12",
          },
        }),
      },
      Match: {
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
  identity: { sub: "owner" },
  arguments: { managerProfileId: "club", division: 1, seasonMonth: "2026-12" },
};
test("an empty first season with paged fixtures uses a sort condition and a scalar archive partition", async () => {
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
  await expect(handler({ ...event, identity: { sub: "different" } })).rejects.toThrow(
    "Not authorized",
  );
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
