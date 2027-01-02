import { afterEach, describe, expect, test, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  loadAmplifyDataClient: vi.fn(),
}));

vi.mock("aws-amplify/auth", () => ({
  getCurrentUser: mocks.getCurrentUser,
  fetchAuthSession: async () => ({}),
}));
vi.mock("@/lib/load-amplify-data-client", () => ({
  loadAmplifyDataClient: mocks.loadAmplifyDataClient,
}));

import { GENERATE_SQUAD_DRAFT } from "@rugbyteam-manager/schemas";
import { classifyFailure } from "../lib/recovery";
import { checkManagerStep, loadOnboardingPlayers, loadSquadEditor } from "../routes/-onboarding";
import { Route as AuthRoute } from "../routes/auth";
import {
  loadAuthenticatedUserContext,
  Route as AuthenticatedRoute,
} from "../routes/_authenticated";
import { loadDashboardData, readDashboardRefresh } from "../routes/_authenticated/index";
import { Route as OnboardingRoute } from "../routes/onboarding";

describe("client-side Amplify auth route flow", () => {
  afterEach(() => {
    vi.resetAllMocks();
  });

  test("keeps routes that access browser auth out of SSR", () => {
    expect(AuthRoute.options.ssr).toBe(false);
    expect(AuthenticatedRoute.options.ssr).toBe(false);
    expect(OnboardingRoute.options.ssr).toBe(false);
  });

  test("redirects an unauthenticated visitor to /auth", async () => {
    mocks.getCurrentUser.mockRejectedValue(new Error("No current user"));

    await expect(loadAuthenticatedUserContext()).rejects.toMatchObject({
      options: { to: "/auth" },
    });
    expect(mocks.loadAmplifyDataClient).not.toHaveBeenCalled();
  });

  test.each([
    [undefined, "/onboarding"],
    [{ isPlayersLocked: false }, "/onboarding-squad"],
    [{ isPlayersLocked: true }, "/onboarding-chemistry"],
    [{ isSquadInitialized: true, isPlayersLocked: true }, "/"],
  ] as const)("resumes the saved step for %j", async (flags, destination) => {
    const data = flags ? { id: "me", owner: "me::name", ...flags } : null;
    const get = vi.fn().mockResolvedValue({ data });
    mocks.loadAmplifyDataClient.mockResolvedValue({
      models: { ManagerProfile: { get } },
    });
    for (const path of [
      "/",
      "/onboarding",
      "/onboarding-squad",
      "/onboarding-chemistry",
      "/about",
    ]) {
      const result = checkManagerStep("me", path);
      if (path === destination || (path === "/about" && destination === "/")) {
        await expect(result).resolves.toEqual(flags ? { profile: data } : undefined);
      } else {
        await expect(result).rejects.toMatchObject({ options: { to: destination, replace: true } });
      }
      expect(get).toHaveBeenCalledExactlyOnceWith({ id: "me" });
      get.mockClear();
    }
  });

  const established = { id: "me", createdAt: "2026-10-01T10:00:00Z", isSquadInitialized: true };

  test.each(["me", "me::different-username"])(
    "accepts the verified subject or a complete stored owner %j on both reads",
    async (owner) => {
      const data = { ...established, owner };
      const get = vi.fn().mockResolvedValue({ data });
      mocks.loadAmplifyDataClient.mockResolvedValue({ models: { ManagerProfile: { get } } });
      await expect(checkManagerStep("me", "/")).resolves.toEqual({ profile: data });
      const ready = vi.fn().mockReturnValue(false);
      await expect(readDashboardRefresh("me", established.createdAt, ready)).resolves.toBeNull();
      expect(ready).toHaveBeenCalledOnce();
      expect(get).toHaveBeenCalledTimes(2);
    },
  );

  test.each([
    undefined,
    { id: "other", owner: "me" },
    { owner: "other" },
    { owner: "me-too::name" },
    { owner: "different-username" },
    { owner: "other::me" },
    { owner: "me::" },
    { owner: "me::  " },
    { owner: "me::name::extra" },
    { owner: "me::name::" },
    { owner: 42 },
    { owner: null },
    {},
  ])("rejects incomplete or mismatched profile data %j on both reads", async (fields) => {
    const data = fields && { ...established, ...fields };
    const get = vi.fn().mockResolvedValue({ data });
    mocks.loadAmplifyDataClient.mockResolvedValue({
      models: { ManagerProfile: { get } },
    });
    await expect(checkManagerStep("me", "/onboarding")).rejects.toThrow("onboarding progress");
    expect(get).toHaveBeenCalledExactlyOnceWith({ id: "me" });
    const ready = vi.fn();
    await expect(readDashboardRefresh("me", established.createdAt, ready)).rejects.toThrow(
      "verify the current manager",
    );
    expect(ready).not.toHaveBeenCalled();
  });

  test.each([
    ["deletion", null],
    ["re-registration", { ...established, owner: "me", createdAt: "2026-12-01T10:00:00Z" }],
    ["a manager switch", { ...established, id: "other", owner: "other" }],
  ] as const)("stops a dashboard refresh after %s", async (_, data) => {
    const get = vi.fn().mockResolvedValue({ data });
    mocks.loadAmplifyDataClient.mockResolvedValue({ models: { ManagerProfile: { get } } });
    const ready = vi.fn();
    await expect(readDashboardRefresh("me", established.createdAt, ready)).rejects.toThrow(
      "verify the current manager",
    );
    expect(ready).not.toHaveBeenCalled();
  });

  test.each([null, { id: "me", owner: "me", isSquadInitialized: true }])(
    "keeps connection failures recoverable even when the response contains %j",
    async (data) => {
      const get = vi.fn().mockResolvedValue({ data, errors: [{ message: "offline" }] });
      mocks.loadAmplifyDataClient.mockResolvedValue({
        models: { ManagerProfile: { get } },
      });
      const result = checkManagerStep("me", "/");
      await expect(result).rejects.toThrow("onboarding progress");
      await expect(result.catch(classifyFailure)).resolves.toBe("connection");
      const ready = vi.fn();
      const refresh = readDashboardRefresh("me", established.createdAt, ready);
      await expect(refresh.catch(classifyFailure)).resolves.toBe("connection");
      expect(ready).not.toHaveBeenCalled();
    },
  );

  test("checks the current club on every visit, including after registration", async () => {
    const profile = { id: "me", owner: "me", isPlayersLocked: false };
    const get = vi.fn().mockResolvedValueOnce({ data: null }).mockResolvedValue({ data: profile });
    mocks.loadAmplifyDataClient.mockResolvedValue({ models: { ManagerProfile: { get } } });
    await expect(checkManagerStep("me", "/onboarding")).resolves.toBeUndefined();
    await expect(checkManagerStep("me", "/onboarding-squad")).resolves.toEqual({ profile });
    expect(get).toHaveBeenCalledTimes(2);
  });

  test("counts every saved squad member across pages", async () => {
    const listPlayersByManagerProfileId = vi
      .fn()
      .mockResolvedValueOnce({ data: [{ id: "first", managerProfileId: "me" }], nextToken: "next" })
      .mockResolvedValueOnce({
        data: [
          { id: "other", managerProfileId: "other" },
          { id: "last", managerProfileId: "me" },
        ],
      });
    mocks.loadAmplifyDataClient.mockResolvedValue({
      models: { Player: { listPlayersByManagerProfileId } },
    });
    expect((await loadOnboardingPlayers("me")).map((p) => p.id)).toEqual(["first", "last"]);
    expect(listPlayersByManagerProfileId).toHaveBeenLastCalledWith(
      { managerProfileId: "me" },
      { nextToken: "next" },
    );
  });

  test("allows a signed-in visitor and loads only their profile and squad", async () => {
    const user = { userId: "profile-own", username: "manager@example.com" };
    const ownProfile = {
      id: "profile-own",
      createdAt: "2026-11-01T10:00:00Z",
      owner: "profile-own::identity",
      alias: "manager",
      teamName: "North Stars",
      nationality: "NL",
      isSquadInitialized: true,
      preferredLanguage: "en",
    };
    const getProfile = vi.fn().mockResolvedValue({ data: ownProfile });
    const ownPlayer = {
      id: "player-own",
      managerProfileId: "profile-own",
      name: "Own Player",
      age: 20,
      status: "active",
      positionGroup: "Front Row",
      constitution: 60,
      height: 2,
      strength: 50,
      speed: 50,
      agility: 50,
      stamina: 50,
      handling: 50,
      tackling: 50,
      rucking: 50,
      kicking: 50,
      vision: 50,
      composure: 50,
      discipline: 50,
      aggression: 50,
      energy: 100,
      morale: 50,
      managerAttunement: 50,
      playerSynergies: {},
      availableTrainingPoints: 0,
    };
    const listPlayersByManagerProfileId = vi
      .fn()
      .mockResolvedValue({ data: [{ ...ownPlayer, lineupSlot: 11 }] });
    const getManagerLineup = vi.fn().mockResolvedValue({
      data: {
        revision: 3,
        draft: "latest draft",
        players: [{ id: ownPlayer.id, status: "active", lineupSlot: 2 }],
      },
    });
    const listTrainingSchedulesByManagerAndWeek = vi
      .fn()
      .mockResolvedValueOnce({ data: [], nextToken: "another-page" })
      .mockResolvedValue({ data: [] });
    mocks.getCurrentUser.mockResolvedValue(user);
    mocks.loadAmplifyDataClient.mockResolvedValue({
      queries: { getManagerLineup },
      models: {
        ManagerProfile: { get: getProfile },
        Player: { listPlayersByManagerProfileId },
        TrainingOption: {
          listTrainingOptionsByManagerProfileId: vi.fn().mockResolvedValue({ data: [] }),
        },
        TrainingSchedule: {
          listTrainingSchedulesByManagerAndWeek,
        },
      },
    });

    const guardResult = await loadAuthenticatedUserContext();
    const step = await checkManagerStep(guardResult.user.userId, "/");
    expect(getProfile).toHaveBeenCalledExactlyOnceWith({ id: user.userId });
    const sunday = Date.parse("2026-12-27T23:59:00Z");
    const dashboard = await loadDashboardData(step!.profile, sunday);

    expect(listTrainingSchedulesByManagerAndWeek).toHaveBeenNthCalledWith(1, {
      managerProfileId: "profile-own",
      weekNumber: { eq: 1 },
      nextToken: undefined,
    });
    expect(listTrainingSchedulesByManagerAndWeek).toHaveBeenNthCalledWith(2, {
      managerProfileId: "profile-own",
      weekNumber: { eq: 1 },
      nextToken: "another-page",
    });
    const monday = Date.parse("2026-12-28T00:03:00Z");
    const previous = {
      ...step!.profile,
      lastProcessedGmtDate: "2026-12-27",
      lastTrainingWeekStart: "2026-12-21",
      currentWeek: 7,
    };
    const waiting = await loadDashboardData(previous, monday);
    expect(waiting.trainingWeek).toBe("pending");
    expect(waiting.profile.lastTrainingWeekStart).toBe("2026-12-21");
    expect(listTrainingSchedulesByManagerAndWeek).toHaveBeenCalledTimes(2);
    const next = await loadDashboardData(
      { ...previous, currentWeek: 8, lastTrainingWeekStart: "2026-12-28" },
      monday + 60_000,
    );
    expect(next.trainingWeek).toBe("ready");
    expect(listTrainingSchedulesByManagerAndWeek).toHaveBeenLastCalledWith({
      managerProfileId: "profile-own",
      weekNumber: { eq: 8 },
      nextToken: undefined,
    });
    listTrainingSchedulesByManagerAndWeek.mockResolvedValueOnce({
      data: [],
      errors: [{ message: "private details" }],
    });
    await expect(loadDashboardData({ ...step!.profile, currentWeek: 7 }, sunday)).rejects.toThrow(
      "load your weekly training schedule",
    );
    expect(listTrainingSchedulesByManagerAndWeek).toHaveBeenLastCalledWith({
      managerProfileId: "profile-own",
      weekNumber: { eq: 7 },
      nextToken: undefined,
    });
    expect(getManagerLineup).toHaveBeenCalledWith({ managerProfileId: "profile-own" });
    expect(dashboard.profile.lineupRevision).toBe(3);
    expect(dashboard.profile.editDrafts.lineupEditDraft).toBe("latest draft");
    expect(dashboard.players[0].lineupSlot).toBe(2);
    getManagerLineup.mockResolvedValueOnce({ data: { revision: 4, draft: null, players: [] } });
    await expect(loadDashboardData(step!.profile, sunday)).rejects.toThrow("load your squad");
    expect(guardResult).toEqual({ user });
    expect(listPlayersByManagerProfileId).toHaveBeenCalledWith({ managerProfileId: "profile-own" });
    expect(dashboard).toMatchObject({
      profile: { id: "profile-own", alias: "manager", teamName: "North Stars" },
      players: [{ id: "player-own", name: "Own Player" }],
    });
    // The next request receives the verified subject after AppSync's owner projection.
    getProfile.mockResolvedValueOnce({ data: { ...ownProfile, owner: user.userId } });
    await expect(
      readDashboardRefresh(user.userId, ownProfile.createdAt, () => true),
    ).resolves.toMatchObject({
      profile: { id: user.userId, createdAt: ownProfile.createdAt },
      players: [{ id: ownPlayer.id }],
    });
  });
});

