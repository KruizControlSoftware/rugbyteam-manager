import { BatchGetItemCommand, UpdateItemCommand } from "@aws-sdk/client-dynamodb";
import type { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import type { Row } from "../shared/onboarding-store";
import { ownedLiveSession } from "./engine-lease";
import { key, table, valueOf } from "../shared/onboarding-store";
import type { createMatchCommandInbox } from "./command-inbox";

type Inbox = ReturnType<typeof createMatchCommandInbox>;

async function recoverMissing(db: DynamoDBClient, inbox: Inbox, missing: Array<string>) {
  const name = table("MatchCommand");
  for (let offset = 0; offset < missing.length; offset += 100) {
    const outstanding = new Set(missing.slice(offset, offset + 100));
    for (let attempt = 0; outstanding.size; attempt++) {
      if (attempt === 4) {
        throw new Error("Could not recover every accepted match instruction.");
      }
      if (attempt) {
        await new Promise((resolve) => {
          setTimeout(resolve, 40 * 2 ** attempt);
        });
      }
      const result = await db.send(
        new BatchGetItemCommand({
          RequestItems: { [name]: { Keys: Array.from(outstanding, key), ConsistentRead: true } },
        }),
      );
      for (const row of result.Responses?.[name] ?? []) {
        const id = row.id?.S;
        if (!id || !outstanding.delete(id)) {
          throw new Error("Unexpected match instruction.");
        }
        inbox.enqueue({
          id,
          matchId: row.matchId?.S,
          managerProfileId: row.managerProfileId?.S,
          commandType: row.commandType?.S,
          submittedAtIso: row.submittedAtIso?.S,
          payload: row.payload?.S,
        });
      }
    }
  }
}

function missingReceipts(session: Row | undefined, applied: Array<string>) {
  if (
    !session?.commandsClosed?.BOOL ||
    (session.acceptedCommandIds && !session.acceptedCommandIds.SS)
  ) {
    throw new Error("Could not confirm the end of match instructions.");
  }
  const seen = new Set(applied);
  return (session.acceptedCommandIds?.SS ?? []).filter((id) => !seen.has(id));
}

function requireCheckpoint(missing: Array<string>, applied: Array<string>) {
  const saved = new Set(applied);
  if (missing.some((id) => !saved.has(id))) {
    throw new Error("An accepted instruction is missing from the final match state.");
  }
}

async function closeAcceptance(db: DynamoDBClient, update: UpdateItemCommand) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await db.send(update);
    } catch (error) {
      // A command transaction already in flight can briefly hold the item.
      if (
        attempt === 3 ||
        !(error instanceof Error) ||
        error.name !== "TransactionConflictException"
      ) {
        throw error;
      }
      await new Promise((resolve) => {
        setTimeout(resolve, 20 * 2 ** attempt);
      });
    }
  }
}

export async function finishCommands(
  db: DynamoDBClient,
  matchId: string,
  token: string,
  inbox: Inbox,
  applied: Array<string>,
  checkpoint: () => Promise<void>,
) {
  const lease = ownedLiveSession(matchId, token);
  // The writer adds a receipt on this very item in the same transaction as
  // the command. This update orders the last write against the final read.
  // Repeating it under a new lease returns the same closed set after a crash.
  const result = await closeAcceptance(
    db,
    new UpdateItemCommand({
      ...lease,
      UpdateExpression: "SET commandsClosed = :closed",
      ExpressionAttributeValues: { ...lease.ExpressionAttributeValues, ":closed": valueOf(true) },
      ReturnValues: "ALL_NEW",
    }),
  );
  const missing = missingReceipts(result.Attributes, applied);
  if (missing.length) {
    await recoverMissing(db, inbox, missing);
    await checkpoint();
    requireCheckpoint(missing, applied);
  }
}
