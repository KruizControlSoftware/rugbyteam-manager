import type { generateClient } from "aws-amplify/data";
import type { Schema } from "../../data/resource";
import { listAllPages } from "./list-all-pages";

type Client = ReturnType<typeof generateClient<Schema>>;

// Keep only the ranking fields used by the leaderboard and match selectors.
export function listGlobalRankings(
  client: Client,
  failureMessage = "Could not load global rankings.",
) {
  return listAllPages(async (nextToken) => {
    const page = await client.models.GlobalRanking.listGlobalRankingsByGlobalRankingPartition({
      globalRankingPartition: "GLOBAL",
      nextToken,
    });
    if (page.errors?.length) {
      return { data: [], errors: page.errors };
    }
    return {
      nextToken: page.nextToken,
      data: page.data.flatMap((item) =>
        typeof item.teamId === "string" && typeof item.ranking === "number"
          ? [{ teamId: item.teamId, ranking: item.ranking, delta: Number(item.delta ?? 0) }]
          : [],
      ),
    };
  }, failureMessage);
}
