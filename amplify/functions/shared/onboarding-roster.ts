import { TOTAL_INITIAL_SQUAD_SIZE } from "@rugbyteam-manager/schemas";
import { isClubOwner } from "./club-owner";
import { onboardingPlayerFields } from "./onboarding-fields";
import { key, table, valueOf } from "./onboarding-store";
import { readTogether } from "./read-together";

type Player = {
  id: string;
  managerProfileId: unknown;
  status: unknown;
  updatedAt: string;
};

// The index supplies player details, but AppSync can project a username
// instead of the stored owner. Bind those details to the same stored version.
export async function verifyOnboardingPlayers<T extends Player>(
  club: string,
  players: Array<T>,
  conflict: string,
) {
  if (
    players.length > TOTAL_INITIAL_SQUAD_SIZE ||
    new Set(players.map((p) => p.id)).size !== players.length ||
    players.some(
      (p) =>
        !p.id ||
        p.managerProfileId !== club ||
        !p.updatedAt ||
        (p.status !== "active" && p.status !== "youth"),
    )
  ) {
    throw new Error(conflict);
  }
  const rows = players.length
    ? await readTogether(
        players.map(({ id }) => ({ model: "Player", id, fields: onboardingPlayerFields })),
      )
    : [];
  return players.map((player, index) => {
    const row = rows[index];
    const owner = row?.owner?.S;
    if (
      row?.id?.S !== player.id ||
      row.managerProfileId?.S !== club ||
      !isClubOwner(club, owner) ||
      row.updatedAt?.S !== player.updatedAt ||
      !row.status?.S ||
      row.status.S !== player.status
    ) {
      throw new Error(conflict);
    }
    return { ...player, owner, managerProfileId: club, status: row.status.S };
  });
}

export type OnboardingPlayer = Player & { owner: string; managerProfileId: string; status: string };

// Use the original stored representation as a compare-and-set condition.
export function onboardingPlayerCheck(player: OnboardingPlayer) {
  return {
    TableName: table("Player"),
    Key: key(player.id),
    ConditionExpression:
      "managerProfileId = :club AND #owner = :owner AND updatedAt = :version AND #status = :status",
    ExpressionAttributeNames: { "#owner": "owner", "#status": "status" },
    ExpressionAttributeValues: {
      ":club": valueOf(player.managerProfileId),
      ":owner": valueOf(player.owner),
      ":version": valueOf(player.updatedAt),
      ":status": valueOf(player.status),
    },
  };
}
