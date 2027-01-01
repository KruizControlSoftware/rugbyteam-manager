import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { generateClient } from "aws-amplify/data";
import type { TransactWriteItem } from "@aws-sdk/client-dynamodb";
import type { Schema } from "../../data/resource";
import { beginRoster } from "../monthly-season-rollover/roster";
import { BUILTIN_TRAINING_OPTIONS, NextTrainingPlanSchema } from "@rugbyteam-manager/schemas";
import { prune } from "../delete-training-schedule/handler";
import { editTraining } from "./training-edit";
import { processManager } from "../weekly-training-cycle/handler";
import type { Row } from "./onboarding-store";
import { key, valueOf } from "./onboarding-store";

const db = vi.hoisted(() => ({
  list: vi.fn(),
  daily: vi.fn(),
  weekly: vi.fn(),
  read: vi.fn<(model: string, id: string) => Promise<Row | undefined>>(),
  commit: vi.fn<(items: Array<TransactWriteItem>) => Promise<void>>(),
}));
vi.mock(import("./onboarding-store"), async (original) => ({
  ...(await original()),
  read: db.read,
  commit: db.commit,
}));
vi.mock("aws-amplify", () => ({ Amplify: { configure: vi.fn() } }));
vi.mock("@aws-amplify/backend/function/runtime", () => ({
  getAmplifyDataClientConfig: async () => ({}),
}));
vi.mock("$amplify/env/delete-training-schedule", () => ({ env: {} }));
vi.mock("$amplify/env/weekly-training-cycle", () => ({ env: {} }));
vi.mock("aws-amplify/data", () => ({
  generateClient: () => ({
    models: {
      DailySettlement: { listDailySettlementsByManagerAndStatus: db.daily },
      WeeklyCycleRun: { listWeeklyCycleRunsByManagerAndStatus: db.weekly },
      ManagerProfile: { get: async () => ({ data: {} }) },
      TrainingSchedule: { listTrainingSchedulesByManagerAndWeek: db.list },
    },
  }),
}));
const client = generateClient<Schema>();
const identity = { sub: "user" };
const drill = BUILTIN_TRAINING_OPTIONS[0];
const time = "2026-12-28T03:00:00.000Z";
const id = "user-team-3-2-0";
const create = {
  kind: "create",
  managerProfileId: "team",
  weekNumber: 3,
  expectedRevision: "initial",
  trainingOptionId: drill.id,
  exerciseName: drill.name,
  startDay: 1,
  laneIndex: 0,
  durationDays: 2,
  trainingLanes: 2,
  participantIds: ["first"],
};
const futureCreate = { ...create, startDay: 2 };
const participantEdit = {
  kind: "participants",
  managerProfileId: "team",
  trainingScheduleId: id,
  expectedRevision: "previous",
  expectedUpdatedAt: time,
  participantIds: ["second"],
};
const request = (input: unknown) => editTraining(client, identity, input);
let manager: Row;
let booking: Row;
let journal: Row | undefined;
function booked() {
  manager.trainingRevision = valueOf("previous");
  manager.trainingScheduleIds = { L: [valueOf(id)] };
}
function revision(items: Array<TransactWriteItem>) {
  const change = items.find((item) => item.Update?.TableName === "ManagerProfile")?.Update;
  const name = Object.entries(change?.ExpressionAttributeNames ?? {}).find(
    ([, v]) => v === "trainingRevision",
  )?.[0];
  const token = change?.ExpressionAttributeValues?.[name?.replace("#c", ":v") ?? ""]?.S;
  if (!token) {
    throw new Error("Missing training revision");
  }
  return valueOf(token);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  // On Monday, Tuesday–Wednesday is an editable upcoming drill.
  vi.setSystemTime(new Date("2026-12-28T04:00:00Z"));
  for (const model of [
    "TrainingSchedule",
    "ManagerProfile",
    "Player",
    "ProfileDeletionRun",
    "DailySettlement",
    "WeeklyCycleRun",
  ]) {
    vi.stubEnv("ONBOARDING_" + model, model);
  }
  manager = {
    ...key("team"),
    owner: valueOf("user::private"),
    currentWeek: valueOf(3),
    isSquadInitialized: valueOf(true),
  };
  booking = {
    ...key(id),
    owner: manager.owner,
    managerProfileId: manager.id,
    weekNumber: valueOf(3),
    startDay: valueOf(2),
    laneIndex: valueOf(0),
    trainingOptionId: valueOf(drill.id),
    exerciseName: valueOf(drill.name),
    trainingLanes: valueOf(2),
    durationDays: valueOf(2),
    participantIds: { L: [valueOf("first")] },
    updatedAt: valueOf(time),
  };
  journal = undefined;
  db.read.mockImplementation(async (model, ref) => {
    if (model === "ManagerProfile") {
      return manager;
    }
    if (model === "WeeklyCycleRun") {
      return journal;
    }
    return ref === id ? booking : undefined;
  });
  db.list.mockResolvedValue({ data: [] });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  vi.resetAllMocks();
});

test.each([
  [2, 1],
  [3, 0],
  [3, 1],
])(
  "blocks overlap starting on day %i lane %i even with a stale index",
  async (startDay, laneIndex) => {
    booked();
    await expect(
      request({
        ...futureCreate,
        expectedRevision: "previous",
        startDay,
        laneIndex,
        participantIds: [],
      }),
    ).rejects.toThrow("occupied");
    expect(db.list).not.toHaveBeenCalled();
    expect(db.commit).not.toHaveBeenCalled();
  },
);

