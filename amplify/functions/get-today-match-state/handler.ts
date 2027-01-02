import { readOwnManager } from "../shared/manager-access";
import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { env } from "$amplify/env/get-today-match-state";
import type { Schema } from "../../data/resource";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();

export const handler: Schema["getTodayMatchState"]["functionHandler"] = async (event) => {
  const { id } = await readOwnManager(
    event.identity,
    event.arguments.managerProfileId,
    "Not authorized to inspect this manager's match state.",
  );
  const [homeResult, awayResult] = await Promise.all([
    client.models.Match.listMatchesByHomeTeamAndDate({
      homeTeamId: id,
      matchDateGmt: { eq: event.arguments.gmtDate },
    }),
    client.models.Match.listMatchesByAwayTeamAndDate({
      awayTeamId: id,
      matchDateGmt: { eq: event.arguments.gmtDate },
    }),
  ]);
  const errors = [...(homeResult.errors ?? []), ...(awayResult.errors ?? [])];
  if (errors.length) {
    throw new Error(errors[0]?.message ?? "Could not load today's match state.");
  }
  return [...homeResult.data, ...awayResult.data].map(({ status }) => ({ status }));
};
