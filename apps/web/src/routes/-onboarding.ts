import { onboardingPath } from "@/lib/onboarding-progress";
import { cleanEstablishedClubCache } from "@/lib/manager-data";
import { redirect } from "@tanstack/react-router";
import { loadAmplifyDataClient } from "@/lib/load-amplify-data-client";
import { GENERATE_SQUAD_DRAFT, TOTAL_INITIAL_SQUAD_SIZE } from "@rugbyteam-manager/schemas";

export async function checkManagerStep(userId: string, path: string) {
  const client = await loadAmplifyDataClient();
  const tokens = new Set<string>();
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
      cleanEstablishedClubCache(userId, profile);
      const to = onboardingPath(profile);
      if (path !== to && !(path === "/about" && to === "/")) {
        throw redirect({ to, replace: true });
      }
      return { profile };
    }
    nextToken = page.nextToken;
    if (nextToken) {
      if (tokens.has(nextToken)) {
        throw new Error("Onboarding data is incomplete. Please reload.");
      }
      tokens.add(nextToken);
    }
  } while (nextToken);
  if (path !== "/onboarding") {
    throw redirect({ to: "/onboarding", replace: true });
  }
}

async function readPlayers(profileId: string) {
  const client = await loadAmplifyDataClient();
  const players = [];
  const tokens = new Set<string>();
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
    if (nextToken) {
      if (tokens.has(nextToken)) {
        throw new Error("Onboarding data is incomplete. Please reload.");
      }
      tokens.add(nextToken);
    }
  } while (nextToken);
  return players;
}

export async function generateSquad(managerProfileId: string, expectedDraft: string) {
  const client = await loadAmplifyDataClient();
  const result = await client.mutations.generateInitialSquad({ managerProfileId, expectedDraft });
  if (result.errors?.length || result.data !== true) {
    throw new Error("Unable to complete squad generation. Reload to try again.", { cause: result });
  }
}

// Finish the saved registration request before showing an editable roster. A retry or a
// second tab uses the same conditional 35-player transaction as the editor's Generate All.
export async function loadSquadEditor(profile: {
  id: string;
  onboardingPlayerDraft?: unknown;
  rosterCount?: unknown;
}) {
  let savedDraft =
    typeof profile.onboardingPlayerDraft === "string" ? profile.onboardingPlayerDraft : null;
  let expectedCount = typeof profile.rosterCount === "number" ? profile.rosterCount : null;
  if (savedDraft === GENERATE_SQUAD_DRAFT) {
    await generateSquad(profile.id, savedDraft);
    expectedCount = TOTAL_INITIAL_SQUAD_SIZE;
    savedDraft = null;
  }

  return { players: await loadOnboardingPlayers(profile.id, expectedCount), savedDraft };
}

export async function loadOnboardingPlayers(
  profileId: string,
  expectedCount: number | null = null,
) {
  // The secondary index may briefly return only part of the committed squad.
  for (const delay of [0, 250, 750, 1500]) {
    if (delay) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, delay);
      });
    }
    const players = await readPlayers(profileId);
    if (
      expectedCount === null ||
      (players.length === expectedCount &&
        new Set(players.map((player) => player.id)).size === expectedCount)
    ) {
      return players;
    }
  }
  throw new Error("The squad is saved. Reload to display the complete squad.");
}