test("loads every legacy page and rejects a double-booked player in a free lane", async () => {
  db.list
    .mockResolvedValueOnce({ data: [], nextToken: "next" })
    .mockResolvedValueOnce({ data: [{ id }] });
  const option = BUILTIN_TRAINING_OPTIONS[1];
  await expect(
    request({
      ...create,
      trainingOptionId: option.id,
      exerciseName: option.name,
      startDay: 2,
      laneIndex: 2,
      trainingLanes: 1,
    }),
  ).rejects.toThrow("already training");
  expect(db.list).toHaveBeenCalledTimes(2);
  expect(db.commit).not.toHaveBeenCalled();
});

test("adjacent drills can reuse the player and lanes, with ownership and revision checked in the write", async () => {
  booked();
  await request({ ...futureCreate, expectedRevision: "previous", startDay: 4 });
  const items = db.commit.mock.calls[0][0];
  expect(
    items.find((i) => i.ConditionCheck?.TableName === "Player")?.ConditionCheck
      ?.ConditionExpression,
  ).toContain("#status = :active");
  expect(items[0].ConditionCheck?.TableName).toBe("ProfileDeletionRun");
  expect(items.at(-1)?.Update?.ConditionExpression).toContain("trainingRevision = :prior");
  expect(items.find((i) => i.Put)?.Put?.ConditionExpression).toBe("attribute_not_exists(id)");
});

test("forged identity, lane overflow, duplicate participants and forged duration cannot write", async () => {
  await expect(editTraining(client, { sub: "use" }, create)).rejects.toThrow("Not authorized");
  await expect(request({ ...futureCreate, laneIndex: 2 })).rejects.toThrow();
  await expect(request({ ...futureCreate, participantIds: ["first", "first"] })).rejects.toThrow();
  await expect(request({ ...futureCreate, durationDays: 1 })).rejects.toThrow();
  expect(db.commit).not.toHaveBeenCalled();
});

test("a lost response confirms the exact creation and never deletes or substitutes a participant", async () => {
  db.commit.mockImplementationOnce(async (items) => {
    booked();
    manager.trainingRevision = revision(items);
    throw new Error("timeout");
  });
  await expect(request(futureCreate)).resolves.toBe(true);
  await expect(
    request({ ...futureCreate, participantIds: JSON.stringify(["first"]) }),
  ).resolves.toBe(true);
  await expect(request({ ...futureCreate, participantIds: ["second"] })).rejects.toThrow(
    "updated elsewhere",
  );
  expect(db.commit).toHaveBeenCalledTimes(1);
});

test("participant changes and removals from the losing tab must reload", async () => {
  booked();
  db.commit.mockImplementationOnce(async (items) => {
    manager.trainingRevision = revision(items);
    booking.participantIds = { L: [valueOf("second")] };
  });
  await request(participantEdit);
  const items = db.commit.mock.calls[0][0];
  expect(
    items.find((i) => i.Update?.TableName === "TrainingSchedule")?.Update?.ConditionExpression,
  ).toContain("updatedAt = :version");
  await expect(request(participantEdit)).resolves.toBe(true);
  await expect(request({ ...participantEdit, participantIds: [] })).rejects.toThrow(
    "updated elsewhere",
  );
  const cleanup = vi.fn();
  await expect(
    editTraining(client, identity, { ...participantEdit, kind: "remove" }, cleanup),
  ).rejects.toThrow("updated elsewhere");
  expect(cleanup).not.toHaveBeenCalled();
  expect(db.commit).toHaveBeenCalledTimes(1);
});

test("an intervening settlement or removal blocks a stale edit even if the manager revision matches", async () => {
  booked();
  booking.updatedAt = valueOf("2026-12-28T03:01:00.000Z");
  await expect(request(participantEdit)).rejects.toThrow("updated elsewhere");
  booking.cleanupStartedAt = valueOf(time);
  await expect(request(participantEdit)).rejects.toThrow("updated elsewhere");
  expect(db.commit).not.toHaveBeenCalled();
});

test("weekly retry rebuilds from the changed source with owner and participants in one commit", async () => {
  booked();
  db.commit.mockImplementationOnce(async () => {
    booking.participantIds = { L: [valueOf("second")] };
    manager.trainingRevision = valueOf("revised");
    throw new Error("interrupted");
  });
  await processManager("team", "2026-12-28");
  const items = db.commit.mock.calls[1][0];
  const copy = items.find((i) => i.Put?.TableName === "TrainingSchedule")?.Put?.Item;
  expect(copy?.owner).toEqual(manager.owner);
  expect(copy?.weekNumber).toEqual(valueOf(4));
  expect(copy?.participantIds).toEqual(booking.participantIds);
  expect(
    items.find((i) => i.ConditionCheck?.TableName === "TrainingSchedule")?.ConditionCheck
      ?.ExpressionAttributeValues?.[":version"],
  ).toEqual(booking.updatedAt);
  expect(items.find((i) => i.Update)?.Update?.ExpressionAttributeValues?.[":prior"]).toEqual(
    valueOf("revised"),
  );
  expect(items.at(-1)?.Put?.Item?.status).toEqual(valueOf("completed"));
});

