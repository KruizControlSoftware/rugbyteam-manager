import { generateInitialPlayers } from "./generate";
import { TeamSkillKeySchema } from "@rugbyteam-manager/schemas";
import { fixtureExpiryEpoch } from "../shared/match-index";
import { afterEach, expect, test, vi } from "vite-plus/test";
import type { TransactWriteItem } from "@aws-sdk/client-dynamodb";
import type { Row } from "../shared/onboarding-store";
import {
  getInitialTrainingPointsPool,
  buildTemplateStats,
  calculateInitialPointsSpent,
} from "@rugbyteam-manager/schemas";
import { handler } from "./handler";

const mocks = vi.hoisted(() => ({
  snapshot: vi.fn<() => Promise<Array<Row>>>(),
  get: vi.fn(),
  list: vi.fn(),
  commit: vi.fn<(items: Array<TransactWriteItem>) => Promise<void>>(),
  read: vi.fn<(table: string, id: string) => Promise<Row | undefined>>(),
}));
vi.mock(import("../shared/onboarding-store"), async (original) => ({
  ...(await original()),
  read: mocks.read,
  commit: mocks.commit,
}));
vi.mock("../shared/read-together", () => ({ readTogether: mocks.snapshot }));
vi.mock("aws-amplify", () => ({ Amplify: { configure: vi.fn() } }));
vi.mock("aws-amplify/data", () => ({
  generateClient: () => ({
    models: { Player: { get: mocks.get, listPlayersByManagerProfileId: mocks.list } },
  }),
}));
vi.mock("@aws-amplify/backend/function/runtime", () => ({
  getAmplifyDataClientConfig: async () => ({}),
}));
vi.mock("$amplify/env/create-player", () => ({ env: {} }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});
function setup() {
  for (const table of ["Player", "ManagerProfile", "ProfileDeletionRun"]) {
    vi.stubEnv("ONBOARDING_" + table, table);
  }
  const profile: Row = {
    id: { S: "club" },
    owner: { S: "club" },
    rosterCount: { N: "1" },
    onboardingPlayerDraft: { S: "draft" },
  };
  let saved: Row | undefined;
  mocks.read.mockImplementation(async (model) => (model === "ManagerProfile" ? profile : saved));
  mocks.get.mockImplementation(async ({ id }) => ({
    data: { owner: "projected-name", managerProfileId: "club", id, updatedAt: saved?.updatedAt.S },
  }));
  mocks.commit.mockImplementation(async (items) => {
    if (saved) {
      throw new Error("already occupied");
    }
    saved = items.find((i) => i.Put)?.Put?.Item;
    throw new Error("reply lost");
  });
  const args = {
    managerProfileId: "club",
    expectedCount: 1,
    expectedDraft: "draft",
    name: "Test Player",
    status: "active",
    age: 18,
    positionGroup: "Front Row",
    height: 0,
    constitution: 60,
    strength: 40,
    speed: 40,
    agility: 40,
    stamina: 50,
    handling: 30,
    tackling: 30,
    rucking: 30,
    kicking: 20,
    vision: 20,
    composure: 20,
    discipline: 20,
  };
  const save = (changes: Partial<typeof args> & { playerId?: string } = {}) =>
    handler({ identity: { sub: "club" }, arguments: { ...args, ...changes } });
  return {
    profile,
    save,
    setPlayer: (row: Row) => {
      saved = row;
    },
  };
}
test("a lost player-save reply and a repeated click resolve to the original slot", async () => {
  const { save } = setup();
  const first = await save();
  expect(await save()).toEqual(first);
  expect(mocks.commit).toHaveBeenCalledTimes(1);
  const items = mocks.commit.mock.calls[0][0];
  expect(items.find((i) => i.Put)?.Put?.ConditionExpression).toBe("attribute_not_exists(id)");
  expect(items.find((i) => i.Update)?.Update?.ConditionExpression).toContain(
    "rosterCount = :count",
  );
  await expect(save({ name: "Conflicting Player" })).rejects.toThrow("squad has changed");
});
test("stale drafts, excess players, incorrect age groups and locked squads cannot write", async () => {
  const { save, profile } = setup();
  await expect(save({ expectedDraft: "stale" })).rejects.toThrow();
  await expect(save({ expectedCount: 35, status: "youth" })).rejects.toThrow();
  await expect(save({ expectedCount: 25 })).rejects.toThrow();
  profile.isPlayersLocked = { BOOL: true };
  await expect(save()).rejects.toThrow("no longer editable");
  expect(mocks.commit).not.toHaveBeenCalled();
});

