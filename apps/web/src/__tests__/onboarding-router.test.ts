import { clubScope } from "../lib/manager-data";
import { createMemoryHistory, createRouter } from "@tanstack/react-router";
import { QueryClient } from "@tanstack/react-query";
import { expect, test, vi } from "vite-plus/test";
import {
  VirtualPlayerSchema,
  STARTING_POSITIONS,
  applyPositionPriorityTemplate,
  calculateInitialPointsSpent,
} from "@rugbyteam-manager/schemas";
import {
  buildTemplateStats,
  playerTemplate,
  restorePlayerDraft,
  squadReviewRows,
} from "../routes/_authenticated/onboarding-squad";
import { saveDraft } from "../lib/onboarding-draft";
import { routeTree } from "../routeTree.gen";

const mocks = vi.hoisted(() => ({
  getProfile: vi.fn(),
  players: vi.fn(),
  current: vi.fn(async (): Promise<{ userId: string } | null> => ({ userId: "me" })),
  signOut: vi.fn(),
  getClubDraft: vi.fn(),
}));
vi.mock("../lib/amplify-config", () => ({}));
vi.mock("aws-amplify/auth", () => ({ getCurrentUser: mocks.current, signOut: mocks.signOut }));
vi.mock("../lib/load-amplify-data-client", () => ({
  loadAmplifyDataClient: async () => ({
    queries: { getClubDraft: mocks.getClubDraft },
    models: {
      ManagerProfile: { get: mocks.getProfile },
      Player: { listPlayersByManagerProfileId: mocks.players },
    },
  }),
}));

test.each([
  ["/auth", false, "/onboarding-squad"],
  ["/?view=squad", false, "/onboarding-squad"],
  ["/?view=squad", true, "/onboarding-chemistry"],
  ["/?view=planning", true, "/onboarding-chemistry"],
  ["/onboarding", true, "/onboarding-chemistry"],
  ["/about", false, "/onboarding-squad"],
  ["/onboarding-chemistry", false, "/onboarding-squad"],
  ["/onboarding-squad", true, "/onboarding-chemistry"],
] as const)("restores a signed-in window at %s", async (initial, isPlayersLocked, expected) => {
  mocks.getProfile.mockResolvedValue({
    data: {
      id: "me",
      owner: "me",
      createdAt: "2026-01-01T10:00:00.000Z",
      teamName: "Test",
      isPlayersLocked,
    },
  });
  mocks.players.mockResolvedValue({
    data: isPlayersLocked
      ? Array.from({ length: 35 }, (_, i) => ({ id: String(i), managerProfileId: "me" }))
      : [],
  });
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [initial] }),
    context: { queryClient: new QueryClient() },
    isServer: false,
    origin: "http://localhost",
  });
  await router.load();
  await vi.waitFor(() => expect(router.state.location.pathname).toBe(expected));
  expect(router.state.matches.at(-1)?.status).toBe("success");
});

test("restores a player draft only for its manager and current squad slot", () => {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    setItem: (key: string, value: string) => values.set(key, value),
    getItem: (key: string) => values.get(key),
    removeItem: (key: string) => values.delete(key),
  });
  try {
    const player = VirtualPlayerSchema.parse({
      id: "one",
      name: "Kai Martin",
      age: 21,
      positionGroup: "Front Row",
      speed: 45,
    });
    const key = clubScope({ id: "club", createdAt: "2026-01-01T10:00:00.000Z" }) + "squad";
    saveDraft(key, {
      count: 0,
      editingId: null,
      name: player.name,
      age: 21,
      position: 2,
      stats: Object.fromEntries(
        Object.entries(player).filter(([, value]) => typeof value === "number"),
      ),
    });
    expect(restorePlayerDraft(key, [], "active")).toMatchObject({
      name: player.name,
      age: 21,
      position: 2,
      stats: { speed: 45 },
    });
    for (const other of [
      { id: "other", createdAt: "2026-01-01T10:00:00.000Z" },
      { id: "club", createdAt: "2026-02-01T10:00:00.000Z" },
    ]) {
      expect(restorePlayerDraft(clubScope(other) + "squad", [], "active")).toBeUndefined();
    }
    expect(restorePlayerDraft(key, [player], "active")).toBeUndefined();
    const remote = values.get(key);
    saveDraft(key, null);
    expect(restorePlayerDraft(key, [], "active", remote)).toMatchObject({
      name: "Kai Martin",
      age: 21,
      position: 2,
      stats: { speed: 45 },
    });
    expect(restorePlayerDraft(key, [player], "active", remote)).toBeUndefined();
    expect(restorePlayerDraft(key, [], "active")).toBeUndefined();
  } finally {
    vi.unstubAllGlobals();
  }
});

