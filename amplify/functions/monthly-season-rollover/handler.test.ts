import { afterEach, expect, test, vi } from "vite-plus/test";
import { handler } from "./handler";

const client = vi.hoisted(() => ({
  models: {},
  listInitialized: vi.fn(),
  listMatches: vi.fn(),
  deleteMatch: vi.fn(),
}));
vi.mock("aws-amplify", () => ({ Amplify: { configure: vi.fn() } }));
vi.mock("aws-amplify/data", () => ({ generateClient: () => client }));
vi.mock("@aws-amplify/backend/function/runtime", () => ({
  getAmplifyDataClientConfig: async () => ({}),
}));
vi.mock("$amplify/env/monthly-season-rollover", () => ({
  env: { DELETE_MANAGER_PROFILE_FUNCTION_NAME: "mock-cleanup" },
}));

afterEach(() => vi.useRealTimers());

function finalRow(teamId: string, division: number, rank: number, played = 10) {
  return {
    teamId,
    teamName: teamId,
    isBot: teamId === "robot",
    division,
    rank,
    played,
    won: 0,
    drawn: 0,
    lost: played,
    pointsFor: 0,
    pointsAgainst: 0,
    bonusPoints: 0,
    tablePoints: 0,
  };
}

const getById = async ({ id }: { id: string }) => ({ data: { id } });
const empty = async () => ({ data: [] });
const save = async () => ({ data: {} });

function mockSeason(divisionOneMatches: Array<unknown> = []) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-01-01T00:00:00Z"));
  const profiles = ["champion", "runner", "bronze", "fourth", "promoted", "newcomer"].map((id) => ({
    id,
    owner: id,
    teamName: id,
    isSquadInitialized: true,
    division: id === "promoted" ? 2 : id === "newcomer" ? 3 : 1,
  }));
  const updatePlayer = vi.fn(async (player: { id: string; morale: number }) => ({ data: player }));
  const updateProfile = vi.fn(save);
  const archives = new Map<string, unknown>([
    [
      "2026-12-level-1",
      JSON.stringify(
        ["champion", "runner", "bronze", "fourth"].map((id, i) => finalRow(id, 1, i + 1)),
      ),
    ],
    ["2026-12-level-2", [finalRow("robot", 2, 1), finalRow("promoted", 2, 2)]],
  ]);
  client.listInitialized.mockReset().mockResolvedValue({ data: profiles });
  client.listMatches.mockReset().mockResolvedValue({ data: [] });
  client.deleteMatch.mockReset();
  client.models = {
    ProfileDeletionRun: { list: empty },
    MonthlyRolloverRun: {
      get: async () => ({ data: { managerIndexBackfilledAt: 1 } }),
      update: save,
    },
    ManagerProfile: {
      listManagersByPartitionAndDeletionDate: empty,
      listManagersBySquadState: client.listInitialized,
      update: updateProfile,
    },
    DailySettlement: {
      listDailySettlementsByStatusAndDate: empty,
      listDailySettlementsByManagerAndStatus: empty,
    },
    WeeklyCycleRun: {
      listWeeklyCycleRunsByStatusAndWeek: empty,
      listWeeklyCycleRunsByManagerAndStatus: empty,
    },
    Match: {
      listMatchesBySeasonAndCompetition: client.listMatches,
      delete: client.deleteMatch,
      listMatchesBySeasonDivisionAndCompetition: async (query: {
        divisionCompetitionType: { eq: { division: number } };
      }) => ({
        data: query.divisionCompetitionType.eq.division === 1 ? divisionOneMatches : [],
      }),
      get: save,
    },
    LeagueStanding: { listStandingsBySeasonAndDivision: empty },
    BotTeam: { listBotsBySeasonAndDivision: empty, create: async (data: unknown) => ({ data }) },
    SeasonArchive: {
      // Simulate retry after the matches were deleted and before the index is up to date.
      listArchivesByDivisionAndSeason: empty,
      get: async ({ id }: { id: string }) => ({
        data: archives.has(id) ? { standings: archives.get(id) } : null,
      }),
      create: save,
    },
    TrainingSchedule: { listTrainingSchedulesByManagerAndWeek: empty },
    Player: {
      listPlayersByManagerProfileId: async ({
        managerProfileId: id,
      }: {
        managerProfileId: string;
      }) => ({
        data: [
          { id, owner: id, age: 23, status: "active", morale: 99 },
          { id: id + "-youth", owner: id, age: 16, status: "youth", morale: 0 },
          {
            id: id + "-already",
            owner: id,
            age: 22,
            status: "active",
            lastRolloverMonth: "2027-01",
            morale: 82,
          },
        ],
      }),
      update: updatePlayer,
    },
  };
  return { updatePlayer, updateProfile, archives };
}