function generate(sub = "club") {
  return handler({
    identity: { sub },
    fieldName: "generateInitialSquad",
    arguments: { managerProfileId: "club", expectedDraft: "draft" },
  });
}

test("Generate All atomically saves the ordered squad and clears the draft without locking", async () => {
  const { profile } = setup();
  delete profile.rosterCount;
  mocks.list.mockResolvedValue({ data: [] });
  mocks.commit.mockResolvedValue(undefined);
  expect(await generate()).toBe(true);
  expect(mocks.commit).toHaveBeenCalledTimes(1);
  const [guard, update, ...players] = mocks.commit.mock.calls[0][0];
  expect(guard.ConditionCheck?.TableName).toBe("ProfileDeletionRun");
  expect(update.Update?.UpdateExpression).toContain("REMOVE onboardingPlayerDraft");
  expect(update.Update?.UpdateExpression).not.toContain("isPlayersLocked");
  expect(update.Update?.ConditionExpression).toContain("onboardingPlayerDraft = :draft");
  expect(update.Update?.ConditionExpression).toContain("rosterCount = :count");
  expect(update.Update?.ExpressionAttributeValues).toMatchObject({
    ":count": { N: "0" },
    ":next": { N: "35" },
    ":draft": { S: "draft" },
  });
  const order = [
    1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 1, 2, 3, 4, 7, 9, 10, 11, 13, 15, 1, 2, 3, 5,
    6, 9, 10, 12, 14, 15,
  ] as const;
  expect(players).toHaveLength(35);
  const surnames = new Set<string>();
  players.forEach(({ Put }, slot) => {
    expect(Put?.ConditionExpression).toBe("attribute_not_exists(id)");
    const row = Put!.Item!;
    const status = slot < 25 ? "active" : "youth";
    const age = Number(row.age.N);
    const pool = getInitialTrainingPointsPool(status, age);
    const stats = buildTemplateStats(order[slot], status, age);
    const spent = calculateInitialPointsSpent(stats);
    expect(spent).toBeLessThanOrEqual(Math.floor(pool * 0.9));
    expect(spent).toBeGreaterThan(pool * 0.9 - 10);
    expect(row).toMatchObject({
      id: { S: "initial-club-" + slot },
      owner: { S: "club" },
      managerProfileId: { S: "club" },
      status: { S: status },
      templatePosition: { N: String(order[slot]) },
      templateApplied: { BOOL: true },
      availableTrainingPoints: { N: String(pool - spent) },
    });
    for (const [field, value] of Object.entries(stats)) {
      expect(row[field].N).toBe(String(value));
    }
    surnames.add(row.name.S!.split(" ")[1]);
  });
  expect(surnames.size).toBe(35);
});

test("Generate All never replaces an existing player, stale draft or locked squad", async () => {
  const { profile } = setup();
  await expect(generate("someone-else")).rejects.toThrow("Not authorized");
  await expect(generate()).rejects.toThrow("squad has changed");
  delete profile.rosterCount;
  mocks.list.mockResolvedValue({ data: [{ status: "active" }] });
  await expect(generate()).rejects.toThrow("squad has changed");
  profile.onboardingPlayerDraft = { S: "newer" };
  await expect(generate()).rejects.toThrow("squad has changed");
  profile.isPlayersLocked = { BOOL: true };
  await expect(generate()).rejects.toThrow("no longer editable");
  expect(mocks.commit).not.toHaveBeenCalled();
});

test("a lost Generate All response or repeated click preserves the committed players", async () => {
  const { profile } = setup();
  profile.rosterCount = { N: "0" };
  mocks.commit.mockImplementation(async () => {
    profile.rosterCount = { N: "35" };
    delete profile.onboardingPlayerDraft;
    throw new Error("reply lost");
  });
  expect(await generate()).toBe(true);
  expect(await generate()).toBe(true);
  expect(mocks.commit).toHaveBeenCalledTimes(1);
});

test("rollover has time to archive December fixtures before expiration", () => {
  expect(fixtureExpiryEpoch("2026-12")).toBe(Date.UTC(2027, 0, 8) / 1000);
});

function change(action: string, nextDraft = "null", expectedDraft = "null", sub = "club") {
  return handler({
    fieldName: "saveOnboardingProgress",
    identity: { sub },
    arguments: { managerProfileId: "club", action, nextDraft, expectedDraft },
  });
}

