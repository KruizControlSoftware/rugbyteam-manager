import type { SeasonMatchItem } from "@/components/SeasonScheduleView";
import { z } from "zod";
import { MATCH_HISTORY_PAGE_SIZE, historyWindow } from "@rugbyteam-manager/schemas";
import { assertServiceResult } from "./manager-data";
import { loadAmplifyDataClient } from "./load-amplify-data-client";

export const matchHistorySchema = z.array(
  z.object({
    id: z.string(),
    seasonMonth: z.string(),
    competitionType: z.enum(["league", "cup", "friendly", "challenge"]),
    isHome: z.boolean(),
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

// Only use a complete read, and stop
// fetching more pages when a newer refresh or a different view takes over.
export async function loadMatchHistory(
  managerProfileId: string,
  active: () => boolean,
  beforeDate?: string,
) {
  const client = await loadAmplifyDataClient();
  const matches = new Map<string, HistoryMatch>();
  while (active()) {
    const { data, errors } = await client.queries.getManagerMatchHistory({
      managerProfileId,
      beforeDate,
    });
    assertServiceResult(errors, "Could not load results.", data !== null && data !== undefined);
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

export function archivedResult(row: HistoryMatch, club: string): SeasonMatchItem {
  const { isHome } = row;
  return {
    id: row.id,
    seasonMonth: row.seasonMonth,
    competitionType: row.competitionType,
    division: row.division,
    cupLevel: row.cupLevel,
    cupRound: row.cupRound,
    matchDateGmt: row.matchDateGmt,
    matchTimeGmt: row.matchTimeGmt,
    status: "completed",
    homeTeamId: isHome ? club : "",
    awayTeamId: isHome ? "" : club,
    homeTeamName: isHome ? row.teamName : row.opponentTeamName,
    awayTeamName: isHome ? row.opponentTeamName : row.teamName,
    homeIsBot: !isHome && row.opponentIsBot,
    awayIsBot: isHome && row.opponentIsBot,
    homeScore: isHome ? row.teamScore : row.opponentScore,
    awayScore: isHome ? row.opponentScore : row.teamScore,
  };
}

export function playedResults(rows: ReadonlyArray<SeasonMatchItem>, club: string, month: string) {
  const played = new Map<string, SeasonMatchItem>();
  for (const row of rows) {
    if (
      row.seasonMonth === month &&
      row.status === "completed" &&
      (row.homeTeamId === club || row.awayTeamId === club) &&
      typeof row.homeScore === "number" &&
      typeof row.awayScore === "number"
    ) {
      played.set(row.id, row);
    }
  }
  return [...played.values()];
}
