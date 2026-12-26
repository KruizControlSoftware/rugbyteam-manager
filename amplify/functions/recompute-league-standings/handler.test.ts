import { expect, test, vi } from "vite-plus/test";
import { handler } from "./handler";

const queries = vi.hoisted(() => ({ matches: vi.fn(), create: vi.fn() }));
vi.mock("aws-amplify", () => ({ Amplify: { configure: vi.fn() } }));
vi.mock("@aws-amplify/backend/function/runtime", () => ({
  getAmplifyDataClientConfig: async () => ({}),
}));
vi.mock("$amplify/env/recompute-league-standings", () => ({ env: {} }));
vi.mock("aws-amplify/data", () => ({
  generateClient: () => ({
    models: {
      Match: { listMatchesBySeasonAndCompetition: queries.matches },
      LeagueStanding: { get: async () => ({ data: null }), create: queries.create },
    },
  }),
}));
test("paged league fixtures produce separate standings for each division", async () => {
  const match = {
    homeTeamId: "a",
    homeTeamName: "Team A",
    awayTeamId: "b",
    awayTeamName: "Team B",
    status: "completed",
    homeScore: 10,
    awayScore: 5,
  };
  queries.matches
    .mockResolvedValueOnce({ data: [{ ...match, division: 1 }], nextToken: "more" })
    .mockResolvedValueOnce({ data: [{ ...match, division: 2, homeTeamId: "c", awayTeamId: "d" }] });
  queries.create.mockResolvedValue({ data: {} });
  const result = await handler();
  expect(result.standingsSaved).toBe(4);
  expect(queries.matches).toHaveBeenNthCalledWith(1, {
    seasonMonth: result.seasonMonth,
    competitionType: { eq: "league" },
  });
  expect(queries.matches).toHaveBeenNthCalledWith(2, {
    seasonMonth: result.seasonMonth,
    competitionType: { eq: "league" },
    nextToken: "more",
  });
  expect(queries.create).toHaveBeenCalledWith(
    expect.objectContaining({ division: 1, teamId: "a", rank: 1 }),
  );
  expect(queries.create).toHaveBeenCalledWith(
    expect.objectContaining({ division: 2, teamId: "c", rank: 1 }),
  );
});

test("Sunday standings run after a Saturday championship round only", async () => {
  queries.matches.mockReset().mockResolvedValue({ data: [] });
  for (const date of [
    "2027-02-07",
    "2027-02-14",
    "2027-02-21",
    "2027-01-03",
    "2027-01-10",
    "2026-12-06",
  ]) {
    await handler({ scheduledTime: date + "T00:00:00Z" });
  }
  expect(queries.matches.mock.calls.map(([args]) => String(args.seasonMonth))).toEqual([
    "2027-02",
    "2027-02",
    "2027-01",
  ]);
});
