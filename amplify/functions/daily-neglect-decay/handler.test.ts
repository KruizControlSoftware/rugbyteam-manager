import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import type { TransactWriteItem } from "@aws-sdk/client-dynamodb";
import { handler } from "./handler";

const db = vi.hoisted(() => ({
  manager: vi.fn(),
  profiles: vi.fn(),
  deletion: vi.fn(),
  players: vi.fn(),
  options: vi.fn(),
  schedules: vi.fn(),
  home: vi.fn(),
  away: vi.fn(),
  match: vi.fn(),
  journals: vi.fn(),
  get: vi.fn(),
  read: vi.fn(),
  commit: vi.fn<(items: Array<TransactWriteItem>) => Promise<void>>(),
}));
vi.mock(import("../shared/onboarding-store"), async (original) => ({
  ...(await original()),
  commit: db.commit,
  read: db.read,
}));
vi.mock("aws-amplify", () => ({ Amplify: { configure: vi.fn() } }));
vi.mock("@aws-amplify/backend/function/runtime", () => ({
  getAmplifyDataClientConfig: async () => ({}),
}));
vi.mock("$amplify/env/daily-neglect-decay", () => ({ env: {} }));
vi.mock("aws-amplify/data", () => ({
  generateClient: () => ({
    models: {
      ManagerProfile: { get: db.manager, list: db.profiles },
      ProfileDeletionRun: { get: db.deletion },
      DailySettlement: { get: db.get, listDailySettlementsByStatusAndDate: db.journals },
      Player: { listPlayersByManagerProfileId: db.players },
      TrainingOption: { listTrainingOptionsByManagerProfileId: db.options },
      TrainingSchedule: { listTrainingSchedulesByManagerAndWeek: db.schedules },
      Match: {
        get: db.match,
        listMatchesByHomeTeamAndDate: db.home,
        listMatchesByAwayTeamAndDate: db.away,
      },
    },
  }),
}));

const date = "2026-12-23";
const now = date + "T23:59:00.000Z";
const manager = {
  id: "club",
  owner: "user",
  isSquadInitialized: true,
  currentWeek: 4,
  updatedAt: now,
  scrumCohesion: 70,
};
const event = { managerProfileId: "club", trigger: "eod" } as const;
const journal = {
  managerProfileId: "club",
  gmtDate: date,
  id: "club-" + date,
  status: "planned",
  updatedAt: now,
  plan: { kind: "atomic", at: now, week: 4 },
};
const row = { managerProfileId: "club", owner: "user", updatedAt: now };
const player = { ...row, id: "player", status: "active", energy: 30, morale: 75, constitution: 60 };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(now));
  for (const model of [
    "Player",
    "ManagerProfile",
    "TrainingSchedule",
    "ProfileDeletionRun",
    "DailySettlement",
  ]) {
    vi.stubEnv("ONBOARDING_" + model, model);
  }
  for (const list of [db.options, db.schedules, db.home, db.away, db.profiles, db.journals]) {
    list.mockResolvedValue({ data: [] });
  }
  db.manager.mockResolvedValue({ data: manager });
  db.players.mockResolvedValue({ data: [player] });
  db.get.mockResolvedValue({ data: null });
  db.deletion.mockResolvedValue({ data: null });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

test.each([
  { lastProcessedGmtDate: "2026-12-24" },
  { lastProcessedGmtDate: date },
  { lastMonthlyRolloverMonth: "2027-01" },
])("only closes superseded journals for %j", async (marker) => {
  db.manager.mockResolvedValue({ data: { ...manager, ...marker } });
  db.journals
    .mockResolvedValueOnce({ data: [], nextToken: "pending" })
    .mockResolvedValueOnce({ data: [journal] });
  db.get.mockResolvedValue({
    data: { ...journal, plan: { profileUpdate: { scrumCohesion: 41 } } },
  });
  await handler();
  expect(db.journals).toHaveBeenCalledTimes(2);
  expect(db.players).not.toHaveBeenCalled();
  const items = db.commit.mock.calls[0][0];
  expect(items.filter((i) => i.Update).map((i) => i.Update?.TableName)).toEqual([
    "DailySettlement",
  ]);
  expect(items[1].ConditionCheck?.ConditionExpression).toContain("updatedAt = :version");
});

test("reserves the day and commits all pages of daily effects with the completion marker", async () => {
  db.profiles
    .mockResolvedValueOnce({ data: [], nextToken: "more" })
    .mockResolvedValueOnce({ data: [manager] });
  db.players
    .mockResolvedValueOnce({ data: [player], nextToken: "second" })
    .mockResolvedValueOnce({ data: [{ ...player, id: "second" }] });
  db.schedules.mockResolvedValueOnce({ data: [], nextToken: "s" }).mockResolvedValueOnce({
    data: [
      {
        ...row,
        id: "training",
        trainingOptionId: "option",
        startDay: 3,
        weekNumber: 4,
        durationDays: 1,
        participantIds: ["player"],
      },
    ],
  });
  db.options.mockResolvedValueOnce({ data: [], nextToken: "o" }).mockResolvedValueOnce({
    data: [{ ...row, id: "option", playerBenefit: { energyCost: 5 }, durationDays: 1 }],
  });
  await handler();
  expect(db.profiles).toHaveBeenCalledTimes(2);
  expect(db.schedules).toHaveBeenLastCalledWith({
    managerProfileId: "club",
    weekNumber: { eq: 4 },
    nextToken: "s",
  });
  expect(db.options).toHaveBeenCalledTimes(2);
  expect(db.commit).toHaveBeenCalledTimes(2);
  expect(db.commit.mock.calls[0][0][2].Put?.ConditionExpression).toBe("attribute_not_exists(id)");
  const items = db.commit.mock.calls[1][0];
  expect(items.map((i) => i.Update?.TableName ?? i.ConditionCheck?.TableName)).toEqual([
    "ProfileDeletionRun",
    "Player",
    "Player",
    "TrainingSchedule",
    "ManagerProfile",
    "DailySettlement",
  ]);
  expect(items[3].Update?.ConditionExpression).toContain("attribute_not_exists(cleanupStartedAt)");
  expect(items[4].Update?.ConditionExpression).toContain("lastProcessedGmtDate");
  expect(items[5].Update?.ExpressionAttributeValues?.[":completed"]).toEqual({ S: "completed" });
});

