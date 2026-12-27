import { commitWithAlias } from "../shared/manager-alias";
import { ClubDraftSchema, clubDraftExpiry } from "@rugbyteam-manager/schemas";
import { commit, guardDeletion, key, read, table, valueOf } from "../shared/onboarding-store";
import type { ConditionCheck, TransactWriteItem } from "@aws-sdk/client-dynamodb";

export const conflict = "ConditionalCheckFailed: Reload to check the latest club setup.";

export async function getDraft(id: string) {
  const row = await read("ClubDraft", id);
  if (!row) {
    return "null";
  }
  if (row.expiresAt) {
    const expires = Number(row.expiresAt.N);
    if (!Number.isSafeInteger(expires)) {
      throw new Error("Cannot verify the club draft expiry.");
    }
    if (expires <= Math.floor(Date.now() / 1000)) {
      return "null";
    }
  }
  if (row.retired?.BOOL) {
    return "retired";
  }
  if (!row.draft?.S) {
    throw new Error("Cannot read the club draft.");
  }
  return row.draft.S;
}

function condition(
  expected: string,
  now: number,
): Pick<
  ConditionCheck,
  "ConditionExpression" | "ExpressionAttributeNames" | "ExpressionAttributeValues"
> {
  const timestamp = valueOf(Math.floor(now / 1000));
  if (expected === "null") {
    // An expired row may remain in DynamoDB until the TTL worker runs.
    return {
      ConditionExpression: "attribute_not_exists(id) OR expiresAt <= :now",
      ExpressionAttributeValues: { ":now": timestamp },
    };
  }
  if (expected.length > 2048) {
    throw new Error("Invalid club draft.");
  }
  return {
    ConditionExpression:
      "#draft = :expected AND (attribute_not_exists(expiresAt) OR expiresAt > :now)",
    ExpressionAttributeNames: { "#draft": "draft" },
    ExpressionAttributeValues: { ":expected": valueOf(expected), ":now": timestamp },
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
  const now = Date.now();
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
          Item: { ...key(id), draft: valueOf(next), expiresAt: valueOf(clubDraftExpiry(now)) },
          ...condition(expected, now),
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
  details: Record<string, string | boolean | number | undefined> & { alias: string },
) {
  const timestamp = Date.now();
  const now = new Date(timestamp).toISOString();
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
    { Delete: { TableName: table("ClubDraft"), Key: key(id), ...condition(expected, timestamp) } },
  ];
  await commitWithAlias(writes, id, details.alias);
  return true;
}
