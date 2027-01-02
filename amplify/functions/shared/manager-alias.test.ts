import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { encode } from "jpeg-js";
import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { handler as register } from "../create-initial-squad/handler";
import { handler as update } from "../update-user-profile/handler";
import { aliasTaken, staleProfile } from "./manager-alias";
import { GetItemCommand } from "@aws-sdk/client-dynamodb";
import type * as DynamoDB from "@aws-sdk/client-dynamodb";
import type { TransactWriteItem } from "@aws-sdk/client-dynamodb";
import type * as S3 from "@aws-sdk/client-s3";

const mock = vi.hoisted(() => ({
  commit: vi.fn<(items: Array<TransactWriteItem>) => Promise<void>>(),
  leases: new Map<string, string>(),
  read: vi.fn<(command: GetItemCommand) => Promise<object>>(),
  upload: vi.fn(),
}));
vi.mock(import("./onboarding-store"), async (actual) => ({
  ...(await actual()),
  commit: mock.commit,
}));
vi.mock("@aws-sdk/client-dynamodb", async (actual) => ({
  ...(await actual<typeof DynamoDB>()),
  DynamoDBClient: class {
    send = mock.read;
  },
}));
vi.mock("aws-amplify", () => ({ Amplify: { configure: vi.fn() } }));
vi.mock("@aws-amplify/backend/function/runtime", () => ({
  getAmplifyDataClientConfig: async () => ({}),
}));
vi.mock("$amplify/env/create-initial-squad", () => ({ env: {} }));
vi.mock("$amplify/env/update-user-profile", () => ({ env: { AVATAR_BUCKET_NAME: "mock" } }));
vi.mock("@aws-sdk/client-s3", async (actual) => ({
  ...(await actual<typeof S3>()),
  S3Client: class {
    send = mock.upload;
  },
}));
vi.mock("aws-amplify/data", () => ({
  generateClient: () => ({
    models: {
      ManagerProfile: {
        get: async ({ id }: { id: string }) => ({
          data: {
            id,
            owner: "name",
            alias: "Old" + id,
            teamName: "Original Team",
            avatarUpdateLeaseToken: mock.leases.get(id),
          },
        }),
      },
      ProfileDeletionRun: { listProfileDeletionRunsByOwnerSub: async () => ({ data: [] }) },
    },
    graphql: async ({
      variables,
    }: {
      variables: { input: { id: string; avatarUpdateLeaseToken?: string | null } };
    }) => {
      const { id, avatarUpdateLeaseToken: lease } = variables.input;
      if (lease) {
        mock.leases.set(id, lease);
      } else if (lease === null) {
        mock.leases.delete(id);
      }
      return { data: { updateManagerProfile: variables.input } };
    },
  }),
}));

const claims = new Map<string, string>();
const existingProfiles = new Set<string>();
function canceled(codes: Array<string>) {
  return Object.assign(new Error("Transaction cancelled"), {
    name: "TransactionCanceledException",
    CancellationReasons: codes.map((Code) => ({ Code })),
  });
}

