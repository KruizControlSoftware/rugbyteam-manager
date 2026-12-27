import { z } from "zod";
import { MATCH_HISTORY_PAGE_SIZE, historyWindow } from "@rugbyteam-manager/schemas";
import { assertServiceResult } from "./manager-data";
import { loadAmplifyDataClient } from "./load-amplify-data-client";

export const matchHistorySchema = z.array(
  z.object({
    id: z.string(),
    seasonMonth: z.string(),
    competitionType: z.string(),
    division: z.number().optional(),
    cupLevel: z.number().optional(),
    cupRound: z.number().optional(),
    matchDateGmt: z.iso.date(),
    matchTimeGmt: z.string(),
    teamName: z.string(),
    opponentTeamName: z.string(),
    teamScore: z.number().int(),
    opponentScore: z.number().int(),
    opponentIsBot: z.boolean(),
  }),
);
export type HistoryMatch = z.infer<typeof matchHistorySchema>[number];

export function retainedMatches(matches: Array<HistoryMatch>, now = new Date()) {
  const { first, last } = historyWindow(now);
  return matches.filter((match) => match.matchDateGmt >= first && match.matchDateGmt <= last);
}

function parseHistory(value: unknown) {
  try {
    return matchHistorySchema.parse(typeof value === "string" ? JSON.parse(value) : value);
  } catch (error) {
    throw new Error("Could not verify match history. Please reload.", { cause: error });
  }
}

// Keep search across seasons. Only publish/cache a complete read, and stop
// fetching more pages when a newer refresh or a different view takes over.
export async function loadMatchHistory(managerProfileId: string, active: () => boolean) {
  const client = await loadAmplifyDataClient();
  const matches = new Map<string, HistoryMatch>();
  let beforeDate: string | undefined;
  while (active()) {
    const { data, errors } = await client.queries.getManagerMatchHistory({
      managerProfileId,
      beforeDate,
    });
    assertServiceResult(
      errors,
      "Could not load recent matches.",
      data !== null && data !== undefined,
    );
    const page = parseHistory(data);
    for (const match of page) {
      if (beforeDate && match.matchDateGmt >= beforeDate) {
        throw new Error("Match history changed. Please reload.");
      }
      matches.set(match.id, match);
    }
    if (page.length < MATCH_HISTORY_PAGE_SIZE) {
      break;
    }
    beforeDate = page.at(-1)?.matchDateGmt;
  }
  return retainedMatches(Array.from(matches.values()));
}