function draft(points: number, submitted = true) {
  return JSON.stringify({
    kind: "chemistry",
    revision: "revision",
    submitted,
    skills: Object.fromEntries(TeamSkillKeySchema.options.map((k) => [k, points])),
  });
}

function progressSetup() {
  const { profile } = setup();
  profile.rosterCount = { N: "35" };
  delete profile.onboardingPlayerDraft;
  const data = generateInitialPlayers().map((p, i) => ({
    ...p,
    id: String(i),
    managerProfileId: "club",
    owner: "projected-name",
    updatedAt: "version-" + i,
  }));
  const rows: Array<Row> = data.map((p, i) => ({
    id: { S: p.id },
    managerProfileId: { S: p.managerProfileId },
    owner: { S: i % 2 ? "club::username" : "club" },
    status: { S: p.status },
    updatedAt: { S: p.updatedAt },
  }));
  mocks.snapshot.mockResolvedValue(rows);
  mocks.list.mockResolvedValue({ data });
  mocks.commit.mockResolvedValue(undefined);

  return { profile, data, rows };
}
test("a permanent lock requires the owner, a complete roster and a clear draft", async () => {
  const { profile, data } = progressSetup();
  await expect(change("lock", "null", "null", "other")).rejects.toThrow();
  await expect(change("submit")).rejects.toThrow();
  mocks.list.mockResolvedValueOnce({ data: data.slice(0, 34) });
  await expect(change("lock")).rejects.toThrow();
  profile.onboardingPlayerDraft = { S: "edited" };
  await expect(change("lock")).rejects.toThrow();
  expect(mocks.commit).not.toHaveBeenCalled();
  delete profile.onboardingPlayerDraft;
  expect(await change("lock")).toBe(true);
  const update = mocks.commit.mock.calls[0][0][1].Update;
  expect(update?.ConditionExpression).toContain("onboardingPlayerDraft = :previous");
  expect(update?.ConditionExpression).toContain("rosterCount = :count");
  profile.isPlayersLocked = { BOOL: true };
  expect(await change("lock")).toBe(true);
  await expect(change("squad")).rejects.toThrow();
  expect(mocks.commit).toHaveBeenCalledTimes(1);
});
test("submitted skills are server-budgeted, retryable and cannot be reopened", async () => {
  const { profile } = progressSetup();
  profile.isPlayersLocked = { BOOL: true };

  await expect(change("submit", draft(100))).rejects.toThrow("Insufficient");
  await expect(change("chemistry", draft(40))).rejects.toThrow();
  await expect(change("submit", draft(39))).rejects.toThrow();
  await expect(change("submit", draft(40), "old")).rejects.toThrow();
  expect(mocks.commit).not.toHaveBeenCalled();
  mocks.commit.mockImplementationOnce(async () => {
    profile.onboardingPlayerDraft = { S: draft(40) };
    throw new Error("reply lost");
  });
  expect(await change("submit", draft(40))).toBe(true);
  expect(await change("submit", draft(40))).toBe(true);
  await expect(change("chemistry", draft(41, false), draft(40))).rejects.toThrow();
  expect(mocks.commit).toHaveBeenCalledTimes(1);
});

test.each([
  ["club", "club::player"],
  ["club::manager", "club"],
  ["club::manager", "club::player"],
])(
  "editing a player with profile %s and player %s retains separate conditions after a lost reply",
  async (managerOwner, playerOwner) => {
    const { profile, save, setPlayer } = setup();
    profile.owner = { S: managerOwner };
    const previous: Row = {
      id: { S: "legacy" },
      owner: { S: playerOwner },
      managerProfileId: profile.id,
      status: { S: "active" },
      age: { N: "18" },
      updatedAt: { S: "old" },
    };
    setPlayer(previous);
    mocks.commit.mockImplementationOnce(async (items) => {
      const update = items[2].Update!;
      expect(items[1].Update?.ExpressionAttributeValues?.[":owner"].S).toBe(managerOwner);
      expect(update.ExpressionAttributeValues).toMatchObject({
        ":owner": { S: playerOwner },
        ":club": profile.id,
        ":version": previous.updatedAt,
      });
      expect(update.ConditionExpression).toContain("updatedAt = :version");
      const changes: Row = {};
      for (const [k, v] of Object.entries(update.ExpressionAttributeNames!)) {
        if (k.startsWith("#c")) {
          changes[v] = update.ExpressionAttributeValues![k.replace("#c", ":v")];
        }
      }
      setPlayer({ ...previous, ...changes });
      throw new Error("response lost");
    });
    const first = await save({ playerId: "legacy" });
    expect(first).toMatchObject({ id: "legacy", owner: playerOwner });
    expect(await save({ playerId: "legacy" })).toEqual(first);
    expect(mocks.commit).toHaveBeenCalledTimes(1);
  },
);

