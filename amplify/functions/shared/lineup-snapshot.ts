import { MAX_ACTIVE_PLAYERS, TOTAL_INITIAL_SQUAD_SIZE } from "@rugbyteam-manager/schemas";
import { isClubOwner } from "./club-owner";
import { lineupClubFields, lineupPlayerFields } from "./lineup-fields";
import { readTogether } from "./read-together";

class RosterChanged extends Error {
  constructor() {
    super("The squad has changed. Please reload.");
    this.name = "RosterChanged";
  }
}

// Index pages discover IDs and carry player details. They can straddle an
// atomic save even when the resulting slots appear unique and complete.
// Re-read every slot, eligibility and club version at one point in time.
export async function readPublishedLineup<T extends { id: string }>(
  clubId: string,
  discover: () => Promise<Array<T>>,
  dashboardOwner?: string,
) {
  for (let attempt = 0; ; attempt++) {
    try {
      const players = await discover();
      return await snapshot(clubId, players, dashboardOwner);
    } catch (error) {
      // Retry the whole snapshot including membership. Never auto-assign
      // because a transaction conflicted or the index is still catching up.
      if (
        attempt >= 2 ||
        !(
          error instanceof Error &&
          (error.name === "RosterChanged" ||
            error.name === "TransactionCanceledException" ||
            error.name === "TransactionConflictException")
        )
      ) {
        throw error;
      }
      await new Promise((resolve) => {
        setTimeout(resolve, 25 * (attempt + 1));
      });
    }
  }
}

async function snapshot<T extends { id: string }>(
  clubId: string,
  players: Array<T>,
  dashboardOwner?: string,
) {
  const ids = new Set(players.map((p) => p.id));
  if (ids.size !== players.length || ids.size > TOTAL_INITIAL_SQUAD_SIZE || ids.has("")) {
    throw new RosterChanged();
  }
  const [club, ...rows] = await readTogether([
    {
      model: "ManagerProfile",
      id: clubId,
      fields: dashboardOwner ? [...lineupClubFields, "lineupEditDraft"] : lineupClubFields,
    },
    ...players.map(({ id }) => ({ model: "Player", id, fields: lineupPlayerFields })),
  ]);
  const owner = club?.owner?.S;
  if (
    club?.id?.S !== clubId ||
    !isClubOwner(clubId, owner) ||
    !club.isSquadInitialized?.BOOL ||
    club.deletionStartedAt?.S ||
    (dashboardOwner !== undefined && !isClubOwner(clubId, dashboardOwner))
  ) {
    throw new Error("This squad is unavailable. Please reload.");
  }
  // Admission requires 35 players. Monthly retirement updates this count
  // in the same transaction as the player removals and promotions.
  const count = Number(club.playersRolledCount?.N ?? TOTAL_INITIAL_SQUAD_SIZE);
  if (rows.length !== players.length || count !== players.length) {
    throw new RosterChanged();
  }
  const revision = Number(club.lineupRevision?.N ?? 0);
  if (!Number.isSafeInteger(revision) || revision < 0) {
    throw new Error("Invalid lineup revision.");
  }
  // Keep the exact condition values separate from the public player data.
  const playerOwners = new Map<string, string>();
  const published = players.map((player, index) => {
    const row = rows[index];
    const status = row?.status?.S;
    if (
      row?.id?.S !== player.id ||
      row.managerProfileId?.S !== clubId ||
      !isClubOwner(clubId, row.owner?.S) ||
      (status !== "active" && status !== "youth")
    ) {
      throw new RosterChanged();
    }
    playerOwners.set(player.id, row.owner.S);
    const value = row.lineupSlot;
    const lineupSlot = !value || value.NULL ? null : Number(value.N);
    if (
      lineupSlot !== null &&
      (!Number.isInteger(lineupSlot) || lineupSlot < 1 || lineupSlot > MAX_ACTIVE_PLAYERS)
    ) {
      throw new Error("Invalid published lineup slot.");
    }
    return { ...player, status, lineupSlot };
  });
  return {
    players: published,
    owner,
    playerOwners,
    revision,
    draft: dashboardOwner ? (club.lineupEditDraft?.S ?? null) : null,
  };
}
