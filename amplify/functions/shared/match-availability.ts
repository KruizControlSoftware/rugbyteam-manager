import type { generateClient } from "aws-amplify/data";
import type { Schema } from "../../data/resource";
import { listAllPages } from "./list-all-pages";
import {
  blocksAdHocMatch,
  fixtureDateRange,
  listUnavailableParticipants,
} from "./list-live-match-participants";

type Client = ReturnType<typeof generateClient<Schema>>;

// Check both sides of the schedule. The same rules apply to the menu and
// to the last eligibility check before a new challenge or friendly claim.
export async function hasBlockingFixture(client: Client, teamId: string, now: Date) {
  const matchDateGmt = fixtureDateRange(now);
  const [home, away] = await Promise.all([
    listAllPages(
      (nextToken) =>
        client.models.Match.listMatchesByHomeTeamAndDate({
          homeTeamId: teamId,
          matchDateGmt,
          nextToken,
        }),
      "Could not check home fixtures.",
    ),
    listAllPages(
      (nextToken) =>
        client.models.Match.listMatchesByAwayTeamAndDate({
          awayTeamId: teamId,
          matchDateGmt,
          nextToken,
        }),
      "Could not check away fixtures.",
    ),
  ]);
  return [...home, ...away].some((match) => blocksAdHocMatch(match, now));
}

export async function assertFreeMatchDay(
  client: Client,
  teamId: string,
  opponentId: string,
  date: string,
) {
  const now = new Date();
  const [live, ownFixture, opponentFixture] = await Promise.all([
    listUnavailableParticipants(client),
    hasBlockingFixture(client, teamId, now),
    hasBlockingFixture(client, opponentId, now),
  ]);
  if (live.has(teamId) || live.has(opponentId)) {
    throw new Error("this player is currently already playing another match.");
  }
  if (ownFixture || opponentFixture) {
    throw new Error("One of the teams is unavailable because of a championship or cup match.");
  }
  if (new Date().toISOString().slice(0, 10) !== date) {
    throw new Error("The match day has changed. Please refresh the opponent list.");
  }
}

// Keep a saved claim recoverable if its opponent or lineup is no longer available.
// A new preview has already checked the club and must report a failed lineup read.
export async function readOpponentLineup(
  client: Client,
  opponentTeamId: string,
  purpose: "claim" | "preview",
) {
  if (purpose === "claim") {
    const { data: opponent } = await client.models.ManagerProfile.get({ id: opponentTeamId });
    if (!opponent?.isSquadInitialized || opponent.deletionStartedAt) {
      return [];
    }
  }
  const players = await client.models.Player.listPlayersByManagerProfileId({
    managerProfileId: opponentTeamId,
    limit: 100,
  });
  if (players.errors?.length) {
    if (purpose === "claim") {
      return [];
    }
    throw new Error(players.errors[0]?.message ?? "Could not load the selected team's lineup.");
  }
  return players.data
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
}
