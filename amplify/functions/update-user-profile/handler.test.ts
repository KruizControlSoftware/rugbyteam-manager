import { beforeEach, expect, test, vi } from "vite-plus/test";
import type * as S3 from "@aws-sdk/client-s3";
import { PutObjectCommand, DeleteObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3";
import { decode, encode } from "jpeg-js";
import { maxAvatarBytes } from "./avatar";
import { handler } from "./handler";
import { staleProfile } from "../shared/manager-alias";
import type { Row } from "../shared/onboarding-store";

const mock = vi.hoisted(() => ({
  get: vi.fn(),
  read: vi.fn<() => Promise<Row | undefined>>(),
  graphql: vi.fn(),
  scan: vi.fn<(model: string, fields: Array<string>) => Array<Row>>(),
  send: vi.fn<
    (cmd: PutObjectCommand | DeleteObjectCommand | GetObjectCommand) => Promise<{
      ContentType?: string;
      Body?: { transformToByteArray: () => Promise<Uint8Array> };
    }>
  >(),
}));
vi.mock("aws-amplify", () => ({ Amplify: { configure: vi.fn() } }));
vi.mock("aws-amplify/data", () => ({
  generateClient: () => ({
    models: { ManagerProfile: { get: mock.get } },
    graphql: mock.graphql,
  }),
}));
vi.mock(import("../shared/onboarding-store"), async (actual) => ({
  ...(await actual()),
  read: mock.read,
  async *scan(model, fields) {
    yield* mock.scan(model, fields);
    yield { id: { S: "owner" }, avatarKey: { S: profile.avatarKey } };
  },
}));
vi.mock("@aws-amplify/backend/function/runtime", () => ({
  getAmplifyDataClientConfig: async () => ({}),
}));
vi.mock("$amplify/env/update-user-profile", () => ({ env: { AVATAR_BUCKET_NAME: "test" } }));
vi.mock("@aws-sdk/client-s3", async (importOriginal) => ({
  ...(await importOriginal<typeof S3>()),
  S3Client: class {
    send = mock.send;
  },
}));
const suffix = "eu-central-1:12345678-1234-1234-1234-123456789012/owner/avatar-new.jpg";
const staged = "avatar-staging/" + suffix;
const permanent = "avatars/" + suffix;
const old = permanent.replace("new", "old");
const initial = {
  createdAt: "2026-01-01T10:00:00.000Z",
  isSquadInitialized: true,
  id: "owner",
  owner: "owner",
  alias: "Manager",
  avatarKey: old,
  teamName: "Original Team",
  nationality: "NL",
  preferredLanguage: "en",
  jerseyColor: "#FF0000",
  shortsColor: "#003366",
};
let profile = { ...initial };
function edit(changes: Omit<Parameters<typeof handler>[0]["arguments"], "managerProfileId">) {
  return handler({
    identity: { sub: "owner" },
    arguments: { managerProfileId: "owner", expectedCreatedAt: initial.createdAt, ...changes },
  });
}
function upload(key: string, expectedAvatarKey = old) {
  return handler({
    identity: { sub: "owner" },
    arguments: { managerProfileId: "owner", avatarKey: key, expectedAvatarKey },
  });
}
function image(width = 128, height = 128) {
  return encode({
    width,
    height,
    data: new Uint8Array(width * height * 4),
    comments: ["private metadata"],
  }).data;
}
const bytes = image();
function object(data: Uint8Array = bytes, ContentType = "image/jpeg") {
  return { ContentType, Body: { transformToByteArray: async () => data } };
}
beforeEach(() => {
  vi.resetAllMocks();
  profile = { ...initial };
  mock.scan.mockReturnValue([]);
  mock.read.mockImplementation(async () => ({
    id: { S: profile.id },
    owner: { S: profile.owner },
  }));
  mock.get.mockImplementation(async () => ({
    data: { ...profile, owner: profile.owner.split("::").at(-1) },
  }));
  mock.graphql.mockImplementation(async ({ variables }) => {
    Object.assign(profile, variables.input);
    return { data: { updateManagerProfile: profile } };
  });
  mock.send.mockImplementation(async (c) => (c.constructor === GetObjectCommand ? object() : {}));
});
test("avatar writes require an owned staging path and profile", async () => {
  await expect(upload(permanent)).rejects.toThrow("does not belong");
  await expect(upload(staged.replace("owner", "other"))).rejects.toThrow("does not belong");
  profile.owner = "other";
  await expect(upload(staged)).rejects.toThrow("Not authorized");
  expect(mock.send).not.toHaveBeenCalled();
  expect(mock.graphql).not.toHaveBeenCalled();
});
test("an interrupted write leaves a marker and the next attempt cleans it before replacing", async () => {
  mock.send.mockResolvedValueOnce(object()).mockRejectedValueOnce(new Error("write interrupted"));
  await expect(upload(staged)).rejects.toThrow("write interrupted");
  expect(profile).toMatchObject({
    avatarKey: old,
    avatarCleanupKey: permanent,
    avatarUpdateLeaseToken: null,
  });
  await expect(upload(staged)).resolves.toBe(true);
  expect(profile).toMatchObject({
    avatarKey: permanent,
    avatarCleanupKey: null,
    avatarUpdateLeaseToken: null,
  });
  const calls = mock.send.mock.calls.map(([cmd]) => cmd);
  expect(calls[2]).toBeInstanceOf(DeleteObjectCommand);
  expect(calls[2]?.input.Key).toBe(permanent);
  expect(calls[4]).toBeInstanceOf(PutObjectCommand);
  expect(calls[4]?.input).toMatchObject({
    Key: permanent,
    ContentType: "image/jpeg",
  });
  expect(calls[3]?.input).toMatchObject({ Range: "bytes=0-" + maxAvatarBytes, Key: staged });
  const saved = calls[4];
  if (!saved || !("Body" in saved.input) || !Buffer.isBuffer(saved.input.Body)) {
    throw new Error("Missing encoded avatar");
  }
  const jpeg = saved.input.Body;
  expect(decode(jpeg)).toMatchObject({ width: 128, height: 128 });
  expect(new TextDecoder().decode(jpeg)).not.toContain("private metadata");
  expect(calls.at(-1)?.input.Key).toBe(old);
  expect(mock.scan).toHaveBeenCalledExactlyOnceWith("ManagerProfile", [
    "id",
    "avatarKey",
    "avatarCleanupKey",
  ]);
});
test.each(["avatarKey", "avatarCleanupKey"])(
  "avatar cleanup preserves another manager’s %s",
  async (field) => {
    mock.scan.mockReturnValue([{ id: { S: "other" }, [field]: { S: old } }]);
    await expect(upload(staged)).resolves.toBe(true);
    const removed = mock.send.mock.calls.flatMap(([command]) =>
      command.constructor === DeleteObjectCommand ? [command.input.Key] : [],
    );
    expect(removed).toEqual([staged]);
    expect(profile.avatarKey).toBe(permanent);
  },
);
test("invalid staging metadata cannot be copied to permanent storage", async () => {
  mock.send.mockResolvedValueOnce(object(bytes, "text/html"));
  await expect(upload(staged)).rejects.toThrow("JPEG");
  expect(mock.send).toHaveBeenCalledTimes(1);
  expect(profile.avatarKey).toBe(old);
});

test.each(["owner", "owner::manager"])(
  "another manager cannot edit the saved team or its private draft for owner %s",
  async (owner) => {
    profile.owner = owner;
    for (const changes of [
      { teamName: "New Team", expectedTeamName: initial.teamName },
      {
        field: "teamName",
        nextDraft: JSON.stringify({
          revision: "draft-1",
          base: initial.teamName,
          value: "New Team",
        }),
      },
    ]) {
      await expect(
        handler({
          identity: { sub: "other" },
          arguments: {
            managerProfileId: "owner",
            expectedCreatedAt: initial.createdAt,
            ...changes,
          },
        }),
      ).rejects.toThrow("Not authorized");
    }
    expect(mock.graphql).not.toHaveBeenCalled();
    expect(mock.send).not.toHaveBeenCalled();
    expect(mock.read).not.toHaveBeenCalled();
    expect(profile).toEqual({ ...initial, owner });
  },
);

test.each([
  { teamName: "Edited", expectedTeamName: "Earlier" },
  { nationality: "NZ", expectedNationality: "BE" },
  { preferredLanguage: "nl", expectedPreferredLanguage: "it" },
  { jerseyColor: "#000000", expectedJerseyColor: "#FFFFFF" },
  { shortsColor: "#123456", expectedShortsColor: "#112233" },
  { teamName: "Blind update" },
])("stale or unversioned edits never modify a profile %j", async (changes) => {
  await expect(edit(changes)).rejects.toThrow(staleProfile);
  expect(mock.graphql).not.toHaveBeenCalled();
  expect(profile).toEqual(initial);
});

test("one stale field blocks the whole form before alias or avatar work", async () => {
  await expect(
    edit({
      alias: "NewName",
      expectedAlias: "Manager",
      jerseyColor: "#004400",
      expectedJerseyColor: "#000000",
      teamName: "New Team",
      expectedTeamName: initial.teamName,
      avatarKey: staged,
      expectedAvatarKey: old,
    }),
  ).rejects.toThrow(staleProfile);
  expect(mock.send).not.toHaveBeenCalled();
  expect(profile).toMatchObject({ ...initial, avatarUpdateLeaseToken: null });
});

test("all five fields are guarded in the actual conditional update", async () => {
  const { teamName, nationality, preferredLanguage, jerseyColor, shortsColor } = initial;
  await edit({
    teamName: "Other Team",
    expectedTeamName: teamName,
    nationality: "NZ",
    expectedNationality: nationality,
    preferredLanguage: "nl",
    expectedPreferredLanguage: preferredLanguage,
    jerseyColor: "#123456",
    expectedJerseyColor: jerseyColor,
    shortsColor: "#654321",
    expectedShortsColor: shortsColor,
  });
  expect(mock.graphql).toHaveBeenCalledTimes(1);
  expect(mock.graphql.mock.calls[0][0].variables.condition.and).toEqual(
    expect.arrayContaining([
      { owner: { eq: "owner" } },
      { deletionDate: { attributeExists: false } },
      { deletionStartedAt: { attributeExists: false } },
      { teamName: { eq: teamName } },
      { nationality: { eq: nationality } },
      { preferredLanguage: { eq: preferredLanguage } },
      { jerseyColor: { eq: jerseyColor } },
      { shortsColor: { eq: shortsColor } },
    ]),
  );
});

// Evaluate the actual equality checks at write time. Two readers can both
// have seen the old values before either conditional update reaches storage.
function concurrentWrites() {
  type Fields = Partial<typeof initial>;
  type Request = {
    variables: {
      input: Fields;
      condition: { and: Array<Partial<Record<keyof Fields, { eq: string }>>> };
    };
  };
  mock.graphql.mockImplementation(async ({ variables }: Request) => {
    for (const field of [
      "owner",
      "teamName",
      "nationality",
      "preferredLanguage",
      "jerseyColor",
      "shortsColor",
    ] as const) {
      const expected = variables.condition.and.find((entry) => entry[field])?.[field]?.eq;
      if (expected !== undefined && profile[field] !== expected) {
        return { errors: [{ errorType: "DynamoDB:ConditionalCheckFailedException" }] };
      }
    }
    Object.assign(profile, variables.input);
    return { data: { updateManagerProfile: profile } };
  });
}

test("simultaneous writes to different fields survive in either order", async () => {
  concurrentWrites();
  await Promise.all([
    edit({ jerseyColor: "#009900", expectedJerseyColor: initial.jerseyColor }),
    edit({ shortsColor: "#FFFFFF", expectedShortsColor: initial.shortsColor }),
  ]);
  expect(profile).toEqual({ ...initial, jerseyColor: "#009900", shortsColor: "#FFFFFF" });
});

test("two simultaneous edits to the same field have one winner and no partial loser", async () => {
  concurrentWrites();
  const result = await Promise.allSettled([
    edit({
      teamName: "Team A",
      expectedTeamName: initial.teamName,
      nationality: "NZ",
      expectedNationality: "NL",
    }),
    edit({
      teamName: "Team B",
      expectedTeamName: initial.teamName,
      preferredLanguage: "nl",
      expectedPreferredLanguage: "en",
    }),
  ]);
  expect(mock.graphql).toHaveBeenCalledTimes(2);
  expect(result.filter((item) => item.status === "fulfilled")).toHaveLength(1);
  expect(result.find((item) => item.status === "rejected")?.reason).toEqual(
    new Error(staleProfile),
  );
  expect(profile).toEqual(
    profile.teamName === "Team A"
      ? { ...initial, teamName: "Team A", nationality: "NZ" }
      : { ...initial, teamName: "Team B", preferredLanguage: "nl" },
  );
});

test("a lost response can be retried without reverting an intervening change", async () => {
  const request = { teamName: "New Team", expectedTeamName: initial.teamName };
  mock.graphql.mockImplementationOnce(async ({ variables }) => {
    Object.assign(profile, variables.input);
    throw new Error("offline");
  });
  await expect(edit(request)).rejects.toThrow("offline");
  await expect(edit(request)).resolves.toBe(true);
  profile.teamName = "Third Team";
  await expect(edit(request)).rejects.toThrow(staleProfile);
  expect(profile.teamName).toBe("Third Team");
});

test("missing and lowercase legacy kit values guard the raw stored fields", async () => {
  mock.get.mockResolvedValueOnce({
    data: { ...profile, shortsColor: null, jerseyColor: "#ff0000" },
  });
  await edit({
    shortsColor: "#AAAAAA",
    expectedShortsColor: "#FFFFFF",
    jerseyColor: "#BBBBBB",
    expectedJerseyColor: "#FF0000",
  });
  expect(mock.graphql.mock.calls[0][0].variables.condition.and).toContainEqual({
    or: [{ shortsColor: { attributeExists: false } }, { shortsColor: { attributeType: "_null" } }],
  });
  expect(mock.graphql.mock.calls[0][0].variables.condition.and).toContainEqual({
    jerseyColor: { eq: "#ff0000" },
  });
});

test("a stale avatar replacement never writes or deletes either tab's upload", async () => {
  await upload(staged);
  mock.send.mockClear();
  const other = staged.replace("new", "other");
  await expect(upload(other)).rejects.toThrow(staleProfile);
  await expect(upload(other, "")).rejects.toThrow(staleProfile);
  await expect(edit({ avatarKey: other })).rejects.toThrow(staleProfile);
  await expect(upload(staged)).resolves.toBe(true);
  expect(profile.avatarKey).toBe(permanent);
  expect(mock.send).not.toHaveBeenCalled();
});

test("a rejected conditional write identifies a conflict even when the message omits the type", async () => {
  mock.graphql.mockRejectedValueOnce({
    errors: [{ errorType: "DynamoDB:ConditionalCheckFailedException", message: "Update failed." }],
  });
  await expect(edit({ nationality: "NZ", expectedNationality: "NL" })).rejects.toThrow(
    staleProfile,
  );
});

const teamDraft = JSON.stringify({ revision: "draft1", base: "Original Team", value: "New Team" });
test.each(["owner", "owner::owner", "owner::login"])(
  "profile and draft writes compare the exact stored owner %s",
  async (owner) => {
    profile.owner = owner;
    concurrentWrites();
    await expect(edit({ preferredLanguage: "nl", expectedPreferredLanguage: "en" })).resolves.toBe(
      true,
    );
    await expect(edit({ field: "teamName", nextDraft: teamDraft })).resolves.toBe(true);
    expect(profile).toMatchObject({ owner, preferredLanguage: "nl", teamNameEditDraft: teamDraft });
    expect(mock.read).toHaveBeenCalledWith("ManagerProfile", "owner", ["id", "owner"]);
    for (const [request] of mock.graphql.mock.calls) {
      expect(request.variables.condition.and).toContainEqual({ owner: { eq: owner } });
      expect(request.variables.input).not.toHaveProperty("owner");
    }
  },
);

const unavailableOwners: Array<Row | undefined> = [
  undefined,
  { id: { S: "owner" } },
  { id: { S: "different" }, owner: { S: "owner" } },
  { id: { S: "owner" }, owner: { S: "owner::" } },
  { id: { S: "owner" }, owner: { S: "owner::name::extra" } },
  { id: { S: "owner" }, owner: { S: "other::owner" } },
  { id: { S: "owner" }, owner: { S: "owner2::owner" } },
];
test.each(unavailableOwners)(
  "the API owner alone never authorises an edit when storage returns %j",
  async (row) => {
    mock.read.mockResolvedValue(row);
    await expect(edit({ field: "teamName", nextDraft: teamDraft })).rejects.toThrow(
      "Not authorized",
    );
    await expect(
      edit({ preferredLanguage: "nl", expectedPreferredLanguage: "en" }),
    ).rejects.toThrow("Not authorized");
    expect(mock.graphql).not.toHaveBeenCalled();
  },
);

test("a changed stored owner blocks a pending draft even if the API value is identical", async () => {
  concurrentWrites();
  mock.read.mockImplementationOnce(async () => {
    profile.owner = "other::owner";
    return { id: { S: "owner" }, owner: { S: "owner" } };
  });
  await expect(edit({ field: "teamName", nextDraft: teamDraft })).rejects.toThrow(staleProfile);
  expect(profile).not.toHaveProperty("teamNameEditDraft");
});

test("a change in ownership after lease acquisition stops all avatar work", async () => {
  mock.read
    .mockResolvedValueOnce({ id: { S: "owner" }, owner: { S: "owner::owner" } })
    .mockResolvedValueOnce({ id: { S: "owner" }, owner: { S: "other::owner" } });
  await expect(upload(staged)).rejects.toThrow("profile changed");
  expect(mock.send).not.toHaveBeenCalled();
  expect(mock.graphql).toHaveBeenCalledTimes(2);
  for (const [request] of mock.graphql.mock.calls) {
    expect(request.variables.condition.and).toContainEqual({ owner: { eq: "owner::owner" } });
  }
});

test("a private draft write checks the previous draft and saved value without publishing or claiming an alias", async () => {
  await edit({ field: "teamName", nextDraft: teamDraft });
  expect(mock.graphql).toHaveBeenCalledTimes(1);
  expect(mock.graphql.mock.calls[0][0].variables.input).toEqual({
    id: "owner",
    teamNameEditDraft: teamDraft,
  });
  expect(mock.graphql.mock.calls[0][0].variables.condition.and).toEqual(
    expect.arrayContaining([
      { owner: { eq: "owner" } },
      { createdAt: { eq: initial.createdAt } },
      { isSquadInitialized: { eq: true } },
      { deletionDate: { attributeExists: false } },
      { teamName: { eq: initial.teamName } },
      {
        or: [
          {
            or: [
              { teamNameEditDraft: { attributeExists: false } },
              { teamNameEditDraft: { attributeType: "_null" } },
            ],
          },
          { teamNameEditDraft: { eq: teamDraft } },
        ],
      },
    ]),
  );
  expect(profile.teamName).toBe(initial.teamName);
  expect(mock.send).not.toHaveBeenCalled();
});
test("private drafts reject foreign profiles, arbitrary keys, invalid data and outdated published fields", async () => {
  await expect(edit({ field: "owner", nextDraft: teamDraft })).rejects.toThrow();
  await expect(edit({ field: "avatarKey", nextDraft: teamDraft })).rejects.toThrow();
  await expect(edit({ field: "lineup", nextDraft: teamDraft })).rejects.toThrow();
  await expect(
    edit({
      field: "alias",
      nextDraft: JSON.stringify({ revision: "1", base: "Manager", value: "x".repeat(31) }),
    }),
  ).rejects.toThrow();
  profile.teamName = "Changed";
  await expect(edit({ field: "teamName", nextDraft: teamDraft })).rejects.toThrow(
    "updated elsewhere",
  );
  profile.isSquadInitialized = false;
  await expect(edit({ field: "teamName", nextDraft: teamDraft })).rejects.toThrow("reload");
  profile.owner = "elsewhere";
  await expect(edit({ field: "teamName", nextDraft: teamDraft })).rejects.toThrow("Not authorized");
  expect(mock.graphql).not.toHaveBeenCalled();
});
test("a published edit consumes only the matching draft atomically and allows a lost-response retry", async () => {
  Object.assign(profile, { teamNameEditDraft: teamDraft, preferredLanguageEditDraft: "untouched" });
  const changes = { teamName: "New Team", expectedTeamName: initial.teamName };
  await expect(edit(changes)).rejects.toThrow("updated elsewhere");
  await expect(
    edit({
      ...changes,
      expectedDrafts: JSON.stringify({ teamName: teamDraft.replace("draft1", "old") }),
    }),
  ).rejects.toThrow("updated elsewhere");
  const save = { ...changes, expectedDrafts: JSON.stringify({ teamName: teamDraft }) };
  await edit(save);
  expect(mock.graphql.mock.calls[0][0].variables.condition.and).toContainEqual({
    teamNameEditDraft: { eq: teamDraft },
  });
  expect(profile).toMatchObject({
    teamName: "New Team",
    teamNameEditDraft: '{"revision":"draft1"}',
    preferredLanguageEditDraft: "untouched",
  });
  await expect(edit(save)).resolves.toBe(true);
  Object.assign(profile, { teamNameEditDraft: teamDraft.replace("draft1", "newer") });
  await expect(edit(save)).rejects.toThrow("updated elsewhere");
});
test("a lineup draft is bound to the current lineup revision and never changes player slots", async () => {
  const nextDraft = JSON.stringify({
    revision: "draft",
    base: "8",
    value: JSON.stringify({
      starters: Object.fromEntries(Array.from({ length: 15 }, (_, i) => [i + 1, null])),
      replacementIds: ["first", "second"],
    }),
  });
  await edit({ field: "lineup", expectedDraft: '{"revision":"earlier"}', nextDraft });
  expect(mock.graphql.mock.calls[0][0].variables.input).toEqual({
    id: "owner",
    lineupEditDraft: nextDraft,
  });
  expect(mock.graphql.mock.calls[0][0].variables.condition.and).toContainEqual({
    lineupRevision: { eq: 8 },
  });
});

test.each([
  ["incorrect bytes", new TextEncoder().encode("not a jpeg")],
  ["truncated frame", Uint8Array.of(255, 216, 1, 2, 255, 217)],
  ["wrong dimensions", image(64, 128)],
  ["oversize dimensions", image(129, 128)],
  ["trailing data", Uint8Array.from([...bytes, 1])],
  ["oversize object", new Uint8Array(maxAvatarBytes + 1)],
] as const)(
  "rejects an invalid staged JPEG (%s) before permanent storage",
  async (_label, data) => {
    mock.send.mockResolvedValueOnce(object(data));
    await expect(upload(staged)).rejects.toThrow("JPEG");
    expect(profile.avatarKey).toBe(old);
    expect(mock.send).toHaveBeenCalledTimes(1);
  },
);

test.each([undefined, "2025-01-01T10:00:00.000Z"])(
  "a missing or obsolete club creation timestamp rejects an offline draft %s",
  async (expectedCreatedAt) => {
    await expect(
      edit({ field: "teamName", nextDraft: teamDraft, expectedCreatedAt }),
    ).rejects.toThrow(/reload/i);
    expect(mock.graphql).not.toHaveBeenCalled();
  },
);

test("only the lineup draft is writable after the skills lock and before admission", async () => {
  const nextDraft = JSON.stringify({ revision: "dismissed" });
  Object.assign(profile, {
    isSquadInitialized: false,
    isPlayersLocked: true,
    onboardingPlayerDraft: JSON.stringify({ kind: "chemistry", submitted: false }),
  });
  await expect(edit({ field: "lineup", nextDraft })).rejects.toThrow("reload");
  const frozen = JSON.stringify({ kind: "chemistry", submitted: true, revision: "locked" });
  Object.assign(profile, { onboardingPlayerDraft: frozen });
  await expect(edit({ field: "teamName", nextDraft })).rejects.toThrow("reload");
  await expect(edit({ field: "lineup", nextDraft })).resolves.toBe(true);
  expect(mock.graphql.mock.calls[0][0].variables.condition.and).toEqual(
    expect.arrayContaining([
      { isSquadInitialized: { eq: false } },
      { isPlayersLocked: { eq: true } },
      { onboardingPlayerDraft: { eq: frozen } },
    ]),
  );
});
