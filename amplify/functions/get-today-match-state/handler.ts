import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { env } from "$amplify/env/get-today-match-state";
import type { Schema } from "../../data/resource";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();

export const handler: Schema["getTodayMatchState"]["functionHandler"] = async (event) => {
  const identity = event.identity;
  if (!identity || !("sub" in identity) || typeof identity.sub !== "string") {
    throw new Error("Unauthorized");
  }
  const { data: profile, errors: profileErrors } = await client.models.ManagerProfile.get({
    id: String(event.arguments.managerProfileId),
  });
  if (profileErrors?.length) {
    throw new Error(profileErrors[0]?.message ?? "Could not load manager.");
  }
  if (
    !profile ||
    !(profile.owner === identity.sub || String(profile.owner ?? "").startsWith(`${identity.sub}::`))
  ) {
    throw new Error("Not authorized to inspect this manager's match state.");
  }
  const [homeResult, awayResult] = await Promise.all([
    client.models.Match.listMatchesByHomeTeamAndDate({
      homeTeamId: String(profile.id),
      matchDateGmt: { eq: event.arguments.gmtDate },
    }),
    client.models.Match.listMatchesByAwayTeamAndDate({
      awayTeamId: String(profile.id),
      matchDateGmt: { eq: event.arguments.gmtDate },
    }),
  ]);
  const errors = [...(homeResult.errors ?? []), ...(awayResult.errors ?? [])];
  if (errors.length) {
    throw new Error(errors[0]?.message ?? "Could not load today's match state.");
  }
  return [...homeResult.data, ...awayResult.data].map(({ status }) => ({ status }));
};
