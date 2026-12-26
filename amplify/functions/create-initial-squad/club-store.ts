import { ClubDraftSchema } from "@rugbyteam-manager/schemas";
import { commit, guardDeletion, key, read, table, valueOf } from "../shared/onboarding-store";
import type { TransactWriteItem } from "@aws-sdk/client-dynamodb";

export const conflict = "ConditionalCheckFailed: Reload to check the latest club setup.";

export async function getDraft(id: string) {
  const row = await read("ClubDraft", id);
  if (!row) {
    return "null";
  }
  if (!row.draft?.S) {
    throw new Error("Cannot read the club draft.");
  }
  return row.draft.S;
}

function condition(expected: string) {
  if (expected === "null") {
    return { ConditionExpression: "attribute_not_exists(id)" };
  }
  if (expected.length > 2048) {
    throw new Error("Invalid club draft.");
  }
  return {
    ConditionExpression: "#draft = :expected",
    ExpressionAttributeNames: { "#draft": "draft" },
    ExpressionAttributeValues: { ":expected": valueOf(expected) },
  };
}

function isConflict(error: unknown) {
  return (
    error instanceof Error &&
    error.name === "TransactionCanceledException" &&
    /ConditionalCheckFailed/i.test(error.message)
  );
}

export async function saveDraft(id: string, expected: string, next: string) {
  if (next.length > 2048) {
    throw new Error("Invalid club draft.");
  }
  const parsed = ClubDraftSchema.parse(JSON.parse(next));
  // Store the exact token the caller will compare on the next write.
  if (JSON.stringify(parsed) !== next) {
    throw new Error("Invalid club draft.");
  }
  try {
    await commit([
      guardDeletion(id),
      {
        ConditionCheck: {
          TableName: table("ManagerProfile"),
          Key: key(id),
          ConditionExpression: "attribute_not_exists(id)",
        },
      },
      {
        Put: {
          TableName: table("ClubDraft"),
          Item: { ...key(id), draft: valueOf(next) },
          ...condition(expected),
        },
      },
    ]);
  } catch (error) {
    // A previous attempt can have committed before the response was lost.
    if ((await getDraft(id)) === next) {
      return true;
    }
    if (isConflict(error)) {
      throw new Error(conflict, { cause: error });
    }
    throw error;
  }
  return true;
}

export async function establishClub(
  id: string,
  expected: string,
  details: Record<string, string | boolean | number | undefined>,
) {
  const now = new Date().toISOString();
  // Direct transactional puts must include Amplify's model defaults and metadata.
  const profile = {
    ...details,
    id,
    owner: id,
    __typename: "ManagerProfile",
    createdAt: now,
    updatedAt: now,
    managerProfilePartition: "GLOBAL",
    isPlayersLocked: false,
    currentWeek: 1,
    currentTrainingDay: 1,
    scrumCohesion: 0,
    lineoutSynchronisation: 0,
    halfbackLink: 0,
    defensiveLineChemistry: 0,
    setPieceRoutines: 0,
    phasePlayStructure: 0,
  };
  const writes: Array<TransactWriteItem> = [
    guardDeletion(id),
    {
      Put: {
        TableName: table("ManagerProfile"),
        Item: Object.fromEntries(
          Object.entries(profile)
            .filter(([, value]) => value !== undefined)
            .map(([name, value]) => [name, valueOf(value)]),
        ),
        ConditionExpression: "attribute_not_exists(id)",
      },
    },
    { Delete: { TableName: table("ClubDraft"), Key: key(id), ...condition(expected) } },
  ];
  try {
    await commit(writes);
  } catch (error) {
    if (isConflict(error)) {
      throw new Error(conflict, { cause: error });
    }
    throw error;
  }
  return true;
}
