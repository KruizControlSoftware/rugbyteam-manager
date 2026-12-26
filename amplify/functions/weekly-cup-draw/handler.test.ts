import { afterEach, expect, test, vi } from "vite-plus/test";
import { handler } from "./handler";

const queries = vi.hoisted(() => ({ matches: vi.fn(), create: vi.fn() }));
vi.mock("aws-amplify", () => ({ Amplify: { configure: vi.fn() } }));
vi.mock("@aws-amplify/backend/function/runtime", () => ({
  getAmplifyDataClientConfig: async () => ({}),
}));
vi.mock("$amplify/env/weekly-cup-draw", () => ({ env: {} }));
vi.mock("aws-amplify/data", () => ({
  generateClient: () => ({
    models: {
      Match: {
        listMatchesBySeasonAndCompetition: queries.matches,
        get: async () => ({ data: null }),
        create: queries.create,
      },
    },
  }),
}));
afterEach(() => vi.useRealTimers());
test.each([
  ["2027-01-03", 1, "2027-01-09"],
  ["2027-02-07", 1, "2027-02-14"],
  ["2027-02-14", 2, "2027-02-20"],
  ["2027-02-20", 3, "2027-02-27"],
])("the winners of %s advance on the correct cup date", async (day, round, expected) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(day + "T23:59:00Z"));
  queries.matches.mockResolvedValue({
    data: [1, 2].map((i) => ({
      id: String(i),
      cupLevel: 1,
      cupRound: round,
      matchDateGmt: day,
      status: "completed",
      homeScore: 5,
      awayScore: 0,
      homeIsBot: true,
      homeTeamId: "winner-" + i,
      homeTeamName: "Team " + i,
    })),
  });
  queries.create.mockReset().mockResolvedValue({ data: {} });
  await handler();
  expect(queries.create).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      homeTeamId: "winner-1",
      awayTeamId: "winner-2",
      cupRound: round + 1,
      matchDateGmt: expected,
    }),
  );
});
