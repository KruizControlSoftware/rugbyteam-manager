import {
  byCreationOrder,
  PositionGroupSchema,
  VirtualPlayerSchema,
  INITIAL_PLAYER_MORALE,
} from "@rugbyteam-manager/schemas";
import { onboardingPath } from "@/lib/onboarding-progress";
import { cleanEstablishedClubCache } from "@/lib/manager-data";
import { redirect } from "@tanstack/react-router";
import { loadAmplifyDataClient } from "@/lib/load-amplify-data-client";
import { GENERATE_SQUAD_DRAFT, TOTAL_INITIAL_SQUAD_SIZE } from "@rugbyteam-manager/schemas";

export async function checkManagerStep(userId: string, path: string) {
  // Club registration uses the authenticated Cognito subject as the profile key.
  // Read it afresh so another tab can advance onboarding or change the session.
  const client = await loadAmplifyDataClient();
  const { data: profile, errors } = await client.models.ManagerProfile.get({ id: userId });
  if (errors?.length || profile === undefined) {
    throw new Error("Unable to check onboarding progress. Please reload.", { cause: { errors } });
  }
  if (profile !== null) {
    const owner = profile.owner;
    if (
      profile.id !== userId ||
      typeof owner !== "string" ||
      (owner !== userId && !owner.startsWith(userId + "::"))
    ) {
      throw new Error("Unable to check onboarding progress. Please reload.");
    }
    cleanEstablishedClubCache(userId, profile);
  }
  const to = onboardingPath(profile);
  if (path !== to && !(path === "/about" && to === "/")) {
    throw redirect({ to, replace: true });
  }
  return profile ? { profile } : undefined;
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

// Both onboarding editors must see the same players in creation order.
export function onboardingPlayers(clubPlayers: Awaited<ReturnType<typeof loadOnboardingPlayers>>) {
  // Indexed reads have no guaranteed creation order. Keep review numbers stable.
  clubPlayers.sort(byCreationOrder);
  return clubPlayers.map((p) => {
    const parsedGroup = PositionGroupSchema.safeParse(p.positionGroup);
    return VirtualPlayerSchema.parse({
      id: String(p.id),
      name: String(p.name),
      status: p.status === "youth" ? "youth" : "active",
      positionGroup: parsedGroup.success ? parsedGroup.data : "Front Row",
      templateApplied: typeof p.templateApplied === "boolean" ? p.templateApplied : null,
      templatePosition: typeof p.templatePosition === "number" ? p.templatePosition : null,
      lineupSlot: typeof p.lineupSlot === "number" ? p.lineupSlot : null,
      age: Number(p.age ?? 18),
      constitution: Number(p.constitution ?? 60),
      height: Number(p.height ?? 0),
      strength: Number(p.strength ?? 40),
      speed: Number(p.speed ?? 40),
      agility: Number(p.agility ?? 40),
      stamina: Number(p.stamina ?? 50),
      handling: Number(p.handling ?? 30),
      tackling: Number(p.tackling ?? 30),
      rucking: Number(p.rucking ?? 30),
      kicking: Number(p.kicking ?? 20),
      vision: Number(p.vision ?? 20),
      composure: Number(p.composure ?? 20),
      discipline: Number(p.discipline ?? 20),
      aggression: Number(p.aggression ?? 75),
      energy: Number(p.energy ?? 100),
      morale: Number(p.morale ?? INITIAL_PLAYER_MORALE),
      availableTrainingPoints: Number(p.availableTrainingPoints ?? 0),
    });
  });
}
