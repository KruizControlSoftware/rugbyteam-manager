import {
  calculatePlayerQuality,
  effectiveMatchLineup,
  getRating,
  HEIGHT_LABELS,
  OPPONENT_COLOURS,
  POSITION_ATTRIBUTE_PRIORITIES,
  PRIORITY_ATTRIBUTE_KEYS,
  STARTING_POSITIONS,
} from "@rugbyteam-manager/schemas";
import type { OpponentRatings } from "@rugbyteam-manager/schemas";
import { z } from "zod";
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

const stat = z.int().min(0).max(100);
const opponentInputs = z.object({
  templatePosition: z.int().min(1).max(15).nullish(),
  templateApplied: z.boolean().nullish(),
  age: z.int().min(15).max(36),
  height: z.literal([0, 1, 2, 3]),
  constitution: stat,
  energy: stat,
  morale: stat,
  strength: stat,
  speed: stat,
  agility: stat,
  stamina: stat,
  handling: stat,
  tackling: stat,
  rucking: stat,
  kicking: stat,
  vision: stat,
  composure: stat,
  discipline: stat,
});

function opponentColour(value: number) {
  return OPPONENT_COLOURS[getRating(value).band];
}

// Project explicitly for both previews and recovered claims. Never return the
// original row or manufacture ratings from defaults if a field was missing.
function opponentRatings(row: unknown, lineupSlot: number): OpponentRatings | undefined {
  const parsed = opponentInputs.safeParse(row);
  if (!parsed.success) {
    return undefined;
  }
  const player = parsed.data;
  const template =
    player.templateApplied === false
      ? undefined
      : STARTING_POSITIONS.find((item) => item.number === player.templatePosition);
  const skills: OpponentRatings["skills"] = {};
  for (const key of PRIORITY_ATTRIBUTE_KEYS) {
    if (!template || POSITION_ATTRIBUTE_PRIORITIES[template.number][key]) {
      skills[key] = opponentColour(player[key]);
    }
  }
  return {
    template: template?.code ?? null,
    age: player.age,
    height: HEIGHT_LABELS[player.height],
    quality: opponentColour(calculatePlayerQuality(player, lineupSlot)),
    constitution: opponentColour(player.constitution),
    energy: opponentColour(player.energy),
    morale: opponentColour(player.morale),
    skills,
  };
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
                "age",
                "height",
                "constitution",
                "energy",
                "morale",
                ...PRIORITY_ATTRIBUTE_KEYS,
              ],
            },
          ),
        "Could not load the selected team's lineup.",
      ),
    );
    // Keep academy players out of every opponent response, even when the index
    // shows an old A-side slot or a short-handed team needs a fallback lineup.
    const eligible = players.filter((row) => row.status === "active");
    return effectiveMatchLineup(eligible.map(lineupPlayer)).map(({ player, lineupSlot }) => ({
      name: String(player.row.name),
      position: String(player.row.positionGroup),
      lineupSlot,
      ratings: opponentRatings(player.row, lineupSlot),
    }));
  } catch (error) {
    if (purpose === "claim") {
      return [];
    }
    throw error;
  }
}
