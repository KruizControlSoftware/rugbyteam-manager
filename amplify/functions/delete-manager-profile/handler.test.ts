import { afterEach, expect, test, vi } from "vite-plus/test";
import { handler } from "./handler";

import type { TransactWriteItem } from "@aws-sdk/client-dynamodb";
import type { Row } from "../shared/onboarding-store";
const db = vi.hoisted(() => ({
  read: vi.fn(),
  commit: vi.fn(),
  rows: vi.fn<(model: string) => Array<Row>>(),
}));
vi.mock(import("../shared/onboarding-store"), async (actual) => ({
  ...(await actual()),
  ...db,
  async *scan(model) {
    yield* db.rows(model);
  },
}));
afterEach(() => {
  vi.unstubAllEnvs();
});
const client = vi.hoisted(() => ({
  models: {},
  graphql: vi.fn(),
  removeObject: vi.fn(),
  removeLogin: vi.fn(),
}));
vi.mock("aws-amplify", () => ({ Amplify: { configure: vi.fn() } }));
vi.mock("aws-amplify/data", () => ({ generateClient: () => client }));
vi.mock("@aws-amplify/backend/function/runtime", () => ({
  getAmplifyDataClientConfig: async () => ({}),
}));
vi.mock("$amplify/env/delete-manager-profile", () => ({ env: { AVATAR_BUCKET_NAME: "mock" } }));
vi.mock("@aws-sdk/client-cognito-identity-provider", () => ({
  CognitoIdentityProviderClient: class {
    send = client.removeLogin;
  },
  AdminDeleteUserCommand: class {
    constructor(readonly input: unknown) {}
  },
}));
vi.mock("@aws-sdk/client-s3", () => ({
  S3Client: class {
    send = client.removeObject;
  },
  DeleteObjectCommand: class {
    constructor(readonly input: unknown) {}
  },
}));

const request = { internalCleanup: true, managerProfileId: "club" };
const empty = async () => ({ data: [] });
function pendingDeletion() {
  const owner = "club::test";
  const run = {
    id: "club",
    owner,
    ownerSub: "club",
    managerProfileId: "club",
    avatarKey: "avatars/eu-central-1:12345678-1234-1234-1234-123456789012/club/avatar-current.jpg",
  };
  db.rows.mockReset().mockReturnValue([]);
  client.removeLogin.mockReset().mockResolvedValue({});
  vi.stubEnv("MANAGER_USER_POOL_ID", "test-pool");
  let exists = true;
  for (const name of [
    "ManagerProfile",
    "ManagerAlias",
    "ProfileDeletionRun",
    "SeasonArchive",
    "ClubDraft",
  ]) {
    vi.stubEnv("ONBOARDING_" + name, name);
  }
  db.read.mockReset().mockImplementation(async () =>
    exists
      ? {
          owner: { S: owner },
          alias: { S: "Manager" },
          deletionStartedAt: { S: "started" },
        }
      : undefined,
  );
  const removeProfile = vi.fn<(items: Array<TransactWriteItem>) => void>();
  const removeRun = vi.fn<(items: Array<TransactWriteItem>) => Promise<void>>();
  db.commit.mockReset().mockImplementation(async (items: Array<TransactWriteItem>) => {
    if (items[0]?.Delete?.TableName === "ProfileDeletionRun") {
      await removeRun(items);
    } else if (items[1]?.Delete?.TableName === "ManagerProfile") {
      exists = false;
      removeProfile(items);
    }
  });
  const home = vi.fn<() => Promise<{ data: Array<{ id: string }> }>>(empty);
  client.graphql
    .mockReset()
    .mockImplementation(async ({ variables }: { variables: { input: unknown } }) => ({
      data: { updateProfileDeletionRun: variables.input },
    }));
  client.removeObject.mockReset();
  client.models = {
    ManagerProfile: {
      get: async () => ({ data: exists ? { id: "club", owner } : null }),
      list: empty,
    },
    ProfileDeletionRun: { get: async () => ({ data: run }) },
    Match: {
      listMatchesByHomeTeamAndDate: home,
      listMatchesByAwayTeamAndDate: empty,
      get: async () => ({ data: { id: "game", status: "live" } }),
    },
    TrainingSchedule: { listTrainingSchedulesByManagerAndWeek: empty },
    TrainingOption: { listTrainingOptionsByManagerProfileId: empty },
    DailySettlement: { listDailySettlementsByManagerAndStatus: empty },
    WeeklyCycleRun: { listWeeklyCycleRunsByManagerAndStatus: empty },
    Player: { listPlayersByManagerProfileId: empty },
    MatchHistory: { listMatchHistoryByManagerAndDate: empty },
    LeagueStanding: { listStandingsByTeamId: empty },
    GlobalRanking: { delete: async () => ({ data: { id: "club" } }) },
    SeasonArchive: { list: empty },
  };
  return { removeProfile, removeRun, home, run };
}

