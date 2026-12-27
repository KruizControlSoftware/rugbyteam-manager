import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import type { TransactWriteItem } from "@aws-sdk/client-dynamodb";
import type { Row } from "../shared/onboarding-store";
import { handler } from "./handler";

const store = vi.hoisted(() => ({
  list: vi.fn(),
  read: vi.fn<() => Promise<Row | undefined>>(),
  commit: vi.fn<(items: Array<TransactWriteItem>) => Promise<void>>(),
}));
vi.mock(import("../shared/onboarding-store"), async (original) => ({
  ...(await original()),
  read: store.read,
  commit: store.commit,
}));
vi.mock("aws-amplify", () => ({ Amplify: { configure: vi.fn() } }));
vi.mock("@aws-amplify/backend/function/runtime", () => ({
  getAmplifyDataClientConfig: async () => ({}),
}));
vi.mock("$amplify/env/save-manager-lineup", () => ({ env: {} }));
vi.mock("aws-amplify/data", () => ({
  generateClient: () => ({ models: { Player: { listPlayersByManagerProfileId: store.list } } }),
}));

const profile = { owner: { S: "owner::name" }, isSquadInitialized: { BOOL: true } };
const roster = Array.from({ length: 35 }, (_, i) => ({
  id: "player" + i,
  owner: profile.owner.S,
  managerProfileId: "club",
  status: i < 25 ? "active" : "youth",
}));
const assignments = roster
  .slice(0, 25)
  .map((player, i) => ({ playerId: player.id, lineupSlot: i + 1, previousSlot: null }));
function save(rows = assignments, expectedRevision = 0, sub = "owner") {
  return handler({
    identity: { sub },
    arguments: { managerProfileId: "club", expectedRevision, assignments: JSON.stringify(rows) },
  });
}

beforeEach(() => {
  for (const name of ["Player", "ManagerProfile", "ProfileDeletionRun"]) {
    vi.stubEnv("ONBOARDING_" + name, name);
  }
  store.read.mockResolvedValue(profile);
  store.list.mockImplementation(async ({ nextToken }: { nextToken?: string }) =>
    nextToken ? { data: roster.slice(12) } : { data: roster.slice(0, 12), nextToken: "more" },
  );
});
afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

test("one transaction guards the revision, deletion, ownership and all previous A-side slots", async () => {
  expect(await save()).toBe(true);
  expect(store.list).toHaveBeenCalledTimes(2);
  expect(store.commit).toHaveBeenCalledTimes(1);
  const items = store.commit.mock.calls[0][0];
  expect(items).toHaveLength(27);
  expect(items[0].ConditionCheck?.TableName).toBe("ProfileDeletionRun");
  expect(items[1].Update?.ConditionExpression).toContain("lineupRevision");
  expect(items[1].Update?.ExpressionAttributeValues?.[":next"]).toEqual({ N: "1" });
  for (const [i, item] of items.slice(2).entries()) {
    expect(item.Update?.Key?.id).toEqual({ S: roster[i].id });
    expect(item.Update?.ConditionExpression).toContain("attribute_not_exists(lineupSlot)");
    expect(item.Update?.ExpressionAttributeValues).toMatchObject({
      ":active": { S: "active" },
      ":owner": profile.owner,
      ":slot": { N: String(i + 1) },
    });
  }
});

test("an interrupted transaction never falls back to individual writes", async () => {
  store.commit.mockRejectedValueOnce(new Error("interrupted"));
  await expect(save()).rejects.toThrow("reload");
  expect(store.commit).toHaveBeenCalledTimes(1);
});

test("after a lost acknowledgement every requested slot is verified without another write", async () => {
  store.read
    .mockResolvedValueOnce(profile)
    .mockResolvedValue({ ...profile, lineupRevision: { N: "1" } });
  store.commit.mockRejectedValueOnce(new Error("lost acknowledgement"));
  expect(await save()).toBe(true);
  const checks = store.commit.mock.calls[1][0];
  expect(checks).toHaveLength(27);
  expect(checks.every((i) => i.ConditionCheck)).toBe(true);
  expect(checks[1].ConditionCheck?.ExpressionAttributeValues?.[":version"]).toEqual({ N: "1" });
  expect(checks[26].ConditionCheck?.ExpressionAttributeValues?.[":expected"]).toEqual({ N: "25" });
  store.commit.mockRejectedValueOnce(new Error("different saved slots"));
  await expect(save()).rejects.toThrow("updated elsewhere");
});

test("rejects incomplete, repeated, youth and stale assignments before writing", async () => {
  await expect(save(assignments.slice(0, 24))).rejects.toThrow();
  await expect(save([...assignments.slice(1), assignments[1]])).rejects.toThrow();
  await expect(
    save([{ ...assignments[0], playerId: roster[25].id }, ...assignments.slice(1)]),
  ).rejects.toThrow();
  await expect(save(assignments, 0, "other")).rejects.toThrow("Not authorized");
  store.read.mockResolvedValueOnce({ ...profile, deletionDate: { S: "2027-01-01" } });
  await expect(save()).rejects.toThrow("unavailable");
  store.read.mockResolvedValueOnce({ ...profile, lineupRevision: { N: "2" } });
  await expect(save()).rejects.toThrow("updated elsewhere");
  expect(store.commit).not.toHaveBeenCalled();
});

test("allows a smaller bench after retirement only when the entire A-side is present", async () => {
  store.list.mockResolvedValue({ data: roster.slice(0, 20) });
  await expect(save(assignments.slice(0, 19))).rejects.toThrow();
  expect(await save(assignments.slice(0, 20))).toBe(true);
});

test("the lineup transaction consumes the exact draft version and keeps a marker", async () => {
  const expectedDraft = JSON.stringify({
    revision: "abc",
    base: "0",
    value: JSON.stringify({
      starters: Object.fromEntries(assignments.slice(0, 15).map((a) => [a.lineupSlot, a.playerId])),
      replacementIds: assignments.slice(15).map((a) => a.playerId),
    }),
  });
  await handler({
    identity: { sub: "owner" },
    arguments: {
      managerProfileId: "club",
      expectedRevision: 0,
      expectedDraft,
      assignments: JSON.stringify(assignments),
    },
  });
  const update = store.commit.mock.calls[0][0][1].Update;
  expect(update?.ConditionExpression).toContain("lineupEditDraft = :draft");
  expect(update?.UpdateExpression).toContain("lineupEditDraft = :marker");
  expect(update?.ExpressionAttributeValues).toMatchObject({
    ":draft": { S: expectedDraft },
    ":marker": { S: '{"revision":"abc"}' },
  });
});
