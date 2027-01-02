import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import type { CreatePlayerInput } from "@rugbyteam-manager/schemas";
import type { Schema } from "../../data/resource";
import {
  CreatePlayerInputSchema,
  INITIAL_PLAYER_MORALE,
  MAX_ACTIVE_PLAYERS,
  TOTAL_INITIAL_SQUAD_SIZE,
  calculateInitialPointsSpent,
  getInitialTrainingPointsPool,
} from "@rugbyteam-manager/schemas";
import { env } from "$amplify/env/create-player";
import { isClubOwner } from "../shared/club-owner";
import { onboardingPlayerCheck, verifyOnboardingPlayers } from "../shared/onboarding-roster";
import type { Row } from "../shared/onboarding-store";
import { progressConflict, saveProgress } from "./progress";
import { generateInitialPlayers } from "./generate";
import { listAllPages } from "../shared/list-all-pages";
import {
  commit,
  fieldsForUpdate,
  guardDeletion,
  key,
  notDeleting,
  read,
  table,
  valueOf,
} from "../shared/onboarding-store";
import type { TransactWriteItem } from "@aws-sdk/client-dynamodb";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();

const conflict =
  "The squad has changed. Reload this window to check the saved players before continuing.";

function ownedPlayer(row: Row | undefined, id: string, club: string) {
  return (
    row?.id?.S === id &&
    row.managerProfileId?.S === club &&
    isClubOwner(club, row.owner?.S) &&
    !!row.updatedAt?.S
  );
}

type PlayerArgs = Parameters<Schema["createCustomPlayer"]["functionHandler"]>[0]["arguments"];
type SquadArgs = Parameters<Schema["generateInitialSquad"]["functionHandler"]>[0]["arguments"];

function playerFields(input: CreatePlayerInput) {
  const balance =
    getInitialTrainingPointsPool(input.status, input.age) - calculateInitialPointsSpent(input);
  return Object.fromEntries(
    Object.entries({ ...input, availableTrainingPoints: balance }).map(([name, value]) => [
      name,
      valueOf(value),
    ]),
  );
}

function initialId(managerProfileId: string, slot: number) {
  return "initial-" + managerProfileId + "-" + slot;
}