test("a live fixture keeps the profile and deletion journal until the game ends", async () => {
  const { removeProfile, removeRun, home } = pendingDeletion();
  home.mockResolvedValueOnce({ data: [{ id: "game" }] });
  await expect(handler(request)).rejects.toThrow("still live");
  expect(removeProfile).not.toHaveBeenCalled();
  expect(client.removeObject).not.toHaveBeenCalled();
  expect(client.removeLogin).not.toHaveBeenCalled();
  expect(removeRun).not.toHaveBeenCalled();
  await expect(handler(request)).resolves.toBe("completed");
  expect(removeRun).toHaveBeenCalledTimes(1);
});

test.each([
  ["scheduled", undefined, "result is incomplete"],
  ["completed", undefined, "result is incomplete"],
  ["completed", 0, "deciding score"],
] as const)(
  "profile deletion preserves an unresolved %s fixture discovered by the team index (%#)",
  async (status, awayScore, reason) => {
    const { removeProfile, removeRun, home } = pendingDeletion();
    home.mockResolvedValueOnce({ data: [{ id: "game" }] });
    const remove = vi.fn();
    Object.assign(client.models, {
      Match: {
        listMatchesByHomeTeamAndDate: home,
        get: async () => ({
          data: {
            id: "game",
            status,
            seasonMonth: "2020-12",
            competitionType: "cup",
            homeScore: 0,
            awayScore,
          },
        }),
        delete: remove,
      },
    });
    await expect(handler(request)).rejects.toThrow(reason);
    expect(remove).not.toHaveBeenCalled();
    expect(removeProfile).not.toHaveBeenCalled();
    expect(removeRun).not.toHaveBeenCalled();
  },
);

test("a failed avatar delete preserves the journal and retries even after profile removal", async () => {
  const { removeProfile, removeRun, run } = pendingDeletion();
  client.removeObject.mockRejectedValueOnce(new Error("offline")).mockResolvedValue({});
  await expect(handler(request)).rejects.toThrow("offline");
  expect(client.removeLogin).not.toHaveBeenCalled();
  expect(removeProfile).toHaveBeenCalledTimes(1);
  expect(removeProfile.mock.calls[0][0]).toMatchObject([
    {
      ConditionCheck: {
        TableName: "ProfileDeletionRun",
        ExpressionAttributeValues: { ":sub": { S: "club" } },
      },
    },
    {
      Delete: {
        TableName: "ManagerProfile",
        ExpressionAttributeValues: { ":started": { S: "started" } },
      },
    },
    {
      Delete: {
        TableName: "ManagerAlias",
        Key: { id: { S: "manager" } },
        ExpressionAttributeValues: { ":manager": { S: "club" } },
      },
    },
  ]);
  expect(removeRun).not.toHaveBeenCalled();
  await expect(handler(request)).resolves.toBe("completed");
  expect(removeProfile).toHaveBeenCalledTimes(1);
  expect(client.removeObject).toHaveBeenCalledTimes(2);
  expect(client.removeObject.mock.calls[1][0]).toMatchObject({ input: { Key: run.avatarKey } });
  expect(removeRun).toHaveBeenCalledTimes(1);
});

