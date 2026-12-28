import { readOpponentLineup } from "../shared/match-availability";
import { opponentResults } from "../shared/read-match-results";
import { listAllPages } from "../shared/list-all-pages";
import { challengeOpponents, selectedChallengeOpponent } from "../shared/challenge-rankings";
import { listGlobalRankings } from "../shared/list-global-rankings";
import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { env } from "$amplify/env/get-friendly-match-options";
import { listUnavailableParticipants } from "../shared/list-live-match-participants";
import type { Schema } from "../../data/resource";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();

interface RankedOpponent {
  teamName: string;
  ranking: number;
}

async function teamDetails(teamId: string, now: Date) {
  const [lineup, previousResults] = await Promise.all([
    readOpponentLineup(client, teamId, "preview"),
    opponentResults(client, teamId, now),
  ]);
  return { lineup, previousResults };
}

async function assertOwnProfile(managerProfileId: string, ownerSub: string) {
  const { data: profile, errors } = await client.models.ManagerProfile.get({
    id: managerProfileId,
  });
  if (errors?.length) {
    throw new Error(errors[0]?.message ?? "Could not load your team profile.");
  }
  if (
    !profile ||
    !(profile.owner === ownerSub || String(profile.owner ?? "").startsWith(`${ownerSub}::`))
  ) {
    throw new Error("Not authorized to inspect friendly match options.");
  }
  return profile;
}