beforeEach(() => {
  existingProfiles.clear();
  mock.read.mockReset().mockImplementation(async (command) => {
    const id = command.input.Key?.id.S;
    return id && existingProfiles.has(id)
      ? { Item: { id: { S: id }, owner: { S: id + "::name" } } }
      : {};
  });
  mock.leases.clear();
  claims.clear();
  mock.upload.mockReset();
  for (const model of ["ManagerProfile", "ManagerAlias", "ProfileDeletionRun", "ClubDraft"]) {
    vi.stubEnv("ONBOARDING_" + model, model);
  }
  // Evaluate reservation conditions against the latest committed state.
  mock.commit.mockReset().mockImplementation(async (items) => {
    const next = new Map(claims);
    for (const [index, item] of items.entries()) {
      const operation = item.Put ?? item.Delete;
      if (operation?.TableName !== "ManagerAlias") {
        continue;
      }
      expect(operation.ConditionExpression).toBe(
        "attribute_not_exists(id) OR managerProfileId = :manager",
      );
      const name = item.Put?.Item?.id.S ?? item.Delete?.Key?.id.S;
      const owner = operation.ExpressionAttributeValues?.[":manager"].S;
      if (!name || !owner) {
        throw new Error("Missing alias key or manager.");
      }
      if (claims.has(name) && claims.get(name) !== owner) {
        throw canceled(items.map((_, i) => (i === index ? "ConditionalCheckFailed" : "None")));
      }
      if (item.Put) {
        expect(item.Put.Item?.managerProfileId.S).toBe(owner);
        next.set(name, owner);
      } else {
        next.delete(name);
      }
    }
    claims.clear();
    for (const [name, id] of next) {
      claims.set(name, id);
    }
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  for (const [command] of mock.read.mock.calls) {
    expect(command).toBeInstanceOf(GetItemCommand);
    expect(command.input).toMatchObject({
      TableName: "ManagerProfile",
      ConsistentRead: true,
      ProjectionExpression: "#f0, #f1",
      ExpressionAttributeNames: { "#f0": "id", "#f1": "owner" },
    });
  }
});

function create(id: string, alias: string) {
  return register({
    identity: { sub: id },
    arguments: {
      alias,
      teamName: "Test Club",
      nationality: "NL",
      preferredLanguage: "en",
      preferredMatchTimeGmt: "17:00",
      expectedDraft: "saved",
    },
  });
}
function rename(id: string, alias: string, expectedAlias = "Old" + id, avatarKey?: string) {
  existingProfiles.add(id);
  return update({
    identity: { sub: id },
    arguments: {
      managerProfileId: id,
      alias,
      expectedAlias,
      teamName: "New Team",
      expectedTeamName: "Original Team",
      avatarKey,
    },
  });
}

test.each(["two registrations", "two renames", "registration and rename"])(
  "%s cannot claim the same case-insensitive name",
  async (scenario) => {
    const firstEdits = scenario === "two renames";
    const secondEdits = scenario !== "two registrations";
    if (firstEdits) {
      claims.set("oldone", "one");
    }
    if (secondEdits) {
      claims.set("oldtwo", "two");
    }
    const results = await Promise.allSettled([
      firstEdits ? rename("one", "New_Manager") : create("one", "New_Manager"),
      secondEdits ? rename("two", "NEW_manager") : create("two", "NEW_manager"),
    ]);
    const winner = claims.get("new_manager");
    const subjects = mock.read.mock.calls.map(([command]) => command.input.Key?.id.S);
    // Registration checks absence once. Rename rechecks the owner after acquiring the lease.
    expect(subjects.filter((id) => id === "one")).toHaveLength(firstEdits ? 2 : 1);
    expect(subjects.filter((id) => id === "two")).toHaveLength(secondEdits ? 2 : 1);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.find((result) => result.status === "rejected")?.reason).toMatchObject({
      message: aliasTaken,
    });
    expect(["one", "two"]).toContain(winner);
    expect(claims.has("oldone")).toBe(firstEdits && winner !== "one");
    expect(claims.has("oldtwo")).toBe(secondEdits && winner !== "two");
    expect(mock.leases.size).toBe(0);
  },
);

test("rename fences the profile, releases the old spelling and lets another manager reuse it", async () => {
  claims.set("oldone", "one");
  await rename("one", "Chosen");
  const writes = mock.commit.mock.calls[0][0];
  expect(writes).toHaveLength(3);
  expect(writes[0].Update?.ConditionExpression).toContain("avatarUpdateLeaseToken = :lease");
  expect(writes[0].Update?.ConditionExpression).toContain(
    "#original_teamName = :original_teamName",
  );
  expect(writes[0].Update?.ExpressionAttributeNames?.["#original_teamName"]).toBe("teamName");
  expect(writes[0].Update?.ExpressionAttributeValues).toMatchObject({
    ":original_teamName": { S: "Original Team" },
    ":previous": { S: "Oldone" },
    ":owner": { S: "one::name" },
    ":lease": { S: expect.any(String) },
  });
  expect(writes[0].Update?.UpdateExpression).toContain("SET");
  expect(claims.has("oldone")).toBe(false);
  await create("two", "OLDONE");
  expect(claims.get("oldone")).toBe("two");
  expect(claims.get("chosen")).toBe("one");
});

test("a case-only change can adopt an unreserved legacy alias without touching the key twice", async () => {
  await rename("one", "OLDONE");
  expect(mock.commit.mock.calls[0][0]).toHaveLength(2);
  expect(claims.get("oldone")).toBe("one");
});
test("a backfilled alias blocks both registration and rename without releasing the previous name", async () => {
  claims.set("newname", "other");
  claims.set("oldone", "one");
  await expect(create("two", "NewName")).rejects.toThrow(aliasTaken);
  await expect(rename("one", "NEWNAME")).rejects.toThrow(aliasTaken);
  expect(claims.get("newname")).toBe("other");
  expect(claims.get("oldone")).toBe("one");
  expect(mock.leases.size).toBe(0);
});
test.each([
  ["None, None, None, ConditionalCheckFailed", aliasTaken],
  ["None, None, ConditionalCheckFailed, None", staleProfile],
])("message-only cancellation [%s] identifies the failed condition", async (codes, expected) => {
  mock.commit.mockRejectedValueOnce(
    Object.assign(new Error("Transaction cancelled [" + codes + "]"), {
      name: "TransactionCanceledException",
    }),
  );
  await expect(create("one", "Chosen")).rejects.toThrow(expected);
});
test("a stale profile or spoofed owner cannot change a reservation", async () => {
  await expect(rename("one", "NewName", "Earlier")).rejects.toThrow(staleProfile);
  await expect(
    update({
      identity: { sub: "other" },
      arguments: { managerProfileId: "one", alias: "NewName", expectedAlias: "Oldone" },
    }),
  ).rejects.toThrow("Not authorized");
  expect(mock.commit).not.toHaveBeenCalled();
  expect(mock.leases.size).toBe(0);
});
test("a stale release cannot remove another manager's reservation", async () => {
  claims.set("oldone", "other");
  await expect(rename("one", "Chosen")).rejects.toThrow(staleProfile);
  expect(claims.get("oldone")).toBe("other");
  expect(claims.has("chosen")).toBe(false);
});
test("an aborted transaction can be retried, an uncertain response cannot", async () => {
  mock.commit.mockRejectedValueOnce(canceled(["None", "TransactionConflict"]));
  await create("one", "Chosen");
  expect(mock.commit).toHaveBeenCalledTimes(2);
  expect(mock.commit.mock.calls[0]).toEqual(mock.commit.mock.calls[1]);
  mock.commit.mockRejectedValueOnce(new Error("offline"));
  await expect(rename("two", "Another")).rejects.toThrow("offline");
  expect(mock.commit).toHaveBeenCalledTimes(3);
});
test("an alias collision after validating and storing an avatar never swaps the pointer or deletes staging", async () => {
  claims.set("taken", "other");
  const image = encode({ width: 128, height: 128, data: new Uint8Array(128 * 128 * 4) });
  mock.upload
    .mockResolvedValueOnce({
      ContentType: "image/jpeg",
      Body: { transformToByteArray: async () => image.data },
    })
    .mockResolvedValueOnce({});
  const path =
    "avatar-staging/eu-central-1:12345678-1234-1234-1234-123456789012/one/avatar-file.jpg";
  await expect(rename("one", "Taken", "Oldone", path)).rejects.toThrow(aliasTaken);
  const updateWrite = mock.commit.mock.calls[0][0][0].Update;
  expect(updateWrite?.ConditionExpression).toContain("avatarCleanupKey = :pending");
  expect(updateWrite?.ExpressionAttributeValues?.[":pending"].S).toBe(
    path.replace("avatar-staging", "avatars"),
  );
  expect(mock.upload).toHaveBeenCalledTimes(2);
  expect(mock.upload.mock.calls[0][0]).toBeInstanceOf(GetObjectCommand);
  expect(mock.upload.mock.calls[1][0]).toBeInstanceOf(PutObjectCommand);
  expect(mock.leases.size).toBe(0);
});