test("a legacy journal left open after advancing the week is closed without a second advance", async () => {
  booked();
  journal = {
    managerProfileId: manager.id,
    status: valueOf("planned"),
    updatedAt: valueOf(time),
    plan: { M: { nextWeek: valueOf(3) } },
  };
  await processManager("team", "2026-12-28");
  const items = db.commit.mock.calls[0][0];
  expect(items.some((i) => i.Put?.TableName === "TrainingSchedule")).toBe(false);
  expect(
    Object.values(items.find((i) => i.Update)?.Update?.ExpressionAttributeNames ?? {}),
  ).not.toContain("currentWeek");
  expect(items.at(-1)?.Put?.Item?.status).toEqual(valueOf("completed"));
});

test("Tuesday locks Monday-to-Wednesday bookings and participant edits, including on retry", async () => {
  vi.setSystemTime(new Date("2026-12-29T08:00:00Z"));
  const camp = BUILTIN_TRAINING_OPTIONS.find((o) => o.name === "Wilderness Survival Camp")!;
  booking.startDay = valueOf(1);
  const input = {
    ...create,
    trainingOptionId: camp.id,
    exerciseName: camp.name,
    durationDays: 3,
    trainingLanes: 3,
  };
  await expect(request(input)).rejects.toThrow(
    "Not enough days to place this drill. Please try again when 3 consecutive, editable days are available (today's drills cannot change).",
  );
  expect(db.commit).not.toHaveBeenCalled();
  await expect(request({ ...input, startDay: 3 })).resolves.toBe(true);
  booked();
  await expect(request(participantEdit)).rejects.toThrow("locked");
  expect(db.commit).toHaveBeenCalledTimes(1);
});

test.each(["2026-12-28T00:00:00Z", "2026-12-29T10:00:00Z", "2026-12-30T23:59:59Z"])(
  "all days of an active three-day booking reject removal and participant edits at %s",
  async (now) => {
    vi.setSystemTime(new Date(now));
    booked();
    booking.startDay = valueOf(1);
    booking.durationDays = valueOf(3);
    const cleanup = vi.fn();
    await expect(
      editTraining(client, identity, { ...participantEdit, kind: "remove" }, cleanup),
    ).rejects.toThrow("locked");
    await expect(request(participantEdit)).rejects.toThrow("locked");
    expect(cleanup).not.toHaveBeenCalled();
    expect(db.commit).not.toHaveBeenCalled();
  },
);

test("a displaced multi-day drill remains locked on its only retained day", async () => {
  vi.setSystemTime(new Date("2026-12-28T00:00:00Z"));
  booked();
  booking.startDay = valueOf(1);
  booking.originalDurationDays = valueOf(2);
  booking.durationDays = valueOf(1);
  booking.laneMasks = valueOf("1");
  await expect(
    editTraining(client, identity, { ...participantEdit, kind: "remove" }, prune),
  ).rejects.toThrow("locked");
  expect(db.commit).not.toHaveBeenCalled();
});

test("midnight during removal preparation blocks the write and a retry observes the first-day lock", async () => {
  vi.setSystemTime(new Date("2026-12-28T23:59:59Z"));
  booked();
  booking.startDay = valueOf(2);
  const cleanup = vi.fn(async () => {
    vi.setSystemTime(new Date("2026-12-29T00:00:00Z"));
    return [];
  });
  const remove = () =>
    editTraining(client, identity, { ...participantEdit, kind: "remove" }, cleanup);
  await expect(remove()).rejects.toThrow("updated elsewhere");
  await expect(remove()).rejects.toThrow("locked");
  expect(cleanup).toHaveBeenCalledTimes(1);
  expect(db.commit).not.toHaveBeenCalled();
});

test.each([
  ["2026-12-30", 2, 1, 0],
  ["2026-12-30", 1, 2, 1],
  ["2027-01-02", 5, 1, 0],
])(
  "an unprocessed past drill is immutable on %s (start %i, duration %i, processed %i)",
  async (date, start, duration, processed) => {
    vi.setSystemTime(new Date(date + "T00:02:00Z"));
    booked();
    booking.startDay = valueOf(start);
    booking.durationDays = valueOf(duration);
    booking.daysCompleted = valueOf(processed);
    manager.lastProcessedGmtDate = valueOf("2026-12-28");
    const cleanup = vi.fn(async () => []);
    await expect(
      editTraining(client, identity, { ...participantEdit, kind: "remove" }, cleanup),
    ).rejects.toThrow("updated elsewhere");
    await expect(request(participantEdit)).rejects.toThrow("updated elsewhere");
    await expect(
      request({ ...create, expectedRevision: "previous", startDay: 1, laneIndex: 1 }),
    ).rejects.toThrow("updated elsewhere");
    expect(cleanup).not.toHaveBeenCalled();
    expect(db.commit).not.toHaveBeenCalled();
  },
);

test.each(["previous week", "first rollover"])(
  "Monday protects a previous week's drill during %s",
  async (scenario) => {
    booked();
    booking.startDay = valueOf(5);
    booking.durationDays = valueOf(1);
    if (scenario === "previous week") {
      manager.lastTrainingWeekStart = valueOf("2026-12-28");
    }
    vi.setSystemTime(new Date("2027-01-04T00:00:01Z"));
    const cleanup = vi.fn(async () => []);
    await expect(
      editTraining(client, identity, { ...participantEdit, kind: "remove" }, cleanup),
    ).rejects.toThrow("updated elsewhere");
    expect(cleanup).not.toHaveBeenCalled();
    expect(db.commit).not.toHaveBeenCalled();
  },
);

