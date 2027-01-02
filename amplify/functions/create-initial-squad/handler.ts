import { read } from "../shared/onboarding-store";
import { isClubOwner } from "../shared/club-owner";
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
    if (await hasProfileDeletionRun(identity.sub)) {
      return "retired";
    }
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
  if (await hasProfileDeletionRun(identity.sub)) {
    throw new Error("This manager profile is being deleted and cannot be registered again yet.");
  }
  // Profiles are keyed by the authenticated subject. Alias ownership is
  // decided by the conditional reservation in the registration transaction.
  const existingProfile = await read("ManagerProfile", identity.sub, ["id", "owner"]);
  if (existingProfile) {
    if (
      existingProfile.id?.S !== identity.sub ||
      !isClubOwner(identity.sub, existingProfile.owner?.S)
    ) {
      throw new Error("Unauthorized");
    }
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