test("settlement reads the committed keys and guards the week even when the index is empty", async () => {
  db.get.mockResolvedValue({ data: journal });
  db.manager.mockResolvedValue({ data: { ...manager, trainingRevision: "latest" } });
  db.read
    .mockResolvedValueOnce({
      id: { S: "club" },
      owner: { S: "user" },
      isSquadInitialized: { BOOL: true },
      currentWeek: { N: "4" },
      trainingRevision: { S: "latest" },
      trainingScheduleIds: { L: [{ S: "booking" }] },
    })
    .mockResolvedValueOnce({
      id: { S: "booking" },
      managerProfileId: { S: "club" },
      owner: { S: "user" },
      updatedAt: { S: now },
      weekNumber: { N: "4" },
      startDay: { N: "3" },
      durationDays: { N: "1" },
      laneIndex: { N: "0" },
      trainingLanes: { N: "1" },
      participantIds: { L: [{ S: "player" }] },
      trainingOptionId: { S: "option" },
      exerciseName: { S: "Drill" },
    });
  db.options.mockResolvedValue({
    data: [{ ...row, id: "option", playerBenefit: { energyCost: 5 }, durationDays: 1 }],
  });
  await handler(event);
  expect(db.schedules).not.toHaveBeenCalled();
  const items = db.commit.mock.calls[0][0];
  const guard = items.find((i) => i.Update?.TableName === "ManagerProfile")?.Update;
  expect(guard?.ConditionExpression).toContain("trainingRevision = :training");
  expect(guard?.ExpressionAttributeValues?.[":training"]).toEqual({ S: "latest" });
  expect(items.find((i) => i.Update?.TableName === "TrainingSchedule")?.Update?.Key).toEqual({
    id: { S: "booking" },
  });
});

test("a partially applied legacy plan reuses its absolute values without adding recovery twice", async () => {
  const plan = {
    playerUpdates: [
      {
        id: player.id,
        constitution: 60,
        strength: 50,
        speed: 50,
        agility: 50,
        stamina: 50,
        handling: 50,
        tackling: 50,
        rucking: 50,
        kicking: 50,
        vision: 50,
        composure: 50,
        discipline: 50,
        aggression: 50,
        energy: 48,
        morale: 75,
        managerAttunement: 50,
        playerSynergies: "{}",
        lastTrainedAttributes: "{}",
        lastTrainedSynergies: "{}",
      },
    ],
    scheduleUpdates: [],
    profileUpdate: {
      scrumCohesion: 70,
      lineoutSynchronisation: 40,
      halfbackLink: 40,
      defensiveLineChemistry: 40,
      setPieceRoutines: 40,
      phasePlayStructure: 40,
      lastTrainedSkills: "{}",
      lastProcessedGmtDate: date,
      lastDecayCheckedGmtDate: date,
    },
  };
  db.players.mockResolvedValue({ data: [{ ...player, energy: 48 }] });
  db.get.mockResolvedValue({ data: { ...journal, plan: JSON.stringify(plan) } });
  await handler(event);
  expect(db.commit).toHaveBeenCalledTimes(1);
  const update = db.commit.mock.calls[0][0][1].Update;
  const field = Object.entries(update?.ExpressionAttributeNames ?? {}).find(
    ([, v]) => v === "energy",
  );
  expect(update?.ExpressionAttributeValues?.[":v" + field?.[0].slice(2)]).toEqual({ N: "48" });
  expect(db.options).not.toHaveBeenCalled();
});

test("redelivery after midnight still settles the original GMT date", async () => {
  vi.setSystemTime(new Date("2026-12-24T00:01:00Z"));
  db.profiles.mockResolvedValue({ data: [manager] });
  await handler({ time: now });
  expect(db.commit.mock.calls[0][0][2].Put?.Item?.gmtDate).toEqual({ S: date });
  expect(db.commit.mock.calls[1][0].at(-1)?.Update?.ExpressionAttributeValues?.[":day"]).toEqual({
    S: date,
  });
});

test("one failed journal blocks later days for that club but lets other clubs finish", async () => {
  db.journals.mockResolvedValue({ data: [{ managerProfileId: "other", gmtDate: "2026-12-22" }] });
  db.get.mockRejectedValueOnce(new Error("unavailable"));
  db.profiles.mockResolvedValue({ data: [{ id: "other" }, manager] });
  await expect(handler()).rejects.toThrow("failed for 1 club");
  expect(db.get).toHaveBeenCalledTimes(2);
  expect(db.get).toHaveBeenLastCalledWith({ id: journal.id });
  expect(db.commit).toHaveBeenCalledTimes(2);
});

test("a failed journal read or repeated continuation token stops an incomplete settlement", async () => {
  db.get.mockResolvedValueOnce({ data: null, errors: [{ message: "journal unavailable" }] });
  await expect(handler(event)).rejects.toThrow("journal unavailable");
  db.home.mockResolvedValue({ data: [], nextToken: "loop" });
  await expect(handler(event)).rejects.toThrow("repeated continuation");
  expect(db.commit).not.toHaveBeenCalled();
});

test("a later fixture page prevents end-of-day settlement", async () => {
  db.away
    .mockResolvedValueOnce({ data: [], nextToken: "next" })
    .mockResolvedValueOnce({ data: [{ awayTeamId: "club" }] });
  await handler(event);
  expect(db.away).toHaveBeenCalledTimes(2);
  expect(db.commit).not.toHaveBeenCalled();
});

test("concurrent completion is recovered without another write", async () => {
  db.get.mockResolvedValue({ data: journal });
  db.commit.mockRejectedValueOnce(new Error("lost acknowledgement"));
  db.read.mockResolvedValue({ status: { S: "completed" } });
  await handler(event);
  expect(db.commit).toHaveBeenCalledTimes(1);
});

test("a rejected snapshot reloads inputs and stops if a newer day has won", async () => {
  db.get.mockResolvedValue({ data: journal });
  db.manager
    .mockResolvedValueOnce({ data: manager })
    .mockResolvedValueOnce({ data: { ...manager, lastProcessedGmtDate: "2026-12-24" } });
  db.commit.mockRejectedValueOnce(
    Object.assign(new Error("changed"), { name: "TransactionCanceledException" }),
  );
  await handler(event);
  expect(db.commit).toHaveBeenCalledTimes(2);
  expect(db.commit.mock.calls[1][0].filter((i) => i.Update)).toHaveLength(1);
  expect(db.players).toHaveBeenCalledTimes(1);
});

test("retries keep the original training week and never restore a deleted schedule", async () => {
  db.manager.mockResolvedValue({ data: { ...manager, currentWeek: 5 } });
  db.get.mockResolvedValue({ data: journal });
  db.schedules.mockResolvedValue({
    data: [{ ...row, id: "removing", cleanupStartedAt: now, weekNumber: 4 }],
  });
  await handler(event);
  expect(db.schedules).toHaveBeenCalledWith(expect.objectContaining({ weekNumber: { eq: 4 } }));
  expect(db.commit.mock.calls[0][0].some((i) => i.Update?.TableName === "TrainingSchedule")).toBe(
    false,
  );
});

