import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { MatchTimeGmtSchema, TeamOnboardingSchema } from "@rugbyteam-manager/schemas";
import { env } from "$amplify/env/create-initial-squad";
import type { Schema } from "../../data/resource";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();

interface OwnedProfileSummary {
  id: string;
  avatarKey?: string;
}

async function findOwnedProfile(userSub: string): Promise<OwnedProfileSummary | undefined> {
  let nextToken: string | undefined;
  const seenTokens = new Set<string>();
  do {
    const page = await client.models.ManagerProfile.list({ nextToken });
    if (page.errors?.length) {
      throw new Error(page.errors[0]?.message ?? "Could not check for an existing profile.");
    }
    const profile = page.data.find(
      (item) => item.owner === userSub || String(item.owner ?? "").startsWith(`${userSub}::`),
    );
    if (profile) {
      return {
        id: String(profile.id),
        avatarKey: typeof profile.avatarKey === "string" ? profile.avatarKey : undefined,
      };
    }

    nextToken = page.nextToken ?? undefined;
    if (nextToken && seenTokens.has(nextToken)) {
      throw new Error("Manager profile query returned a repeated continuation token.");
    }
    if (nextToken) {
      seenTokens.add(nextToken);
    }
  } while (nextToken);
  return undefined;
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

function isOwnedAvatarPath(key: string, userSub: string): boolean {
  const parts = key.split("/");
  return (
    parts.length === 4 &&
    parts[0] === "avatars" &&
    parts[1] !== "" &&
    parts[2] === userSub &&
    parts[3] === "avatar-128.jpg"
  );
}

export const handler: Schema["registerTeam"]["functionHandler"] = async (event) => {
  const validated = TeamOnboardingSchema.parse(event.arguments);
  const preferredMatchTimeGmt = MatchTimeGmtSchema.parse(event.arguments.preferredMatchTimeGmt);
  const identity = event.identity;
  if (!identity || !("sub" in identity) || typeof identity.sub !== "string") {
    throw new Error("Unauthorized");
  }
  if (validated.avatarKey && !isOwnedAvatarPath(validated.avatarKey, identity.sub)) {
    throw new Error("Avatar object does not belong to the signed-in user.");
  }

  const existingProfile = await findOwnedProfile(identity.sub);
  if (await hasProfileDeletionRun(identity.sub)) {
    throw new Error("This manager profile is being deleted and cannot be registered again yet.");
  }
  if (existingProfile) {
    if (validated.avatarKey && String(existingProfile.avatarKey ?? "") !== validated.avatarKey) {
      throw new Error("A manager profile already exists and the uploaded avatar was not saved.");
    }
    return true;
  }

  const created = await client.models.ManagerProfile.create({
    id: identity.sub,
    owner: identity.sub,
    alias: validated.alias,
    teamName: validated.teamName,
    nationality: validated.nationality.toUpperCase(),
    preferredLanguage: validated.preferredLanguage,
    squadState: "inactive",
    avatarKey: validated.avatarKey ?? null,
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
    if (validated.avatarKey && String(recoveredProfile.avatarKey ?? "") !== validated.avatarKey) {
      throw new Error("A manager profile was created with a different avatar.");
    }
    return true;
  }
  return true;
};