test("an avatar belonging to another subject stops cleanup before deletion", async () => {
  const { removeProfile, run } = pendingDeletion();
  run.avatarKey = "avatars/identity/other/avatar.jpg";
  await expect(handler(request)).rejects.toThrow("not owned");
  expect(removeProfile).not.toHaveBeenCalled();
  expect(client.removeObject).not.toHaveBeenCalled();
});

test.each([true, false])(
  "retiring a club keeps all places and scores in list archive %s",
  async (list) => {
    pendingDeletion();
    const first = {
      teamId: "club",
      teamName: "Departing",
      rank: 1,
      tablePoints: 4,
      isBot: true,
      division: 1,
      won: 1,
      played: 1,
      drawn: 0,
      lost: 0,
      pointsFor: 10,
      pointsAgainst: 5,
      bonusPoints: 0,
    };
    const second = {
      ...first,
      teamId: "other",
      teamName: "Other",
      isBot: false,
      rank: 2,
      tablePoints: 1,
    };
    const rows = [first, second];
    const standings = list
      ? {
          L: rows.map((entry) => ({
            M: Object.fromEntries(
              Object.entries(entry).map(([field, value]) => [
                field,
                typeof value === "string"
                  ? { S: value }
                  : typeof value === "boolean"
                    ? { BOOL: value }
                    : { N: String(value) },
              ]),
            ),
          })),
        }
      : { S: JSON.stringify(rows) };
    db.rows.mockImplementation((model) =>
      model === "SeasonArchive" ? [{ id: { S: "prior" }, standings }] : [],
    );
    await handler(request);
    const update = db.commit.mock.calls[1][0][0].Update;
    expect(update.ConditionExpression).toBe("#rows = :previous");
    expect(update.ExpressionAttributeValues[":previous"]).toEqual(standings);
    const result = update.ExpressionAttributeValues[":next"];
    if (list) {
      expect(result.L[0].M).toMatchObject({
        teamId: { S: "former-club-1" },
        teamName: { S: "Former club" },
        rank: { N: "1" },
        tablePoints: { N: "4" },
        isBot: { BOOL: false },
      });
      expect(result.L[1]).toEqual(standings.L?.[1]);
    } else {
      expect(JSON.parse(result.S)).toEqual([
        { ...first, teamId: "former-club-1", teamName: "Former club", isBot: false },
        second,
      ]);
    }
  },
);

test.each(["avatarKey", "avatarCleanupKey"])(
  "permanent removal leaves files referenced by another profile's %s",
  async (field) => {
    const { run, removeRun } = pendingDeletion();
    db.rows.mockImplementation((model) =>
      model === "ManagerProfile" ? [{ id: { S: "other" }, [field]: { S: run.avatarKey } }] : [],
    );
    await expect(handler(request)).resolves.toBe("completed");
    expect(client.removeObject).not.toHaveBeenCalled();
    expect(removeRun).toHaveBeenCalledTimes(1);
  },
);
test("an identity-only legacy path cannot authorize a permanent deletion", async () => {
  const { run, removeProfile, removeRun } = pendingDeletion();
  run.avatarKey = "avatars/eu-central-1:12345678-1234-1234-1234-123456789012/avatar-128.jpg";
  await expect(handler(request)).rejects.toThrow("not owned");
  expect(removeProfile).not.toHaveBeenCalled();
  expect(removeRun).not.toHaveBeenCalled();
  expect(client.removeObject).not.toHaveBeenCalled();
});