test("deletion and completed journals prevent any new writes", async () => {
  db.deletion.mockResolvedValueOnce({ data: { id: "club" } });
  await handler(event);
  db.get.mockResolvedValueOnce({ data: { ...journal, status: "completed" } });
  await handler(event);
  expect(db.commit).not.toHaveBeenCalled();
});

test.each([
  ["pre-match", "scheduled", "16:00"],
  ["post-match", "completed", "15:00"],
] as const)("preserves the %s settlement trigger", async (trigger, status, matchTimeGmt) => {
  db.match.mockResolvedValue({
    data: {
      homeTeamId: "club",
      competitionType: "league",
      matchDateGmt: date,
      status,
      matchTimeGmt,
    },
  });
  await handler({ ...event, trigger, matchId: "fixture" });
  expect(db.commit).toHaveBeenCalledTimes(2);
  await expect(
    handler({
      ...event,
      trigger: trigger === "pre-match" ? "post-match" : "pre-match",
      matchId: "fixture",
    }),
  ).rejects.toThrow("matching fixture");
  expect(db.commit).toHaveBeenCalledTimes(2);
});

const lateMatch = {
  id: "fixture",
  homeTeamId: "opponent",
  awayTeamId: manager.id,
  competitionType: "friendly",
  matchDateGmt: date,
  matchTimeGmt: "16:00",
  status: "live",
};
const kickoff = { ...event, trigger: "pre-match", matchId: lateMatch.id } as const;

const scheduledMatch = {
  ...lateMatch,
  status: "scheduled",
  competitionType: "league",
  matchTimeGmt: "23:00",
};

test.each(["league", "cup"])(
  "an overdue %s settles the stored day without consuming today's settlement",
  async (competitionType) => {
    vi.setSystemTime(new Date("2026-12-24T00:01:00Z"));
    db.match.mockResolvedValue({ data: { ...scheduledMatch, competitionType } });
    db.players.mockResolvedValue({ data: [{ ...player, lineupSlot: 1 }] });
    await handler({ ...kickoff, time: "2026-12-25T18:00:00Z" });
    const saved = db.commit.mock.calls[0][0][2].Put?.Item;
    expect(saved?.id).toEqual({ S: journal.id });
    expect(saved?.plan.M?.at).toEqual({ S: date + "T23:00:00.000Z" });
    expect(saved?.plan.M?.matchDay).toEqual({ BOOL: true });
    expect(playerEnergy(1)).toBe("42");
    db.get.mockResolvedValueOnce({ data: { ...journal, status: "completed" } });
    await handler(kickoff);
    expect(db.commit).toHaveBeenCalledTimes(2);
    vi.setSystemTime(new Date("2026-12-24T23:59:00Z"));
    db.manager.mockResolvedValue({ data: { ...manager, lastProcessedGmtDate: date } });
    await handler(event);
    expect(db.commit.mock.calls[2][0][2].Put?.Item?.gmtDate).toEqual({ S: "2026-12-24" });
    expect(db.commit).toHaveBeenCalledTimes(4);
  },
);

test("the first delayed settlement after Monday uses the original training week", async () => {
  vi.setSystemTime(new Date("2026-12-28T01:00:00Z"));
  db.match.mockResolvedValue({ data: { ...scheduledMatch, matchDateGmt: "2026-12-25" } });
  db.manager.mockResolvedValue({ data: { ...manager, currentWeek: 5 } });
  db.read.mockResolvedValue({
    updatedAt: { S: manager.updatedAt },
    currentWeek: { N: "5" },
    lastTrainingWeekStart: { S: "2026-12-28" },
  });
  db.schedules.mockResolvedValue({
    data: [4, 5].map((weekNumber) => ({
      ...row,
      id: "drill-" + weekNumber,
      trainingOptionId: "option",
      startDay: 5,
      weekNumber,
      durationDays: 1,
      participantIds: [player.id],
    })),
  });
  db.options.mockResolvedValue({
    data: [{ ...row, id: "option", playerBenefit: { energyCost: 5 }, durationDays: 1 }],
  });
  await handler(kickoff);
  expect(db.commit.mock.calls[0][0][2].Put?.Item?.plan.M?.week).toEqual({ N: "4" });
  expect(db.schedules).toHaveBeenCalledWith(expect.objectContaining({ weekNumber: { eq: 4 } }));
  const updates = db.commit.mock.calls[1][0].flatMap((op) =>
    op.Update?.TableName === "TrainingSchedule" ? [op.Update.Key?.id.S] : [],
  );
  expect(updates).toEqual(["drill-4"]);
  expect(playerEnergy(1)).toBe("37");
});

test("a stale profile during weekly rollover is reloaded before reserving the day", async () => {
  vi.setSystemTime(new Date("2026-12-28T01:00:00Z"));
  db.match.mockResolvedValue({ data: scheduledMatch });
  db.read.mockResolvedValueOnce({
    updatedAt: { S: "newer" },
    currentWeek: { N: "5" },
    lastTrainingWeekStart: { S: "2026-12-28" },
  });
  db.manager.mockResolvedValueOnce({ data: manager }).mockResolvedValue({
    data: { ...manager, lastProcessedGmtDate: "2026-12-27" },
  });
  await handler(kickoff);
  expect(db.manager).toHaveBeenCalledTimes(2);
  expect(db.commit).not.toHaveBeenCalled();
});

test.each([
  { lastProcessedGmtDate: date },
  { lastProcessedGmtDate: "2026-12-24" },
  { lastMonthlyRolloverMonth: "2027-01" },
  { deletionDate: "2027-02-01" },
])("an overdue fixture does not replay a superseded or ineligible manager %j", async (changes) => {
  vi.setSystemTime(new Date("2026-12-24T01:00:00Z"));
  db.match.mockResolvedValue({ data: scheduledMatch });
  db.manager.mockResolvedValue({ data: { ...manager, ...changes } });
  await handler(kickoff);
  expect(db.players).not.toHaveBeenCalled();
  expect(db.commit).not.toHaveBeenCalled();
});

