import { expect, test, vi } from "vite-plus/test";
import { handler } from "./handler";

const queries = vi.hoisted(() => ({
  home: vi.fn(),
  away: vi.fn(),
  standings: vi.fn(),
  archive: vi.fn(),
}));
vi.mock("aws-amplify", () => ({ Amplify: { configure: vi.fn() } }));
vi.mock("@aws-amplify/backend/function/runtime", () => ({
  getAmplifyDataClientConfig: async () => ({}),
}));
vi.mock("$amplify/env/get-manager-season-view", () => ({ env: {} }));
vi.mock("aws-amplify/data", () => ({
  generateClient: () => ({
    models: {
      ManagerProfile: {
        get: async () => ({ data: { id: "club", owner: "owner", leagueLevel: 1 } }),
      },
      Match: {
        listMatchesByHomeTeamAndDate: queries.home,
        listMatchesByAwayTeamAndDate: queries.away,
      },
      LeagueStanding: { listStandingsBySeasonAndLeague: queries.standings },
      SeasonArchive: { listArchivesByLeagueAndSeason: queries.archive },
    },
  }),
}));
const event = {
  identity: { sub: "owner" },
  arguments: { managerProfileId: "club", leagueLevel: 1, seasonMonth: "2026-12" },
};
test("an empty first season with paged fixtures uses a sort condition and a scalar archive partition", async () => {
  queries.home.mockResolvedValueOnce({ data: [], nextToken: "more" }).mockResolvedValueOnce({
    data: [
      {
        id: "fixture",
        homeTeamId: "club",
        seasonMonth: "2026-12",
        competitionType: "league",
        leagueLevel: 1,
      },
    ],
  });
  for (const query of [queries.away, queries.standings, queries.archive]) {
    query.mockResolvedValue({ data: [] });
  }
  const result = await handler(event);
  expect(queries.standings).toHaveBeenCalledWith(
    expect.objectContaining({ leagueLevel: { eq: 1 } }),
  );
  expect(queries.archive).toHaveBeenCalledWith(expect.objectContaining({ leagueLevel: 1 }));
  expect(queries.home).toHaveBeenLastCalledWith(expect.objectContaining({ nextToken: "more" }));
  expect(result).toMatchObject({ matches: [{ id: "fixture" }], standings: [], archives: [] });
});
test("private season data requires the authenticated owner", async () => {
  await expect(handler({ ...event, identity: { sub: "different" } })).rejects.toThrow(
    "Not authorized",
  );
});
