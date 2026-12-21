import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { env } from "$amplify/env/get-ordered-global-ranking";
import type { Schema } from "../../data/resource";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();

export const handler: Schema["getOrderedGlobalRanking"]["functionHandler"] = async (event) => {
  const identity = event.identity;
  if (!identity || !("sub" in identity) || typeof identity.sub !== "string") {
    throw new Error("Unauthorized");
  }

  const rankings: Array<{ teamId: string; ranking: number; delta: number }> = [];
  let nextToken: string | null | undefined;
  do {
    const page = await client.models.GlobalRanking.listGlobalRankingsByGlobalRankingPartition({
      globalRankingPartition: "GLOBAL",
      nextToken,
    });
    if (page.errors?.length) {
      throw new Error(page.errors[0]?.message ?? "Could not load global rankings.");
    }
    rankings.push(
      ...page.data.flatMap((item) =>
        typeof item.teamId === "string" && typeof item.ranking === "number"
          ? [{ teamId: item.teamId, ranking: item.ranking, delta: Number(item.delta ?? 0) }]
          : [],
      ),
    );
    nextToken = page.nextToken;
  } while (nextToken);

  rankings.sort(
    (left, right) => left.ranking - right.ranking || left.teamId.localeCompare(right.teamId),
  );
  const teamNameById = new Map<string, string>();
  const profileIds = [...new Set(rankings.map((row) => row.teamId))];
  const lookupChunkSize = 25;
  for (let offset = 0; offset < profileIds.length; offset += lookupChunkSize) {
    const chunk = profileIds.slice(offset, offset + lookupChunkSize);
    const profiles = await Promise.all(
      chunk.map(async (id) => {
        const { data, errors } = await client.models.ManagerProfile.get({ id });
        if (errors?.length) {
          throw new Error(errors[0]?.message ?? "Could not load ranked team names.");
        }
        return data && typeof data.teamName === "string" ? ([id, data.teamName] as const) : null;
      }),
    );
    for (const profile of profiles) {
      if (profile) {
        teamNameById.set(profile[0], profile[1]);
      }
    }
  }

  return rankings.map(({ teamId, ranking, delta }) => ({
    teamName: teamNameById.get(teamId) ?? "Unknown team",
    ranking,
    delta,
  }));
};