test.each([1, 2])(
  "removing a drill starting on day %i cleans related copies and plans atomically, leaving settled effects alone",
  async (day) => {
    vi.setSystemTime(new Date("2026-12-28T08:00:00Z"));
    booked();
    // Keep single-day removal today and ordinary future booking removal.
    booking.startDay = valueOf(day);
    if (day === 1) {
      booking.durationDays = valueOf(1);
    }
    db.list.mockResolvedValue({
      data: [{ id: "weekly-copy-" + id, updatedAt: time }, { id: "other" }],
    });
    db.daily
      .mockResolvedValueOnce({
        data: [{ id: "old", updatedAt: time, plan: { scheduleUpdates: [{ id }, { id: "keep" }] } }],
      })
      .mockResolvedValue({ data: [{ plan: { kind: "atomic" } }] });
    db.weekly.mockResolvedValue({ data: [{ plan: '{"kind":"atomic"}' }] });
    await expect(
      editTraining(client, identity, { ...participantEdit, kind: "remove" }, prune),
    ).resolves.toBe(true);
    for (const query of [db.daily, db.weekly]) {
      expect(query).toHaveBeenCalledWith({
        managerProfileId: "team",
        status: { eq: "planned" },
        nextToken: undefined,
      });
      expect(query).toHaveBeenCalledWith({
        managerProfileId: "team",
        status: { eq: "completed" },
        nextToken: undefined,
      });
    }
    expect(db.commit).toHaveBeenCalledTimes(1);
    const items = db.commit.mock.calls[0][0];
    expect(items.flatMap((item) => (item.Delete ? [item.Delete.Key?.id.S] : []))).toEqual([
      id,
      "weekly-copy-" + id,
    ]);
    expect(
      items.find((item) => item.Update?.TableName === "DailySettlement")?.Update?.UpdateExpression,
    ).toContain("REMOVE #plan.scheduleUpdates[0]");
    expect(items.at(-1)?.Update?.TableName).toBe("ManagerProfile");
    expect(items.some((item) => item.Update?.TableName === "Player")).toBe(false);
  },
);

test("8-Pack binds published positions, bench templates and the custom exception to each atomic participant check", async () => {
  await request(futureCreate);
  const guard = db.commit.mock.calls[0][0].find(
    (i) => i.ConditionCheck?.TableName === "Player",
  )?.ConditionCheck;
  expect(guard?.ConditionExpression).toContain("templatePosition IN");
  expect(guard?.ConditionExpression).toContain("templateApplied = :custom");
  expect(guard?.ConditionExpression).toContain("lineupSlot IN");
  expect(guard?.ConditionExpression).toContain("lineupSlot BETWEEN :first AND :last");
  expect(guard?.ExpressionAttributeValues?.[":last"]).toEqual({ N: "15" });
  expect(guard?.ExpressionAttributeValues?.[":slot8"]).toEqual({ N: "8" });
  expect(guard?.ExpressionAttributeValues?.[":slot9"]).toBeUndefined();
});

test("changing the lineup cannot block edits to other participants", async () => {
  booked();
  await request({ ...participantEdit, participantIds: ["first", "second"] });
  const guards = db.commit.mock.calls[0][0].flatMap(({ ConditionCheck: check }) =>
    check?.TableName === "Player" ? [check] : [],
  );
  expect(guards[0].ConditionExpression).toContain("#owner = :owner");
  expect(guards[0].ConditionExpression).not.toContain("lineupSlot");
  expect(guards[0].ExpressionAttributeValues?.[":slot1"]).toBeUndefined();
  expect(guards[1].ConditionExpression).toContain("lineupSlot IN");
});

test("the reviewed Scrum capacity allows 16 players and rejects a seventeenth", async () => {
  const ids = Array.from({ length: 16 }, (_, i) => "player-" + i);
  await expect(request({ ...futureCreate, participantIds: [...ids, "extra"] })).rejects.toThrow(
    "does not match",
  );
  await expect(request({ ...futureCreate, participantIds: ids })).resolves.toBe(true);
});

test("over-capacity recovery bookings allow removal but no substitutions above the limit", async () => {
  booked();
  const recovery = BUILTIN_TRAINING_OPTIONS[29];
  const ids = Array.from({ length: 12 }, (_, i) => "player-" + i);
  Object.assign(booking, {
    trainingOptionId: valueOf(recovery.id),
    exerciseName: valueOf(recovery.name),
    trainingLanes: valueOf(recovery.trainingLanes),
    durationDays: valueOf(recovery.durationDays),
    participantIds: { L: ids.map((id) => valueOf(id)) },
  });
  await expect(
    request({ ...participantEdit, participantIds: [...ids.slice(2), "extra"] }),
  ).rejects.toThrow("does not match");
  await expect(request({ ...participantEdit, participantIds: ids.slice(1) })).resolves.toBe(true);
});

