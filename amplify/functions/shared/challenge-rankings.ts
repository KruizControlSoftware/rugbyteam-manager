import type { generateClient } from "aws-amplify/data";
import type { Schema } from "../../data/resource";
import { listPages } from "./list-all-pages";

type Client = ReturnType<typeof generateClient<Schema>>;
type Rank = { teamId: string; ranking: number };
const limit = 5;
const changed = "The team ranking changed. Please reload the opponent list.";

// Positions are ordinal. The champion is number one.
export function isHigherRank(candidate: number, current: number) {
  return (
    Number.isSafeInteger(candidate) &&
    candidate > 0 &&
    Number.isSafeInteger(current) &&
    candidate < current
  );
}

async function challengeClub(client: Client, entry: Rank) {
  const { data, errors } = await client.models.ManagerProfile.get(
    { id: entry.teamId },
    {
      selectionSet: [
        "id",
        "teamName",
        "division",
        "isSquadInitialized",
        "deletionDate",
        "deletionStartedAt",
      ],
    },
  );
  if (errors?.length) {
    throw new Error(errors[0]?.message ?? "Could not load higher-ranked teams.", { cause: errors });
  }
  if (
    !data ||
    data.id !== entry.teamId ||
    !data.isSquadInitialized ||
    data.deletionStartedAt ||
    !data.teamName
  ) {
    return;
  }
  // A pending deletion keeps the club eligible under robot control.
  return {
    ...entry,
    teamName: String(data.teamName),
    division: Number(data.division ?? 1),
    botControlled: Boolean(data.deletionDate),
  };
}

// The menu already loaded the ranking for friendlies. Reuse those rows and
// stop at the first valid club instead of making a second index query.
export async function hasChallengeOpponent(
  client: Client,
  current: number,
  available: ReadonlyArray<Rank>,
) {
  for (const entry of available) {
    if (isHigherRank(entry.ranking, current) && (await challengeClub(client, entry))) {
      return true;
    }
  }
  return false;
}

type Candidate = NonNullable<Awaited<ReturnType<typeof challengeClub>>>;
export async function challengeOpponents(
  client: Client,
  managerId: string,
  current: number,
  busy: ReadonlySet<string>,
  selectedRank?: number,
) {
  if (selectedRank !== undefined && !isHigherRank(selectedRank, current)) {
    throw new Error(
      "Challenge matches are available only against higher-ranked teams. Please reload the opponent list.",
    );
  }
  const teams: Array<Candidate> = [];
  if (current <= 1 || !Number.isSafeInteger(current)) {
    return teams;
  }
  // The range and direction together give 7, 6, 5, 4, 3 for a club at 8.
  // Read further pages when an intervening club cannot play. An unstable
  // index during a swap must never resolve a position to two opponents.
  const seen = new Set<string>();
  let previous = current;
  for await (const page of listPages(
    (nextToken) =>
      client.models.GlobalRanking.listGlobalRankingsByGlobalRankingPartition({
        globalRankingPartition: "GLOBAL",
        ranking: { lt: current },
        sortDirection: "DESC",
        limit: limit + 1,
        nextToken,
      }),
    "Could not load higher-ranked teams.",
  )) {
    const candidates: Array<Rank> = [];
    for (const entry of page) {
      const teamId = entry.teamId;
      const position = entry.ranking;
      if (
        typeof teamId !== "string" ||
        !teamId ||
        teamId === managerId ||
        seen.has(teamId) ||
        typeof position !== "number" ||
        !isHigherRank(position, previous)
      ) {
        throw new Error(changed);
      }
      if (teams.length === limit) {
        return teams;
      }
      seen.add(teamId);
      previous = position;
      if (busy.has(teamId)) {
        if (selectedRank === position) {
          throw new Error("this player is currently already playing another match.");
        }
        continue;
      }
      candidates.push({ teamId, ranking: position });
    }
    let start = 0;
    while (start < candidates.length && teams.length < limit) {
      const batch = candidates.slice(start, start + limit - teams.length);
      start += batch.length;
      const clubs = await Promise.all(batch.map((entry) => challengeClub(client, entry)));
      for (const club of clubs) {
        if (club) {
          teams.push(club);
        }
      }
    }
    if (teams.length === limit && teams[limit - 1].ranking > previous) {
      break;
    }
  }
  return teams;
}

export function selectedChallengeOpponent(
  teams: ReadonlyArray<Candidate>,
  ranking: number,
  expectedName?: string | null,
) {
  const opponent = teams.find((team) => team.ranking === ranking);
  if (
    !opponent ||
    (expectedName !== undefined && expectedName !== null && opponent.teamName !== expectedName)
  ) {
    throw new Error(changed);
  }
  return opponent;
}
