import type { generateClient } from "aws-amplify/data";
import { historyExpiry } from "@rugbyteam-manager/schemas";
import type { Schema } from "../../data/resource";

type Client = ReturnType<typeof generateClient<Schema>>;
type Fixture = Schema["Match"]["type"];
export type Archive = Schema["MatchHistory"]["type"];

// The original rollover key preserves the exact fixture ID, including separators.
// Match finalization used an escaped ID before both writers shared this function.
export function historyId(managerId: string, matchId: string) {
  return managerId + "::" + matchId;
}

function legacyPart(value: string) {
  return encodeURIComponent(value).replaceAll("%", "_");
}
export function legacyHistoryId(managerId: string, matchId: string) {
  return "history-" + legacyPart(matchId) + "-" + legacyPart(managerId);
}

export function resultFor(managerId: string, match: Fixture) {
  const isHome = match.homeTeamId === managerId;
  if (
    (!isHome && match.awayTeamId !== managerId) ||
    typeof match.homeScore !== "number" ||
    typeof match.awayScore !== "number"
  ) {
    throw new Error("Cannot verify this match result.");
  }
  return {
    id: historyId(managerId, match.id),
    managerProfileId: managerId,
    seasonMonth: String(match.seasonMonth),
    competitionType: String(match.competitionType),
    division:
      match.competitionType === "league" && typeof match.division === "number"
        ? match.division
        : null,
    cupLevel: typeof match.cupLevel === "number" ? match.cupLevel : null,
    cupRound: typeof match.cupRound === "number" ? match.cupRound : null,
    matchDateGmt: String(match.matchDateGmt),
    matchTimeGmt: String(match.matchTimeGmt ?? "19:00"),
    teamName: String(isHome ? match.homeTeamName : match.awayTeamName),
    opponentTeamName: String(isHome ? match.awayTeamName : match.homeTeamName),
    isHome,
    teamScore: isHome ? match.homeScore : match.awayScore,
    opponentScore: isHome ? match.awayScore : match.homeScore,
    opponentIsBot: Boolean(isHome ? match.awayIsBot : match.homeIsBot),
  };
}

// A stored result is immutable. Team display names can change after the game.
// Stop before fixture cleanup if the existing result belongs to a different game.
export async function saveMatchHistory(client: Client, managerId: string, match: Fixture) {
  const result = resultFor(managerId, match);
  const history = client.models.MatchHistory;
  async function saved(id: string) {
    const { data, errors } = await history.get({ id });
    if (errors?.length) {
      throw new Error("Could not verify match history.", { cause: errors });
    }
    if (!data) {
      return false;
    }
    if (
      data.id !== id ||
      data.managerProfileId !== managerId ||
      data.isHome !== result.isHome ||
      data.matchDateGmt !== result.matchDateGmt ||
      data.competitionType !== result.competitionType ||
      data.teamScore !== result.teamScore ||
      data.opponentScore !== result.opponentScore
    ) {
      throw new Error("The saved result conflicts with the completed fixture.");
    }
    return true;
  }

  if ((await saved(result.id)) || (await saved(legacyHistoryId(managerId, match.id)))) {
    return;
  }
  // Both workers use create-only writes. A competing create or lost response
  // is successful only when the persisted result agrees with the fixture.
  const created = await history
    .create({
      ...result,
      matchHistoryPartition: "GLOBAL",
      historyExpiresAt: historyExpiry(result.matchDateGmt),
    })
    .catch((error: unknown) => ({ data: null, errors: [error] }));
  if ((created.errors?.length || !created.data) && !(await saved(result.id))) {
    throw new Error("Could not persist match history.", { cause: created.errors });
  }
}