const settledTrainingDate = "2026-12-28";
const plannedPlayers = { ...participantEdit, settledTrainingDate };
function afterTraining() {
  booked();
  vi.setSystemTime(new Date(settledTrainingDate + "T16:00:00Z"));
  manager.lastProcessedGmtDate = valueOf(settledTrainingDate);
  manager.lastTrainingWeekStart = valueOf(settledTrainingDate);
  booking.startDay = valueOf(1);
  booking.daysCompleted = valueOf(1);
  booking.status = valueOf("in_progress");
}
function savedField(items: Array<TransactWriteItem>, field: string) {
  const update = items.find((item) => item.Update?.TableName === "ManagerProfile")?.Update;
  const token = Object.entries(update?.ExpressionAttributeNames ?? {}).find(
    ([, name]) => name === field,
  )?.[0];
  return update?.ExpressionAttributeValues?.[token?.replace("#c", ":v") ?? ""];
}
function acceptPlan(items: Array<TransactWriteItem>) {
  const plan = savedField(items, "nextTrainingPlan");
  if (!plan?.S) {
    throw new Error("Missing next week plan");
  }
  manager.trainingRevision = revision(items);
  manager.nextTrainingPlan = plan;
  return NextTrainingPlanSchema.parse(JSON.parse(plan.S));
}

test("only today's verified settlement at or after 16:00 GMT permits next-week changes", async () => {
  afterTraining();
  vi.setSystemTime(new Date(settledTrainingDate + "T15:59:59Z"));
  await expect(request(plannedPlayers)).rejects.toThrow("updated elsewhere");
  afterTraining();
  manager.lastProcessedGmtDate = valueOf("2026-12-27");
  await expect(request(plannedPlayers)).rejects.toThrow("updated elsewhere");
  afterTraining();
  booking.daysCompleted = valueOf(0);
  await expect(request(plannedPlayers)).rejects.toThrow("updated elsewhere");
  afterTraining();
  await expect(request({ ...plannedPlayers, settledTrainingDate: "2026-12-27" })).rejects.toThrow(
    "updated elsewhere",
  );
  await expect(
    request({
      ...create,
      weekNumber: 4,
      expectedRevision: "previous",
      startDay: 3,
      settledTrainingDate,
    }),
  ).rejects.toThrow("updated elsewhere");
  await expect(request(participantEdit)).rejects.toThrow("locked");
  expect(db.commit).not.toHaveBeenCalled();
});

test("a stale active-week request cannot overwrite a released day", async () => {
  afterTraining();
  vi.setSystemTime(new Date("2026-12-30T09:00:00Z"));
  manager.lastProcessedGmtDate = valueOf("2026-12-29");
  booking.daysCompleted = valueOf(2);
  booking.status = valueOf("completed");
  await expect(request({ ...create, startDay: 2, expectedRevision: "previous" })).rejects.toThrow(
    "updated elsewhere",
  );
  await expect(request(participantEdit)).rejects.toThrow("updated elsewhere");
  await expect(
    editTraining(client, identity, { ...participantEdit, kind: "remove" }, async () => []),
  ).rejects.toThrow("updated elsewhere");
  expect(db.commit).not.toHaveBeenCalled();
});

test("stopping after confirmed day one preserves a single partial credit and never replays cleanup", async () => {
  afterTraining();
  const cleanup = vi.fn(async () => []);
  const remove = () =>
    editTraining(client, identity, { ...participantEdit, kind: "remove" }, cleanup);
  await remove();
  const items = db.commit.mock.calls[0][0];
  expect(JSON.parse(savedField(items, "pendingTrainingCredits")?.S ?? "[]")).toMatchObject([
    { entry: { daysCompleted: 1, durationDays: 2, participantIds: ["first"] } },
  ]);
  manager.trainingRevision = revision(items);
  db.read.mockImplementation(async (model) => (model === "ManagerProfile" ? manager : undefined));
  await remove();
  expect(cleanup).toHaveBeenCalledTimes(1);
  expect(db.commit).toHaveBeenCalledTimes(1);
});

test("a Monday reservation can cross a locked Tuesday only for next week", async () => {
  afterTraining();
  vi.setSystemTime(new Date("2026-12-29T10:00:00Z"));
  booking.startDay = valueOf(2);
  booking.daysCompleted = valueOf(0);
  await request({
    ...create,
    participantIds: [],
    expectedRevision: "previous",
    weekNumber: 4,
    settledTrainingDate,
  });
  const items = db.commit.mock.calls[0][0];
  expect(
    items.some((item) => item.Put || item.Delete || item.Update?.TableName === "TrainingSchedule"),
  ).toBe(false);
  const planned = acceptPlan(items);
  expect(planned.changes["1-0"]).toMatchObject({ durationDays: 2, weekNumber: 4 });
  expect(planned.lastDisplacements).toMatchObject([{ day: 2, mask: 0, source: id }]);
  expect(planned.changes["2-0"]).toBeNull();
  expect(booking.daysCompleted).toEqual(valueOf(0));
  await processManager("team", "2027-01-04");
  const carried = db.commit.mock.calls[1][0].filter(
    (item) => item.Put?.TableName === "TrainingSchedule",
  );
  expect(carried).toHaveLength(1);
  expect(carried[0].Put?.Item?.startDay).toEqual(valueOf(1));
});