export async function handler(event: {
  identity?: unknown;
  fieldName?: string;
  arguments:
    | PlayerArgs
    | SquadArgs
    | Parameters<Schema["saveOnboardingProgress"]["functionHandler"]>[0]["arguments"];
}) {
  const { identity } = event;
  const { managerProfileId, expectedDraft } = event.arguments;
  if (typeof managerProfileId !== "string" || typeof expectedDraft !== "string") {
    throw new Error(conflict);
  }

  if (
    !identity ||
    typeof identity !== "object" ||
    !("sub" in identity) ||
    typeof identity.sub !== "string" ||
    !identity.sub
  ) {
    throw new Error("Unauthorized");
  }
  if (identity.sub !== managerProfileId) {
    throw new Error("Not authorized to save this player.");
  }
  const profile = await read("ManagerProfile", managerProfileId);
  const owner = profile?.owner?.S;
  if (profile?.id?.S !== managerProfileId || !isClubOwner(managerProfileId, owner)) {
    throw new Error("Not authorized to save this player.");
  }
  const loadRoster = async (failure = conflict) =>
    verifyOnboardingPlayers(
      managerProfileId,
      await listAllPages(
        (nextToken) =>
          client.models.Player.listPlayersByManagerProfileId({ managerProfileId, nextToken }),
        failure,
      ),
      failure,
    );
  if (event.fieldName === "saveOnboardingProgress" && "action" in event.arguments) {
    return saveProgress({
      id: managerProfileId,
      owner,
      profile,
      expectedDraft,
      action: event.arguments.action,
      nextDraft: event.arguments.nextDraft,
      loadRoster: () => loadRoster(progressConflict),
    });
  }
  if (
    profile.deletionDate?.S ||
    profile.deletionStartedAt?.S ||
    profile.isPlayersLocked?.BOOL ||
    profile.isSquadInitialized?.BOOL
  ) {
    throw new Error("This squad is no longer editable.");
  }

  const now = { S: new Date().toISOString() };

  const putPlayer = (id: string, fields: ReturnType<typeof playerFields>): TransactWriteItem => {
    return {
      Put: {
        TableName: table("Player"),
        ConditionExpression: "attribute_not_exists(id)",
        Item: {
          ...key(id),
          ...fields,
          owner: { S: owner },
          managerProfileId: { S: managerProfileId },
          playerPartition: { S: "GLOBAL" },
          aggression: { N: "75" },
          energy: { N: "100" },
          morale: { N: String(INITIAL_PLAYER_MORALE) },
          managerAttunement: { N: "50" },
          playerSynergies: { M: {} },
          createdAt: now,
          updatedAt: now,
          __typename: { S: "Player" },
        },
      },
    };
  };

  const verifyRoster = async (expectedCount: number) => {
    if (
      !expectedDraft ||
      profile.onboardingPlayerDraft?.S !== expectedDraft ||
      (profile.rosterCount && profile.rosterCount.N !== String(expectedCount))
    ) {
      throw new Error(conflict);
    }
    // Bootstrap previously started squads once. Subsequent writes use the transactional count.
    if (!profile.rosterCount) {
      const existing = await loadRoster();
      if (
        existing.length !== expectedCount ||
        existing.filter((p) => p.status === "active").length !==
          Math.min(expectedCount, MAX_ACTIVE_PLAYERS)
      ) {
        throw new Error(conflict);
      }
      return existing;
    }
    return [];
  };

  const saveRoster = async (
    expectedCount: number,
    nextCount: number,
    writes: Array<TransactWriteItem>,
    clearDraft = false,
  ) => {
    await commit([
      guardDeletion(managerProfileId),
      {
        Update: {
          TableName: table("ManagerProfile"),
          Key: key(managerProfileId),
          UpdateExpression:
            "SET rosterCount = :next, updatedAt = :now" +
            (clearDraft ? " REMOVE onboardingPlayerDraft" : ""),
          ConditionExpression:
            "#owner = :owner AND " +
            notDeleting +
            " AND attribute_not_exists(deletionStartedAt) AND (attribute_not_exists(isPlayersLocked) OR isPlayersLocked = :no) AND isSquadInitialized = :no AND onboardingPlayerDraft = :draft AND (attribute_not_exists(rosterCount) OR rosterCount = :count)",
          ExpressionAttributeNames: { "#owner": "owner" },
          ExpressionAttributeValues: {
            ":next": valueOf(nextCount),
            ":count": valueOf(expectedCount),
            ":now": now,
            ":owner": { S: owner },
            ":no": { BOOL: false },
            ":draft": { S: expectedDraft },
            ":nullType": { S: "NULL" },
          },
        },
      },
      ...writes,
    ]);
  };

  if (!("expectedCount" in event.arguments)) {
    if (event.fieldName !== "generateInitialSquad") {
      throw new Error(conflict);
    }
    // A retry after a lost response must never roll another squad or clear a newer edit.
    if (profile.rosterCount?.N === String(TOTAL_INITIAL_SQUAD_SIZE)) {
      return true;
    }
    if (profile.rosterCount && profile.rosterCount.N !== "0") {
      throw new Error(conflict);
    }
    await verifyRoster(0);
    const writes = generateInitialPlayers().map((input, slot) =>
      putPlayer(initialId(managerProfileId, slot), playerFields(input)),
    );
    try {
      await saveRoster(0, TOTAL_INITIAL_SQUAD_SIZE, writes, true);
    } catch (error) {
      const current = await read("ManagerProfile", managerProfileId);
      if (
        current?.id?.S !== managerProfileId ||
        !isClubOwner(managerProfileId, current.owner?.S) ||
        current.deletionDate?.S ||
        current.deletionStartedAt?.S ||
        current.rosterCount?.N !== String(TOTAL_INITIAL_SQUAD_SIZE)
      ) {
        throw new Error(conflict, { cause: error });
      }
    }
    return true;
  }

  const { expectedCount, playerId } = event.arguments;
  if (
    typeof expectedCount !== "number" ||
    (playerId !== undefined && playerId !== null && typeof playerId !== "string")
  ) {
    throw new Error(conflict);
  }
  const input = CreatePlayerInputSchema.parse(event.arguments);
  if (
    !Number.isInteger(expectedCount) ||
    expectedCount < 0 ||
    expectedCount > TOTAL_INITIAL_SQUAD_SIZE ||
    (!playerId &&
      (expectedCount === TOTAL_INITIAL_SQUAD_SIZE ||
        input.status !== (expectedCount < MAX_ACTIVE_PLAYERS ? "active" : "youth")))
  ) {
    throw new Error(conflict);
  }

  // A slot, unlike the player name or a per-click UUID, survives lost replies and independent tabs.
  const id = playerId || initialId(managerProfileId, expectedCount);
  const fields = playerFields(input);
  const matches = (row: Row) => {
    return (
      ownedPlayer(row, id, managerProfileId) &&
      Object.entries(fields).every(
        ([name, value]) => JSON.stringify(row[name]) === JSON.stringify(value),
      )
    );
  };
  async function savedPlayer(row: Row) {
    const { data, errors } = await client.models.Player.get({ id });
    if (
      errors?.length ||
      data?.id !== id ||
      data.managerProfileId !== managerProfileId ||
      data.updatedAt !== row.updatedAt.S
    ) {
      throw new Error(conflict);
    }
    return { ...data, owner: row.owner.S };
  }

  const previous = await read("Player", id);
  if (!playerId && previous && matches(previous)) {
    return savedPlayer(previous);
  }
  if (playerId && (!previous || !ownedPlayer(previous, id, managerProfileId))) {
    throw new Error(conflict);
  }
  const existing = await verifyRoster(expectedCount);
  if (playerId && !profile.rosterCount && !existing.some((p) => p.id === id)) {
    throw new Error(conflict);
  }
  if (playerId && previous && matches(previous)) {
    return savedPlayer(previous);
  }
  const update = fieldsForUpdate({ ...fields, updatedAt: now });
  const playerWrite: TransactWriteItem =
    playerId && previous
      ? {
          Update: {
            TableName: table("Player"),
            Key: key(id),
            ...update,
            ConditionExpression:
              "#owner = :owner AND managerProfileId = :club AND #status = :status AND age = :age AND updatedAt = :version",
            ExpressionAttributeNames: {
              ...update.ExpressionAttributeNames,
              "#owner": "owner",
              "#status": "status",
            },
            ExpressionAttributeValues: {
              ...update.ExpressionAttributeValues,
              ":owner": previous.owner,
              ":version": previous.updatedAt,
              ":club": { S: managerProfileId },
              ":status": fields.status,
              ":age": fields.age,
            },
          },
        }
      : putPlayer(id, fields);
  const checks = existing
    .filter((p) => p.id !== id)
    .map((p) => ({ ConditionCheck: onboardingPlayerCheck(p) }));
  let failure: unknown;
  try {
    await saveRoster(expectedCount, expectedCount + (playerId ? 0 : 1), [playerWrite, ...checks]);
  } catch (error) {
    failure = error;
  }
  const saved = await read("Player", id);
  if (!saved || !matches(saved)) {
    throw new Error(conflict, { cause: failure });
  }
  return savedPlayer(saved);
}
