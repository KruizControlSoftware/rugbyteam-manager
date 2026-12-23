import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { env } from "$amplify/env/get-manager-match-history";
import type { Schema } from "../../data/resource";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();

interface MatchHistoryItem {
  id: string;
  seasonMonth: string;
  competitionType: string;
  leagueLevel?: number;
  cupLevel?: number;
  cupRound?: number;
  matchDateGmt: string;
  matchTimeGmt: string;
  teamName: string;
  opponentTeamName: string;
  teamScore: number;
  opponentScore: number;
  opponentIsBot: boolean;
}

async function collectPages<T>(
  fetchPage: (nextToken?: string) => Promise<{
    data: Array<T>;
    errors?: Array<{ message?: string }>;
    nextToken?: string | null;
  }>,
  errorMessage: string,
): Promise<Array<T>> {
  const rows: Array<T> = [];
  const seenTokens = new Set<string>();
  let nextToken: string | undefined;
  do {
    const page = await fetchPage(nextToken);
    if (page.errors?.length) {
      throw new Error(page.errors[0]?.message ?? errorMessage);
    }
    rows.push(...page.data);
    nextToken = page.nextToken ?? undefined;
    if (nextToken && seenTokens.has(nextToken)) {
      throw new Error("A match history query returned a repeated continuation token.");
    }
    if (nextToken) {
      seenTokens.add(nextToken);
    }
  } while (nextToken);
  return rows;
}

export const handler: Schema["getManagerMatchHistory"]["functionHandler"] = async (event) => {
  const identity = event.identity;
  if (!identity || !("sub" in identity) || typeof identity.sub !== "string") {
    throw new Error("Unauthorized");
  }
  const managerProfileId = String(event.arguments.managerProfileId ?? "");
  if (!managerProfileId) {
    throw new Error("managerProfileId is required.");
  }

  const { data: profile, errors: profileErrors } = await client.models.ManagerProfile.get({
    id: managerProfileId,
  });
  if (profileErrors?.length) {
    throw new Error(profileErrors[0]?.message ?? "Could not load manager profile.");
  }
  if (
    !profile ||
    !(profile.owner === identity.sub || String(profile.owner ?? "").startsWith(`${identity.sub}::`))
  ) {
    throw new Error("Not authorized to view this manager's match history.");
  }

  const [archivedMatches, homeMatches, awayMatches] = await Promise.all([
    collectPages(
      (nextToken) =>
        client.models.MatchHistory.listMatchHistoryByManagerAndDate({
          managerProfileId,
          nextToken,
        }),
      "Could not load archived match history.",
    ),
    collectPages(
      (nextToken) =>
        client.models.Match.listMatchesByHomeTeamAndDate({
          homeTeamId: managerProfileId,
          matchDateGmt: { beginsWith: new Date().toISOString().slice(0, 7) },
          nextToken,
        }),
      "Could not load current home matches.",
    ),
    collectPages(
      (nextToken) =>
        client.models.Match.listMatchesByAwayTeamAndDate({
          awayTeamId: managerProfileId,
          matchDateGmt: { beginsWith: new Date().toISOString().slice(0, 7) },
          nextToken,
        }),
      "Could not load current away matches.",
    ),
  ]);

  const result: Array<MatchHistoryItem> = archivedMatches.map((match) => ({
    id: String(match.id),
    seasonMonth: String(match.seasonMonth),
    competitionType: String(match.competitionType),
    leagueLevel:
      match.competitionType === "league" && typeof match.leagueLevel === "number"
        ? match.leagueLevel
        : undefined,
    cupLevel: typeof match.cupLevel === "number" ? match.cupLevel : undefined,
    cupRound: typeof match.cupRound === "number" ? match.cupRound : undefined,
    matchDateGmt: String(match.matchDateGmt),
    matchTimeGmt: String(match.matchTimeGmt),
    teamName: String(match.teamName),
    opponentTeamName: String(match.opponentTeamName),
    teamScore: Number(match.teamScore),
    opponentScore: Number(match.opponentScore),
    opponentIsBot: Boolean(match.opponentIsBot),
  }));

  for (const match of [...homeMatches, ...awayMatches]) {
    if (
      match.status !== "completed" ||
      typeof match.homeScore !== "number" ||
      typeof match.awayScore !== "number"
    ) {
      continue;
    }
    const isHome = match.homeTeamId === managerProfileId;
    result.push({
      id: String(match.id),
      seasonMonth: String(match.seasonMonth),
      competitionType: String(match.competitionType),
      leagueLevel:
        match.competitionType === "league" && typeof match.leagueLevel === "number"
          ? match.leagueLevel
          : undefined,
      cupLevel: typeof match.cupLevel === "number" ? match.cupLevel : undefined,
      cupRound: typeof match.cupRound === "number" ? match.cupRound : undefined,
      matchDateGmt: String(match.matchDateGmt),
      matchTimeGmt: String(match.matchTimeGmt ?? "19:00"),
      teamName: isHome ? String(match.homeTeamName) : String(match.awayTeamName),
      opponentTeamName: isHome ? String(match.awayTeamName) : String(match.homeTeamName),
      teamScore: isHome ? match.homeScore : match.awayScore,
      opponentScore: isHome ? match.awayScore : match.homeScore,
      opponentIsBot: isHome ? Boolean(match.awayIsBot) : Boolean(match.homeIsBot),
    });
  }

  return result.sort(
    (left, right) =>
      right.matchDateGmt.localeCompare(left.matchDateGmt) ||
      right.matchTimeGmt.localeCompare(left.matchTimeGmt) ||
      left.id.localeCompare(right.id),
  );
};