test.each([
  { matchDateGmt: "2026-12-25" },
  { matchDateGmt: "2026-12-24", matchTimeGmt: "18:00" },
  { matchTimeGmt: "15:00" },
  { matchTimeGmt: "24:00" },
  { status: "live" },
  { status: "completed" },
  { competitionType: "friendly" },
  { competitionType: "challenge" },
  { awayTeamId: "not-participating" },
  { awayIsBot: true },
])("a pre-match recovery requires a due scheduled fixture %j", async (changes) => {
  vi.setSystemTime(new Date("2026-12-24T17:00:00Z"));
  db.match.mockResolvedValue({ data: { ...scheduledMatch, ...changes } });
  await expect(handler(kickoff)).rejects.toThrow("matching fixture");
  expect(db.get).not.toHaveBeenCalled();
  expect(db.commit).not.toHaveBeenCalled();
});

function playerEnergy(transaction: number, id = "player") {
  const update = db.commit.mock.calls[transaction][0].find(
    (item) => item.Update?.TableName === "Player" && item.Update.Key?.id.S === id,
  )?.Update;
  const name = Object.entries(update?.ExpressionAttributeNames ?? {}).find(
    ([, field]) => field === "energy",
  )?.[0];
  return update?.ExpressionAttributeValues?.[name?.replace("#c", ":v") ?? ""]?.N;
}

test.each([
  ["friendly", date, "16:00"],
  ["challenge", "2026-12-27", "23:59"],
])(
  "settles a live %s from the verified match even before the indexes update",
  async (competitionType, day, time) => {
    vi.setSystemTime(new Date(day + "T" + time + ":10Z"));
    db.match.mockResolvedValue({
      data: { ...lateMatch, competitionType, matchDateGmt: day, matchTimeGmt: time },
    });
    db.players.mockResolvedValue({ data: [{ ...player, lineupSlot: 1 }] });
    await handler(kickoff);
    expect(db.commit).toHaveBeenCalledTimes(2);
    const saved = db.commit.mock.calls[0][0][2].Put?.Item;
    expect(saved?.id).toEqual({ S: "club-" + day });
    expect(saved?.plan.M?.matchDay).toEqual({ BOOL: true });
    expect(playerEnergy(1)).toBe("42");
    expect(db.home).not.toHaveBeenCalled();
    expect(db.away).not.toHaveBeenCalled();
  },
);

test("temporary starters and bench get match-day energy while untrained youth still rest", async () => {
  vi.setSystemTime(new Date(date + "T16:00:10Z"));
  db.match.mockResolvedValue({ data: lateMatch });
  const squad = Array.from({ length: 25 }, (_, i) => ({
    ...player,
    id: "active-" + (i + 1),
    lineupSlot: null,
  }));
  db.players.mockResolvedValue({ data: [...squad, { ...player, id: "academy", status: "youth" }] });
  await handler(kickoff);
  for (const entry of squad) {
    expect(playerEnergy(1, entry.id)).toBe("42");
  }
  expect(playerEnergy(1, "academy")).toBe("48");
  const writes = db.commit.mock.calls
    .flatMap(([items]) => items)
    .filter((item) => item.Update?.TableName === "Player");
  expect(writes).toHaveLength(26);
  expect(JSON.stringify(writes)).not.toContain("lineupSlot");
});

test("a delayed start settles the original GMT date and ignores caller-supplied time", async () => {
  vi.setSystemTime(new Date("2026-12-24T00:02:00Z"));
  db.match.mockResolvedValue({ data: { ...lateMatch, matchTimeGmt: "23:59" } });
  await handler({ ...kickoff, time: "2026-12-25T18:00:00Z" });
  const saved = db.commit.mock.calls[0][0][2].Put?.Item;
  expect(saved?.gmtDate).toEqual({ S: date });
  expect(saved?.plan.M?.at).toEqual({ S: now });
  db.manager.mockResolvedValue({ data: { ...manager, lastProcessedGmtDate: "2026-12-24" } });
  await handler(kickoff);
  expect(db.commit).toHaveBeenCalledTimes(2);
});

test("a retry after interrupted loading remembers the fixture and does not add rest energy", async () => {
  db.match.mockResolvedValue({ data: lateMatch });
  db.players.mockRejectedValueOnce(new Error("interrupted"));
  await expect(handler(kickoff)).rejects.toThrow("interrupted");
  expect(db.commit).toHaveBeenCalledTimes(1);
  const plan = db.commit.mock.calls[0][0][2].Put?.Item?.plan.M;
  db.get.mockResolvedValue({
    data: { ...journal, plan: { ...journal.plan, matchDay: plan?.matchDay.BOOL } },
  });
  db.players.mockResolvedValue({ data: [{ ...player, lineupSlot: 2 }] });
  await handler(event);
  expect(playerEnergy(1)).toBe("42");
  expect(db.commit).toHaveBeenCalledTimes(2);
});

test.each([
  { matchTimeGmt: "15:59" },
  { matchTimeGmt: "24:00" },
  { matchDateGmt: "2026-12-24" },
  { competitionType: "league" },
  { competitionType: "cup" },
  { awayTeamId: "someone-else" },
  { awayIsBot: true },
  { status: "scheduled" },
  { status: "completed" },
])("rejects an invalid direct start %j", async (changes) => {
  db.match.mockResolvedValue({ data: { ...lateMatch, ...changes } });
  await expect(handler(kickoff)).rejects.toThrow("matching fixture");
  expect(db.commit).not.toHaveBeenCalled();
});

test.each([
  ["friendly", "completed", false],
  ["challenge", "completed", false],
  ["friendly", "live", true],
  ["challenge", "live", true],
] as const)(
  "23:59 recovers a missed late %s (%s, cup also played: %s)",
  async (competitionType, status, cup) => {
    const day = "2026-12-27";
    db.profiles.mockResolvedValue({ data: [manager] });
    if (cup) {
      db.home.mockResolvedValue({
        data: [
          {
            ...lateMatch,
            id: "cup",
            homeTeamId: manager.id,
            awayTeamId: "other",
            competitionType: "cup",
            matchDateGmt: day,
            status: "completed",
          },
        ],
      });
    }
    db.away.mockResolvedValue({
      data: [{ ...lateMatch, competitionType, matchDateGmt: day, status }],
    });
    db.players.mockResolvedValue({ data: [{ ...player, lineupSlot: 1 }] });
    vi.setSystemTime(new Date(day + "T23:59:00Z"));
    await handler();
    expect(db.commit).toHaveBeenCalledTimes(2);
    expect(playerEnergy(1)).toBe("42");
    db.get.mockResolvedValue({
      data: { ...journal, id: "club-" + day, gmtDate: day, status: "completed" },
    });
    await handler();
    expect(db.commit).toHaveBeenCalledTimes(2);
  },
);