type Handler = Schema["getFriendlyMatchOptions"]["functionHandler"];
export const handler = (async (event: {
  arguments: Parameters<Handler>[0]["arguments"];
  identity?: unknown;
}) => {
  const identity = event.identity;
  if (
    !identity ||
    typeof identity !== "object" ||
    !("sub" in identity) ||
    typeof identity.sub !== "string" ||
    !identity.sub
  ) {
    throw new Error("Unauthorized");
  }
  const managerProfileId = String(event.arguments.managerProfileId ?? "");
  const mode = event.arguments.mode;
  if (!managerProfileId) {
    throw new Error("managerProfileId is required.");
  }
  if (mode !== "friendly" && mode !== "challenge") {
    throw new Error("A valid match opponent mode is required.");
  }
  const profile = await assertOwnProfile(managerProfileId, identity.sub);
  const now = new Date();
  if (
    !profile.isSquadInitialized ||
    profile.deletionDate ||
    profile.deletionStartedAt ||
    (mode === "challenge" && now.getUTCDay() !== 0)
  ) {
    throw new Error("This match type is not available today.");
  }

  // Reopening an existing claim must not depend on the opponent's current rank
  // or availability. Resolve it from the caller's own fixture, never a supplied team ID.
  const { claimedMatchId } = event.arguments;
  if (claimedMatchId !== undefined && claimedMatchId !== null) {
    const today = now.toISOString().slice(0, 10);
    const matches = await listAllPages(
      (nextToken) =>
        client.models.Match.listMatchesByHomeTeamAndDate({
          homeTeamId: managerProfileId,
          matchDateGmt: { eq: today },
          nextToken,
        }),
      "Could not verify the claimed match.",
    );
    const claim = matches.find(
      (match) =>
        match.id === claimedMatchId &&
        match.matchDateGmt === today &&
        match.competitionType === mode &&
        match.homeTeamId === managerProfileId &&
        match.initiatorTeamId === managerProfileId &&
        (match.status === "live" || match.status === "completed"),
    );
    if (
      typeof claim?.awayTeamId !== "string" ||
      !claim.awayTeamId ||
      claim.awayTeamId === managerProfileId
    ) {
      throw new Error("Could not verify the claimed match.");
    }
    return {
      kind: "results",
      previousResults: await opponentResults(client, claim.awayTeamId, now, claim),
    };
  }
  const busy = await listUnavailableParticipants(client, now);
  if (busy.has(managerProfileId)) {
    throw new Error("Your team already has a match today.");
  }

  const ranking = event.arguments.ranking;
  if (typeof ranking === "number" && (!Number.isInteger(ranking) || ranking < 1)) {
    throw new Error("A valid opponent ranking is required.");
  }
  if (mode === "challenge") {
    const { data: requester, errors } = await client.models.GlobalRanking.get({
      id: managerProfileId,
    });
    if (errors?.length) {
      throw new Error(errors[0]?.message ?? "Could not load your ranking.", { cause: errors });
    }
    const teams = await challengeOpponents(
      client,
      managerProfileId,
      Number(requester?.ranking),
      busy,
      typeof ranking === "number" ? ranking : undefined,
    );
    if (typeof ranking !== "number") {
      return {
        kind: "teams",
        teams: teams.map(({ teamName, ranking: position }) => ({ teamName, ranking: position })),
      };
    }
    const expectedName = event.arguments.expectedTeamName;
    const opponent = selectedChallengeOpponent(
      teams,
      ranking,
      typeof expectedName === "string" ? expectedName : undefined,
    );
    return {
      kind: "preview",
      teamName: opponent.teamName,
      division: opponent.division,
      botControlled: opponent.botControlled,
      ...(await teamDetails(opponent.teamId, now)),
    };
  }
  if (typeof ranking === "number") {
    const matches = await client.models.GlobalRanking.listGlobalRankingsByGlobalRankingPartition({
      globalRankingPartition: "GLOBAL",
      ranking: { eq: ranking },
      limit: 2,
    });
    if (matches.errors?.length) {
      throw new Error(matches.errors[0]?.message ?? "Could not look up the selected team.");
    }
    if (matches.data.length !== 1) {
      throw new Error(
        "That ranking is no longer available. Refresh the opponent list and try again.",
      );
    }
    const selectedTeamId = String(matches.data[0]?.teamId ?? "");
    if (!selectedTeamId || selectedTeamId === managerProfileId) {
      throw new Error("That team is not available for this match.");
    }

    const { data: opponent, errors: opponentErrors } = await client.models.ManagerProfile.get({
      id: selectedTeamId,
    });
    if (opponentErrors?.length) {
      throw new Error(opponentErrors[0]?.message ?? "Could not load the selected team.");
    }
    if (!opponent || !opponent.isSquadInitialized || opponent.deletionStartedAt) {
      throw new Error("That team is no longer available for this match.");
    }
    if (busy.has(selectedTeamId)) {
      throw new Error("That team is unavailable today. Refresh the opponent list.");
    }
    if (
      event.arguments.expectedTeamName &&
      String(opponent.teamName) !== event.arguments.expectedTeamName
    ) {
      throw new Error("The team ranking changed. Refresh the opponent list and try again.");
    }

    return {
      kind: "preview",
      teamName: String(opponent.teamName),
      division: Number(opponent.division ?? 1),
      botControlled: Boolean(opponent.deletionDate),
      ...(await teamDetails(selectedTeamId, now)),
    };
  }

  const rankings = await listGlobalRankings(client, "Could not load ranked teams.");

  const teams: Array<RankedOpponent> = [];
  const otherIds = new Set<string>();
  for (const item of rankings) {
    if (item.teamId !== managerProfileId) {
      if (!busy.has(item.teamId)) {
        otherIds.add(item.teamId);
      }
    }
  }
  const otherIdList = [...otherIds];
  for (let offset = 0; offset < otherIdList.length; offset += 25) {
    const chunk = otherIdList.slice(offset, offset + 25);
    const profiles = await Promise.all(
      chunk.map(async (id) => {
        const { data, errors } = await client.models.ManagerProfile.get({ id });
        if (errors?.length) {
          throw new Error(errors[0]?.message ?? "Could not load opponent team names.");
        }
        return data && data.isSquadInitialized && !data.deletionStartedAt
          ? { id, teamName: String(data.teamName) }
          : null;
      }),
    );
    const teamNameById = new Map(
      profiles.flatMap((profile) => (profile ? [[profile.id, profile.teamName] as const] : [])),
    );
    for (const item of rankings) {
      const teamName = teamNameById.get(item.teamId);
      if (teamName) {
        teams.push({ teamName, ranking: item.ranking });
      }
    }
  }

  return { kind: "teams", teams: teams.sort((left, right) => left.ranking - right.ranking) };
}) satisfies Handler;
