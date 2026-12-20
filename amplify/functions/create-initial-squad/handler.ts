import type { Schema } from "../../data/resource";
import { TeamOnboardingSchema } from "@rugbyteam-manager/schemas";

export const handler: Schema["registerTeam"]["functionHandler"] = async (event) => {
  // 1. Server-side Zod validation
  const validated = TeamOnboardingSchema.parse(event.arguments);

  // 2. Identity from Cognito JWT
  const identity = event.identity;
  if (!identity || !("sub" in identity)) {
    throw new Error("Unauthorized");
  }

  // Return validated profile data (or write the initial 35-player squad via AWS SDK).
  return {
    id: identity.sub,
    owner: identity.sub,
    alias: validated.alias,
    teamName: validated.teamName,
    nationality: validated.nationality.toUpperCase(),
    preferredLanguage: validated.preferredLanguage,
    squadState: "inactive",
    avatarKey: validated.avatarKey ?? null,
    leagueLevel: 1,
    budget: 500_000,
    isSquadInitialized: false,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
};