test("a simultaneous start and nightly retry share one journal across later games", async () => {
  db.match.mockResolvedValue({ data: lateMatch });
  db.players.mockResolvedValue({ data: [{ ...player, lineupSlot: 1 }] });
  db.commit.mockRejectedValueOnce(
    Object.assign(new Error("reserved"), { name: "TransactionCanceledException" }),
  );
  db.read.mockResolvedValue({ status: { S: "planned" } });
  db.get.mockResolvedValueOnce({ data: null }).mockResolvedValueOnce({
    data: { ...journal, plan: { ...journal.plan, matchDay: false } },
  });
  await handler(kickoff);
  db.get.mockResolvedValue({ data: { ...journal, status: "completed" } });
  db.match.mockResolvedValue({ data: { ...lateMatch, id: "second", matchTimeGmt: "17:40" } });
  await handler({ ...kickoff, matchId: "second" });
  await handler(event);
  expect(db.commit).toHaveBeenCalledTimes(2);
  expect(db.players).toHaveBeenCalledTimes(1);
  expect(playerEnergy(1)).toBe("42");
});

test.each([
  { matchTimeGmt: "15:59", status: "live" },
  { matchTimeGmt: "15:59", status: "scheduled" },
  { matchTimeGmt: "15:59", awayIsBot: true },
  { matchTimeGmt: "15:59", awayTeamId: "unrelated" },
  { matchTimeGmt: "15:59", matchDateGmt: "2026-12-22" },
  { matchTimeGmt: "15:60" },
  { competitionType: "league" },
  { competitionType: "cup" },
  { awayIsBot: true },
  { status: "scheduled" },
])("the nightly fallback does not take over other fixture timing %j", async (changes) => {
  db.away.mockResolvedValue({ data: [{ ...lateMatch, status: "completed", ...changes }] });
  await handler(event);
  expect(db.commit).not.toHaveBeenCalled();
});

const earlyResult = {
  ...lateMatch,
  matchTimeGmt: "15:59",
  status: "completed",
  homeScore: 10,
  awayScore: 5,
};
const fullTime = { ...kickoff, trigger: "post-match" } as const;

test.each(["league", "cup", "friendly", "challenge"])(
  "23:59 recovers a completed early %s when no daily journal was started",
  async (competitionType) => {
    db.profiles.mockResolvedValue({ data: [manager] });
    db.players.mockResolvedValue({ data: [{ ...player, lineupSlot: 1 }] });
    db.away.mockResolvedValueOnce({ data: [], nextToken: "more" }).mockResolvedValue({
      data: [{ ...earlyResult, competitionType }],
    });
    await handler({ time: now });
    expect(db.commit).toHaveBeenCalledTimes(2);
    expect(db.commit.mock.calls[0][0][2].Put?.Item?.plan.M?.matchDay).toEqual({ BOOL: true });
    expect(playerEnergy(1)).toBe("42");
    db.get.mockResolvedValue({ data: { ...journal, status: "completed" } });
    db.match.mockResolvedValue({ data: { ...earlyResult, competitionType } });
    await handler(fullTime);
    await handler({ time: now });
    expect(db.players).toHaveBeenCalledTimes(1);
    expect(db.commit).toHaveBeenCalledTimes(2);
  },
);

test("recovery after midnight uses the fixture day and never replays a superseded day", async () => {
  vi.setSystemTime(new Date("2026-12-24T00:05:00Z"));
  db.match.mockResolvedValue({ data: earlyResult });
  await handler({ ...fullTime, time: "2026-12-24T00:03:00Z" });
  expect(db.get).toHaveBeenCalledWith({ id: journal.id });
  const record = db.commit.mock.calls[0][0][2].Put?.Item;
  expect(record?.gmtDate).toEqual({ S: date });
  expect(record?.plan.M?.at).toEqual({ S: now });
  expect(db.commit.mock.calls[1][0].at(-1)?.Update?.ExpressionAttributeValues?.[":day"]).toEqual({
    S: date,
  });
  db.manager.mockResolvedValue({ data: { ...manager, lastProcessedGmtDate: "2026-12-24" } });
  await handler(fullTime);
  db.manager.mockResolvedValue({ data: { ...manager, lastMonthlyRolloverMonth: "2027-01" } });
  await handler(fullTime);
  expect(db.commit).toHaveBeenCalledTimes(2);
});

test("a post-match retry finishes the original pending training week once", async () => {
  db.match.mockResolvedValue({ data: earlyResult });
  db.get.mockResolvedValue({ data: { ...journal, plan: { ...journal.plan, matchDay: true } } });
  db.manager.mockResolvedValue({ data: { ...manager, currentWeek: 5 } });
  db.players.mockResolvedValue({ data: [{ ...player, lineupSlot: 2 }] });
  await handler(fullTime);
  expect(db.schedules).toHaveBeenCalledWith(expect.objectContaining({ weekNumber: { eq: 4 } }));
  expect(playerEnergy(0)).toBe("42");
  db.get.mockResolvedValue({ data: { ...journal, status: "completed" } });
  await handler(fullTime);
  expect(db.commit).toHaveBeenCalledTimes(1);
});

test.each([
  { status: "live" },
  { status: "scheduled" },
  { matchTimeGmt: "16:00" },
  { matchTimeGmt: "09:65" },
  { matchDateGmt: "2026-12-24" },
  { matchDateGmt: "2026-11-31" },
  { awayTeamId: "other" },
  { awayIsBot: true },
])("post-match recovery rejects %j without touching a journal", async (changes) => {
  db.match.mockResolvedValue({ data: { ...earlyResult, ...changes } });
  await expect(handler(fullTime)).rejects.toThrow("matching fixture");
  expect(db.get).not.toHaveBeenCalled();
  expect(db.commit).not.toHaveBeenCalled();
});

test("the atomic settlement applies age gains, energy and one mentor before midnight losses", async () => {
  db.profiles.mockResolvedValue({ data: [manager] });
  db.players.mockResolvedValue({
    data: [
      { ...player, age: 22, strength: 50, agility: 40, speed: 40, templatePosition: 1 },
      {
        ...player,
        id: "older",
        age: 34,
        strength: 50,
        agility: 40,
        speed: 40,
        templatePosition: 1,
        lineupSlot: 11,
      },
    ],
  });
  db.schedules.mockResolvedValue({
    data: [
      {
        ...row,
        id: "training",
        trainingOptionId: "option",
        startDay: 3,
        weekNumber: 4,
        durationDays: 1,
        participantIds: ["player", "older"],
      },
    ],
  });
  db.options.mockResolvedValue({
    data: [
      { ...row, id: "option", playerBenefit: { energyCost: 10, strength: 4 }, durationDays: 1 },
    ],
  });
  await handler();
  const updates = db.commit.mock.calls[1][0].flatMap(({ Update }) =>
    Update?.TableName === "Player" ? [Update] : [],
  );
  const values = updates.map((update) =>
    Object.fromEntries(
      Object.entries(update.ExpressionAttributeNames ?? {}).map(([key, field]) => [
        field,
        update.ExpressionAttributeValues?.[key.replace("#c", ":v")],
      ]),
    ),
  );
  expect(values[0]).toMatchObject({
    strength: { N: "56" },
    energy: { N: "32" },
    agility: { N: "40" },
    playerSynergies: { M: { older: { N: "1" } } },
  });
  expect(values[1]).toMatchObject({
    strength: { N: "52" },
    energy: { N: "27" },
    agility: { N: "40" },
    speed: { N: "40" },
    playerSynergies: { M: { player: { N: "1" } } },
  });
});

