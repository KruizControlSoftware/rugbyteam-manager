import { redirect } from "@tanstack/react-router";
import { loadAmplifyDataClient } from "@/lib/load-amplify-data-client";

export async function checkManagerStep(userId: string, path: string) {
  const client = await loadAmplifyDataClient();
  let nextToken: string | null | undefined;
  do {
    const page = await client.models.ManagerProfile.list(nextToken ? { nextToken } : {});
    if (page.errors?.length) {
      throw new Error("Unable to check onboarding progress. Please retry.");
    }
    const profile = page.data.find(
      (p) => p.owner === userId || String(p.owner ?? "").startsWith(userId + "::"),
    );
    if (profile) {
      const to =
        profile.isSquadInitialized === true
          ? "/"
          : profile.isPlayersLocked === true
            ? "/onboarding-chemistry"
            : "/onboarding-squad";
      if (path !== to && !(path === "/about" && to === "/")) {
        throw redirect({ to, replace: true });
      }
      return { profile };
    }
    nextToken = page.nextToken;
  } while (nextToken);
  if (path !== "/onboarding") {
    throw redirect({ to: "/onboarding", replace: true });
  }
}

export async function loadOnboardingPlayers(profileId: string) {
  const client = await loadAmplifyDataClient();
  const players = [];
  let nextToken: string | null | undefined;
  do {
    const page = await client.models.Player.listPlayersByManagerProfileId(
      { managerProfileId: profileId },
      { nextToken },
    );
    if (page.errors?.length) {
      throw new Error("Unable to load the saved squad. Please retry.");
    }
    players.push(...page.data.filter((player) => player.managerProfileId === profileId));
    nextToken = page.nextToken;
  } while (nextToken);
  return players;
}
