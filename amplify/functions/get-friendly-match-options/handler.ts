import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { env } from "$amplify/env/get-friendly-match-options";
import { listLiveMatchParticipantIds } from "../shared/list-live-match-participants";
import type { Schema } from "../../data/resource";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();

interface RankedOpponent {
  teamName: string;
  ranking: number;
}

interface CompactLineupPlayer {
  name: string;
  position: string;
  lineupSlot: number;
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

export const handler: Schema["getFriendlyMatchOptions"]["functionHandler"] = async (event) => {
  const identity = event.identity;
  if (!identity || !("sub" in identity) || typeof identity.sub !== "string") {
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
  await assertOwnProfile(managerProfileId, identity.sub);

  const { data: requesterRanking, errors: requesterRankingErrors } =
    await client.models.GlobalRanking.get({ id: managerProfileId });
  if (requesterRankingErrors?.length) {
    throw new Error(requesterRankingErrors[0]?.message ?? "Could not load your ranking.");
  }
  const liveParticipantIds = await listLiveMatchParticipantIds(client);

  const ranking = event.arguments.ranking;
  if (typeof ranking === "number") {
    if (!Number.isInteger(ranking) || ranking < 1) {
      throw new Error("A valid opponent ranking is required.");
    }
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
    if (
      mode === "challenge" &&
      (!requesterRanking ||
        typeof requesterRanking.ranking !== "number" ||
        ranking <= requesterRanking.ranking)
    ) {
      throw new Error("Challenge matches are available only against higher-ranked teams.");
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
    if (liveParticipantIds.has(selectedTeamId)) {
      throw new Error("this player is currently already playing another match.");
    }
    if (
      event.arguments.expectedTeamName &&
      String(opponent.teamName) !== event.arguments.expectedTeamName
    ) {
      throw new Error("The team ranking changed. Refresh the opponent list and try again.");
    }

    const players = await client.models.Player.listPlayersByManagerProfileId({
      managerProfileId: selectedTeamId,
      limit: 100,
    });
    if (players.errors?.length) {
      throw new Error(players.errors[0]?.message ?? "Could not load the selected team's lineup.");
    }
    const lineup: Array<CompactLineupPlayer> = players.data
      .filter(
        (player) =>
          player.status === "active" &&
          typeof player.lineupSlot === "number" &&
          player.lineupSlot >= 1 &&
          player.lineupSlot <= 25,
      )
      .map((player) => ({
        name: String(player.name),
        position: String(player.positionGroup),
        lineupSlot: Number(player.lineupSlot),
      }))
      .sort((left, right) => left.lineupSlot - right.lineupSlot);

    return {
      kind: "preview",
      teamName: String(opponent.teamName),
      division: Number(opponent.leagueLevel ?? 1),
      botControlled: Boolean(opponent.deletionDate),
      lineup,
    };
  }

  if (mode === "challenge") {
    if (typeof requesterRanking?.ranking !== "number") {
      return { kind: "teams", teams: [] };
    }
    const teams: Array<RankedOpponent> = [];
    let nextToken: string | null | undefined;
    do {
      const page = await client.models.GlobalRanking.listGlobalRankingsByGlobalRankingPartition({
        globalRankingPartition: "GLOBAL",
        ranking: { gt: requesterRanking.ranking },
        limit: 25,
        nextToken,
      });
      if (page.errors?.length) {
        throw new Error(page.errors[0]?.message ?? "Could not load higher-ranked teams.");
      }
      const profiles = await Promise.all(
        page.data.map(async (item) => {
          const teamId = String(item.teamId ?? "");
          const teamRanking = Number(item.ranking);
          if (
            !teamId ||
            teamId === managerProfileId ||
            liveParticipantIds.has(teamId) ||
            !Number.isInteger(teamRanking)
          ) {
            return null;
          }
          const { data: opponent, errors: opponentErrors } = await client.models.ManagerProfile.get(
            {
              id: teamId,
            },
          );
          if (opponentErrors?.length) {
            throw new Error(opponentErrors[0]?.message ?? "Could not load higher-ranked teams.");
          }
          return opponent?.isSquadInitialized && !opponent.deletionStartedAt
            ? { teamName: String(opponent.teamName), ranking: teamRanking }
            : null;
        }),
      );
      teams.push(...profiles.filter((item): item is RankedOpponent => item !== null));
      nextToken = page.nextToken;
    } while (nextToken && teams.length < 5);

    return { kind: "teams", teams: teams.slice(0, 5) };
  }

  const rankings: Array<{ teamId: string; ranking: number }> = [];
  let nextToken: string | null | undefined;
  do {
    const page = await client.models.GlobalRanking.listGlobalRankingsByGlobalRankingPartition({
      globalRankingPartition: "GLOBAL",
      nextToken,
    });
    if (page.errors?.length) {
      throw new Error(page.errors[0]?.message ?? "Could not load ranked teams.");
    }
    rankings.push(
      ...page.data.flatMap((item) =>
        typeof item.teamId === "string" && typeof item.ranking === "number"
          ? [{ teamId: item.teamId, ranking: item.ranking }]
          : [],
      ),
    );
    nextToken = page.nextToken;
  } while (nextToken);

  const teams: Array<RankedOpponent> = [];
  const otherIds = new Set<string>();
  for (const item of rankings) {
    if (item.teamId !== managerProfileId) {
      if (!liveParticipantIds.has(item.teamId)) {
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
};