test("future participants survive a lost reply and are applied once at Monday rollover", async () => {
  afterTraining();
  db.commit.mockImplementationOnce(async (items) => {
    expect(items.some((i) => i.Delete || i.Put || i.Update?.TableName === "TrainingSchedule")).toBe(
      false,
    );
    expect(items.at(-1)?.Update?.ConditionExpression).toContain("lastProcessedGmtDate = :settled");
    const plan = acceptPlan(items);
    expect(plan.weekStart).toBe("2027-01-04");
    expect(plan.changes["1-0"]).toMatchObject({
      status: "scheduled",
      daysCompleted: 0,
      weekNumber: 4,
      participantIds: ["second"],
    });
    throw new Error("lost reply");
  });
  await expect(request(plannedPlayers)).resolves.toBe(true);
  await expect(request(plannedPlayers)).resolves.toBe(true);
  await expect(request({ ...plannedPlayers, participantIds: ["other"] })).rejects.toThrow(
    "updated elsewhere",
  );
  expect(db.commit).toHaveBeenCalledTimes(1);
  expect(booking.participantIds).toEqual({ L: [valueOf("first")] });
  expect(booking.daysCompleted).toEqual(valueOf(1));
  await processManager("team", "2027-01-04");
  const items = db.commit.mock.calls[1][0];
  const copies = items.filter((item) => item.Put?.TableName === "TrainingSchedule");
  expect(copies).toHaveLength(1);
  expect(copies[0].Put?.Item).toMatchObject({
    participantIds: { L: [valueOf("second")] },
    daysCompleted: valueOf(0),
    weekNumber: valueOf(4),
  });
  expect(savedField(items, "nextTrainingPlan")).toEqual({ NULL: true });
});

test("removing a future occurrence skips cleanup, and a replacement cannot double book the week", async () => {
  afterTraining();
  const cleanup = vi.fn();
  await editTraining(client, identity, { ...plannedPlayers, kind: "remove" }, cleanup);
  expect(cleanup).not.toHaveBeenCalled();
  expect(acceptPlan(db.commit.mock.calls[0][0]).changes["1-0"]).toBeNull();
  const replacement = {
    ...create,
    weekNumber: 4,
    settledTrainingDate,
    expectedRevision: manager.trainingRevision.S,
  };
  await request(replacement);
  const inserted = acceptPlan(db.commit.mock.calls[1][0]).changes["1-0"];
  if (!inserted) {
    throw new Error("Missing planned drill");
  }
  expect(inserted.id).toBe("user-team-4-1-0");
  await expect(
    request({ ...replacement, expectedRevision: manager.trainingRevision.S, laneIndex: 1 }),
  ).rejects.toThrow("occupied");
  await expect(
    request({
      ...plannedPlayers,
      expectedRevision: manager.trainingRevision.S,
      trainingScheduleId: inserted.id,
      expectedUpdatedAt: inserted.updatedAt,
    }),
  ).resolves.toBe(true);
  expect(booking.status).toEqual(valueOf("in_progress"));
  expect(
    db.commit.mock.calls
      .flatMap(([items]) => items)
      .every((item) => !item.Put && !item.Delete && item.Update?.TableName !== "TrainingSchedule"),
  ).toBe(true);
});

test("a future deletion prevents carry-over without removing the current occurrence", async () => {
  afterTraining();
  await request({ ...plannedPlayers, kind: "remove" });
  acceptPlan(db.commit.mock.calls[0][0]);
  await processManager("team", "2027-01-04");
  const items = db.commit.mock.calls[1][0];
  expect(items.some((item) => item.Put?.TableName === "TrainingSchedule" || item.Delete)).toBe(
    false,
  );
  expect(savedField(items, "nextTrainingPlan")).toEqual({ NULL: true });
  expect(savedField(items, "trainingScheduleIds")).toEqual({ L: [] });
});

test("month-end retirements also remove departing players from the pending next week", async () => {
  afterTraining();
  await request(plannedPlayers);
  acceptPlan(db.commit.mock.calls[0][0]);
  const roster = await beginRoster(
    { id: "team", owner: "user::private", currentWeek: 3 },
    "2027-01",
  );
  if (!roster) {
    throw new Error("Roster not loaded");
  }
  roster.remove({ id: "second", updatedAt: time });
  await roster.save(new Set([id]), 24);
  const items = db.commit.mock.calls[1][0];
  const value = savedField(items, "nextTrainingPlan")?.S;
  expect(
    NextTrainingPlanSchema.parse(JSON.parse(value ?? "null")).changes["1-0"]?.participantIds,
  ).toEqual([]);
  expect(savedField(items, "trainingRevision")).not.toEqual(manager.trainingRevision);
});

test.each(["cancel", "rollover"])(
  "%s preserves only processed progress in the guarded week change",
  async (reason) => {
    booked();
    booking.status = valueOf("in_progress");
    booking.daysCompleted = valueOf(1);
    manager.pendingTrainingCredits = valueOf("[]");
    if (reason === "cancel") {
      afterTraining();
      await editTraining(client, identity, { ...participantEdit, kind: "remove" }, async () => []);
    } else {
      await processManager("team", "2026-12-28");
    }
    const items = db.commit.mock.calls[0][0];
    const change = items.find((item) => item.Update?.TableName === "ManagerProfile")?.Update;
    const token = Object.entries(change?.ExpressionAttributeNames ?? {}).find(
      ([, v]) => v === "pendingTrainingCredits",
    )?.[0];
    const raw = change?.ExpressionAttributeValues?.[token?.replace("#c", ":v") ?? ""]?.S;
    expect(change?.ConditionExpression).toContain("pendingTrainingCredits = :credits");
    expect(change?.ExpressionAttributeValues?.[":credits"]).toEqual(valueOf("[]"));
    expect(JSON.parse(raw ?? "[]")).toMatchObject([
      {
        dueFrom: "2026-12-28",
        entry: { id, weekNumber: 3, daysCompleted: 1, durationDays: 2, participantIds: ["first"] },
      },
    ]);
    if (reason === "rollover") {
      expect(
        items.find((item) => item.Put?.TableName === "TrainingSchedule")?.Put?.Item?.daysCompleted,
      ).toEqual(valueOf(0));
    } else {
      expect(items.some((item) => item.Delete?.Key?.id.S === id)).toBe(true);
    }
  },
);

