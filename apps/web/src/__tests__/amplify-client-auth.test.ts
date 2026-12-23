import { afterEach, describe, expect, test, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  loadAmplifyDataClient: vi.fn(),
}));

vi.mock("aws-amplify/auth", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("@/lib/load-amplify-data-client", () => ({
  loadAmplifyDataClient: mocks.loadAmplifyDataClient,
}));

import { checkManagerStep, loadOnboardingPlayers } from "../routes/-onboarding";
import { Route as AuthRoute } from "../routes/auth";
import {
  loadAuthenticatedUserContext,
  Route as AuthenticatedRoute,
} from "../routes/_authenticated";
import { loadDashboardData } from "../routes/_authenticated/index";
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
  });

  test.each([
    [undefined, "/onboarding"],
    [{ isPlayersLocked: false }, "/onboarding-squad"],
    [{ isPlayersLocked: true }, "/onboarding-chemistry"],
    [{ isSquadInitialized: true, isPlayersLocked: true }, "/"],
  ] as const)("resumes the saved step for %j", async (flags, destination) => {
    const data = [
      { owner: "other", isSquadInitialized: true },
      ...(flags ? [{ owner: "me::name", ...flags }] : []),
    ];
    mocks.loadAmplifyDataClient.mockResolvedValue({
      models: { ManagerProfile: { list: vi.fn().mockResolvedValue({ data }) } },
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
        await expect(result).resolves.toEqual(flags ? { profile: data[1] } : undefined);
      } else {
        await expect(result).rejects.toMatchObject({ options: { to: destination, replace: true } });
      }
    }
  });

  test("fails closed on a profile read error", async () => {
    mocks.loadAmplifyDataClient.mockResolvedValue({
      models: {
        ManagerProfile: {
          list: vi.fn().mockResolvedValue({ data: [], errors: [{ message: "offline" }] }),
        },
      },
    });
    await expect(checkManagerStep("me", "/")).rejects.toThrow("onboarding progress");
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
    const user = { userId: "user-123", username: "manager@example.com" };
    const ownProfile = {
      id: "profile-own",
      owner: "user-123::identity",
      alias: "manager",
      teamName: "North Stars",
      nationality: "NL",
      isSquadInitialized: true,
      preferredLanguage: "en",
    };
    const otherProfile = {
      id: "profile-other",
      owner: "user-456::identity",
      alias: "other",
      teamName: "Other Team",
      nationality: "BE",
      isSquadInitialized: true,
    };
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
    const listPlayersByManagerProfileId = vi.fn().mockResolvedValue({ data: [ownPlayer] });
    const listTrainingSchedulesByManagerAndWeek = vi
      .fn()
      .mockResolvedValueOnce({ data: [], nextToken: "another-page" })
      .mockResolvedValue({ data: [] });
    mocks.getCurrentUser.mockResolvedValue(user);
    mocks.loadAmplifyDataClient.mockResolvedValue({
      models: {
        ManagerProfile: { list: vi.fn().mockResolvedValue({ data: [otherProfile, ownProfile] }) },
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
    const step = await checkManagerStep(user.userId, "/");
    const dashboard = await loadDashboardData(step!.profile);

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
    listTrainingSchedulesByManagerAndWeek.mockResolvedValueOnce({
      data: [],
      errors: [{ message: "private details" }],
    });
    await expect(loadDashboardData({ ...step!.profile, currentWeek: 7 })).rejects.toThrow(
      "load your weekly training schedule",
    );
    expect(listTrainingSchedulesByManagerAndWeek).toHaveBeenLastCalledWith({
      managerProfileId: "profile-own",
      weekNumber: { eq: 7 },
      nextToken: undefined,
    });
    expect(guardResult).toEqual({ user });
    expect(listPlayersByManagerProfileId).toHaveBeenCalledWith({ managerProfileId: "profile-own" });
    expect(dashboard).toMatchObject({
      profile: { id: "profile-own", alias: "manager", teamName: "North Stars" },
      players: [{ id: "player-own", name: "Own Player" }],
    });
    expect(JSON.stringify(dashboard)).not.toContain("profile-other");
  });
});
