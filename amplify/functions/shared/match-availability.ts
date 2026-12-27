import { effectiveMatchLineup } from "@rugbyteam-manager/schemas";
import type { generateClient } from "aws-amplify/data";
import type { Schema } from "../../data/resource";
import { readPublishedLineup } from "./lineup-snapshot";
import { lineupPlayer } from "./lineup-player";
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
  const checkedAt = new Date();
  if (checkedAt.toISOString().slice(0, 10) !== date) {
    throw new Error("The match day has changed. Please refresh the opponent list.");
  }
  return checkedAt;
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
  try {
    const { players } = await readPublishedLineup(opponentTeamId, () =>
      listAllPages(
        (nextToken) =>
          client.models.Player.listPlayersByManagerProfileId(
            { managerProfileId: opponentTeamId, limit: 100, nextToken },
            {
              selectionSet: [
                "id",
                "createdAt",
                "templatePosition",
                "templateApplied",
                "name",
                "positionGroup",
              ],
            },
          ),
        "Could not load the selected team's lineup.",
      ),
    );
    return effectiveMatchLineup(players.map(lineupPlayer)).map(({ player, lineupSlot }) => ({
      name: String(player.row.name),
      position: String(player.row.positionGroup),
      lineupSlot,
    }));
  } catch (error) {
    if (purpose === "claim") {
      return [];
    }
    throw error;
  }
}
