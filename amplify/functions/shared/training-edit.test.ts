import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { generateClient } from "aws-amplify/data";
import type { TransactWriteItem } from "@aws-sdk/client-dynamodb";
import type { Schema } from "../../data/resource";
import { BUILTIN_TRAINING_OPTIONS } from "@rugbyteam-manager/schemas";
import { editTraining } from "./training-edit";
import { processManager } from "../weekly-training-cycle/handler";
import type { Row } from "./onboarding-store";
import { key, valueOf } from "./onboarding-store";

const db = vi.hoisted(() => ({
  list: vi.fn(),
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
vi.mock("$amplify/env/weekly-training-cycle", () => ({ env: {} }));
vi.mock("aws-amplify/data", () => ({
  generateClient: () => ({
    models: {
      ManagerProfile: { get: async () => ({ data: {} }) },
      TrainingSchedule: { listTrainingSchedulesByManagerAndWeek: db.list },
    },
  }),
}));
const client = generateClient<Schema>();
const identity = { sub: "user" };
const drill = BUILTIN_TRAINING_OPTIONS[0];
const time = "2026-12-26T04:00:00.000Z";
const id = "user-team-3-1-0";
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
  vi.setSystemTime(new Date(time));
  for (const model of [
    "TrainingSchedule",
    "ManagerProfile",
    "Player",
    "ProfileDeletionRun",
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
    startDay: valueOf(1),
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
  [1, 1],
  [2, 0],
  [2, 1],
])(
  "blocks overlap starting on day %i lane %i even with a stale index",
  async (startDay, laneIndex) => {
    booked();
    await expect(
      request({ ...create, expectedRevision: "previous", startDay, laneIndex, participantIds: [] }),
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
  await request({ ...create, expectedRevision: "previous", startDay: 3 });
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
  await expect(request({ ...create, laneIndex: 2 })).rejects.toThrow();
  await expect(request({ ...create, participantIds: ["first", "first"] })).rejects.toThrow();
  await expect(request({ ...create, durationDays: 1 })).rejects.toThrow();
  expect(db.commit).not.toHaveBeenCalled();
});

test("a lost response confirms the exact creation and never deletes or substitutes a participant", async () => {
  db.commit.mockImplementationOnce(async (items) => {
    booked();
    manager.trainingRevision = revision(items);
    throw new Error("timeout");
  });
  await expect(request(create)).resolves.toBe(true);
  await expect(request({ ...create, participantIds: JSON.stringify(["first"]) })).resolves.toBe(
    true,
  );
  await expect(request({ ...create, participantIds: ["second"] })).rejects.toThrow(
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
  booking.updatedAt = valueOf("2026-12-26T04:01:00.000Z");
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