const rollover = { trigger: "midnight", time: "2026-12-24T00:00:00Z" } as const;

test("midnight charges a settled day once using published roles, including a rest day", async () => {
  vi.setSystemTime(new Date(rollover.time));
  const settled = {
    ...manager,
    lastTrainedSkills: { scrumCohesion: "2026-12-09" },
    lastProcessedGmtDate: date,
    lastDecayCheckedGmtDate: "2026-12-22",
  };
  db.manager.mockResolvedValue({ data: settled });
  db.profiles.mockResolvedValue({ data: [settled], nextToken: "page2" });
  db.players.mockResolvedValue({
    data: [
      {
        ...player,
        age: 34,
        templatePosition: 1,
        lineupSlot: 11,
        strength: 52,
        agility: 40,
        speed: 40,
        discipline: 30,
        lastTrainedAttributes: { discipline: "2026-12-16", strength: date },
      },
    ],
  });
  await expect(handler(rollover)).resolves.toMatchObject({ nextToken: "page2", failed: false });
  const items = db.commit.mock.calls[0][0];
  const change = items[1].Update;
  const fields = Object.fromEntries(
    Object.entries(change?.ExpressionAttributeNames ?? {}).map(([key, field]) => [
      field,
      change?.ExpressionAttributeValues?.[key.replace("#c", ":v")]?.N,
    ]),
  );
  expect(fields).toMatchObject({ strength: "51", agility: "38", speed: "38", discipline: "28" });
  expect(fields.energy).toBeUndefined();
  expect(items[2].Update?.ConditionExpression).toContain("lastDecayCheckedGmtDate < :through");
  expect(items[2].Update?.ExpressionAttributeValues?.[":v0"]).toEqual({ N: "65" });
  expect(items[2].Update?.ExpressionAttributeValues?.[":through"]).toEqual({ S: date });
  db.manager.mockResolvedValue({ data: { ...settled, lastDecayCheckedGmtDate: date } });
  await handler(rollover);
  expect(db.commit).toHaveBeenCalledTimes(1);
});

const login = { fieldName: "settleTrainingOnLogin", identity: { sub: "club" }, arguments: {} };

test("only the signed-in club can process training and only after the server cutoff", async () => {
  vi.setSystemTime(new Date(date + "T15:59:59Z"));
  await expect(handler({ ...login, arguments: { time: now } })).resolves.toBe(true);
  expect(db.manager).not.toHaveBeenCalled();
  vi.setSystemTime(new Date(date + "T16:00:00Z"));
  await expect(handler({ ...login, identity: null })).rejects.toThrow("Unauthorized");
  await expect(handler({ ...login, arguments: { managerProfileId: "other" } })).rejects.toThrow(
    "another club",
  );
  expect(db.manager).toHaveBeenCalledWith({ id: "club" });
  expect(db.profiles).not.toHaveBeenCalled();
  expect(db.commit).not.toHaveBeenCalled();
});

test.each([true, false])(
  "login holds match-day rest until midnight, later match %s",
  async (played) => {
    vi.setSystemTime(new Date(date + "T16:00:00Z"));
    const profile = { ...manager, owner: "club::user", lastDecayCheckedGmtDate: "2026-12-22" };
    db.manager.mockResolvedValue({ data: profile });
    db.players.mockResolvedValue({ data: [{ ...player, owner: profile.owner, lineupSlot: 1 }] });
    await expect(handler(login)).resolves.toBe(true);
    expect(settlementValue("Player", "energy")?.N).toBe("42");
    const pendingTrainingRest = settlementValue("ManagerProfile", "pendingTrainingRest")?.S;
    expect(pendingTrainingRest).toBe('["player"]');
    const settled = { ...profile, lastProcessedGmtDate: date, pendingTrainingRest };
    db.manager.mockResolvedValue({ data: settled });
    await handler(login);
    expect(db.commit).toHaveBeenCalledTimes(2);
    vi.setSystemTime(new Date(rollover.time));
    db.profiles.mockResolvedValue({ data: [settled] });
    db.players.mockResolvedValue({
      data: [{ ...player, owner: profile.owner, energy: 42, lineupSlot: 1 }],
    });
    if (played) {
      db.home.mockResolvedValue({ data: [{ ...lateMatch, homeTeamId: "club" }] });
    }
    await handler(rollover);
    expect(settlementValue("Player", "energy")?.N).toBe(played ? undefined : "48");
    expect(settlementValue("ManagerProfile", "pendingTrainingRest")?.S).toBe("[]");
  },
);

test.each([
  { stage: "initial read", message: "Could not confirm the training date." },
  { stage: "checkpoint read", message: "Could not verify training completion." },
  { stage: "pending checkpoint", message: "Training is still pending." },
])(
  "midnight preserves the failure cause and skips losses on a failed $stage",
  async ({ stage, message }) => {
    vi.setSystemTime(new Date(rollover.time));
    db.profiles.mockResolvedValue({ data: [manager] });
    db.get.mockResolvedValue({ data: { ...journal, status: "completed" } });
    const failure = { errors: [{ message: "Read failed" }] };
    if (stage === "initial read") {
      db.manager.mockResolvedValueOnce(failure);
    } else if (stage === "checkpoint read") {
      db.manager
        .mockResolvedValueOnce({ data: manager })
        .mockResolvedValueOnce({ data: manager })
        .mockResolvedValueOnce(failure);
    }
    await expect(handler(rollover)).rejects.toMatchObject({
      message: "Training rollover pending for 1 clubs.",
      cause: { message },
    });
    expect(db.commit).not.toHaveBeenCalled();
  },
);

