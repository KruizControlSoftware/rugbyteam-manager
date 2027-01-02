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
type LoginRequest = { input: { Username: string; UserPoolId: string } };
const client = vi.hoisted(() => ({
  models: {},
  graphql: vi.fn(),
  removeObject: vi.fn(),
  removeLogin: vi.fn<(input: LoginRequest) => Promise<Record<string, never>>>(),
  checkLogin: vi.fn<(input: LoginRequest) => Promise<{ Enabled: boolean }>>(),
}));
vi.mock("aws-amplify", () => ({ Amplify: { configure: vi.fn() } }));
vi.mock("aws-amplify/data", () => ({ generateClient: () => client }));
vi.mock("@aws-amplify/backend/function/runtime", () => ({
  getAmplifyDataClientConfig: async () => ({}),
}));
vi.mock("$amplify/env/delete-manager-profile", () => ({ env: { AVATAR_BUCKET_NAME: "mock" } }));
vi.mock("@aws-sdk/client-cognito-identity-provider", () => ({
  CognitoIdentityProviderClient: class {
    send(request: LoginRequest) {
      return "check" in request ? client.checkLogin(request) : client.removeLogin(request);
    }
  },
  AdminGetUserCommand: class {
    readonly check = true;
    constructor(readonly input: unknown) {}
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

const realSub = "11111111-2222-4333-8444-555555555555";
const request = { internalCleanup: true, managerProfileId: realSub };
const empty = async () => ({ data: [] });
const claimedAt = "2020-01-01T10:00:00.000Z";
const journalAt = "2020-01-01T10:00:01.000Z";
function stored(row: Record<string, string | number | null | undefined>): Row {
  return Object.fromEntries(
    Object.entries(row)
      .filter(([, v]) => v !== undefined && v !== null)
      .map(([field, value]) => [
        field,
        typeof value === "number" ? { N: String(value) } : { S: String(value) },
      ]),
  );
}
function pendingDeletion(id = realSub) {
  const owner = id + "::test";
  const run = {
    id,
    owner,
    ownerSub: id,
    managerProfileId: id,
    status: "deleting",
    createdAt: journalAt,
    deletionDate: "2020-01-01",
    cleanupLeaseToken: null as string | null,
    avatarKey:
      "avatars/eu-central-1:12345678-1234-1234-1234-123456789012/" + id + "/avatar-current.jpg",
  };
  db.rows.mockReset().mockReturnValue([]);
  client.removeLogin.mockReset().mockResolvedValue({});
  client.checkLogin.mockReset().mockResolvedValue({ Enabled: true });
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
  const profile = {
    id,
    owner,
    alias: "Manager",
    createdAt: "2019-01-01T00:00:00Z",
    deletionStartedAt: claimedAt,
    deletionDate: run.deletionDate,
  };
  const state = { journal: true, profile: true };
  db.read.mockReset().mockImplementation(async (model: string) => {
    if (model === "ProfileDeletionRun") {
      return state.journal ? stored(run) : undefined;
    }
    return exists && state.profile ? stored(profile) : undefined;
  });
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
    .mockImplementation(
      async ({ variables }: { variables: { input: Record<string, string | null> } }) => {
        if ("cleanupLeaseToken" in variables.input) {
          run.cleanupLeaseToken = variables.input.cleanupLeaseToken;
        }
        return { data: { updateProfileDeletionRun: variables.input } };
      },
    );
  client.removeObject.mockReset();
  client.models = {
    ManagerProfile: {
      get: async () => ({ data: exists ? { id, owner } : null }),
      list: empty,
    },
    ProfileDeletionRun: {
      create: vi.fn(async (input) => {
        state.journal = true;
        Object.assign(run, input);
        return { data: input };
      }),
    },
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
    GlobalRanking: { delete: async () => ({ data: { id } }) },
    SeasonArchive: { list: empty },
  };
  return { removeProfile, removeRun, home, run, profile, state };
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
        ExpressionAttributeValues: { ":sub": { S: realSub } },
      },
    },
    {
      Delete: {
        TableName: "ManagerProfile",
        ExpressionAttributeValues: { ":started": { S: claimedAt } },
      },
    },
    {
      Delete: {
        TableName: "ManagerAlias",
        Key: { id: { S: "manager" } },
        ExpressionAttributeValues: { ":manager": { S: realSub } },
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
      teamId: realSub,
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

function dueOrphan() {
  pendingDeletion();
  client.checkLogin.mockReset();
  const id = realSub;
  const profile = {
    id,
    owner: id + "::original",
    createdAt: "2019-01-01T00:00:00Z",
    orphanedAt: "2020-01-15T12:00:00Z",
    deletionDate: "2020-02-01",
    deletionRevision: 3,
  };
  db.read.mockImplementation(async (model: string) =>
    model === "ManagerProfile" ? stored(profile) : undefined,
  );
  return { profile, input: { ...request, managerProfileId: id } };
}
test("a present login, verification failure or shortened grace period cannot start cleanup", async () => {
  const { profile, input } = dueOrphan();
  client.checkLogin
    .mockResolvedValueOnce({ Enabled: false })
    .mockRejectedValueOnce(new Error("network"));
  await expect(handler(input)).rejects.toThrow("paused");
  await expect(handler(input)).rejects.toThrow("verified");
  profile.orphanedAt = "2020-01-31T22:00:00Z";
  client.checkLogin.mockRejectedValueOnce(
    Object.assign(new Error("gone"), { name: "UserNotFoundException" }),
  );
  await expect(handler(input)).rejects.toThrow("paused");
  expect(client.checkLogin).toHaveBeenCalledTimes(3);
  expect(client.graphql).not.toHaveBeenCalled();
  expect(client.removeLogin).not.toHaveBeenCalled();
  expect(db.commit).not.toHaveBeenCalled();
});
test("a support deferral between login verification and cleanup blocks the stale claim", async () => {
  const { profile, input } = dueOrphan();
  client.checkLogin.mockRejectedValueOnce(
    Object.assign(new Error("gone"), { name: "UserNotFoundException" }),
  );
  client.graphql.mockImplementationOnce(async () => {
    profile.deletionDate = "2099-01-01";
    profile.deletionRevision++;
    return { errors: [{ message: "ConditionalCheckFailedException" }] };
  });
  await expect(handler(input)).resolves.toBe("not-due");
  expect(client.checkLogin).toHaveBeenCalledWith(
    expect.objectContaining({ input: { UserPoolId: "test-pool", Username: profile.id } }),
  );
  expect(client.graphql.mock.calls[0][0].variables.condition.and).toEqual(
    expect.arrayContaining([
      { owner: { eq: profile.owner } },
      { createdAt: { eq: profile.createdAt } },
      { deletionRevision: { eq: 3 } },
      { orphanedAt: { eq: profile.orphanedAt } },
      { deletionDate: { eq: "2020-02-01", le: expect.any(String) } },
    ]),
  );
  await expect(handler(input)).resolves.toBe("not-due");
  expect(client.checkLogin).toHaveBeenCalledTimes(1);
  expect(client.removeLogin).not.toHaveBeenCalled();
  expect(db.commit).not.toHaveBeenCalled();
});

test("external loss just before a voluntary deadline starts a recovery window instead", async () => {
  const { profile, input } = dueOrphan();
  const old = { ...profile, orphanedAt: undefined };
  db.read.mockImplementation(async (model: string) =>
    model === "ManagerProfile" ? stored(old) : undefined,
  );
  client.checkLogin.mockRejectedValueOnce(
    Object.assign(new Error("gone"), { name: "UserNotFoundException" }),
  );
  await expect(handler(input)).resolves.toBe("not-due");
  const update = client.graphql.mock.calls[0][0].variables.input;
  expect(update).toMatchObject({
    id: profile.id,
    deletionRevision: 4,
    orphanedAt: expect.any(String),
    deletionDate: expect.any(String),
  });
  expect(update.deletionDate > update.orphanedAt).toBe(true);
  expect(update).not.toHaveProperty("deletionStartedAt");
  expect(db.commit).not.toHaveBeenCalled();
  expect(client.removeLogin).not.toHaveBeenCalled();
});

test.each([false, true])(
  "capture the latest avatar and complete the existing cleanup journal, orphan %s",
  async (orphan) => {
    const { run, removeRun, state, profile } = pendingDeletion(realSub);
    const orphanedAt = orphan ? "2019-12-01T00:00:00Z" : undefined;
    if (orphan) {
      const absent = Object.assign(new Error("gone"), { name: "UserNotFoundException" });
      client.checkLogin.mockRejectedValueOnce(absent);
      client.removeLogin.mockRejectedValueOnce(absent);
    }
    const previous = run.avatarKey;
    const fresh = previous.replace("current", "new");
    state.journal = false;
    const create = vi.fn(async (input: unknown) => {
      Object.assign(run, input);
      state.journal = true;
      return { data: { ...run, owner: "test" } };
    });
    Object.assign(client.models, { ProfileDeletionRun: { create } });
    Object.assign(profile, { orphanedAt, avatarKey: run.avatarKey, deletionStartedAt: undefined });
    client.graphql.mockImplementationOnce(async ({ variables }) => {
      expect(variables.condition.and).toContainEqual({ owner: { eq: run.owner } });
      Object.assign(profile, {
        deletionStartedAt: claimedAt,
        avatarKey: fresh,
        avatarCleanupKey: run.avatarKey,
      });
      return { data: { updateManagerProfile: profile } };
    });
    await expect(handler({ ...request, managerProfileId: realSub })).resolves.toBe("completed");
    expect(client.checkLogin).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        avatarKey: fresh,
        avatarCleanupKey: previous,
        owner: profile.owner,
        ownerSub: realSub,
      }),
    );
    expect(client.removeObject).toHaveBeenCalledTimes(2);
    for (const Key of [fresh, previous]) {
      expect(client.removeObject).toHaveBeenCalledWith(
        expect.objectContaining({ input: expect.objectContaining({ Key }) }),
      );
    }
    expect(removeRun).toHaveBeenCalledTimes(1);
  },
);

test("permanent deletion removes only the original login, then exchanges the leased journal for a temporary block", async () => {
  const { removeRun } = pendingDeletion();
  const before = Math.floor(Date.now() / 1000);
  await expect(handler(request)).resolves.toBe("completed");
  expect(client.removeLogin).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ input: { UserPoolId: "test-pool", Username: realSub } }),
  );
  expect(client.removeLogin).toHaveBeenCalledBefore(removeRun);
  const [journal, block] = removeRun.mock.calls[0][0];
  expect(journal.Delete).toMatchObject({
    TableName: "ProfileDeletionRun",
    Key: { id: { S: realSub } },
    ConditionExpression: expect.stringContaining("cleanupLeaseToken = :token"),
    ExpressionAttributeValues: {
      ":sub": { S: realSub },
      ":id": { S: realSub },
      ":token": { S: expect.any(String) },
    },
  });
  expect(block.Put?.TableName).toBe("ClubDraft");
  expect(block.Put?.Item).toEqual({
    id: { S: realSub },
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
    expect(command.input.Username).toBe(realSub);
  }
});