test("auto registration waits for all 35 players and only retries the index read", async () => {
  const generateInitialSquad = vi.fn().mockResolvedValue({ data: true });
  const players = Array.from({ length: 35 }, (_, i) => ({
    id: String(i),
    managerProfileId: "club",
  }));
  const listPlayersByManagerProfileId = vi
    .fn()
    .mockResolvedValueOnce({ data: players.slice(0, 8) })
    .mockResolvedValue({ data: players });
  mocks.loadAmplifyDataClient.mockResolvedValue({
    models: { Player: { listPlayersByManagerProfileId } },
    mutations: { generateInitialSquad },
  });
  const pending = { id: "club", onboardingPlayerDraft: GENERATE_SQUAD_DRAFT };
  await expect(loadSquadEditor(pending)).resolves.toEqual({ players, savedDraft: null });
  expect(generateInitialSquad).toHaveBeenCalledExactlyOnceWith({
    managerProfileId: "club",
    expectedDraft: GENERATE_SQUAD_DRAFT,
  });
  expect(listPlayersByManagerProfileId).toHaveBeenCalledTimes(2);
  const edit = { id: "club", rosterCount: 35, onboardingPlayerDraft: "unfinished edit" };
  await expect(loadSquadEditor(edit)).resolves.toEqual({ players, savedDraft: "unfinished edit" });
  expect(generateInitialSquad).toHaveBeenCalledTimes(1);
});