test("midnight retries failed training and propagates a failure flag to the last page", async () => {
  vi.setSystemTime(new Date(rollover.time));
  db.profiles.mockResolvedValue({ data: [manager], nextToken: "page2" });
  db.manager.mockResolvedValue({ data: { ...manager, lastProcessedGmtDate: "2026-12-22" } });
  db.home.mockResolvedValue({ errors: [{ message: "Fixtures unavailable" }] });
  await expect(handler(rollover)).rejects.toThrow("pending");
  await expect(handler({ ...rollover, retry: 3 })).resolves.toMatchObject({
    nextToken: "page2",
    failed: true,
  });
  expect(db.commit).not.toHaveBeenCalled();
});

test.each([{ time: now }, rollover])(
  "late training applies overdue losses once in the same journal transaction for %j",
  async (trigger) => {
    vi.setSystemTime(new Date(rollover.time));
    db.profiles.mockResolvedValue({ data: [manager] });
    db.players.mockResolvedValue({ data: [{ ...player, strength: 50, age: 22 }] });
    db.schedules.mockResolvedValue({
      data: [
        {
          ...row,
          id: "training",
          trainingOptionId: "option",
          startDay: 3,
          weekNumber: 4,
          durationDays: 1,
          participantIds: ["player"],
        },
      ],
    });
    db.options.mockResolvedValue({
      data: [{ ...row, id: "option", playerBenefit: { strength: 4 }, durationDays: 1 }],
    });
    await handler(trigger);
    const updates = db.commit.mock.calls[1][0].flatMap(({ Update }) => (Update ? [Update] : []));
    for (const [field, expected] of [
      ["strength", { N: "55" }],
      ["lastDecayCheckedGmtDate", { S: date }],
      ["scrumCohesion", { N: "69" }],
    ] as const) {
      const update = updates.find((u) =>
        Object.values(u.ExpressionAttributeNames ?? {}).includes(field),
      );
      const key = Object.keys(update?.ExpressionAttributeNames ?? {}).find(
        (k) => update?.ExpressionAttributeNames?.[k] === field,
      );
      expect(update?.ExpressionAttributeValues?.[key?.replace("#c", ":v") ?? ""]).toEqual(expected);
    }
  },
);

test.each([0, 1, 25])(
  "awards each team skill once with %i participants and records actual capped gains",
  async (count) => {
    const players = Array.from({ length: 25 }, (_, i) => ({ ...player, id: "p" + i, age: 34 }));
    db.players.mockResolvedValue({ data: players });
    db.manager.mockResolvedValue({ data: { ...manager, scrumCohesion: 19, halfbackLink: 99 } });
    db.schedules.mockResolvedValue({
      data: [
        {
          ...row,
          id: "t",
          trainingOptionId: "option",
          startDay: 3,
          weekNumber: 4,
          durationDays: 1,
          participantIds: players.slice(0, count).map((p) => p.id),
        },
      ],
    });
    db.options.mockResolvedValue({
      data: [
        {
          ...row,
          id: "option",
          teamBenefit: { scrumCohesion: 4, halfbackLink: 9 },
          durationDays: 1,
        },
      ],
    });
    await handler(event);
    const items = db.commit.mock.calls[1][0];
    const value = (model: string, field: string) => {
      const update = items.find((i) => i.Update?.TableName === model)?.Update;
      const token = Object.entries(update?.ExpressionAttributeNames ?? {}).find(
        ([, name]) => name === field,
      )?.[0];
      return update?.ExpressionAttributeValues?.[token?.replace("#c", ":v") ?? ""];
    };
    expect(value("ManagerProfile", "scrumCohesion")).toEqual({ N: count ? "25" : "19" });
    expect(value("ManagerProfile", "halfbackLink")).toEqual({ N: count ? "100" : "99" });
    expect(value("ManagerProfile", "lastTrainedSkills")?.M?.scrumCohesion?.S).toBe(
      count ? now : undefined,
    );
    expect(value("TrainingSchedule", "appliedTeamGains")?.M).toEqual(
      count ? { scrumCohesion: { N: "6" }, halfbackLink: { N: "1" } } : {},
    );
  },
);

function partialEntry(durationDays: number, daysCompleted: number) {
  return {
    ...row,
    id: "partial",
    trainingOptionId: "option",
    exerciseName: "Test",
    weekNumber: 4,
    startDay: 1,
    laneIndex: 0,
    trainingLanes: 1,
    durationDays,
    daysCompleted,
    status: "in_progress",
    participantIds: ["player", "mentor"],
  };
}
function settlementValue(model: string, field: string) {
  const items = db.commit.mock.calls.at(-1)?.[0] ?? [];
  const update = items.find((item) => item.Update?.TableName === model)?.Update;
  const name = Object.entries(update?.ExpressionAttributeNames ?? {}).find(
    ([, v]) => v === field,
  )?.[0];
  return update?.ExpressionAttributeValues?.[name?.replace("#c", ":v") ?? ""];
}
test.each([
  [2, 1, 3],
  [3, 1, 2],
  [3, 2, 4],
  [4, 2, 3],
  [5, 3, 4],
])(
  "stopped %i-day drill with %i days awards once without recharging energy",
  async (duration, days, strength) => {
    const entry = partialEntry(duration, days);
    db.manager.mockResolvedValue({
      data: {
        ...manager,
        scrumCohesion: 19,
        pendingTrainingCredits: JSON.stringify([{ dueFrom: date, entry }]),
      },
    });
    db.players.mockResolvedValue({
      data: [
        { ...player, strength: 50, age: 25, aggression: 45, managerAttunement: 50 },
        { ...player, id: "mentor", age: 34 },
      ],
    });
    db.options.mockResolvedValue({
      data: [
        {
          ...row,
          id: "option",
          playerBenefit: {
            strength: 4,
            aggression: -2,
            moraleBoost: 6,
            playerSynergy: 1,
            managerAttunement: 1,
            energyCost: 24,
          },
          teamBenefit: { scrumCohesion: 6 },
        },
      ],
    });
    await handler(event);
    expect(settlementValue("Player", "strength")?.N).toBe(String(50 + strength));
    expect(settlementValue("Player", "aggression")?.N).toBe("44");
    const rounded = Math.round(days / duration);
    expect(settlementValue("Player", "managerAttunement")?.N).toBe(String(50 + rounded));
    expect(settlementValue("Player", "morale")?.N).toBe(String(75 + strength));
    expect(settlementValue("Player", "playerSynergies")?.M?.mentor?.N).toBe(
      rounded ? "2" : undefined,
    );
    expect(settlementValue("Player", "lastTrainedAttributes")?.M?.strength?.S).toBe(
      date + "T16:00:00.000Z",
    );
    expect(settlementValue("ManagerProfile", "lastTrainedSkills")?.M?.scrumCohesion?.S).toBe(
      date + "T16:00:00.000Z",
    );
    expect(settlementValue("Player", "energy")?.N).toBe("48");
    expect(settlementValue("ManagerProfile", "scrumCohesion")?.N).toBe(
      String(19 + Math.round((9 * days) / duration)),
    );
    expect(settlementValue("ManagerProfile", "pendingTrainingCredits")?.S).toBe("[]");
    expect(
      db.commit.mock.calls[1][0].some((item) => item.Update?.TableName === "TrainingSchedule"),
    ).toBe(false);
    db.get.mockResolvedValue({ data: { ...journal, status: "completed" } });
    await handler(event);
    expect(db.commit).toHaveBeenCalledTimes(2);
  },
);