test.each([
  [0, 1],
  [1, 0],
  [2, 1],
])(
  "no partial credits for %i processed days with %i participants when empty, unstarted or complete",
  async (days, count) => {
    afterTraining();
    if (days === 0) {
      booking.startDay = valueOf(2);
      booking.status = valueOf("scheduled");
    } else if (days === 2) {
      vi.setSystemTime(new Date("2026-12-29T16:01:00Z"));
      manager.lastProcessedGmtDate = valueOf("2026-12-29");
      booking.status = valueOf("completed");
    }
    booking.daysCompleted = valueOf(days);
    booking.participantIds = { L: count ? [valueOf("first")] : [] };
    const input =
      days === 2 ? { ...participantEdit, settledTrainingDate: "2026-12-29" } : participantEdit;
    await editTraining(client, identity, { ...input, kind: "remove" }, async () => []);
    const update = db.commit.mock.calls[0][0].find(
      (i) => i.Update?.TableName === "ManagerProfile",
    )?.Update;
    expect(Object.values(update?.ExpressionAttributeNames ?? {})).not.toContain(
      "pendingTrainingCredits",
    );
  },
);

test("a two-lane repeat is removed entirely when just one lane remains free", async () => {
  afterTraining();
  booking.startDay = valueOf(2);
  booking.daysCompleted = valueOf(0);
  booking.status = valueOf("scheduled");
  const planned = {
    ...create,
    participantIds: [],
    weekNumber: 4,
    expectedRevision: "previous",
    settledTrainingDate,
  };
  await request(planned);
  const changes = db.commit.mock.calls[0][0];
  expect(changes.some((i) => i.Delete || i.Put || i.Update?.TableName === "TrainingSchedule")).toBe(
    false,
  );
  const plan = acceptPlan(changes);
  expect(plan.expandingIds).toEqual(["user-team-4-1-0"]);
  expect(booking.startDay).toEqual(valueOf(2));
  await processManager("team", "2027-01-04");
  const bookings = db.commit.mock.calls[1][0].flatMap((i) =>
    i.Put?.TableName === "TrainingSchedule" ? [i.Put.Item] : [],
  );
  expect(bookings).toHaveLength(1);
  expect(plan.lastDisplacements).toMatchObject([{ source: id, day: 2, mask: 0 }]);
  expect(bookings.find((item) => item?.startDay.N === "1")).toMatchObject({
    durationDays: valueOf(2),
    trainingLanes: valueOf(2),
  });
});
test("removing an expansion after unlock preserves the moved drill and its original players", async () => {
  afterTraining();
  const narrow = BUILTIN_TRAINING_OPTIONS[1];
  booking.trainingLanes = valueOf(1);
  booking.trainingOptionId = valueOf(narrow.id);
  booking.exerciseName = valueOf(narrow.name);
  booking.startDay = valueOf(2);
  booking.daysCompleted = valueOf(0);
  await request({
    ...create,
    participantIds: [],
    weekNumber: 4,
    expectedRevision: "previous",
    settledTrainingDate,
  });
  const scheduled = acceptPlan(db.commit.mock.calls[0][0]);
  expect(scheduled.lastDisplacements).toMatchObject([{ source: id, day: 2, endDay: 3, mask: 4 }]);
  const first = scheduled.changes["1-0"]!;
  const day = "2026-12-29";
  vi.setSystemTime(new Date(day + "T16:01:00Z"));
  manager.lastProcessedGmtDate = valueOf(day);
  booking.daysCompleted = valueOf(1);
  await request({
    ...plannedPlayers,
    kind: "remove",
    settledTrainingDate: day,
    trainingScheduleId: first.id,
    expectedUpdatedAt: first.updatedAt,
    expectedRevision: manager.trainingRevision.S,
  });
  const plan = acceptPlan(db.commit.mock.calls[1][0]);
  expect(plan.changes["2-0"]).toBeNull();
  expect(plan.changes["2-2"]).toMatchObject({
    durationDays: 2,
    laneMasks: "44",
    participantIds: ["first"],
  });
  expect(plan.changes["1-0"]).toBeNull();
});

