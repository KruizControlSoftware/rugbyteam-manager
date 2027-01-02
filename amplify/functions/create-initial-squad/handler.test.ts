import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { GENERATE_SQUAD_DRAFT } from "@rugbyteam-manager/schemas";
import { handler } from "./handler";

import type { TransactWriteItem } from "@aws-sdk/client-dynamodb";
import type { Row } from "../shared/onboarding-store";

const db = vi.hoisted(() => ({
  scan: vi.fn<() => Array<Row>>(),
  commit: vi.fn<(items: Array<TransactWriteItem>) => Promise<void>>(),
  read: vi.fn<(model: string, id: string, fields?: Array<string>) => Promise<Row | undefined>>(),
}));
vi.mock(import("../shared/onboarding-store"), async (original) => ({
  ...(await original()),
  read: db.read,
  async *scan() {
    yield* db.scan();
  },
  commit: db.commit,
}));
vi.mock("aws-amplify", () => ({ Amplify: { configure: vi.fn() } }));
vi.mock("aws-amplify/data", () => ({
  generateClient: () => ({
    models: {
      ProfileDeletionRun: { listProfileDeletionRunsByOwnerSub: async () => ({ data: [] }) },
    },
  }),
}));
vi.mock("@aws-amplify/backend/function/runtime", () => ({
  getAmplifyDataClientConfig: async () => ({}),
}));
vi.mock("$amplify/env/create-initial-squad", () => ({ env: {} }));