test("cleanup refuses a journal targeting a different login even after profile removal", async () => {
  const { run, state } = pendingDeletion();
  state.profile = false;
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

test.each([
  [realSub, realSub + "::account"],
  [realSub + "::account", realSub],
  [realSub + "::account", realSub + "::other-label"],
])(
  "resumes a stored %s profile with a %s journal using each exact owner",
  async (owner, journalOwner) => {
    const { profile, run, removeProfile, removeRun } = pendingDeletion();
    profile.owner = owner;
    run.owner = journalOwner;
    await expect(handler(request)).resolves.toBe("completed");
    const [check, del] = removeProfile.mock.calls[0][0];
    expect(check.ConditionCheck?.ExpressionAttributeValues?.[":owner"]).toEqual({
      S: journalOwner,
    });
    expect(del.Delete?.ExpressionAttributeValues).toMatchObject({
      ":owner": { S: owner },
      ":created": { S: profile.createdAt },
      ":date": { S: profile.deletionDate },
    });
    expect(removeRun.mock.calls[0][0][0].Delete?.ExpressionAttributeValues?.[":owner"]).toEqual({
      S: journalOwner,
    });
    expect(client.removeLogin).toHaveBeenCalledWith(
      expect.objectContaining({ input: { UserPoolId: "test-pool", Username: realSub } }),
    );
  },
);

test.each(["other::" + realSub, realSub + "::", realSub + "::label::extra", "club-more", ""])(
  "refuses a bad stored profile or journal owner %s before touching club data",
  async (owner) => {
    const { profile, run, home } = pendingDeletion();
    profile.owner = owner;
    await expect(handler(request)).rejects.toThrow("owner");
    profile.owner = realSub;
    run.owner = owner;
    await expect(handler(request)).rejects.toThrow("owner");
    expect(home).not.toHaveBeenCalled();
    expect(db.commit).not.toHaveBeenCalled();
    expect(client.removeLogin).not.toHaveBeenCalled();
    expect(client.removeObject).not.toHaveBeenCalled();
  },
);

test.each(["new club", "new claim", "unclaimed", "different date"])(
  "an old journal cannot start cleanup against a %s",
  async (problem) => {
    const { profile, home } = pendingDeletion();
    if (problem === "new club") {
      profile.createdAt = "2021-01-01T00:00:00Z";
    }
    if (problem === "new claim") {
      profile.deletionStartedAt = "2021-01-01T00:00:00Z";
    }
    if (problem === "unclaimed") {
      profile.deletionStartedAt = "";
    }
    if (problem === "different date") {
      profile.deletionDate = "2099-01-01";
    }
    await expect(handler(request)).rejects.toThrow("claimed manager");
    expect(home).not.toHaveBeenCalled();
    expect(client.removeLogin).not.toHaveBeenCalled();
    expect(db.commit).not.toHaveBeenCalled();
  },
);

test("a lost lease race cannot remove any club data", async () => {
  const { run, home } = pendingDeletion();
  run.cleanupLeaseToken = "another-worker";
  client.graphql.mockResolvedValueOnce({
    errors: [{ message: "ConditionalCheckFailedException" }],
  });
  await expect(handler(request)).resolves.toBe("busy");
  expect(home).not.toHaveBeenCalled();
  expect(db.commit).not.toHaveBeenCalled();
  expect(client.removeLogin).not.toHaveBeenCalled();
});

test.each(["alias", "user@example.invalid", realSub + "::alias"])(
  "cannot resume cleanup using a mutable login identifier %s",
  async (managerProfileId) => {
    pendingDeletion();
    await expect(handler({ ...request, managerProfileId })).rejects.toThrow("owner");
    expect(db.read).not.toHaveBeenCalled();
    expect(client.removeLogin).not.toHaveBeenCalled();
  },
);
test("a stale claim cannot start a journal after the profile was replaced", async () => {
  const { profile, state, home } = pendingDeletion();
  state.journal = false;
  db.read
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(stored(profile))
    .mockResolvedValueOnce(stored({ ...profile, createdAt: "2026-01-01T00:00:00Z" }));
  await expect(handler(request)).rejects.toThrow("claimed manager");
  expect(home).not.toHaveBeenCalled();
  expect(db.commit).not.toHaveBeenCalled();
  expect(client.removeLogin).not.toHaveBeenCalled();
});
test("no profile or journal remains after a completed cleanup retry", async () => {
  const { state } = pendingDeletion();
  state.journal = false;
  state.profile = false;
  await expect(handler(request)).resolves.toBe("not-due");
  expect(db.commit).not.toHaveBeenCalled();
  expect(client.removeLogin).not.toHaveBeenCalled();
});
test("an unclaimed profile cannot be deleted ahead of its scheduled date", async () => {
  const { state, profile } = pendingDeletion();
  state.journal = false;
  Object.assign(profile, { deletionDate: "2099-01-01", deletionStartedAt: undefined });
  await expect(handler(request)).resolves.toBe("not-due");
  expect(client.checkLogin).not.toHaveBeenCalled();
  expect(db.commit).not.toHaveBeenCalled();
  expect(client.removeLogin).not.toHaveBeenCalled();
});

test("a malformed date or revision cannot trigger a cleanup claim", async () => {
  const { profile, state } = pendingDeletion();
  state.journal = false;
  profile.deletionDate = "0000-02-31";
  await expect(handler(request)).rejects.toThrow("date");
  profile.deletionDate = "2020-01-01";
  Object.assign(profile, { deletionRevision: "unrecognised" });
  await expect(handler(request)).rejects.toThrow("revision");
  expect(client.graphql).not.toHaveBeenCalled();
  expect(client.removeLogin).not.toHaveBeenCalled();
});
