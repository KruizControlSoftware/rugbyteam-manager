import { afterEach, expect, test, vi } from "vite-plus/test";
import type { TransactWriteItem, BatchGetItemCommand } from "@aws-sdk/client-dynamodb";
import type * as DynamoDB from "@aws-sdk/client-dynamodb";
import type { Row } from "../shared/onboarding-store";
import { valueOf } from "../shared/onboarding-store";
import {
  fixtureVersion,
  divisionVersion,
  prepareTotals,
  buildLeagueStandings,
  snapshotKey,
} from "../shared/championship";
import { handler } from "./handler";
import {
  backfillScheduleExpiry,
  beginRoster,
  removeObsoleteBooking,
  updateMonthlyProfile,
} from "./roster";

type BatchRead = (command: BatchGetItemCommand) => Promise<DynamoDB.BatchGetItemOutput>;
const client = vi.hoisted(() => ({
  models: {},
  read: vi.fn(),
  commit: vi.fn(),
  invoke: vi.fn(),
  batch: vi.fn<BatchRead>(),
  playersBatch: vi.fn<BatchRead>(),
  listInitialized: vi.fn(),
  listMatches: vi.fn(),
  deleteMatch: vi.fn(),
}));
vi.mock(import("../shared/onboarding-store"), async (original) => ({
  ...(await original()),
  read: client.read,
  commit: client.commit,
}));
vi.mock("@aws-sdk/client-dynamodb", async (actual) => ({
  ...(await actual<typeof DynamoDB>()),
  DynamoDBClient: class {
    send = (command: BatchGetItemCommand) =>
      command.input.RequestItems?.Player ? client.playersBatch(command) : client.batch(command);
  },
}));
vi.mock("@aws-sdk/client-lambda", () => ({
  LambdaClient: class {
    send = client.invoke;
  },
  InvokeCommand: class {
    constructor(public input: { FunctionName: string; Payload: Uint8Array }) {}
  },
}));
vi.mock("aws-amplify", () => ({ Amplify: { configure: vi.fn() } }));
vi.mock("aws-amplify/data", () => ({ generateClient: () => client }));
vi.mock("@aws-amplify/backend/function/runtime", () => ({
  getAmplifyDataClientConfig: async () => ({}),
}));
vi.mock("$amplify/env/monthly-season-rollover", () => ({
  env: { DELETE_MANAGER_PROFILE_FUNCTION_NAME: "mock-cleanup" },
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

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
type RecordInput = {
  id: string;
  lastMonthlyRolloverMonth?: string;
  competitionType?: string;
  homeTeamId?: string;
  awayTeamId?: string;
  standings?: string;
};
const save = async (data: RecordInput) => ({ data });
function fields(item: TransactWriteItem): Row {
  const change = item.Update;
  return Object.fromEntries(
    Object.entries(change?.ExpressionAttributeNames ?? {})
      .filter(([alias]) => alias.startsWith("#c"))
      .map(([alias, name]) => [
        name,
        change!.ExpressionAttributeValues![alias.replace("#c", ":v")],
      ]),
  );
}

function game(id: string, competitionType = "league") {
  return {
    id,
    seasonMonth: "2026-12",
    division: 1,
    competitionType,
    matchDateGmt: "2026-12-31",
    homeTeamId: "home",
    awayTeamId: "away",
    homeTeamName: "Home",
    awayTeamName: "Away",
    homeScore: 5,
    awayScore: 10,
    status: "completed",
  };
}

function seasonIndex(rows: Array<ReturnType<typeof game>>) {
  client.listMatches.mockImplementation(
    async ({ competitionType }: { competitionType: { eq: string } }) => ({
      data: rows.filter((m) => m.competitionType === competitionType.eq),
    }),
  );
}

function mockSeason(divisionOneMatches: Array<Partial<ReturnType<typeof game>>> = []) {
  const league = divisionOneMatches.map((row, i) => ({ ...game("game-" + i), ...row }));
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
  const faults = { stop: "", drop: "", stale: false };
  const updateProfile = vi.fn(async (row: RecordInput) => {
    if (row.lastMonthlyRolloverMonth && faults.stop === "manager") {
      throw new Error("profile failure");
    }
    Object.assign(
      profiles.find((p) => p.id === row.id)!,
      row,
    );
    return save(row);
  });
  const run: Row = { phase: valueOf("started"), managerIndexBackfilledAt: valueOf(1) };
  const clubs = new Map<string, Row>(
    profiles.map((p) => [
      p.id,
      { id: valueOf(p.id), owner: valueOf(p.owner), isSquadInitialized: valueOf(true) },
    ]),
  );
  const players = new Map<string, Row>();
  const bookings = new Map<string, Row>();
  for (const profile of profiles) {
    for (const suffix of ["", "-youth", "-already", "-turned19"]) {
      const id = profile.id + suffix;
      players.set(id, {
        id: valueOf(id),
        managerProfileId: valueOf(profile.id),
        owner: valueOf(profile.id),
        updatedAt: valueOf("prior"),
      });
    }
  }
  const snapshots = new Map<string, Row>();
  const fixtures = new Map<string, RecordInput>();

  const transactions: Array<Array<TransactWriteItem>> = [];
  for (const name of [
    "ManagerProfile",
    "Player",
    "MonthlyRolloverRun",
    "TrainingSchedule",
    "ProfileDeletionRun",
    "Match",
    "MatchSession",
  ]) {
    vi.stubEnv("ONBOARDING_" + name, name);
  }
  vi.stubEnv("RECOVERY_DISPATCHER_NAME", "recover");
  client.batch.mockReset().mockResolvedValue({ Responses: { MatchSession: [] } });
  client.playersBatch.mockReset().mockImplementation(async (command: BatchGetItemCommand) => ({
    Responses: {
      Player: (command.input.RequestItems?.Player.Keys ?? [])
        .map(({ id }) => players.get(id.S!))
        .filter((row) => row !== undefined)
        .reverse(),
    },
  }));
  client.invoke.mockReset().mockResolvedValue({ StatusCode: 200 });
  client.read.mockReset().mockImplementation(async (model: string, id: string) => {
    if (model === "MonthlyRolloverRun") {
      return id.startsWith("standings:") ? snapshots.get(id) : { ...run };
    }
    if (model === "TrainingSchedule") {
      return bookings.get(id);
    }
    if (model === "Match") {
      return {
        status: valueOf(faults.stale ? "live" : "scheduled"),
        seasonMonth: valueOf("2026-12"),
      };
    }
    return clubs.get(id);
  });
  client.commit.mockReset().mockImplementation(async (items: Array<TransactWriteItem>) => {
    const phase = fields(items[0]).phase?.S;
    if (phase === faults.stop) {
      throw new Error("checkpoint failed");
    }
    if (items[0].ConditionCheck) {
      transactions.push(items);
    }
    for (const item of items) {
      const update = item.Update;
      const changes = fields(item);
      const id = update?.Key?.id.S ?? "";
      if (update?.TableName === "MonthlyRolloverRun") {
        Object.assign(run, changes);
      }
      if (update?.TableName === "ManagerProfile") {
        if (!changes.playersRolledMonth) {
          await updateProfile({
            id,
            ...Object.fromEntries(
              Object.entries(changes).map(([field, value]) => [
                field,
                value.N ? Number(value.N) : value.S,
              ]),
            ),
          });
        }
        Object.assign(clubs.get(id)!, changes);
      }
      if (update?.TableName === "Player") {
        await updatePlayer({ id, morale: Number(changes.morale?.N) });
      }
    }
    if (
      phase === faults.drop ||
      (items[0].ConditionCheck && faults.drop === items[0].ConditionCheck.Key?.id.S)
    ) {
      throw new Error("lost acknowledgement");
    }
  });
  const createFixture = vi.fn(async (row: RecordInput) => {
    if (row.id === faults.stop) {
      return { data: null, errors: [{ message: "fixture failure" }] };
    }
    fixtures.set(row.id, row);
    if (row.id === faults.drop) {
      throw new Error("connection interrupted");
    }
    return { data: row };
  });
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
  client.listMatches.mockReset();
  seasonIndex(league);
  client.deleteMatch.mockReset().mockResolvedValue({ data: {} });
  const models = {
    ProfileDeletionRun: { list: empty },
    ManagerProfile: {
      listManagersByPartitionAndDeletionDate: empty,
      listManagersBySquadState: client.listInitialized,
    },
    DailySettlement: {
      listDailySettlementsByStatusAndDate: empty,
      listDailySettlementsByManagerAndStatus: empty,
    },
    WeeklyCycleRun: {
      listWeeklyCycleRunsByStatusAndWeek: empty,
      listWeeklyCycleRunsByManagerAndStatus: empty,
    },
    MatchSession: { get: async () => ({ data: null }) },
    MatchSimulation: { get: async () => ({ data: null }) },
    MatchLiveEvent: { listMatchLiveEventsByMatchAndSequence: empty },
    MatchCommand: { listMatchCommandsByMatchAndTime: empty },
    MatchHistory: { get: async () => ({ data: null }), create: save },
    Match: {
      listMatchesBySeasonAndCompetition: client.listMatches,
      delete: client.deleteMatch,
      listMatchesBySeasonDivisionAndCompetition: async (query: {
        divisionCompetitionType: { eq: { division: number } };
      }) => ({
        data: query.divisionCompetitionType.eq.division === 1 ? league : [],
      }),
      get: async ({ id }: { id: string }) => ({ data: fixtures.get(id) ?? null }),
      create: createFixture,
    },
    LeagueStanding: { listStandingsBySeasonAndDivision: empty },
    BotTeam: { listBotsBySeasonAndDivision: empty, create: async (data: unknown) => ({ data }) },
    SeasonArchive: {
      // Simulate retry after the matches were deleted and before the index is up to date.
      listArchivesByDivisionAndSeason: empty,
      get: async ({ id }: { id: string }) => ({
        data: archives.has(id)
          ? { id, seasonMonth: "2026-12", division: Number(id.at(-1)), standings: archives.get(id) }
          : null,
      }),
      create: async (row: RecordInput) => {
        archives.set(row.id, row.standings);
        if (faults.drop === row.id) {
          throw new Error("lost response");
        }
        return { data: row };
      },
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
          {
            id: id + "-turned19",
            owner: id,
            age: 19,
            status: "youth",
            lastRolloverMonth: "2027-01",
          },
        ].map((p) => ({ ...p, updatedAt: "prior", managerProfileId: id })),
      }),
    },
  };
  client.models = models;
  return {
    snapshots,
    models,
    updatePlayer,
    updateProfile,
    archives,
    run,
    profiles,
    fixtures,
    faults,
    transactions,
    clubs,
    bookings,
    players,
    createFixture,
  };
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

test.each(["league", "friendly"])(
  "rollover protects both participants' history for a %s match",
  async (type) => {
    const game = {
      id: "final",
      division: 1,
      status: "completed",
      competitionType: type,
      seasonMonth: "2026-12",
      matchDateGmt: "2026-12-31",
      matchTimeGmt: "16:00",
      homeTeamId: "champion",
      awayTeamId: "runner",
      homeTeamName: "Home",
      awayTeamName: "Away",
      homeScore: 5,
      awayScore: 10,
    };
    mockSeason(type === "league" ? [game] : []);
    seasonIndex([game]);
    const stored = new Map<string, unknown>();
    let interrupted = true;
    const create = vi.fn(async (row: { id: string }) => {
      if (row.id === "runner::final" && interrupted) {
        return { data: null, errors: [{ message: "offline" }] };
      }
      stored.set(row.id, row);
      return { data: row };
    });
    const children = vi.fn(async () => ({ data: null }));
    Object.assign(client.models, {
      MatchHistory: {
        get: async ({ id }: { id: string }) => ({ data: stored.get(id) ?? null }),
        create,
      },
      MatchSession: { get: children },
      MatchLiveEvent: { listMatchLiveEventsByMatchAndSequence: empty },
      MatchCommand: { listMatchCommandsByMatchAndTime: empty },
      MatchSimulation: { get: children },
    });
    client.deleteMatch.mockResolvedValue({ data: {} });
    await expect(handler()).rejects.toThrow("persist match history");
    expect(children).not.toHaveBeenCalled();
    expect(client.deleteMatch).not.toHaveBeenCalled();
    expect([...stored.keys()]).toEqual(["champion::final"]);
    interrupted = false;
    await handler();
    expect(create.mock.calls.map(([row]) => row.id)).toEqual([
      "champion::final",
      "runner::final",
      "runner::final",
    ]);
    expect(stored.get("runner::final")).toMatchObject({
      teamScore: 10,
      opponentScore: 5,
      isHome: false,
    });
    expect(client.deleteMatch).toHaveBeenCalledTimes(type === "league" ? 1 : 0);
  },
);

test.each([true, false])(
  "rollover waits for all live matches and then deletes children first with active clubs %s",
  async (hasClubs) => {
    const { faults } = mockSeason([game("finished")]);
    faults.stale = true;
    if (!hasClubs) {
      client.listInitialized.mockResolvedValue({ data: [] });
    }
    seasonIndex([{ ...game("ongoing", "friendly"), status: "live" }, game("finished")]);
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
        get: async ({ id }: { id: string }) => ({ data: { id, status: "completed" } }),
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
    await expect(handler()).rejects.toThrow("Waiting for previous-season");
    expect(removed).toEqual([]);
    expect(client.invoke).toHaveBeenCalledTimes(1);
    seasonIndex([game("ongoing", "friendly"), game("finished")]);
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

test.each(["archived", "cleaned", "players-aged", "league-fixtures", "cup-fixtures", "completed"])(
  "failed %s checkpoint stops the run and a retry finishes once",
  async (phase) => {
    const { faults, run, transactions, fixtures } = mockSeason();
    faults.stop = phase;
    await expect(handler()).rejects.toThrow("checkpoint failed");
    expect(run.rolloverLeaseUntil.N).toBe("0");
    expect(run.phase.S).not.toBe(phase);
    if (["archived", "cleaned"].includes(phase)) {
      expect(transactions).toHaveLength(0);
    }
    if (["archived", "cleaned", "players-aged"].includes(phase)) {
      expect(fixtures.size).toBe(0);
    }
    faults.stop = "";
    await handler();
    expect(run.phase.S).toBe("completed");
    expect(transactions).toHaveLength(6);
    expect([...fixtures.values()].filter((f) => f.competitionType === "cup")).toHaveLength(8);
    const calls = client.listInitialized.mock.calls.length;
    await handler();
    expect(client.listInitialized).toHaveBeenCalledTimes(calls);
  },
);

test.each(["2026-12-level-1", "2027-01-L1-fixture-3", "players-aged", "completed"])(
  "recover a lost acknowledgement for %s",
  async (drop) => {
    const { faults, run, archives, fixtures } = mockSeason();
    archives.delete("2026-12-level-1");
    faults.drop = drop;
    await handler();
    expect(run.phase.S).toBe("completed");
    expect(fixtures.has("2027-01-L1-fixture-3")).toBe(true);
  },
);

test("a lost club reply never ages twice or promotes a player who only just turned 19", async () => {
  const { faults, transactions, updatePlayer } = mockSeason();
  faults.drop = "bronze";
  await expect(handler()).rejects.toThrow("lost acknowledgement");
  expect(transactions).toHaveLength(1);
  await handler();
  expect(transactions).toHaveLength(6);
  expect(updatePlayer).toHaveBeenCalledTimes(12);
  expect(transactions.flat().some((row) => row.Delete?.Key?.id.S?.endsWith("turned19"))).toBe(
    false,
  );
});

test("a partially written cup uses the same pairings after a rename, changed preference and index reordering", async () => {
  const { faults, fixtures, profiles, createFixture, run } = mockSeason();
  faults.stop = "2027-01-cup-1-fixture-5";
  await expect(handler()).rejects.toThrow("fixture failure");
  expect(run.phase.S).toBe("league-fixtures");
  const written = new Map(fixtures);
  expect([...written.values()].filter((f) => f.competitionType === "cup")).toHaveLength(4);
  profiles.reverse();
  Object.assign(profiles[0], { teamName: "Changed", preferredMatchTimeGmt: "05:00" });
  faults.stop = "";
  createFixture.mockClear();
  await handler();
  expect(createFixture).toHaveBeenCalledTimes(4);
  for (const [id, row] of written) {
    expect(fixtures.get(id)).toBe(row);
  }
  const teams = [...fixtures.values()].flatMap((f) =>
    f.competitionType === "cup" ? [f.homeTeamId, f.awayTeamId] : [],
  );
  expect(new Set(teams).size).toBe(16);
});

test("a conflicting fixture blocks later phases and is never replaced", async () => {
  const { fixtures, run } = mockSeason();
  fixtures.set("2027-01-L1-fixture-1", { id: "2027-01-L1-fixture-1", homeTeamId: "other" });
  await expect(handler()).rejects.toThrow("does not match");
  expect(run.phase.S).toBe("players-aged");
  expect(fixtures.size).toBe(1);
});

test("a stale scheduled index cannot archive a championship game that went live", async () => {
  const { faults, run, archives } = mockSeason([{ id: "game", status: "scheduled" }]);
  faults.stale = true;
  archives.delete("2026-12-level-1");
  await expect(handler()).rejects.toThrow("fixture changed");
  expect(run.phase.S).toBe("started");
  expect(client.deleteMatch).not.toHaveBeenCalled();
  expect(archives.has("2026-12-level-1")).toBe(false);
});

test("a failed manager completion resumes after both draws", async () => {
  const { faults, run, createFixture } = mockSeason();
  faults.stop = "manager";
  await expect(handler()).rejects.toThrow("profile failure");
  expect(run.phase.S).toBe("cup-fixtures");
  faults.stop = "";
  createFixture.mockClear();
  await handler();
  expect(run.phase.S).toBe("completed");
  expect(createFixture).not.toHaveBeenCalled();
});

test("a deleted team in a stale archive cannot re-enter a draw", async () => {
  const { archives, fixtures, updateProfile } = mockSeason();
  archives.set("2026-12-level-2", [finalRow("deleted", 2, 1), finalRow("promoted", 2, 2)]);
  await handler();
  expect(updateProfile.mock.calls.some(([input]) => input.id === "deleted")).toBe(false);
  expect(
    [...fixtures.values()].some((f) => f.homeTeamId === "deleted" || f.awayTeamId === "deleted"),
  ).toBe(false);
});

test("a failed deletion preserves the final archive but prevents a new draw and replay in a later month", async () => {
  const { run } = mockSeason();
  Object.assign(client.models, {
    ProfileDeletionRun: { list: async () => ({ data: [{ managerProfileId: "blocked" }] }) },
  });
  client.invoke.mockResolvedValue({ StatusCode: 200, FunctionError: "Unhandled" });
  await expect(handler()).rejects.toThrow("scheduled profile deletion");
  expect(run.phase.S).toBe("archived");
  expect(client.listInitialized).toHaveBeenCalledTimes(1);
  await expect(handler({ scheduledTime: "2026-12-01T00:00:00Z" })).rejects.toThrow(
    "another season",
  );
  expect(client.invoke).toHaveBeenCalledTimes(1);
});

test("a partial cleanup retries the remaining children before deleting the parent", async () => {
  const { run } = mockSeason([game("fixture")]);
  const remove = vi
    .fn()
    .mockResolvedValueOnce({ errors: [{ message: "busy" }] })
    .mockResolvedValue({ data: { id: "simulation" } });
  client.listMatches.mockImplementation(
    async ({ competitionType }: { competitionType: { eq: string } }) => ({
      data: competitionType.eq === "league" ? [game("fixture")] : [],
    }),
  );
  client.deleteMatch.mockResolvedValue({ data: {} });
  Object.assign(client.models, {
    MatchSession: {
      get: vi
        .fn()
        .mockResolvedValueOnce({ data: { id: "fixture", status: "completed" } })
        .mockResolvedValue({ data: null }),
      delete: save,
    },
    MatchLiveEvent: { listMatchLiveEventsByMatchAndSequence: empty },
    MatchCommand: { listMatchCommandsByMatchAndTime: empty },
    MatchSimulation: { get: getById, delete: remove },
  });
  await expect(handler()).rejects.toThrow("busy");
  expect(run.phase.S).toBe("archived");
  expect(client.deleteMatch).not.toHaveBeenCalled();
  await handler();
  expect(remove).toHaveBeenCalledTimes(2);
  expect(client.deleteMatch).toHaveBeenCalledTimes(1);
});

test("an open session first visible during cleanup is kept for recovery", async () => {
  const { run } = mockSeason([game("fixture")]);
  const remove = vi.fn();
  Object.assign(client.models, {
    MatchSession: {
      get: async () => ({ data: { id: "fixture", status: "live" } }),
      delete: remove,
    },
  });
  await expect(handler()).rejects.toThrow("full-time publication");
  expect(run.phase.S).toBe("archived");
  expect(remove).not.toHaveBeenCalled();
  expect(client.deleteMatch).not.toHaveBeenCalled();
});

test("an active reservation holds a due deletion even before fixture indexes are current", async () => {
  const { clubs, run, faults } = mockSeason();
  clubs.get("champion")!.activeMatchId = valueOf("game");
  faults.stale = true;
  Object.assign(client.models, {
    ProfileDeletionRun: { list: async () => ({ data: [{ managerProfileId: "champion" }] }) },
  });
  await expect(handler()).rejects.toThrow("live match");
  expect(run.phase.S).toBe("archived");
  expect(client.invoke).not.toHaveBeenCalled();
});

test("retirement, promotion, player links and training participants share one write", async () => {
  const { transactions, profiles, players: stored, bookings, clubs } = mockSeason();
  profiles[0].owner = "shortened";
  clubs.get("champion")!.owner = valueOf("champion::shortened");
  client.listInitialized.mockResolvedValue({ data: [profiles[0]] });
  const club = { managerProfileId: "champion", owner: "champion", updatedAt: "prior" };
  const players = [
    { id: "retire", status: "active", age: 36 },
    { id: "promote", status: "youth", age: 19 },
    {
      id: "stay",
      status: "active",
      age: 35,
      playerSynergies: { retire: 50, promote: 60 },
      lastTrainedSynergies: { retire: "2026-12-01T10:00:00Z" },
    },
  ];
  for (const p of players) {
    stored.set(p.id, {
      id: valueOf(p.id),
      managerProfileId: valueOf("champion"),
      owner: valueOf(p.id === "promote" ? "champion::youth" : "champion"),
      updatedAt: valueOf("prior"),
    });
  }
  bookings.set("drill", bookingRow("drill", 1, "champion::drill"));
  Object.assign(client.models, {
    Player: {
      listPlayersByManagerProfileId: async () => ({
        data: players.map((p) => ({ ...club, ...p })),
      }),
    },
    TrainingSchedule: {
      listTrainingSchedulesByManagerAndWeek: async ({
        weekNumber,
      }: {
        weekNumber: { eq?: number };
      }) => ({
        data: weekNumber.eq
          ? [{ ...club, id: "drill", weekNumber: 1, participantIds: ["stay", "retire"] }]
          : [],
      }),
    },
  });
  await handler();
  expect(transactions).toHaveLength(1);
  const items = transactions[0];
  const change = (id: string) => fields(items.find((item) => item.Update?.Key?.id.S === id)!);
  expect(items.some((item) => item.Delete?.Key?.id.S === "retire")).toBe(true);
  expect(change("stay").age.N).toBe("36");
  expect(change("stay").playerSynergies.M).toEqual({ promote: valueOf(60) });
  expect(change("stay").lastTrainedSynergies.M).toEqual({});
  expect(change("promote").status.S).toBe("active");
  expect(change("drill").participantIds.L).toEqual([valueOf("stay")]);
  expect(change("champion").lineupRevision.N).toBe("1");
  expect(change("champion").trainingRevision.S).toBeTruthy();
  expect(change("champion").playersRolledCount.N).toBe("2");
  const guards = Object.fromEntries(
    items.flatMap((item) => {
      const operation = item.Update ?? item.Delete;
      if (!operation) {
        return [];
      }
      expect(operation.ConditionExpression).toContain("#owner = :owner");
      if (operation.TableName !== "ManagerProfile") {
        expect(operation.ExpressionAttributeValues?.[":version"]).toEqual(valueOf("prior"));
        expect(operation.ExpressionAttributeValues?.[":club"]).toEqual(valueOf("champion"));
      }
      return [[operation.Key!.id.S, operation.ExpressionAttributeValues?.[":owner"]?.S]];
    }),
  );
  expect(guards).toEqual({
    champion: "champion::shortened",
    promote: "champion::youth",
    retire: "champion",
    stay: "champion",
    drill: "champion::drill",
  });
});

test("a missing roster page stops aging but an already empty roster can roll forward", async () => {
  const { clubs, profiles, run } = mockSeason();
  client.listInitialized.mockResolvedValue({ data: [profiles[0]] });
  Object.assign(client.models, { Player: { listPlayersByManagerProfileId: empty } });
  const club = clubs.get("champion")!;
  club.playersRolledCount = valueOf(1);
  await expect(handler()).rejects.toThrow("incomplete roster");
  expect(run.phase.S).toBe("cleaned");
  club.playersRolledCount = valueOf(0);
  await handler();
  expect(run.phase.S).toBe("completed");
});

test("a club initialized in the new season is not aged or drawn twice", async () => {
  const { profiles, transactions, fixtures } = mockSeason();
  Object.assign(profiles[0], { lastMonthlyRolloverMonth: "2027-01" });
  await handler();
  expect(transactions).toHaveLength(5);
  expect(
    [...fixtures.values()].some((f) => f.homeTeamId === "champion" || f.awayTeamId === "champion"),
  ).toBe(false);
});

test("an empty season still checks completion and does not lose a failed checkpoint", async () => {
  const { run, faults } = mockSeason();
  client.listInitialized.mockResolvedValue({ data: [] });
  faults.stop = "completed";
  await expect(handler()).rejects.toThrow("checkpoint failed");
  expect(run.phase.S).not.toBe("completed");
  faults.stop = "";
  await handler();
  expect(run.phase.S).toBe("completed");
});

function recoveryRequest() {
  const request = client.invoke.mock.calls[0][0].input;
  expect(request.FunctionName).toBe("recover");
  expect(request.InvocationType).toBe("RequestResponse");
  return JSON.parse(new TextDecoder().decode(request.Payload)) as unknown;
}

test.each(["league", "cup"])(
  "a scheduled %s blocks all changes, including due deletion, until its actual score arrives",
  async (type) => {
    const result = {
      ...game("last", type),
      homeTeamId: "runner",
      awayTeamId: "champion",
      homeScore: 15,
      awayScore: 0,
    };
    const { run, archives, updatePlayer, updateProfile, fixtures } = mockSeason(
      type === "league" ? [result] : [],
    );
    archives.delete("2026-12-level-1");
    const deletions = vi.fn(empty);
    Object.assign(client.models, { ProfileDeletionRun: { list: deletions } });
    seasonIndex([{ ...result, status: "scheduled" }]);
    await expect(handler()).rejects.toThrow("Waiting for previous-season");
    expect(recoveryRequest()).toEqual({ recoveryMonth: "2026-12", closeSessions: [] });
    expect(deletions).not.toHaveBeenCalled();
    expect(updatePlayer).not.toHaveBeenCalled();
    expect(updateProfile).not.toHaveBeenCalled();
    expect(archives.has("2026-12-level-1")).toBe(false);
    expect(client.deleteMatch).not.toHaveBeenCalled();
    expect(run.phase.S).toBe("started");
    expect(run.rolloverLeaseUntil.N).toBe("0");
    expect(fixtures.size).toBe(0);
    seasonIndex([result]);
    await handler();
    await handler();
    expect(run.phase.S).toBe("completed");
    expect(client.invoke).toHaveBeenCalledTimes(1);
    expect(client.deleteMatch).toHaveBeenCalledExactlyOnceWith({ id: "last" });
    const table = JSON.parse(String(archives.get("2026-12-level-1")));
    if (type === "league") {
      expect(table[0]).toMatchObject({ teamId: "runner", won: 1, played: 1, pointsFor: 15 });
      expect(updatePlayer).toHaveBeenCalledWith({ id: "runner", morale: 90 });
    } else {
      expect(table[0].played).toBe(0);
    }
  },
);

test.each(["league", "friendly", "challenge"])(
  "a %s draw remains a valid result at rollover",
  async (type) => {
    const draw = {
      ...game("level", type),
      homeTeamId: "runner",
      awayTeamId: "champion",
      homeScore: 10,
      awayScore: 10,
    };
    const { run, archives } = mockSeason(type === "league" ? [draw] : []);
    archives.delete("2026-12-level-1");
    seasonIndex([draw]);
    await handler();
    expect(run.phase.S).toBe("completed");
    if (type === "friendly") {
      // Friendly fixtures expire separately.
      expect(client.deleteMatch).not.toHaveBeenCalled();
    } else {
      expect(client.deleteMatch).toHaveBeenCalledExactlyOnceWith({ id: draw.id });
    }
  },
);

test("a tied Cup final blocks monthly cleanup until a deciding score is available", async () => {
  const { run } = mockSeason();
  const final = { ...game("cup-final", "cup"), cupRound: 4, homeScore: 10, awayScore: 10 };
  seasonIndex([final]);
  await expect(handler()).rejects.toThrow("deciding score");
  expect(run.phase.S).toBe("started");
  expect(client.deleteMatch).not.toHaveBeenCalled();
  expect(client.listInitialized).not.toHaveBeenCalled();
  seasonIndex([{ ...final, awayScore: 15 }]);
  await handler();
  expect(run.phase.S).toBe("completed");
  expect(client.deleteMatch).toHaveBeenCalledExactlyOnceWith({ id: final.id });
});

test.each(["league", "cup", "challenge", "friendly"])(
  "a %s without a valid score cannot be lost to cleanup",
  async (type) => {
    const { run, updatePlayer } = mockSeason();
    const invalid = game("broken", type);
    for (const awayScore of [null, undefined, -1, 1.5]) {
      client.listMatches.mockImplementation(async ({ competitionType }) => ({
        data: competitionType.eq === type ? [{ ...invalid, awayScore }] : [],
      }));
      await expect(handler()).rejects.toThrow("result is incomplete");
    }
    expect(client.invoke).not.toHaveBeenCalled();
    expect(client.listInitialized).not.toHaveBeenCalled();
    expect(client.deleteMatch).not.toHaveBeenCalled();
    expect(updatePlayer).not.toHaveBeenCalled();
    expect(run.phase.S).toBe("started");
  },
);

test("an interrupted full-time event holds a scored match and retries only unprocessed session keys", async () => {
  const { run } = mockSeason();
  const scored = game("final", "cup");
  seasonIndex([scored, game("second", "challenge")]);
  client.batch
    .mockResolvedValueOnce({
      UnprocessedKeys: { MatchSession: { Keys: [{ id: { S: "final" } }] } },
    })
    .mockResolvedValueOnce({
      Responses: { MatchSession: [{ id: { S: "final" }, status: { S: "live" } }] },
    });
  await expect(handler()).rejects.toThrow("full-time");
  expect(recoveryRequest()).toEqual({ recoveryMonth: "2026-12", closeSessions: ["final"] });
  expect(client.deleteMatch).not.toHaveBeenCalled();
  const request: BatchGetItemCommand = client.batch.mock.calls[1][0];
  expect(request.input.RequestItems?.MatchSession).toMatchObject({
    ConsistentRead: true,
    ProjectionExpression: "id, #status",
    Keys: [{ id: { S: "final" } }],
  });
  client.batch.mockResolvedValue({
    Responses: { MatchSession: [{ id: { S: "final" }, status: { S: "completed" } }] },
  });
  await handler();
  expect(run.phase.S).toBe("completed");
  expect(client.deleteMatch).toHaveBeenCalledTimes(2);
});

test("repeatedly unprocessed session keys and a failed recovery invocation leave the journal open", async () => {
  const { run } = mockSeason();
  seasonIndex([game("incomplete", "cup")]);
  client.batch.mockResolvedValue({
    UnprocessedKeys: { MatchSession: { Keys: [{ id: { S: "incomplete" } }] } },
  });
  await expect(handler()).rejects.toThrow("verify every");
  expect(client.batch).toHaveBeenCalledTimes(4);
  expect(client.invoke).not.toHaveBeenCalled();
  seasonIndex([{ ...game("incomplete", "cup"), status: "scheduled" }]);
  client.invoke.mockResolvedValueOnce({ StatusCode: 200, FunctionError: "Unhandled" });
  await expect(handler()).rejects.toThrow("recovery failed");
  expect(client.deleteMatch).not.toHaveBeenCalled();
  expect(run.phase.S).toBe("started");
});

test("a later page with a live game prevents archiving even the first page", async () => {
  const { faults, run } = mockSeason();
  faults.stale = true;
  client.listMatches
    .mockResolvedValueOnce({ data: [game("first")], nextToken: "more" })
    .mockResolvedValueOnce({ data: [{ ...game("live"), status: "live" }] });
  await expect(handler()).rejects.toThrow("Waiting for previous-season");
  expect(run.phase.S).toBe("started");
  expect(client.listInitialized).not.toHaveBeenCalled();
  expect(client.deleteMatch).not.toHaveBeenCalled();
});
test("a stale division index cannot omit the last result from the final table", async () => {
  const { archives, run } = mockSeason();
  archives.delete("2026-12-level-1");
  seasonIndex([game("last")]);
  await expect(handler()).rejects.toThrow("indexes disagree");
  expect(archives.has("2026-12-level-1")).toBe(false);
  expect(run.phase.S).toBe("started");
  expect(client.deleteMatch).not.toHaveBeenCalled();
});
test("a newly visible scheduled match at cleanup cannot be retired", async () => {
  const { run } = mockSeason();
  for (let i = 0; i < 4; i++) {
    client.listMatches.mockResolvedValueOnce({ data: [] });
  }
  client.listMatches.mockResolvedValueOnce({ data: [{ ...game("due"), status: "scheduled" }] });
  await expect(handler()).rejects.toThrow("incomplete");
  expect(client.deleteMatch).not.toHaveBeenCalled();
  expect(run.phase.S).toBe("archived");
});

test("a missing waiting match on a later pass is not mistaken for a finished season", async () => {
  const { run, updatePlayer } = mockSeason();
  const final = game("missing", "cup");
  seasonIndex([{ ...final, status: "scheduled" }]);
  await expect(handler()).rejects.toThrow("Waiting for previous-season");
  expect(run.waitingCounts.M?.cup.N).toBe("1");
  seasonIndex([]);
  await expect(handler()).rejects.toThrow("fixtures disappeared");
  expect(run.phase.S).toBe("started");
  expect(updatePlayer).not.toHaveBeenCalled();
  expect(client.deleteMatch).not.toHaveBeenCalled();
  seasonIndex([final]);
  await handler();
  expect(run.waitingCounts.M).toEqual({});
  expect(run.phase.S).toBe("completed");
});

test("a new championship score after a partial purge cannot be silently discarded on retry", async () => {
  const { run, faults } = mockSeason();
  faults.stop = "cleaned";
  await expect(handler()).rejects.toThrow("checkpoint failed");
  expect(run.phase.S).toBe("archived");
  const latest = { ...game("late"), updatedAt: "2027-01-01T00:02:00.000Z" };
  vi.setSystemTime(new Date("2027-01-01T00:10:00Z"));
  faults.stop = "";
  seasonIndex([latest]);
  await expect(handler()).rejects.toThrow("standings snapshot");
  expect(run.phase.S).toBe("archived");
  expect(client.deleteMatch).not.toHaveBeenCalled();
});

test("a stale pre-claim read cannot lose the previous worker's waiting counts", async () => {
  const { run } = mockSeason();
  client.read.mockResolvedValueOnce({ ...run });
  run.waitingCounts = { M: { cup: valueOf(1) } };
  await expect(handler()).rejects.toThrow("fixtures disappeared");
  expect(client.listInitialized).not.toHaveBeenCalled();
  expect(run.rolloverLeaseUntil.N).toBe("0");
  expect(run.phase.S).toBe("started");
});

test("a late result cannot bypass a partially archived division before the phase checkpoint", async () => {
  const latest = { ...game("late"), updatedAt: "2027-01-01T00:02:00.000Z" };
  const { run, archives, updatePlayer } = mockSeason([latest]);
  vi.setSystemTime(new Date("2027-01-01T00:10:00Z"));
  Object.assign(client.models, {
    SeasonArchive: {
      listArchivesByDivisionAndSeason: async () => ({
        data: [
          {
            id: "2026-12-level-1",
            seasonMonth: "2026-12",
            division: 1,
            standings: archives.get("2026-12-level-1"),
            createdAt: "2027-01-01T00:01:00.000Z",
          },
        ],
      }),
    },
  });
  await expect(handler()).rejects.toThrow("standings snapshot");
  expect(run.phase.S).toBe("started");
  expect(client.deleteMatch).not.toHaveBeenCalled();
  expect(updatePlayer).not.toHaveBeenCalled();
});

test.each([false, true])(
  "due removal preserves a 15–0 win, history and bonus across retry %s",
  async (interrupt) => {
    const { models, archives, profiles, clubs, updatePlayer, run, fixtures, updateProfile } =
      mockSeason([
        {
          ...game("last"),
          homeTeamId: "runner",
          awayTeamId: "fourth",
          homeScore: 15,
          awayScore: 0,
        },
        {
          ...game("other"),
          homeTeamId: "bronze",
          awayTeamId: "champion",
          homeScore: 5,
          awayScore: 0,
        },
      ]);
    archives.delete("2026-12-level-1");
    Object.assign(
      profiles.find((p) => p.id === "fourth")!,
      { deletionDate: "2027-01-01" },
    );
    let removed = false;
    Object.assign(models.ManagerProfile, {
      listManagersByPartitionAndDeletionDate: async () => ({
        data: removed ? [] : [{ id: "fourth" }],
      }),
    });
    const history = vi.fn(save);
    Object.assign(models.MatchHistory, { create: history });
    client.invoke.mockImplementationOnce(async () => {
      expect(run.phase.S).toBe("archived");
      expect(history).toHaveBeenCalledWith(
        expect.objectContaining({ id: "runner::last", teamScore: 15, opponentScore: 0 }),
      );
      expect(fixtures.size).toBe(0);
      profiles.splice(
        profiles.findIndex((p) => p.id === "fourth"),
        1,
      );
      clubs.delete("fourth");
      seasonIndex([]);
      Object.assign(models.Match, { listMatchesBySeasonDivisionAndCompetition: empty });
      removed = true;
      if (interrupt) {
        throw new Error("lost deletion response");
      }
      return { StatusCode: 200, Payload: new TextEncoder().encode(JSON.stringify("completed")) };
    });
    if (interrupt) {
      await expect(handler()).rejects.toThrow("lost deletion response");
      expect(fixtures.size).toBe(0);
    }
    await handler();
    expect(client.invoke).toHaveBeenCalledTimes(1);
    const table = JSON.parse(String(archives.get("2026-12-level-1")));
    expect(table[0]).toMatchObject({
      teamId: "runner",
      played: 1,
      won: 1,
      tablePoints: 4,
      rank: 1,
    });
    expect(updatePlayer).toHaveBeenCalledWith({ id: "runner", morale: 90 });
    expect(updateProfile.mock.calls.some(([p]) => p.id === "fourth")).toBe(false);
    expect(
      [...fixtures.values()].some((f) => f.homeTeamId === "fourth" || f.awayTeamId === "fourth"),
    ).toBe(false);
    expect(run.phase.S).toBe("completed");
  },
);

test("a retired bot's game still scores for its opponent without crediting its successor", async () => {
  const { archives, updatePlayer } = mockSeason([
    { ...game("bot"), homeTeamId: "retired", awayTeamId: "runner" },
  ]);
  archives.delete("2026-12-level-1");
  await handler();
  const rows = JSON.parse(String(archives.get("2026-12-level-1")));
  expect(rows[0]).toMatchObject({ teamId: "runner", rank: 1, played: 1, won: 1, tablePoints: 4 });
  expect(updatePlayer).toHaveBeenCalledWith({ id: "runner", morale: 90 });
});

test.each(["exact", "changed", "invalid"])(
  "reuse only verified Championship totals at rollover (%s)",
  async (mode) => {
    const result = {
      ...game("result"),
      competitionType: "league",
      status: "completed",
      homeTeamId: "runner",
      awayTeamId: "champion",
    } as const;
    const { models, archives, snapshots } = mockSeason([result]);
    archives.delete("2026-12-level-1");
    const lookup = vi.spyOn(models.Match, "listMatchesBySeasonDivisionAndCompetition");
    const source = mode === "changed" ? { ...result, homeScore: 25 } : result;
    const rows = buildLeagueStandings(
      "2026-12",
      1,
      ["runner", "champion"].map((id) => ({ id, name: "previous", isBot: false })),
      [source],
    );
    snapshots.set(snapshotKey("2026-12", 1), {
      month: valueOf("2026-12"),
      phase: valueOf("standings"),
      inputVersion: valueOf(divisionVersion([fixtureVersion(source)])),
      totals: valueOf(mode === "invalid" ? "[" : prepareTotals(rows)),
    });
    await handler();
    expect(
      lookup.mock.calls.some(([query]) => query.divisionCompetitionType.eq.division === 1),
    ).toBe(mode !== "exact");
    expect(JSON.parse(String(archives.get("2026-12-level-1")))[0]).toMatchObject({
      teamId: "champion",
      teamName: "champion",
      rank: 1,
      played: 1,
      won: 1,
    });
  },
);
test("cup-only robots never receive a Championship place in the archive", async () => {
  const { models, archives } = mockSeason();
  archives.delete("2026-12-level-1");
  Object.assign(models.BotTeam, {
    delete: getById,
    listBotsBySeasonAndDivision: async ({ division }: { division?: { eq: number } }) => ({
      data:
        division?.eq === 1
          ? [
              { id: "2026-12-cup-1-bot-4", name: "Cup only" },
              { id: "league-bot", name: "League robot" },
            ]
          : [],
    }),
  });
  await handler();
  expect(archives.get("2026-12-level-1")).toContain("League robot");
  expect(archives.get("2026-12-level-1")).not.toContain("Cup only");
});

test.each(["fixtures", "prepared totals"])(
  "final places and morale match the live table for an exact tie using %s",
  async (source) => {
    const ids = ["runner", "fourth", "champion", "bronze"];
    const teams = ids.map((id) => ({ id, name: id, isBot: false }));
    const games = [0, 2].map((i) => ({
      ...game("draw-" + i),
      competitionType: "league" as const,
      status: "completed" as const,
      homeTeamId: ids[i],
      awayTeamId: ids[i + 1],
      homeTeamName: ids[i],
      awayTeamName: ids[i + 1],
      homeScore: 5,
      awayScore: 5,
    }));
    const live = buildLeagueStandings("2026-12", 1, teams, games);
    const { archives, updatePlayer, snapshots } = mockSeason([...games].reverse());
    archives.delete("2026-12-level-1");
    if (source === "prepared totals") {
      snapshots.set(snapshotKey("2026-12", 1), {
        month: valueOf("2026-12"),
        phase: valueOf("standings"),
        inputVersion: valueOf(divisionVersion(games.map(fixtureVersion))),
        totals: valueOf(prepareTotals([...live].reverse())),
      });
    }
    await handler();
    expect(JSON.parse(String(archives.get("2026-12-level-1")))).toEqual(live);
    const resets = new Map(updatePlayer.mock.calls.map(([p]) => [p.id, p.morale]));
    for (const row of live) {
      expect(resets.get(row.teamId)).toBe([90, 85, 80, 75][row.rank - 1]);
    }
  },
);

function bookingRow(id: string, week: number, owner?: string): Row {
  return {
    id: valueOf(id),
    managerProfileId: valueOf("champion"),
    weekNumber: valueOf(week),
    ...(owner !== undefined && { owner: valueOf(owner) }),
    updatedAt: valueOf("prior"),
  };
}

test("plain managers roll combined player owners even when AppSync exposes only aliases", async () => {
  const { players, profiles, transactions } = mockSeason();
  client.listInitialized.mockResolvedValue({ data: [{ ...profiles[0], owner: null }] });
  players.get("champion")!.owner = valueOf("champion::alias");
  await handler();
  const update = transactions[0].find((x) => x.Update?.TableName === "Player")?.Update;
  expect(update?.ExpressionAttributeValues?.[":owner"]).toEqual(valueOf("champion::alias"));
  const request = client.playersBatch.mock.calls[0][0].input.RequestItems?.Player;
  expect(request?.ConsistentRead).toBe(true);
  expect(Object.values(request?.ExpressionAttributeNames ?? {})).toEqual([
    "id",
    "owner",
    "managerProfileId",
    "updatedAt",
  ]);
});

test.each(["other::champion", "champion::", "champion::name::other", "", undefined])(
  "a malformed or unrelated stored manager %s blocks rollover and final retries",
  async (owner) => {
    const { clubs, run, profiles, updateProfile } = mockSeason();
    client.listInitialized.mockResolvedValue({ data: [profiles[0]] });
    clubs.get("champion")!.owner = valueOf(owner);
    await expect(beginRoster({ id: "champion" }, "2027-01")).rejects.toThrow("Club changed");
    await expect(handler()).rejects.toThrow("another club");
    run.phase = valueOf("cup-fixtures");
    await expect(handler()).rejects.toThrow("another club");
    expect(updateProfile).not.toHaveBeenCalled();
  },
);

test.each([
  ["owner", "other::champion"],
  ["owner", "champion::"],
  ["managerProfileId", "other"],
  ["updatedAt", "new"],
])("a changed player %s blocks aging and schedule cleanup", async (field, value) => {
  const { players, profiles, transactions } = mockSeason();
  client.listInitialized.mockResolvedValue({ data: [profiles[0]] });
  players.get("champion-youth")![field] = valueOf(value);
  await expect(handler()).rejects.toThrow(/another club|verify|updated elsewhere/);
  expect(transactions).toHaveLength(0);
});

test("index, division and completion updates check the exact stored owner", async () => {
  const { clubs } = mockSeason();
  clubs.get("champion")!.owner = valueOf("champion::alias");
  await updateMonthlyProfile("champion", { squadState: "active" });
  await updateMonthlyProfile("champion", {
    division: 2,
    previousDivision: 1,
    previousDivisionSeasonMonth: "2027-01",
  });
  await updateMonthlyProfile("champion", { lastMonthlyRolloverMonth: "2027-01" });
  for (const [items] of client.commit.mock.calls) {
    expect(items[0].Update).toMatchObject({
      ConditionExpression: "#owner = :owner",
      ExpressionAttributeValues: { ":owner": valueOf("champion::alias") },
    });
    expect(fields(items[0])).not.toHaveProperty("owner");
  }
});

const monthlyManager = { id: "champion", owner: "champion::manager", week: 3 };
function indexed(id: string, weekNumber: number) {
  return { id, managerProfileId: "champion", weekNumber, updatedAt: "prior" };
}

test("obsolete weekly copies and old bookings recheck the manager week and their own version on delete", async () => {
  const { bookings, transactions } = mockSeason();
  const future = indexed("weekly-champion-4-copy", 4);
  bookings.set(future.id, bookingRow(future.id, 4));
  bookings.set("old", bookingRow("old", 2, "champion::booking"));
  await removeObsoleteBooking(monthlyManager, indexed("old", 2), "lt");
  await removeObsoleteBooking(monthlyManager, future, "gt");
  bookings.delete(future.id);
  await removeObsoleteBooking(monthlyManager, future, "gt");
  expect(transactions).toHaveLength(2);
  for (const [, manager, booking] of transactions) {
    expect(manager.ConditionCheck?.ConditionExpression).toContain("currentWeek = :week");
    expect(manager.ConditionCheck?.ExpressionAttributeValues).toMatchObject({
      ":week": valueOf(3),
      ":owner": valueOf("champion::manager"),
    });
    expect(booking.Delete?.ConditionExpression).toContain(
      "weekNumber = :week AND updatedAt = :version",
    );
    expect(booking.Delete?.ExpressionAttributeValues?.[":version"]).toEqual(valueOf("prior"));
  }
  expect(transactions[0][2].Delete?.ExpressionAttributeValues).toMatchObject({
    ":week": valueOf(2),
    ":owner": valueOf("champion::booking"),
  });
  expect(transactions[1][2].Delete?.ConditionExpression).toContain("attribute_not_exists(#owner)");
  expect(transactions[1][2].Delete?.ExpressionAttributeValues).not.toHaveProperty(":owner");
});

test.each<Row>([
  { owner: valueOf("other::champion") },
  { owner: valueOf("champion::") },
  { owner: valueOf(null) },
  { managerProfileId: valueOf("other") },
  { id: valueOf("other") },
  { weekNumber: valueOf(3) },
  { updatedAt: valueOf("stale") },
  { cleanupStartedAt: valueOf("started") },
])("expiry, roster and delete reject conflicting booking fields %j", async (conflict) => {
  const { bookings, profiles, transactions } = mockSeason();
  client.listInitialized.mockResolvedValue({ data: [profiles[0]] });
  const row = indexed("booking", 1);
  bookings.set(row.id, { ...bookingRow(row.id, 1, "champion"), ...conflict });
  Object.assign(client.models, {
    TrainingSchedule: { listTrainingSchedulesByManagerAndWeek: async () => ({ data: [row] }) },
  });
  await expect(removeObsoleteBooking(monthlyManager, row, "lt")).rejects.toThrow();
  await expect(backfillScheduleExpiry(row, 123)).rejects.toThrow();
  expect(client.commit).not.toHaveBeenCalled();
  await expect(handler()).rejects.toThrow("updated elsewhere");
  expect(transactions).toHaveLength(0);
});

test("expiry backfill binds the exact booking identity and version", async () => {
  const { bookings } = mockSeason();
  bookings.set("booking", bookingRow("booking", 1, "champion::alias"));
  await backfillScheduleExpiry(indexed("booking", 1), 123);
  const item = client.commit.mock.calls[0][0][0];
  expect(item.Update.ExpressionAttributeValues).toMatchObject({
    ":week": valueOf(1),
    ":club": valueOf("champion"),
    ":owner": valueOf("champion::alias"),
    ":version": valueOf("prior"),
  });
  expect(fields(item).expiresAt).toEqual(valueOf(123));
});

test("only legacy weekly keys may lack owners and future cleanup never removes a regular booking", async () => {
  const { bookings } = mockSeason();
  bookings.set("regular", bookingRow("regular", 2));
  await expect(
    removeObsoleteBooking(monthlyManager, indexed("regular", 2), "lt"),
  ).rejects.toThrow();
  await expect(
    removeObsoleteBooking(monthlyManager, indexed("regular", 4), "gt"),
  ).rejects.toThrow();
  await expect(
    removeObsoleteBooking(monthlyManager, indexed("weekly-champion-3-x", 3), "lt"),
  ).rejects.toThrow();
  await expect(
    removeObsoleteBooking(monthlyManager, indexed("weekly-champion-5-x", 4), "gt"),
  ).rejects.toThrow();
  expect(client.commit).not.toHaveBeenCalled();
});