test("monthly morale uses previous division places including bots and skips players already reset", async () => {
  const { updatePlayer, updateProfile } = mockSeason();
  await handler();
  expect(updateProfile).toHaveBeenCalledWith(
    expect.objectContaining({
      id: "promoted",
      previousDivision: 2,
      division: 1,
    }),
  );
  const resets = Object.fromEntries(updatePlayer.mock.calls.map(([p]) => [p.id, p.morale]));
  const expected = { champion: 90, runner: 85, bronze: 80, fourth: 75, promoted: 85, newcomer: 75 };
  expect(updatePlayer).toHaveBeenCalledTimes(12);
  for (const [club, morale] of Object.entries(expected)) {
    expect(resets[club]).toBe(morale);
    expect(resets[club + "-youth"]).toBe(morale);
    expect(resets[club + "-already"]).toBeUndefined();
  }
});

test("a fresh rollover awards morale by completed league results, independent of roster order", async () => {
  const { archives, updatePlayer } = mockSeason([
    {
      homeTeamId: "fourth",
      awayTeamId: "bronze",
      homeScore: 15,
      awayScore: 5,
      status: "completed",
    },
    {
      homeTeamId: "runner",
      awayTeamId: "fourth",
      homeScore: 0,
      awayScore: 10,
      status: "completed",
    },
    {
      homeTeamId: "bronze",
      awayTeamId: "runner",
      homeScore: 10,
      awayScore: 5,
      status: "completed",
    },
    {
      homeTeamId: "champion",
      awayTeamId: "runner",
      homeScore: 15,
      awayScore: 0,
      status: "scheduled",
    },
  ]);
  archives.delete("2026-12-level-1");
  await handler();
  const resets = Object.fromEntries(updatePlayer.mock.calls.map(([p]) => [p.id, p.morale]));
  expect(resets).toMatchObject({ fourth: 90, bronze: 85, runner: 80, champion: 75 });
});

test("invalid saved standings stop the reset instead of inventing new ranks", async () => {
  const { archives, updatePlayer } = mockSeason();
  archives.set("2026-12-level-1", [{ rank: 1 }]);
  await expect(handler()).rejects.toThrow();
  expect(updatePlayer).not.toHaveBeenCalled();
});

test.each([true, false])(
  "rollover skips live matches and deletes children first with active clubs %s",
  async (hasClubs) => {
    mockSeason();
    if (!hasClubs) {
      client.listInitialized.mockResolvedValue({ data: [] });
    }
    // The active-club path reads these fixtures for history before cleanup.
    const fixtures = [
      { id: "ongoing", status: "live" },
      { id: "finished", status: "completed" },
    ];
    client.listMatches.mockImplementation(
      async ({ competitionType }: { competitionType: { eq: string } }) => ({
        data: competitionType.eq === "league" ? fixtures : [],
      }),
    );
    const removed: Array<string> = [];
    const remove = async ({ id }: { id: string }) => {
      removed.push(id);
      return { data: {} };
    };
    const events = vi
      .fn()
      .mockResolvedValueOnce({ data: [{ id: "event1" }], nextToken: "more" })
      .mockResolvedValueOnce({ data: [{ id: "event2" }] });
    Object.assign(client.models, {
      MatchSession: {
        get: getById,
        delete: async ({ id }: { id: string }) => remove({ id: "session-" + id }),
      },
      MatchLiveEvent: { listMatchLiveEventsByMatchAndSequence: events, delete: remove },
      MatchCommand: {
        listMatchCommandsByMatchAndTime: async () => ({ data: [{ id: "command" }] }),
        delete: remove,
      },
      MatchSimulation: {
        get: getById,
        delete: async ({ id }: { id: string }) => remove({ id: "simulation-" + id }),
      },
    });
    client.deleteMatch.mockImplementation(remove);
    await handler();
    expect(removed).toEqual([
      "session-finished",
      "event1",
      "event2",
      "command",
      "simulation-finished",
      "finished",
    ]);
    expect(events).toHaveBeenLastCalledWith({ matchId: "finished", limit: 100, nextToken: "more" });
  },
);
