import type { generateClient } from "aws-amplify/data";
import type { Schema } from "../../data/resource";

type DataClient = ReturnType<typeof generateClient<Schema>>;

export async function listLiveMatchParticipantIds(client: DataClient): Promise<Set<string>> {
  const participantIds = new Set<string>();
  const seenTokens = new Set<string>();
  let nextToken: string | null | undefined;

  do {
    const page = await client.models.Match.listMatchesByStatusAndDate({
      status: "live",
      limit: 100,
      nextToken,
    });
    if (page.errors?.length) {
      throw new Error(page.errors[0]?.message ?? "Could not check which teams are playing.");
    }
    for (const match of page.data) {
      if (typeof match.homeTeamId === "string") {
        participantIds.add(match.homeTeamId);
      }
      if (typeof match.awayTeamId === "string") {
        participantIds.add(match.awayTeamId);
      }
    }
    nextToken = page.nextToken;
    if (nextToken && seenTokens.has(nextToken)) {
      throw new Error("Live match lookup returned a repeated continuation token.");
    }
    if (nextToken) {
      seenTokens.add(nextToken);
    }
  } while (nextToken);

  return participantIds;
}