test("a failed request never opens an empty generated squad or consumes a manual draft", async () => {
  const generateInitialSquad = vi
    .fn()
    .mockResolvedValue({ data: null, errors: [{ message: "offline" }] });
  const listPlayersByManagerProfileId = vi.fn().mockResolvedValue({ data: [] });
  mocks.loadAmplifyDataClient.mockResolvedValue({
    models: { Player: { listPlayersByManagerProfileId } },
    mutations: { generateInitialSquad },
  });
  await expect(
    loadSquadEditor({ id: "club", onboardingPlayerDraft: GENERATE_SQUAD_DRAFT }),
  ).rejects.toThrow("generation");
  expect(listPlayersByManagerProfileId).not.toHaveBeenCalled();
  await expect(loadSquadEditor({ id: "club", onboardingPlayerDraft: "draft" })).resolves.toEqual({
    players: [],
    savedDraft: "draft",
  });
  expect(generateInitialSquad).toHaveBeenCalledTimes(1);
});

test("repeated player continuation tokens stop instead of looping", async () => {
  const list = vi.fn().mockResolvedValue({ data: [], nextToken: "again" });
  mocks.loadAmplifyDataClient.mockResolvedValue({
    models: { Player: { listPlayersByManagerProfileId: list } },
  });
  await expect(loadOnboardingPlayers("me")).rejects.toThrow("incomplete");
  expect(list).toHaveBeenCalledTimes(2);
});
