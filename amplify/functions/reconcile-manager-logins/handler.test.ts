import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import type {
  AdminGetUserCommand,
  AdminGetUserCommandOutput,
  ListUsersCommand,
  ListUsersCommandOutput,
} from "@aws-sdk/client-cognito-identity-provider";
import type { UpdateItemCommand } from "@aws-sdk/client-dynamodb";
import { handler } from "./handler";
import { aliasScanAttributes, aliasScanFields, managerAliasPartitionKey } from "./fields";
import { orphanDeletionDate } from "../shared/missing-login";
import { valueOf } from "../shared/onboarding-store";
import type { Row } from "../shared/onboarding-store";

const api = vi.hoisted(() => ({
  list: vi.fn<(input: unknown) => Promise<Partial<ListUsersCommandOutput>>>(),
  get: vi.fn<(input: unknown) => Promise<Partial<AdminGetUserCommandOutput>>>(),
  read: vi.fn(),
  scan: vi.fn<() => Array<Row>>(),
  write: vi.fn<(request: UpdateItemCommand) => Promise<void>>(),
}));
vi.mock("../shared/onboarding-store", async (actual) => ({
  ...(await actual<object>()),
  db: { send: api.write },
  read: api.read,
  async *scan(model: string, fields: Array<string>) {
    expect(model).toBe("ManagerAlias");
    expect(fields).toEqual(["managerProfileId"]);
    yield* api.scan();
  },
}));
vi.mock("@aws-sdk/client-cognito-identity-provider", async (importOriginal) => {
  const sdk = await importOriginal<object>();
  return {
    ...sdk,
    CognitoIdentityProviderClient: class {
      send(request: ListUsersCommand | AdminGetUserCommand) {
        if ("AttributesToGet" in request.input) {
          return api.list(request.input);
        }
        if ("Username" in request.input) {
          return api.get(request.input);
        }
        throw new Error("Unexpected Cognito operation.");
      }
    },
  };
});

