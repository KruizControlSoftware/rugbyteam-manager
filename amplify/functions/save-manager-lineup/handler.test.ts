import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import type { TransactWriteItem } from "@aws-sdk/client-dynamodb";
import type { Row } from "../shared/onboarding-store";
import { handler } from "./handler";

const store = vi.hoisted(() => ({
  list: vi.fn(),
  together: vi.fn(),
  read: vi.fn<() => Promise<Row | undefined>>(),
  commit: vi.fn<(items: Array<TransactWriteItem>) => Promise<void>>(),
}));
vi.mock(import("../shared/read-together"), () => ({ readTogether: store.together }));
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

const profile = {
  id: { S: "club" },
  owner: { S: "club::name" },
  isSquadInitialized: { BOOL: true },
};
const roster = Array.from({ length: 35 }, (_, i) => ({
  id: "player" + i,
  owner: profile.owner.S,
  managerProfileId: "club",
  status: i < 25 ? "active" : "youth",
}));
const assignments = roster
  .slice(0, 25)
  .map((player, i) => ({ playerId: player.id, lineupSlot: i + 1, previousSlot: null }));
function save(rows = assignments, expectedRevision = 0, sub = "club") {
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
  store.together.mockImplementation(async ([club, ...players]: Array<{ id: string }>) => [
    { ...profile, id: { S: club.id }, playersRolledCount: { N: String(players.length) } },
    ...players.map(({ id }) => ({
      id: { S: id },
      owner: profile.owner,
      managerProfileId: { S: club.id },
      status: { S: roster.find((p) => p.id === id)?.status },
    })),
  ]);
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

// Use a fully published side. The discovery index supplies IDs only, so the
// handler has to compare the requested positions to the transactional read.
function publishedSide(size = 25, draft: string | null = null) {
  const players = roster.slice(0, size);
  const club = {
    ...profile,
    id: { S: "club" },
    playersRolledCount: { N: String(size) },
    lineupRevision: { N: "3" },
    ...(draft && { lineupEditDraft: { S: draft } }),
  };
  store.read.mockResolvedValue(club);
  store.list.mockResolvedValue({ data: players.map(({ id }) => ({ id })) });
  store.together.mockResolvedValue([
    club,
    ...players.map(({ id }, index) => ({
      id: { S: id },
      owner: profile.owner,
      managerProfileId: club.id,
      status: { S: "active" },
      lineupSlot: { N: String(index + 1) },
    })),
  ]);
  return assignments.slice(0, size).map((a) => ({ ...a, previousSlot: a.lineupSlot }));
}

function publish(
  rows: Array<{ playerId: string; lineupSlot: number; previousSlot: number | null }>,
  expectedDraft: string | null = null,
) {
  return handler({
    identity: { sub: "club" },
    arguments: {
      managerProfileId: "club",
      expectedRevision: 3,
      expectedDraft,
      assignments: JSON.stringify(rows),
    },
  });
}

test.each([15, 20, 25])(
  "unchanged %i-player side completes without a write or revision bump",
  async (size) => {
    const same = publishedSide(size);
    expect(await publish(same.reverse())).toBe(true);
    expect(store.together).toHaveBeenCalledOnce();
    expect(store.commit).not.toHaveBeenCalled();
  },
);

test("unchanged positions do not consume a saved draft or accept a stale draft", async () => {
  const draft = JSON.stringify({
    revision: "abc",
    base: "3",
    value: JSON.stringify({
      starters: Object.fromEntries(assignments.slice(0, 15).map((a) => [a.lineupSlot, a.playerId])),
      replacementIds: assignments.slice(15).map((a) => a.playerId),
    }),
  });
  const same = publishedSide(25, draft);
  expect(await publish(same, draft)).toBe(true);
  await expect(publish(same)).rejects.toThrow("updated elsewhere");
  await expect(publish(same, '{"revision":"older"}')).rejects.toThrow("updated elsewhere");
  expect(store.commit).not.toHaveBeenCalled();
});

test("an unchanged request must match the published slots and its previous slots", async () => {
  const same = publishedSide();
  await expect(publish(same.map((a) => ({ ...a, previousSlot: null })))).rejects.toThrow(
    "updated elsewhere",
  );
  const different = same.map((a, i) =>
    i < 2 ? { ...a, lineupSlot: 2 - i, previousSlot: 2 - i } : a,
  );
  await expect(publish(different)).rejects.toThrow("updated elsewhere");
  expect(store.commit).not.toHaveBeenCalled();
});

test.each([
  [1, 2],
  [15, 16],
  [16, 25],
])(
  "swapping positions %i and %i writes only the two changes and guards every slot",
  async (a, b) => {
    const rows = publishedSide();
    rows[a - 1].lineupSlot = b;
    rows[b - 1].lineupSlot = a;
    expect(await publish(rows)).toBe(true);
    expect(store.commit).toHaveBeenCalledOnce();
    const tx = store.commit.mock.calls[0][0];
    expect(tx[0].ConditionCheck?.TableName).toBe("ProfileDeletionRun");
    expect(tx[1].Update?.ExpressionAttributeValues?.[":next"]).toEqual({ N: "4" });
    expect(tx).toHaveLength(27);
    for (const [i, row] of rows.entries()) {
      const item = tx[i + 2];
      const check = row.lineupSlot === row.previousSlot ? item.ConditionCheck : item.Update;
      expect(check?.Key?.id).toEqual({ S: row.playerId });
      expect(check?.ExpressionAttributeValues?.[":expected"]).toEqual({
        N: String(row.previousSlot),
      });
    }
    expect(tx.slice(2).filter((item) => item.Update)).toHaveLength(2);
  },
);

test("a publication between the profile and squad reads can only be verified", async () => {
  publishedSide(25, '{"revision":"newer"}');
  store.read.mockResolvedValueOnce({ ...profile, lineupRevision: { N: "2" } });
  expect(await save(assignments, 2)).toBe(true);
  expect(store.commit).toHaveBeenCalledOnce();
  const checks = store.commit.mock.calls[0][0];
  expect(checks).toHaveLength(27);
  expect(checks.every((item) => item.ConditionCheck)).toBe(true);
  expect(checks[1].ConditionCheck?.ExpressionAttributeValues?.[":version"]).toEqual({ N: "3" });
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

test("even with the full roster, a client cannot publish a vacant jersey or an extra bench slot", async () => {
  for (const slot of [null, 26, 16]) {
    const rows = assignments.map((row, i) => (i === 2 ? { ...row, lineupSlot: slot } : row));
    await expect(
      handler({
        identity: { sub: "club" },
        arguments: {
          managerProfileId: "club",
          expectedRevision: 0,
          assignments: JSON.stringify(rows),
        },
      }),
    ).rejects.toThrow();
  }
  expect(store.commit).not.toHaveBeenCalled();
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

test("a stale youth status in the index cannot omit a promoted player from the published lineup", async () => {
  store.list.mockResolvedValue({
    data: roster.map((p, index) => (index === 24 ? { ...p, status: "youth" } : p)),
  });
  await expect(save(assignments.slice(0, 24))).rejects.toThrow("squad has changed");
  expect(store.commit).not.toHaveBeenCalled();
});

test("allows a smaller bench after retirement only when the entire A-side is present", async () => {
  store.list.mockResolvedValue({ data: roster.slice(0, 20) });
  await expect(save(assignments.slice(0, 19))).rejects.toThrow();
  expect(await save(assignments.slice(0, 20))).toBe(true);
});

const getLineup = (sub = "club") =>
  handler({
    fieldName: "getManagerLineup",
    identity: { sub },
    arguments: { managerProfileId: "club" },
  });

test("only the owner can load a published lineup and its matching private draft", async () => {
  await expect(getLineup("other")).rejects.toThrow("Not authorized");
  expect(store.list).not.toHaveBeenCalled();
  expect(store.together).not.toHaveBeenCalled();
  store.list.mockResolvedValue({ data: roster.map(({ id }) => ({ id })) });
  store.together.mockResolvedValue([
    { ...profile, id: { S: "club" }, lineupRevision: { N: "3" }, lineupEditDraft: { S: "draft" } },
    ...roster.map(({ id, status }, index) => ({
      id: { S: id },
      status: { S: status },
      owner: { S: index % 2 ? "club" : "club::name" },
      managerProfileId: { S: "club" },
      lineupSlot: index < 25 ? { N: String(25 - index) } : { NULL: true },
    })),
  ]);
  await expect(getLineup()).resolves.toEqual({
    revision: 3,
    draft: "draft",
    players: roster.map(({ id, status }, index) => ({
      id,
      status,
      lineupSlot: index < 25 ? 25 - index : null,
    })),
  });
  expect(store.commit).not.toHaveBeenCalled();
});

test("a profile that changed owner cannot return the new owner's draft", async () => {
  store.together.mockResolvedValue([
    { ...profile, id: { S: "club" }, owner: { S: "another" }, lineupEditDraft: { S: "hidden" } },
  ]);
  await expect(getLineup()).rejects.toThrow("unavailable");
  expect(store.commit).not.toHaveBeenCalled();
});

test.each(["missing", "foreign", "retired"])(
  "a %s member cannot produce a partial owner view",
  async (problem) => {
    store.list.mockResolvedValue({ data: [{ id: "player0" }] });
    store.together.mockResolvedValue([
      {
        ...profile,
        id: { S: "club" },
        playersRolledCount: { N: problem === "retired" ? "0" : "1" },
      },
      problem === "missing"
        ? undefined
        : {
            id: { S: "player0" },
            owner: profile.owner,
            managerProfileId: { S: problem === "foreign" ? "another" : "club" },
            status: { S: "active" },
          },
    ]);
    await expect(getLineup()).rejects.toThrow("squad has changed");
    expect(store.together).toHaveBeenCalledTimes(3);
    expect(store.commit).not.toHaveBeenCalled();
  },
);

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
    identity: { sub: "club" },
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

test.each(["club", "club::name"])(
  "publish and verify a mixed squad with stored manager owner %s",
  async (owner) => {
    const rows = publishedSide();
    const club = {
      ...profile,
      owner: { S: owner },
      playersRolledCount: { N: "25" },
      lineupRevision: { N: "3" },
    };
    const owners = new Map(
      rows.map(({ playerId }, i) => [playerId, i % 2 ? "club" : "club::name"]),
    );
    store.together.mockResolvedValue([
      club,
      ...rows.map(({ playerId, previousSlot }) => ({
        id: { S: playerId },
        managerProfileId: club.id,
        owner: { S: owners.get(playerId) },
        status: { S: "active" },
        lineupSlot: { N: String(previousSlot) },
      })),
    ]);
    store.read
      .mockResolvedValueOnce({ ...club, owner: { S: owner === "club" ? "club::name" : "club" } })
      .mockResolvedValueOnce({ ...club, lineupRevision: { N: "4" } });
    store.commit.mockRejectedValueOnce(new Error("lost reply"));
    rows[0].lineupSlot = 2;
    rows[1].lineupSlot = 1;
    expect(await publish(rows.reverse())).toBe(true);
    expect(store.commit).toHaveBeenCalledTimes(2);
    for (const [items] of store.commit.mock.calls) {
      for (const item of items.slice(1)) {
        const operation = item.ConditionCheck ?? item.Update;
        const id = operation?.Key?.id.S ?? "";
        expect(operation?.ConditionExpression).toContain("#owner = :owner");
        expect(operation?.ExpressionAttributeValues?.[":owner"]).toEqual({
          S: id === "club" ? owner : owners.get(id),
        });
      }
    }
    expect(store.commit.mock.calls[0][0].filter((item) => item.Update)).toHaveLength(3);
    expect(store.commit.mock.calls[1][0].every((item) => item.ConditionCheck)).toBe(true);
  },
);

test.each(["other::club", "club::", "club::name::extra", "club-more", "", undefined])(
  "refuses a corrupt or unrelated stored owner %s",
  async (owner) => {
    store.read.mockResolvedValueOnce(
      owner === undefined ? { id: profile.id } : { ...profile, owner: { S: owner } },
    );
    await expect(getLineup()).rejects.toThrow("Not authorized");
    expect(store.list).not.toHaveBeenCalled();
    store.together.mockResolvedValue([
      profile,
      ...roster.map(({ id, status }, index) => ({
        id: { S: id },
        status: { S: status },
        managerProfileId: profile.id,
        owner: index === 0 ? { S: owner } : profile.owner,
      })),
    ]);
    await expect(save()).rejects.toThrow("squad has changed");
    expect(store.commit).not.toHaveBeenCalled();
  },
);

test("rejects a caller with a different manager key even when the owner field matches them", async () => {
  store.read.mockResolvedValue({ ...profile, owner: { S: "other::name" } });
  await expect(getLineup("other")).rejects.toThrow("Not authorized");
  await expect(save(assignments, 0, "other")).rejects.toThrow("Not authorized");
  expect(store.read).not.toHaveBeenCalled();
  expect(store.commit).not.toHaveBeenCalled();
});
