import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import {
  DEFAULT_KIT_COLOR,
  GENERATE_SQUAD_DRAFT,
  KitColorSchema,
  MatchTimeGmtSchema,
  TeamOnboardingSchema,
} from "@rugbyteam-manager/schemas";
import { env } from "$amplify/env/create-initial-squad";
import type { Schema } from "../../data/resource";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();

async function findOwnedProfile(userSub: string, alias: string) {
  let taken = false;
  let nextToken: string | undefined;
  const seenTokens = new Set<string>();
  do {
    const page = await client.models.ManagerProfile.list({
      nextToken,
      selectionSet: ["owner", "alias"],
    });
    if (page.errors?.length) {
      throw new Error(page.errors[0]?.message ?? "Could not check for an existing profile.");
    }
    const profile = page.data.find(
      (item) => item.owner === userSub || String(item.owner ?? "").startsWith(`${userSub}::`),
    );
    if (profile) {
      return true;
    }
    taken ||= page.data.some(
      (item) =>
        String(item.alias ?? "")
          .trim()
          .toLowerCase() === alias.trim().toLowerCase(),
    );
    nextToken = page.nextToken ?? undefined;
    if (nextToken && seenTokens.has(nextToken)) {
      throw new Error("Manager profile query returned a repeated continuation token.");
    }
    if (nextToken) {
      seenTokens.add(nextToken);
    }
  } while (nextToken);
  if (taken) {
    throw new Error("That manager alias is already taken. Please choose another.");
  }
  return false;
}

async function hasProfileDeletionRun(userSub: string): Promise<boolean> {
  let nextToken: string | undefined;
  const seenTokens = new Set<string>();
  do {
    const page = await client.models.ProfileDeletionRun.listProfileDeletionRunsByOwnerSub({
      ownerSub: userSub,
      nextToken,
    });
    if (page.errors?.length) {
      throw new Error(page.errors[0]?.message ?? "Could not verify profile deletion state.");
    }
    if (page.data.length > 0) {
      return true;
    }
    nextToken = page.nextToken ?? undefined;
    if (nextToken && seenTokens.has(nextToken)) {
      throw new Error("Profile deletion query returned a repeated continuation token.");
    }
    if (nextToken) {
      seenTokens.add(nextToken);
    }
  } while (nextToken);
  return false;
}

type RegisterTeamHandler = Schema["registerTeam"]["functionHandler"];
export const handler = (async (event: {
  arguments: Parameters<RegisterTeamHandler>[0]["arguments"];
  identity?: unknown;
}) => {
  const validated = TeamOnboardingSchema.parse(event.arguments);
  const preferredMatchTimeGmt = MatchTimeGmtSchema.parse(event.arguments.preferredMatchTimeGmt);
  const jerseyColor = KitColorSchema.parse(
    event.arguments.jerseyColor ?? DEFAULT_KIT_COLOR,
  ).toUpperCase();
  const shortsColor = KitColorSchema.parse(
    event.arguments.shortsColor ?? DEFAULT_KIT_COLOR,
  ).toUpperCase();
  const identity = event.identity;
  if (
    !identity ||
    typeof identity !== "object" ||
    !("sub" in identity) ||
    typeof identity.sub !== "string" ||
    !identity.sub
  ) {
    throw new Error("Unauthorized");
  }

  const existingProfile = await findOwnedProfile(identity.sub, validated.alias);
  if (await hasProfileDeletionRun(identity.sub)) {
    throw new Error("This manager profile is being deleted and cannot be registered again yet.");
  }
  if (existingProfile) {
    return true;
  }

  const created = await client.models.ManagerProfile.create({
    id: identity.sub,
    owner: identity.sub,
    alias: validated.alias,
    teamName: validated.teamName,
    nationality: validated.nationality.toUpperCase(),
    preferredLanguage: validated.preferredLanguage,
    jerseyColor,
    shortsColor,
    onboardingPlayerDraft:
      event.arguments.autoGenerateSquad === true ? GENERATE_SQUAD_DRAFT : undefined,
    squadState: "inactive",
    leagueLevel: 1,
    preferredMatchTimeGmt,
    budget: 500_000,
    isSquadInitialized: false,
  });
  if (created.errors?.length || !created.data) {
    const { data: recoveredProfile, errors: recoveryErrors } =
      await client.models.ManagerProfile.get({ id: identity.sub });
    if (recoveryErrors?.length) {
      throw new Error(recoveryErrors[0]?.message ?? "Could not recover the manager profile.");
    }
    if (!recoveredProfile) {
      throw new Error(created.errors?.[0]?.message ?? "Could not create the manager profile.");
    }
    return true;
  }
  return true;
}) satisfies RegisterTeamHandler;
