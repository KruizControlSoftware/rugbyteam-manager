import { conflict, establishClub, getDraft, saveDraft } from "./club-store";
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

type Args<Field extends "registerTeam" | "saveClubDraft" | "getClubDraft"> = Parameters<
  Schema[Field]["functionHandler"]
>[0]["arguments"];

export async function handler(event: {
  arguments: Args<"registerTeam"> | Args<"saveClubDraft"> | Args<"getClubDraft">;
  fieldName?: string;
  identity?: unknown;
}) {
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

  const args = event.arguments;
  if (args.managerProfileId !== undefined && args.managerProfileId !== identity.sub) {
    throw new Error("Unauthorized");
  }
  if (event.fieldName === "getClubDraft") {
    return getDraft(identity.sub);
  }
  if (event.fieldName === "saveClubDraft" && "nextDraft" in args) {
    if (typeof args.expectedDraft !== "string" || typeof args.nextDraft !== "string") {
      throw new Error("Invalid club draft.");
    }
    return saveDraft(identity.sub, args.expectedDraft, args.nextDraft);
  }
  if (!("alias" in args)) {
    throw new Error("Invalid club request.");
  }
  const validated = TeamOnboardingSchema.parse(args);
  const preferredMatchTimeGmt = MatchTimeGmtSchema.parse(args.preferredMatchTimeGmt);
  const jerseyColor = KitColorSchema.parse(args.jerseyColor ?? DEFAULT_KIT_COLOR).toUpperCase();
  const shortsColor = KitColorSchema.parse(args.shortsColor ?? DEFAULT_KIT_COLOR).toUpperCase();
  const existingProfile = await findOwnedProfile(identity.sub, validated.alias);
  if (await hasProfileDeletionRun(identity.sub)) {
    throw new Error("This manager profile is being deleted and cannot be registered again yet.");
  }
  if (existingProfile) {
    // Never let a stale club form continue into an avatar upload for another tab's club.
    if (typeof args.expectedDraft === "string") {
      throw new Error(conflict);
    }
    return true;
  }

  return establishClub(
    identity.sub,
    typeof args.expectedDraft === "string" ? args.expectedDraft : "null",
    {
      alias: validated.alias,
      teamName: validated.teamName,
      nationality: validated.nationality.toUpperCase(),
      preferredLanguage: validated.preferredLanguage,
      jerseyColor,
      shortsColor,
      onboardingPlayerDraft: args.autoGenerateSquad === true ? GENERATE_SQUAD_DRAFT : undefined,
      squadState: "inactive",
      division: 1,
      preferredMatchTimeGmt,
      budget: 500_000,
      isSquadInitialized: false,
    },
  );
}