test("refreshing a private tab cannot revive a cancelled squad edit or override a newer draft", () => {
  const players = Array.from({ length: 35 }, (_, i) =>
    VirtualPlayerSchema.parse({
      id: String(i + 1),
      name: "Saved Player",
      status: i < 25 ? "active" : "youth",
      age: 18,
      positionGroup: "Second Row",
      templatePosition: 5,
    }),
  );
  const player = players[28];
  const edit = {
    count: players.length,
    editingId: player.id,
    exactTemplate: true,
    name: player.name,
    age: player.age,
    position: 5,
    stats: buildTemplateStats(5, "youth", player.age),
    savedAt: 100,
  };
  const stale = JSON.stringify({
    ...edit,
    stats: { ...edit.stats, strength: edit.stats.strength + 5 },
    savedAt: 200,
  });
  vi.stubGlobal("localStorage", { getItem: () => stale });
  try {
    const restore = (remote: string | null) =>
      restorePlayerDraft("rugby:squad:club", players, "youth", remote);
    expect(restore(stale)?.editing).toBe(player);
    expect(restore("null")).toBeUndefined();
    expect(restore(null)).toBeUndefined();
    expect(restore(JSON.stringify(edit))?.stats.strength).toBe(edit.stats.strength);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("Edit restores all 15 saved positions independently of lineup and attribute changes", () => {
  for (const position of STARTING_POSITIONS) {
    const player = VirtualPlayerSchema.parse({
      id: "test",
      name: "Kai Martin",
      age: 18,
      positionGroup: position.unit,
      templatePosition: position.number,
      lineupSlot: 23,
      speed: 57,
    });
    expect(playerTemplate(player)).toBe(position.number);
  }
});

test("older players need a unique match to recover their original template", () => {
  const base = VirtualPlayerSchema.parse({
    id: "test",
    name: "Kai Martin",
    age: 18,
    positionGroup: "Front Row",
  });
  expect(playerTemplate(applyPositionPriorityTemplate(base, 2, 2250))).toBe(2);
  expect(playerTemplate(applyPositionPriorityTemplate(base, 3, 2250))).toBeNull();
  expect(playerTemplate(base)).toBeNull();
});

test("switching templates on an edited player resets manual changes and reserves ten percent", () => {
  const player = VirtualPlayerSchema.parse({
    id: "saved",
    name: "Kai Martin",
    positionGroup: "Front Row",
    age: 18,
    status: "active",
    ...buildTemplateStats(1, "active", 18),
    height: 3,
    availableTrainingPoints: 0,
  });
  const hooker = buildTemplateStats(2, player.status, player.age);
  expect(hooker.height).toBe(1);
  expect(calculateInitialPointsSpent(hooker)).toBe(2250);
});

test("restores an edit and the unfinished next player independently after a reload", () => {
  const saved = VirtualPlayerSchema.parse({
    id: "one",
    name: "Saved Player",
    age: 19,
    positionGroup: "Front Row",
    templatePosition: 2,
  });
  const pendingPlayer = {
    name: "Unsaved Player",
    age: 25,
    position: 9,
    templateApplied: true,
    stats: buildTemplateStats(9, "active", 25),
  };
  pendingPlayer.stats.height = 1;
  const draft = JSON.stringify({
    count: 1,
    editingId: saved.id,
    exactTemplate: true,
    name: "Edited Player",
    age: saved.age,
    position: 3,
    stats: buildTemplateStats(3, "active", saved.age),
    pendingPlayer,
  });
  const restored = restorePlayerDraft("squad-test", [saved], "active", draft);
  expect(restored).toMatchObject({ editing: saved, name: "Edited Player", position: 3 });
  expect(restored?.pendingPlayer).toEqual(pendingPlayer);
});

test("squad review uses the exact template and separates starters, replacements and youth", () => {
  const players = Array.from({ length: 35 }, (_, i) =>
    VirtualPlayerSchema.parse({
      id: String(i),
      name: "Test Player",
      status: i < 25 ? "active" : "youth",
      positionGroup: "Front Row",
      templatePosition: 2,
      templateApplied: true,
    }),
  );
  const rows = squadReviewRows(players);
  expect(rows[0]?.position).toBe("Hooker");
  expect(rows.map((row) => row.role)).toEqual([
    ...Array(15).fill("Starters"),
    ...Array(10).fill("Replacement"),
    ...Array(10).fill("Youth"),
  ]);
  players[0].lineupSlot = 16;
  players[20].lineupSlot = 1;
  const assigned = squadReviewRows(players);
  expect(assigned[0]?.role).toBe("Replacement");
  expect(assigned[20]?.role).toBe("Starters");
  expect(assigned[20]?.position).toBe("Hooker");
});

test("custom cards preserve the selected position for editing, including older saves", () => {
  const player = VirtualPlayerSchema.parse({
    id: "manual",
    name: "Manual Player",
    age: 22,
    positionGroup: "Front Row",
    templatePosition: 1,
  });
  expect(playerTemplate(player)).toBe(1);
  expect(squadReviewRows([player])[0]?.position).toBe("Custom Setting");
  const matching = { ...player, ...buildTemplateStats(1, "active", 22) };
  expect(squadReviewRows([matching])[0]?.position).toBe("Loosehead Prop");
  expect(squadReviewRows([{ ...matching, templateApplied: false }])[0]?.position).toBe(
    "Custom Setting",
  );
});

test("refreshing after Generate All preserves numeric slot order and editable roles", async () => {
  mocks.getProfile.mockResolvedValue({
    data: {
      id: "me",
      owner: "me",
      createdAt: "2026-01-01T10:00:00.000Z",
      teamName: "Test",
      isPlayersLocked: false,
    },
  });
  mocks.players.mockResolvedValue({ data: [] });
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/onboarding-squad"] }),
    context: { queryClient: new QueryClient() },
    isServer: false,
    origin: "http://localhost",
  });
  await router.load();
  const players = Array.from({ length: 35 }, (_, slot) => ({
    id: "initial-me-" + slot,
    managerProfileId: "me",
    name: "Player " + slot,
    createdAt: "2026-12-23T00:00:00.000Z",
    status: slot < 25 ? "active" : "youth",
    templateApplied: true,
    templatePosition: 1,
    positionGroup: "Front Row",
    age: 18,
  }));
  mocks.players.mockResolvedValue({ data: [...players].reverse() });
  await router.invalidate();
  const match = router.state.matches.find(
    (row) => row.routeId === "/_authenticated/onboarding-squad",
  );
  const saved = match?.loaderData?.players ?? [];
  expect(saved.map((p) => p.name)).toEqual(players.map((p) => p.name));
  expect(squadReviewRows(saved).map((row) => row.role)).toEqual(
    players.map((_, slot) => (slot < 15 ? "Starters" : slot < 25 ? "Replacement" : "Youth")),
  );
});

test.each([true, false])(
  "retirement redirects an old tab and protects a replacement sign-in, same login %s",
  async (same) => {
    mocks.getProfile
      .mockReset()
      .mockResolvedValueOnce({ data: null })
      .mockResolvedValue({
        data: {
          id: "other",
          owner: "other",
          teamName: "New",
          createdAt: "2026-02-01T10:00:00.000Z",
          isPlayersLocked: false,
        },
      });
    mocks.players.mockResolvedValue({ data: [] });
    mocks.getClubDraft.mockResolvedValue({ data: "retired" });
    mocks.current
      .mockResolvedValueOnce({ userId: "me" })
      .mockResolvedValue(same ? { userId: "me" } : { userId: "other" });
    mocks.signOut.mockReset().mockImplementation(async () => mocks.current.mockResolvedValue(null));
    try {
      const router = createRouter({
        routeTree,
        history: createMemoryHistory({ initialEntries: ["/onboarding"] }),
        context: { queryClient: new QueryClient() },
        isServer: false,
        origin: "http://localhost",
      });
      await router.load();
      await vi.waitFor(() =>
        expect(router.state.location.pathname).toBe(same ? "/auth" : "/onboarding-squad"),
      );
      expect(mocks.signOut).toHaveBeenCalledTimes(same ? 1 : 0);
      expect(mocks.getProfile).toHaveBeenCalledWith({ id: "me" });
      if (!same) {
        expect(mocks.getProfile).toHaveBeenLastCalledWith({ id: "other" });
      }
    } finally {
      mocks.current.mockResolvedValue({ userId: "me" });
    }
  },
);
