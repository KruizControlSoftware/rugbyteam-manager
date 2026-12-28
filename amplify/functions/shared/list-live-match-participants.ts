import { SUNDAY_CUP_BUFFER_MS } from "@rugbyteam-manager/schemas";
import type { generateClient } from "aws-amplify/data";
import type { Schema } from "../../data/resource";

type DataClient = ReturnType<typeof generateClient<Schema>>;

// A Sunday 00:00 GMT kick-off reserves the final 15 minutes of Saturday.
export function fixtureDateRange(now: Date) {
  const today = now.toISOString().slice(0, 10);
  const end = new Date(now.getTime() + SUNDAY_CUP_BUFFER_MS);
  if (now.getUTCDay() === 6 && end.getUTCDay() === 0) {
    const between: [string, string] = [today, end.toISOString().slice(0, 10)];
    return { between };
  }
  return { eq: today };
}

export function blocksAdHocMatch(
  match: {
    status?: unknown;
    competitionType?: unknown;
    matchDateGmt?: unknown;
    matchTimeGmt?: unknown;
  },
  now: Date,
) {
  if (match.status === "live") {
    return true;
  }
  const today = now.toISOString().slice(0, 10);
  const date = typeof match.matchDateGmt === "string" ? match.matchDateGmt : today;
  if (match.competitionType !== "cup") {
    return match.competitionType === "league" && date === today;
  }
  if (new Date(date).getUTCDay() !== 0) {
    return date === today;
  }
  if (match.status === "completed") {
    return false;
  }
  const kickoff = Date.parse(date + "T" + String(match.matchTimeGmt) + ":00Z");
  return !Number.isFinite(kickoff) || kickoff <= now.getTime() + SUNDAY_CUP_BUFFER_MS;
}

// Always include live matches across midnight. For opponent lists also
// query today's two indexed result sets instead of reading every team's schedule.
export async function listUnavailableParticipants(
  client: DataClient,
  now?: Date,
): Promise<Set<string>> {
  const participantIds = new Set<string>();
  const statuses = now ? (["live", "scheduled", "completed"] as const) : (["live"] as const);
  for (const status of statuses) {
    const seenTokens = new Set<string>();
    let nextToken: string | null | undefined;

    do {
      const page = await client.models.Match.listMatchesByStatusAndDate({
        status,
        matchDateGmt: status !== "live" && now ? fixtureDateRange(now) : undefined,
        limit: 500,
        selectionSet: [
          "status",
          "competitionType",
          "matchDateGmt",
          "matchTimeGmt",
          "homeTeamId",
          "awayTeamId",
        ],
        nextToken,
      });
      if (page.errors?.length) {
        throw new Error(page.errors[0]?.message ?? "Could not check which teams are playing.");
      }
      for (const match of page.data) {
        if (status !== "live" && now && !blocksAdHocMatch(match, now)) {
          continue;
        }
        if (typeof match.homeTeamId === "string") {
          participantIds.add(match.homeTeamId);
        }
        if (typeof match.awayTeamId === "string") {
          participantIds.add(match.awayTeamId);
        }
      }
      nextToken = page.nextToken;
      if (nextToken && seenTokens.has(nextToken)) {
        throw new Error("Match lookup returned a repeated continuation token.");
      }
      if (nextToken) {
        seenTokens.add(nextToken);
      }
    } while (nextToken);
  }
  return participantIds;
}