test("a replacement just before a deletion claim is captured in the recovery journal", async () => {
  const { run, removeRun } = pendingDeletion();
  const fresh = run.avatarKey.replace("current", "new");
  const deletionDate = "2020-01-01";
  const create = vi.fn(async (input: unknown) => ({ data: input }));
  Object.assign(client.models, {
    ProfileDeletionRun: { get: async () => ({ data: null }), create },
    ManagerProfile: {
      get: async () => ({
        data: { id: run.id, owner: run.owner, deletionDate, avatarKey: run.avatarKey },
      }),
    },
  });
  db.read.mockResolvedValueOnce({
    owner: { S: run.owner },
    deletionStartedAt: { S: "started" },
    deletionDate: { S: deletionDate },
    avatarKey: { S: fresh },
    avatarCleanupKey: { S: run.avatarKey },
  });
  await expect(handler(request)).resolves.toBe("completed");
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({ avatarKey: fresh, avatarCleanupKey: run.avatarKey }),
  );
  expect(client.removeObject).toHaveBeenCalledTimes(2);
  for (const Key of [fresh, run.avatarKey]) {
    expect(client.removeObject).toHaveBeenCalledWith(
      expect.objectContaining({ input: expect.objectContaining({ Key }) }),
    );
  }
  expect(removeRun).toHaveBeenCalledTimes(1);
});

test("permanent deletion removes only the original login, then exchanges the leased journal for a temporary block", async () => {
  const { removeRun } = pendingDeletion();
  const before = Math.floor(Date.now() / 1000);
  await expect(handler(request)).resolves.toBe("completed");
  expect(client.removeLogin).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ input: { UserPoolId: "test-pool", Username: "club" } }),
  );
  expect(client.removeLogin).toHaveBeenCalledBefore(removeRun);
  const [journal, block] = removeRun.mock.calls[0][0];
  expect(journal.Delete).toMatchObject({
    TableName: "ProfileDeletionRun",
    Key: { id: { S: "club" } },
    ConditionExpression: expect.stringContaining("cleanupLeaseToken = :token"),
    ExpressionAttributeValues: {
      ":sub": { S: "club" },
      ":id": { S: "club" },
      ":token": { S: expect.any(String) },
    },
  });
  expect(block.Put?.TableName).toBe("ClubDraft");
  expect(block.Put?.Item).toEqual({
    id: { S: "club" },
    retired: { BOOL: true },
    expiresAt: { N: expect.any(String) },
  });
  expect(Number(block.Put?.Item?.expiresAt.N)).toBeGreaterThanOrEqual(before + 48 * 3600);
});

test("a lost login deletion reply or interrupted final transaction leaves cleanup retryable", async () => {
  const { removeRun, removeProfile } = pendingDeletion();
  client.removeLogin
    .mockRejectedValueOnce(new Error("lost reply"))
    .mockRejectedValue(
      Object.assign(new Error("already removed"), { name: "UserNotFoundException" }),
    );
  await expect(handler(request)).rejects.toThrow("lost reply");
  expect(removeRun).not.toHaveBeenCalled();
  removeRun.mockRejectedValueOnce(new Error("interrupted"));
  await expect(handler(request)).rejects.toThrow("interrupted");
  await expect(handler(request)).resolves.toBe("completed");
  expect(removeProfile).toHaveBeenCalledTimes(1);
  expect(client.removeLogin).toHaveBeenCalledTimes(3);
  for (const [command] of client.removeLogin.mock.calls) {
    expect(command.input.Username).toBe("club");
  }
});

test("cleanup refuses a journal targeting a different login even after profile removal", async () => {
  const { run } = pendingDeletion();
  Object.assign(client.models, { ManagerProfile: { get: async () => ({ data: null }) } });
  run.ownerSub = "someone-else";
  run.owner = "someone-else::test";
  await expect(handler(request)).rejects.toThrow("owner");
  expect(db.commit).not.toHaveBeenCalled();
  expect(client.removeLogin).not.toHaveBeenCalled();
});

test("missing pool configuration stops before deleting data", async () => {
  pendingDeletion();
  vi.stubEnv("MANAGER_USER_POOL_ID", undefined);
  await expect(handler(request)).rejects.toThrow("pool");
  expect(db.commit).not.toHaveBeenCalled();
  expect(client.removeLogin).not.toHaveBeenCalled();
});