beforeEach(() => {
  vi.resetAllMocks();
  db.scan.mockReturnValue([]);
  for (const model of ["ClubDraft", "ManagerProfile", "ProfileDeletionRun", "ManagerAlias"]) {
    vi.stubEnv("ONBOARDING_" + model, model);
  }
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const registration = {
  alias: "Manager",
  teamName: "Test Club",
  nationality: "NL",
  preferredLanguage: "en",
  preferredMatchTimeGmt: "21:00",
  jerseyColor: "#0abcde",
  shortsColor: "#a829b1",
};

async function register(changes: Partial<typeof registration> & { autoGenerateSquad?: boolean }) {
  const event = { identity: { sub: "owner" }, arguments: { ...registration, ...changes } };
  return handler(event);
}

test.each([true, false])(
  "stores kit and kickoff on registration, automatic squad %s",
  async (autoGenerateSquad) => {
    await expect(register({ autoGenerateSquad })).resolves.toBe(true);
    expect(db.read).toHaveBeenCalledExactlyOnceWith("ManagerProfile", "owner", ["id", "owner"]);
    expect(db.scan).not.toHaveBeenCalled();
    const [guard, profile, cleanup, claim] = db.commit.mock.calls[0][0];
    expect(claim.Put).toMatchObject({
      TableName: "ManagerAlias",
      Item: { id: { S: "manager" }, managerProfileId: { S: "owner" } },
      ConditionExpression: "attribute_not_exists(id) OR managerProfileId = :manager",
    });
    expect(guard.ConditionCheck?.TableName).toBe("ProfileDeletionRun");
    expect(profile.Put?.TableName).toBe("ManagerProfile");
    expect(profile.Put?.ConditionExpression).toBe("attribute_not_exists(id)");
    expect(profile.Put?.Item).toMatchObject({
      id: { S: "owner" },
      owner: { S: "owner" },
      managerProfilePartition: { S: "GLOBAL" },
      preferredMatchTimeGmt: { S: "21:00" },
      jerseyColor: { S: "#0ABCDE" },
      shortsColor: { S: "#A829B1" },
      isSquadInitialized: { BOOL: false },
      isPlayersLocked: { BOOL: false },
      currentWeek: { N: "1" },
      __typename: { S: "ManagerProfile" },
    });
    expect(profile.Put?.Item?.onboardingPlayerDraft?.S).toBe(
      autoGenerateSquad ? GENERATE_SQUAD_DRAFT : undefined,
    );
    expect(cleanup.Delete).toMatchObject({
      TableName: "ClubDraft",
      ConditionExpression: "attribute_not_exists(id) OR expiresAt <= :now",
    });
  },
);

test("older registration forms still get a white kit and manual setup", async () => {
  await register({ jerseyColor: undefined, shortsColor: undefined });
  const item = db.commit.mock.calls[0][0][1].Put?.Item;
  expect(item?.jerseyColor?.S).toBe("#FFFFFF");
  expect(item?.shortsColor?.S).toBe("#FFFFFF");
  expect(item?.onboardingPlayerDraft).toBeUndefined();
});

test("invalid colors and fractional GMT hours are rejected before creating a club", async () => {
  await expect(register({ jerseyColor: "blue" })).rejects.toThrow();
  await expect(register({ shortsColor: "#12345678" })).rejects.toThrow();
  await expect(register({ preferredMatchTimeGmt: "17:30" })).rejects.toThrow();
  expect(db.commit).not.toHaveBeenCalled();
});

test.each(["owner", "owner::name"])(
  "repeating registration cannot queue generation for %s",
  async (owner) => {
    db.read.mockResolvedValue({ id: { S: "owner" }, owner: { S: owner } });
    await expect(register({ autoGenerateSquad: true })).resolves.toBe(true);
    expect(db.scan).not.toHaveBeenCalled();
    expect(db.commit).not.toHaveBeenCalled();
  },
);

test("a missing or mismatched owner cannot turn a key collision into successful registration", async () => {
  db.read
    .mockResolvedValueOnce({ id: { S: "owner" } })
    .mockResolvedValueOnce({ id: { S: "owner" }, owner: { S: "owner2::name" } });
  await expect(register({})).rejects.toThrow("Unauthorized");
  await expect(register({})).rejects.toThrow("Unauthorized");
  expect(db.commit).not.toHaveBeenCalled();
});

const identity = { sub: "owner" };
const draft = JSON.stringify({
  revision: "new",
  values: {
    alias: "A",
    teamName: "  ABC  ",
    nationality: "NZ",
    preferredLanguage: "nl",
    kickoff: "17:00",
    jerseyColor: "#FF0000",
    shortsColor: "#000080",
  },
});
const write = {
  identity,
  fieldName: "saveClubDraft",
  arguments: { managerProfileId: "owner", expectedDraft: "null", nextDraft: draft },
};
const stale = Object.assign(
  new Error("Transaction cancelled [None, None, ConditionalCheckFailed]"),
  { name: "TransactionCanceledException" },
);

test("only the signed-in owner can read, save or consume their draft", async () => {
  for (const request of [
    write,
    { ...write, fieldName: "getClubDraft" },
    { identity, arguments: { ...registration, managerProfileId: "owner" } },
  ]) {
    await expect(handler({ ...request, identity: undefined })).rejects.toThrow("Unauthorized");
    await expect(handler({ ...request, identity: { sub: "other" } })).rejects.toThrow(
      "Unauthorized",
    );
  }
  expect(db.read).not.toHaveBeenCalled();
  expect(db.commit).not.toHaveBeenCalled();
  await expect(handler({ ...write, fieldName: "getClubDraft" })).resolves.toBe("null");
  expect(db.read).toHaveBeenCalledWith("ClubDraft", "owner");
});
test("drafts preserve partial names and cannot create a profile or race registration", async () => {
  await handler(write);
  const items = db.commit.mock.calls[0][0];
  expect(items[0].ConditionCheck?.TableName).toBe("ProfileDeletionRun");
  expect(items[1].ConditionCheck).toMatchObject({
    TableName: "ManagerProfile",
    Key: { id: { S: "owner" } },
    ConditionExpression: "attribute_not_exists(id)",
  });
  expect(items[2].Put).toMatchObject({
    TableName: "ClubDraft",
    Item: { id: { S: "owner" }, draft: { S: draft } },
    ConditionExpression: "attribute_not_exists(id) OR expiresAt <= :now",
  });
  expect(db.scan).not.toHaveBeenCalled();
});
test("unknown fields, malformed drafts and invalid kit colors are never saved", async () => {
  for (const nextDraft of [
    draft.replace('"alias"', '"avatarKey":"x","alias"'),
    draft.replace("#FF0000", "red"),
    "bad",
    "x".repeat(3000),
  ]) {
    await expect(
      handler({ ...write, arguments: { ...write.arguments, nextDraft } }),
    ).rejects.toThrow();
  }
  expect(db.commit).not.toHaveBeenCalled();
});
test("a lost response is idempotent and a conflicting revision cannot be overwritten", async () => {
  db.commit.mockRejectedValue(stale);
  db.read
    .mockResolvedValueOnce({ draft: { S: draft } })
    .mockResolvedValueOnce({ draft: { S: "newer" } });
  await expect(handler(write)).resolves.toBe(true);
  await expect(handler(write)).rejects.toThrow("ConditionalCheckFailed");
});
test("registration deletes the exact draft in the same transaction and rejects stale submissions", async () => {
  const request = {
    identity,
    arguments: { ...registration, managerProfileId: "owner", expectedDraft: draft },
  };
  db.commit.mockRejectedValue(stale);
  await expect(handler(request)).rejects.toThrow("ConditionalCheckFailed");
  expect(db.commit.mock.calls[0][0][2].Delete).toMatchObject({
    Key: { id: { S: "owner" } },
    TableName: "ClubDraft",
    ConditionExpression:
      "#draft = :expected AND (attribute_not_exists(expiresAt) OR expiresAt > :now)",
    ExpressionAttributeValues: { ":expected": { S: draft } },
  });
  db.read.mockResolvedValueOnce({ id: { S: "owner" }, owner: { S: "owner" } });
  await expect(handler(request)).rejects.toThrow("ConditionalCheckFailed");
  expect(db.commit).toHaveBeenCalledTimes(1);
});

test("the server renews a club draft for 30 days only on a saved edit", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-26T14:00:00Z"));
  await handler(write);
  const first = db.commit.mock.calls[0][0][2].Put!;
  expect(first.Item?.expiresAt.N).toBe(String(Date.parse("2027-01-25T14:00:00Z") / 1000));
  vi.setSystemTime(new Date("2027-01-25T13:59:59Z"));
  db.read.mockResolvedValue(first.Item);
  await expect(handler({ ...write, fieldName: "getClubDraft" })).resolves.toBe(draft);
  expect(db.commit).toHaveBeenCalledTimes(1);
  const nextDraft = JSON.stringify({ ...JSON.parse(draft), revision: "different" });
  await handler({ ...write, arguments: { ...write.arguments, expectedDraft: draft, nextDraft } });
  const second = db.commit.mock.calls[1][0][2].Put!;
  expect(second.Item?.expiresAt.N).toBe(String(Date.parse("2027-02-24T13:59:59Z") / 1000));
  expect(second.ConditionExpression).toBe(
    "#draft = :expected AND (attribute_not_exists(expiresAt) OR expiresAt > :now)",
  );
  expect(second.ExpressionAttributeValues?.[":now"].N).toBe(String(Date.now() / 1000));
  expect(second.ExpressionAttributeValues?.[":expected"].S).toBe(draft);
});

test("expired drafts cannot be restored by reads or a lost save acknowledgement while TTL is pending", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-01-01T00:00:00Z"));
  const read = { ...write, fieldName: "getClubDraft" };
  const row = { draft: { S: draft } };
  db.read
    .mockResolvedValueOnce(row)
    .mockResolvedValueOnce({ ...row, expiresAt: { S: "invalid" } })
    .mockResolvedValue({ ...row, expiresAt: { N: String(Date.now() / 1000) } });
  await expect(handler(read)).resolves.toBe(draft);
  await expect(handler(read)).rejects.toThrow("verify");
  await expect(handler(read)).resolves.toBe("null");
  db.commit.mockRejectedValue(stale);
  await expect(handler(write)).rejects.toThrow("ConditionalCheckFailed");
  const put = db.commit.mock.calls[0][0][2].Put!;
  expect(put.ExpressionAttributeValues?.[":now"].N).toBe(String(Date.now() / 1000));
});

test("a retired subject never receives a setup draft and other subjects can register", async () => {
  const marker = {
    retired: { BOOL: true },
    expiresAt: { N: String(Math.floor(Date.now() / 1000) + 48 * 3600) },
  };
  db.read.mockImplementation(async (model, id) =>
    model === "ClubDraft" && id === "owner" ? marker : undefined,
  );
  await expect(handler({ ...write, fieldName: "getClubDraft" })).resolves.toBe("retired");
  await expect(
    handler({ identity: { sub: "new-sub" }, arguments: { ...registration } }),
  ).resolves.toBe(true);
  expect(db.commit.mock.calls[0][0][2].Delete?.Key).toEqual({ id: { S: "new-sub" } });
});

test.each(["owner::", "owner::name::extra", "owner:: "])(
  "registration rejects malformed owner %s",
  async (owner) => {
    db.read.mockResolvedValue({ id: { S: "owner" }, owner: { S: owner } });
    await expect(register({})).rejects.toThrow("Unauthorized");
    expect(db.commit).not.toHaveBeenCalled();
  },
);
