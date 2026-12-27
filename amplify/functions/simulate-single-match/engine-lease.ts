import { UpdateItemCommand } from "@aws-sdk/client-dynamodb";
import type { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { key, valueOf } from "../shared/onboarding-store";
import {
  ENGINE_LEASE_SECONDS,
  MATCH_BUSY_ERROR,
  MATCH_WORKER_RETRY_ERROR,
} from "../shared/match-recovery";
import { POST_MATCH_RETRY_ERROR } from "../shared/match-settlement";

export function ownedLiveSession(matchId: string, token: string) {
  return {
    TableName: process.env.MATCH_SESSION_TABLE_NAME,
    Key: key(matchId),
    ConditionExpression: "#status = :live AND engineLeaseToken = :token",
    ExpressionAttributeNames: { "#status": "status" },
    ExpressionAttributeValues: { ":live": valueOf("live"), ":token": valueOf(token) },
  };
}

function conditionalFailure(error: unknown) {
  return error instanceof Error && error.name === "ConditionalCheckFailedException";
}

async function release(db: DynamoDBClient, matchId: string, token: string) {
  try {
    await db.send(
      new UpdateItemCommand({
        ...ownedLiveSession(matchId, token),
        UpdateExpression: "REMOVE engineLeaseToken, engineLeaseUntilEpochSeconds",
      }),
    );
  } catch (error) {
    // A completed session or a different owner needs no cleanup from us.
    if (!conditionalFailure(error)) {
      console.error("Could not release the match lease. Awaiting expiry.");
    }
  }
}

async function acquire(db: DynamoDBClient, matchId: string, updatedAt: string, token: string) {
  const now = Math.floor(Date.now() / 1000);
  try {
    // A competing worker may have checkpointed and released since our read.
    // Only resume the exact session version that we inspected. A repeated
    // request from this invocation can safely recover a lost acknowledgement.
    await db.send(
      new UpdateItemCommand({
        TableName: process.env.MATCH_SESSION_TABLE_NAME,
        Key: key(matchId),
        UpdateExpression: "SET engineLeaseToken = :token, engineLeaseUntilEpochSeconds = :until",
        ConditionExpression:
          "#status = :live AND updatedAt = :version AND " +
          "(attribute_not_exists(engineLeaseUntilEpochSeconds) OR engineLeaseUntilEpochSeconds <= :now OR engineLeaseToken = :token)",
        ExpressionAttributeNames: { "#status": "status" },
        ExpressionAttributeValues: {
          ":live": valueOf("live"),
          ":version": valueOf(updatedAt),
          ":now": valueOf(now),
          ":until": valueOf(now + ENGINE_LEASE_SECONDS),
          ":token": valueOf(token),
        },
      }),
    );
  } catch (error) {
    if (!conditionalFailure(error)) {
      throw error;
    }
    const busy = new Error("The match is running or its checkpoint has changed.", {
      cause: error,
    });
    busy.name = MATCH_BUSY_ERROR;
    throw busy;
  }
}

// Use the same bounded workflow retry before and after the lock. Only the
// lease owner can attempt cleanup. Keep terminal recovery on its own path.
export function workerFailure(error: unknown) {
  if (
    error instanceof Error &&
    (error.name === POST_MATCH_RETRY_ERROR || error.name === MATCH_WORKER_RETRY_ERROR)
  ) {
    return error;
  }
  const failure = new Error(error instanceof Error ? error.message : "Match worker interrupted.", {
    cause: error,
  });
  failure.name = MATCH_WORKER_RETRY_ERROR;
  return failure;
}

export async function withEngineLease<T>(
  db: DynamoDBClient,
  matchId: string,
  updatedAt: string,
  play: (token: string) => Promise<T>,
) {
  const token = crypto.randomUUID();
  try {
    await acquire(db, matchId, updatedAt, token);
    return await play(token);
  } catch (error) {
    if (error instanceof Error && error.name === MATCH_BUSY_ERROR) {
      throw error;
    }
    // Covers uncertain lease acknowledgements and every failure after acquisition.
    // The callback unwinds its subscription before another worker can resume.
    await release(db, matchId, token);
    throw workerFailure(error);
  }
}