test("a stale or unrelated AppSync response cannot confirm a successful player save", async () => {
  const { save, profile } = setup();
  profile.owner = { S: "club::name" };
  mocks.get.mockResolvedValueOnce({
    data: { id: "initial-club-1", managerProfileId: "club", owner: "club", updatedAt: "older" },
  });
  await expect(save()).rejects.toThrow("squad has changed");
  expect(await save()).toMatchObject({ owner: "club::name" });
  expect(mocks.commit).toHaveBeenCalledTimes(1);
});

test.each(["other::club", "club::", "club::name::extra", "club2", ""])(
  "stored owner %s cannot authorize player edits, generation or Team Skills",
  async (owner) => {
    const { profile, save, setPlayer } = setup();
    setPlayer({
      id: { S: "existing" },
      managerProfileId: profile.id,
      owner: { S: owner },
      updatedAt: { S: "time" },
    });
    await expect(save({ playerId: "existing" })).rejects.toThrow("squad has changed");
    profile.owner = { S: owner };
    await expect(generate()).rejects.toThrow("Not authorized");
    await expect(change("chemistry", draft(40, false))).rejects.toThrow("Not authorized");
    expect(mocks.commit).not.toHaveBeenCalled();
    expect(mocks.get).not.toHaveBeenCalled();
  },
);

test("another caller cannot select a club even if its owner field points to the caller", async () => {
  const { profile, save } = setup();
  profile.owner = { S: "club::name" };
  await expect(save({ managerProfileId: "other" })).rejects.toThrow("Not authorized");
  expect(mocks.read).not.toHaveBeenCalled();
  expect(mocks.commit).not.toHaveBeenCalled();
});

test.each(["lock", "submit"])(
  "%s verifies and freezes each player's stored owner, club and version",
  async (action) => {
    const { profile, rows } = progressSetup();
    profile.owner = { S: "club::manager" };
    profile.isPlayersLocked = { BOOL: action === "submit" };
    await change(action, action === "submit" ? draft(41) : "null");
    const [, manager, ...checks] = mocks.commit.mock.calls[0][0];
    expect(manager.Update?.ExpressionAttributeValues?.[":owner"]).toEqual(profile.owner);
    expect(checks).toHaveLength(35);
    for (const [i, { ConditionCheck: check }] of checks.entries()) {
      expect(check?.Key?.id).toEqual(rows[i].id);
      expect(check?.ExpressionAttributeValues).toEqual({
        ":owner": rows[i].owner,
        ":club": profile.id,
        ":version": rows[i].updatedAt,
        ":status": rows[i].status,
      });
    }
  },
);

test.each(["owner", "managerProfileId", "id", "status", "updatedAt"])(
  "a mismatched stored youth %s stops both permanent transitions",
  async (field) => {
    const { profile, rows } = progressSetup();
    rows[34][field] = { S: "other" };
    await expect(change("lock")).rejects.toThrow("ConditionalCheckFailed");
    profile.isPlayersLocked = { BOOL: true };
    await expect(change("submit", draft(40))).rejects.toThrow("ConditionalCheckFailed");
    expect(mocks.commit).not.toHaveBeenCalled();
  },
);

test("bootstrapping a legacy count checks the existing player even when the index owner looks valid", async () => {
  const { profile, save } = setup();
  delete profile.rosterCount;
  mocks.list.mockResolvedValue({
    data: [
      {
        id: "existing",
        status: "active",
        owner: "club",
        managerProfileId: "club",
        updatedAt: "old",
      },
    ],
  });
  const row: Row = {
    id: { S: "existing" },
    managerProfileId: profile.id,
    status: { S: "active" },
    updatedAt: { S: "old" },
  };
  mocks.snapshot.mockResolvedValue([row]);
  await expect(save()).rejects.toThrow("squad has changed");
  expect(mocks.commit).not.toHaveBeenCalled();
  row.owner = { S: "club::legacy" };
  await save();
  expect(
    mocks.commit.mock.calls[0][0][3].ConditionCheck?.ExpressionAttributeValues?.[":owner"],
  ).toEqual(row.owner);
});