const club = "11111111-2222-4333-8444-555555555555";
const other = "22222222-1111-4333-8444-555555555555";
const absent = Object.assign(new Error("Missing"), { name: "UserNotFoundException" });
const now = "2026-12-27T15:15:00.000Z";
const reservation = (id: string) => ({ managerProfileId: valueOf(id) });
function profile(id = club): Row {
  return {
    id: valueOf(id),
    owner: valueOf(id + "::manager"),
    createdAt: valueOf("2026-09-01T12:00:00Z"),
    managerProfilePartition: valueOf("GLOBAL"),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(now));
  vi.stubEnv("MANAGER_USER_POOL_ID", "test-pool");
  vi.stubEnv("ONBOARDING_ManagerProfile", "profiles");
  api.list.mockReset().mockResolvedValue({ Users: [] });
  api.get.mockReset().mockRejectedValue(absent);
  api.scan.mockReset().mockReturnValue([reservation(club)]);
  api.read.mockReset().mockImplementation(async (_model: string, id: string) => profile(id));
  api.write.mockReset().mockResolvedValue(undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

test.each([
  ["2026-12-28T23:59:59.999Z", "2027-01-01"],
  ["2026-12-29T00:00:00.000Z", "2027-01-01"],
  ["2026-12-29T00:00:00.001Z", "2027-02-01"],
  ["2026-12-31T23:59:59.999Z", "2027-02-01"],
  ["2027-01-01T00:00:00.000Z", "2027-02-01"],
  ["2027-02-26T00:00:00.000Z", "2027-03-01"],
  ["2028-02-27T00:00:01.000Z", "2028-04-01"],
  ["2026-11-28T00:00:00.000Z", "2026-12-01"],
])("season boundary with a strict 72-hour UTC grace period at %s", (start, due) => {
  expect(orphanDeletionDate(new Date(start))).toBe(due);
});

test("the alias scan allows the partition key but requests only the club ID", () => {
  expect(managerAliasPartitionKey).toBe("id");
  expect(aliasScanAttributes).toEqual(["id", "managerProfileId"]);
  expect(aliasScanFields).toEqual(["managerProfileId"]);
});

test("finish the directory before checking missing registrations, including disabled logins", async () => {
  api.list.mockResolvedValueOnce({ Users: [], PaginationToken: "more" }).mockResolvedValueOnce({
    Users: [{ Enabled: false, Attributes: [{ Name: "sub", Value: club }] }],
  });
  await handler();
  expect(api.list).toHaveBeenLastCalledWith({
    UserPoolId: "test-pool",
    AttributesToGet: ["sub"],
    Limit: 60,
    PaginationToken: "more",
  });
  expect(api.get).not.toHaveBeenCalled();
  expect(api.read).not.toHaveBeenCalled();
  expect(api.write).not.toHaveBeenCalled();
});
test("an index omission cannot mark a present or disabled login", async () => {
  api.get.mockResolvedValue({ Enabled: false });
  await handler();
  expect(api.get).toHaveBeenCalledWith({ UserPoolId: "test-pool", Username: club });
  expect(api.write).not.toHaveBeenCalled();
});
test("mark just the original club after confirmed absence, even if another login exists", async () => {
  api.list.mockResolvedValue({ Users: [{ Attributes: [{ Name: "sub", Value: other }] }] });
  api.scan.mockReturnValue([reservation(other), reservation(club)]);
  await handler();
  expect(api.write).toHaveBeenCalledTimes(1);
  const { input } = api.write.mock.calls[0][0];
  expect(input.Key).toEqual({ id: valueOf(club) });
  expect(input.TableName).toBe("profiles");
  expect(input.UpdateExpression).toBe(
    "SET orphanedAt = :now, deletionDate = :due, deletionRevision = :next, updatedAt = :now",
  );
  expect(input.ExpressionAttributeValues).toMatchObject({
    ":due": valueOf("2027-01-01"),
    ":now": valueOf(now),
    ":next": valueOf(1),
    ":owner": profile().owner,
    ":created": profile().createdAt,
  });
  for (const field of [
    "#owner",
    "createdAt",
    "deletionRevision",
    "deletionDate",
    "deletionStartedAt",
    "orphanedAt",
    "managerProfilePartition",
  ]) {
    expect(input.ConditionExpression).toContain(field);
  }
});
test("a previous voluntary request is replaced only against its exact revision and date", async () => {
  api.read.mockResolvedValue({
    ...profile(),
    deletionRevision: valueOf(7),
    deletionDate: valueOf("2027-02-01"),
  });
  await handler();
  const { input } = api.write.mock.calls[0][0];
  expect(input.ExpressionAttributeValues).toMatchObject({
    ":rev": valueOf(7),
    ":next": valueOf(8),
    ":date": valueOf("2027-02-01"),
    ":due": valueOf("2027-01-01"),
  });
  expect(input.ConditionExpression).toContain("deletionDate = :date");
  expect(input.ConditionExpression).toContain("deletionRevision = :rev");
});
test.each([
  "TooManyRequestsException",
  "ResourceNotFoundException",
  "AccessDeniedException",
  "TimeoutError",
])("a %s must not mark that manager or suppress checking another", async (name) => {
  api.scan.mockReturnValue([reservation(club), reservation(other)]);
  api.get.mockRejectedValueOnce(Object.assign(new Error("failure"), { name }));
  await expect(handler()).rejects.toThrow("Retry reconciliation");
  expect(api.write).toHaveBeenCalledTimes(1);
  expect(api.write.mock.calls[0][0].input.Key).toEqual({ id: valueOf(other) });
});
test("incomplete or looping pages stop before any writes", async () => {
  api.list.mockResolvedValue({ Users: [], PaginationToken: "stuck" });
  await expect(handler()).rejects.toThrow("cursor");
  api.list.mockResolvedValue({ Users: [{ Attributes: [] }] });
  await expect(handler()).rejects.toThrow("subject");
  api.list.mockResolvedValue({});
  await expect(handler()).rejects.toThrow("directory");
  expect(api.write).not.toHaveBeenCalled();
});
test("malformed or mismatched owners never become login lookups", async () => {
  for (const owner of [other, club + "::", club + ":: ", club + "::manager::extra"]) {
    api.read.mockResolvedValueOnce({ ...profile(), owner: valueOf(owner) });
    await expect(handler()).rejects.toThrow("Retry");
  }
  api.scan.mockReturnValue([reservation("invalid@example.test")]);
  await expect(handler()).rejects.toThrow("Retry");
  expect(api.get).not.toHaveBeenCalled();
  expect(api.write).not.toHaveBeenCalled();
});
test("a plain subject is preserved in the conditional absence marker", async () => {
  api.read.mockResolvedValueOnce({ ...profile(), owner: valueOf(club) });
  await handler();
  expect(api.write.mock.calls[0][0].input.ExpressionAttributeValues?.[":owner"]).toEqual(
    valueOf(club),
  );
});
test("a removed club, irreversible claim and support deferral are left alone", async () => {
  api.read
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce({ ...profile(), deletionStartedAt: valueOf(now) })
    .mockResolvedValueOnce({
      ...profile(),
      orphanedAt: valueOf(now),
      deletionDate: valueOf("2027-06-01"),
    });
  await handler();
  await handler();
  await handler();
  expect(api.get).not.toHaveBeenCalled();
  expect(api.write).not.toHaveBeenCalled();
});
test("an ambiguous write acknowledged on retry cannot move a deadline after the cutoff", async () => {
  api.write.mockRejectedValueOnce(new Error("lost reply"));
  await expect(handler()).rejects.toThrow("Retry");
  vi.setSystemTime(new Date("2026-12-31T20:00:00Z"));
  api.read.mockResolvedValue({
    ...profile(),
    orphanedAt: valueOf(now),
    deletionDate: valueOf("2027-01-01"),
  });
  await handler();
  expect(api.write).toHaveBeenCalledTimes(1);
});
test("concurrent confirmation or support action wins, unrelated conflicts are retried", async () => {
  api.write.mockRejectedValue(
    Object.assign(new Error("changed"), { name: "ConditionalCheckFailedException" }),
  );
  api.read
    .mockResolvedValueOnce(profile())
    .mockResolvedValueOnce({ ...profile(), orphanedAt: valueOf(now) });
  await handler();
  await expect(handler()).rejects.toThrow("Retry");
  expect(api.write).toHaveBeenCalledTimes(2);
});