test("a delayed successful completion supersedes a pending week-end credit", async () => {
  const entry = partialEntry(3, 1);
  db.manager.mockResolvedValue({
    data: {
      ...manager,
      currentWeek: 5,
      pendingTrainingCredits: JSON.stringify([{ dueFrom: "2026-12-28", entry }]),
    },
  });
  db.get.mockResolvedValue({ data: journal });
  db.schedules.mockResolvedValue({ data: [entry] });
  db.options.mockResolvedValue({
    data: [
      {
        ...row,
        id: "option",
        teamBenefit: { scrumCohesion: 6 },
        playerBenefit: { energyCost: 12 },
      },
    ],
  });
  await handler(event);
  expect(settlementValue("ManagerProfile", "scrumCohesion")?.N).toBe("76");
  expect(settlementValue("Player", "energy")?.N).toBe("34");
  expect(settlementValue("TrainingSchedule", "status")?.S).toBe("completed");
  expect(settlementValue("ManagerProfile", "pendingTrainingCredits")?.S).toBe("[]");
});

test("an early match defers partial awards until the cutoff and midnight writes them before losses only once", async () => {
  const early = date + "T14:00:00.000Z";
  const pendingTrainingCredits = JSON.stringify([{ dueFrom: date, entry: partialEntry(3, 1) }]);
  const profile = {
    ...manager,
    scrumCohesion: 50,
    pendingTrainingCredits,
    lastDecayCheckedGmtDate: "2026-12-22",
  };
  db.manager.mockResolvedValue({ data: profile });
  db.players.mockResolvedValue({
    data: [
      {
        ...player,
        strength: 50,
        age: 25,
        handling: 50,
        lastTrainedAttributes: { strength: "2026-12-16" },
      },
    ],
  });
  db.options.mockResolvedValue({
    data: [
      {
        ...row,
        id: "option",
        teamBenefit: { scrumCohesion: 6 },
        playerBenefit: { strength: 4, handling: 1, moraleBoost: 6 },
      },
    ],
  });
  db.get.mockResolvedValue({ data: { ...journal, plan: { ...journal.plan, at: early } } });
  vi.setSystemTime(new Date(early));
  await handler(event);
  expect(settlementValue("Player", "strength")?.N).toBe("50");
  const raw =
    settlementValue("ManagerProfile", "pendingTrainingCredits")?.S ?? pendingTrainingCredits;
  expect(JSON.parse(raw)).toHaveLength(1);
  const settled = { ...profile, pendingTrainingCredits: raw, lastProcessedGmtDate: date };
  db.profiles.mockResolvedValue({ data: [settled] });
  db.manager.mockResolvedValue({ data: settled });
  vi.setSystemTime(new Date(rollover.time));
  await handler(rollover);
  expect(settlementValue("Player", "strength")?.N).toBe("51");
  expect(settlementValue("ManagerProfile", "scrumCohesion")?.N).toBe("51");
  expect(settlementValue("ManagerProfile", "lastTrainedSkills")?.M?.scrumCohesion?.S).toBe(
    date + "T16:00:00.000Z",
  );
  expect(settlementValue("Player", "morale")?.N).toBe("77");
  expect(settlementValue("Player", "handling")?.N).toBe("49");
  expect(settlementValue("Player", "lastTrainedAttributes")?.M?.handling).toBeUndefined();
  expect(settlementValue("Player", "lastTrainedAttributes")?.M?.strength?.S).toBe(
    date + "T16:00:00.000Z",
  );
  expect(settlementValue("ManagerProfile", "pendingTrainingCredits")?.S).toBe("[]");
  expect(settlementValue("Player", "energy")).toBeUndefined();
  db.manager.mockResolvedValue({
    data: { ...settled, lastDecayCheckedGmtDate: date, pendingTrainingCredits: "[]" },
  });
  await handler(rollover);
  expect(db.commit).toHaveBeenCalledTimes(2);
});

test("late first day after rollover retains a partial award for next week without applying it to the old day", async () => {
  const entry = { ...partialEntry(3, 0), status: "scheduled", startDay: 3 };
  db.manager.mockResolvedValue({ data: { ...manager, currentWeek: 5 } });
  db.get.mockResolvedValue({ data: journal });
  db.schedules.mockResolvedValue({ data: [entry] });
  db.options.mockResolvedValue({
    data: [{ ...row, id: "option", playerBenefit: { strength: 4, energyCost: 12 } }],
  });
  await handler(event);
  expect(settlementValue("TrainingSchedule", "daysCompleted")?.N).toBe("1");
  expect(settlementValue("Player", "strength")?.N).toBe("0");
  expect(
    JSON.parse(settlementValue("ManagerProfile", "pendingTrainingCredits")?.S ?? "[]"),
  ).toMatchObject([{ dueFrom: "2026-12-28", entry: { daysCompleted: 1 } }]);
});

test.each([
  [2, 1],
  [3, 1],
  [3, 2],
])(
  "a displaced %i-day drill with %i retained days settles all effects and energy once",
  async (originalDurationDays, durationDays) => {
    const entry = {
      ...partialEntry(durationDays, 0),
      status: "scheduled",
      startDay: 4 - durationDays,
      originalDurationDays,
    };
    db.schedules.mockResolvedValue({ data: [entry] });
    db.players.mockResolvedValue({ data: [{ ...player, strength: 50, age: 25 }] });
    db.options.mockResolvedValue({
      data: [
        {
          ...row,
          id: "option",
          teamBenefit: { scrumCohesion: 4 },
          playerBenefit: { energyCost: 12, strength: 4 },
        },
      ],
    });
    await handler(event);
    expect(settlementValue("TrainingSchedule", "status")?.S).toBe("completed");
    expect(settlementValue("TrainingSchedule", "daysCompleted")?.N).toBe(String(durationDays));
    expect(settlementValue("ManagerProfile", "scrumCohesion")?.N).toBe("74");
    expect(settlementValue("Player", "strength")?.N).toBe("56");
    expect(settlementValue("Player", "energy")?.N).toBe("30");
  },
);
