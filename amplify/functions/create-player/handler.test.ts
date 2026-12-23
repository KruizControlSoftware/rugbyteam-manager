import { afterEach, expect, test, vi } from "vite-plus/test";
import type { TransactWriteItem } from "@aws-sdk/client-dynamodb";
import type { Row } from "../shared/onboarding-store";
import { handler } from "./handler";

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  commit: vi.fn<(items: Array<TransactWriteItem>) => Promise<void>>(),
  read: vi.fn<(table: string, id: string) => Promise<Row | undefined>>(),
}));
vi.mock(import("../shared/onboarding-store"), async (original) => ({
  ...(await original()),
  read: mocks.read,
  commit: mocks.commit,
}));
vi.mock("aws-amplify", () => ({ Amplify: { configure: vi.fn() } }));
vi.mock("aws-amplify/data", () => ({
  generateClient: () => ({ models: { Player: { get: mocks.get } } }),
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
    owner: { S: "owner" },
    rosterCount: { N: "1" },
    onboardingPlayerDraft: { S: "draft" },
  };
  let saved: Row | undefined;
  mocks.read.mockImplementation(async (model) => (model === "ManagerProfile" ? profile : saved));
  mocks.get.mockImplementation(async ({ id }) => ({
    data: { owner: "owner", managerProfileId: "club", id },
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
  const save = (changes: Partial<typeof args> = {}) =>
    handler({ identity: { sub: "owner" }, arguments: { ...args, ...changes } });
  return { profile, save };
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