test("a participant edit on a fully relocated repeat keeps its reserved lanes", async () => {
  afterTraining();
  const narrow = BUILTIN_TRAINING_OPTIONS[1];
  booking.trainingLanes = valueOf(1);
  booking.trainingOptionId = valueOf(narrow.id);
  booking.exerciseName = valueOf(narrow.name);
  booking.startDay = valueOf(2);
  booking.daysCompleted = valueOf(0);
  const growing = BUILTIN_TRAINING_OPTIONS[3];
  const planned = {
    ...create,
    trainingOptionId: growing.id,
    exerciseName: growing.name,
    durationDays: 3,
    weekNumber: 4,
    expectedRevision: "previous",
    settledTrainingDate,
  };
  await expect(request(planned)).rejects.toThrow("already training");
  await request({ ...planned, participantIds: [] });
  acceptPlan(db.commit.mock.calls[0][0]);
  const day = "2026-12-29";
  vi.setSystemTime(new Date(day + "T16:01:00Z"));
  manager.lastProcessedGmtDate = valueOf(day);
  booking.daysCompleted = valueOf(1);
  await request({
    ...plannedPlayers,
    settledTrainingDate: day,
    expectedRevision: manager.trainingRevision.S,
  });
  const plan = acceptPlan(db.commit.mock.calls[1][0]);
  expect(plan.changes["2-2"]).toMatchObject({ laneMasks: "44", participantIds: ["second"] });
  await processManager("team", "2027-01-04");
  const carried = db.commit.mock.calls[2][0].find((i) => i.Put?.Item?.startDay?.N === "2")?.Put
    ?.Item;
  expect(carried).toMatchObject({
    laneMasks: valueOf("44"),
    participantIds: { L: [valueOf("second")] },
  });
});

test("an explicit next-week reservation blocks a multi-day drill even on a later day", async () => {
  afterTraining();
  const day = "2026-12-29";
  vi.setSystemTime(new Date(day + "T16:05:00Z"));
  manager.lastProcessedGmtDate = valueOf(day);
  booking.daysCompleted = valueOf(2);
  booking.status = valueOf("completed");
  const single = BUILTIN_TRAINING_OPTIONS[13];
  await request({
    ...create,
    trainingOptionId: single.id,
    exerciseName: single.name,
    trainingLanes: 1,
    durationDays: 1,
    startDay: 2,
    laneIndex: 2,
    weekNumber: 4,
    participantIds: [],
    expectedRevision: "previous",
    settledTrainingDate: day,
  });
  acceptPlan(db.commit.mock.calls[0][0]);
  await expect(
    request({
      ...create,
      weekNumber: 4,
      laneIndex: 1,
      participantIds: [],
      settledTrainingDate: day,
      expectedRevision: manager.trainingRevision.S,
    }),
  ).rejects.toThrow("occupied next week");
  expect(db.commit).toHaveBeenCalledTimes(1);
});

test("a completed three-lane drill can lose one overlay then dismiss its other two without deleting the replacement", async () => {
  afterTraining();
  booking.trainingLanes = valueOf(3);
  booking.durationDays = valueOf(1);
  booking.status = valueOf("completed");
  const single = BUILTIN_TRAINING_OPTIONS[13];
  await request({
    ...create,
    trainingOptionId: single.id,
    exerciseName: single.name,
    trainingLanes: 1,
    durationDays: 1,
    laneIndex: 1,
    weekNumber: 4,
    participantIds: [],
    expectedRevision: "previous",
    settledTrainingDate,
  });
  const first = acceptPlan(db.commit.mock.calls[0][0]);
  expect(first.clearedLanes?.[1]).toBe(2);
  expect(first.changes["1-0"]).toBeNull();
  await request({
    ...plannedPlayers,
    kind: "remove",
    expectedRevision: manager.trainingRevision.S,
  });
  const second = acceptPlan(db.commit.mock.calls[1][0]);
  expect(second.clearedLanes?.[1]).toBe(7);
  expect(second.changes["1-1"]).toEqual(first.changes["1-1"]);
  expect(booking.daysCompleted).toEqual(valueOf(1));
});

test.each([{ ids: [] }, { ids: ["first"] }])(
  "an unlocked future booking can be deleted across all split lanes with participants $ids",
  async ({ ids }) => {
    afterTraining();
    booking.startDay = valueOf(3);
    booking.laneMasks = valueOf("53");
    booking.daysCompleted = valueOf(0);
    booking.status = valueOf("scheduled");
    booking.participantIds = { L: ids.map((player) => valueOf(player)) };
    const cleanup = vi.fn(async () => []);
    await expect(
      editTraining(client, identity, { ...participantEdit, kind: "remove" }, cleanup),
    ).resolves.toBe(true);
    expect(cleanup).toHaveBeenCalledOnce();
    const items = db.commit.mock.calls[0][0];
    expect(items.some((item) => item.Delete?.TableName === "TrainingSchedule")).toBe(true);
    expect(savedField(items, "pendingTrainingCredits")).toBeUndefined();
  },
);

test("after midnight removing the released repeat keeps the ongoing locked booking intact", async () => {
  afterTraining();
  vi.setSystemTime(new Date("2026-12-29T00:00:00Z"));
  const cleanup = vi.fn(async () => []);
  await expect(
    editTraining(client, identity, { ...participantEdit, kind: "remove" }, cleanup),
  ).rejects.toThrow("locked");
  await editTraining(client, identity, { ...plannedPlayers, kind: "remove" }, cleanup);
  expect(cleanup).not.toHaveBeenCalled();
  const items = db.commit.mock.calls[0][0];
  expect(acceptPlan(items).changes["1-0"]).toBeNull();
  expect(items.some((item) => item.Delete)).toBe(false);
  expect(savedField(items, "pendingTrainingCredits")).toBeUndefined();
});
