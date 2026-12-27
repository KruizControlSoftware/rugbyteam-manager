import { z } from "zod";
import { commit, key, table, valueOf } from "./onboarding-store";
import type { TransactWriteItem } from "@aws-sdk/client-dynamodb";

export const aliasTaken = "That manager alias is already taken. Please choose another.";
export const staleProfile = "ConditionalCheckFailed: The manager profile was updated elsewhere.";

export function aliasKey(alias: string) {
  return alias.trim().toLowerCase();
}

// Absence is valid for profiles created before reservations were introduced.
// Never remove a reservation that now belongs to a different profile.
export function releaseAlias(id: string, alias: string): TransactWriteItem {
  return {
    Delete: {
      TableName: table("ManagerAlias"),
      Key: key(aliasKey(alias)),
      ConditionExpression: "attribute_not_exists(id) OR managerProfileId = :manager",
      ExpressionAttributeValues: { ":manager": valueOf(id) },
    },
  };
}

const cancellation = z.object({
  name: z.literal("TransactionCanceledException"),
  CancellationReasons: z.array(z.object({ Code: z.string().optional() })).optional(),
  message: z.string().optional(),
});

// The reservation and the profile must have the same lifetime. A change of
// casing writes only one reservation, since transactions cannot touch a key twice.
export async function commitWithAlias(
  writes: Array<TransactWriteItem>,
  id: string,
  alias: string,
  previous?: string,
) {
  const normalized = aliasKey(alias);
  const items = [...writes];
  if (previous !== undefined && normalized !== aliasKey(previous)) {
    items.push(releaseAlias(id, previous));
  }
  const reservationIndex = items.length;
  items.push({
    Put: {
      TableName: table("ManagerAlias"),
      Item: { ...key(normalized), managerProfileId: valueOf(id) },
      ConditionExpression: "attribute_not_exists(id) OR managerProfileId = :manager",
      ExpressionAttributeValues: { ":manager": valueOf(id) },
    },
  });

  for (let attempt = 0; ; attempt++) {
    try {
      await commit(items);
      return;
    } catch (error) {
      const canceled = cancellation.safeParse(error);
      if (canceled.success) {
        const { CancellationReasons: reasons, message } = canceled.data;
        // Some responses carry only the ordered list in the error message.
        // Never interpret a shorter list (e.g. a stale draft) as an alias collision.
        const codes =
          reasons?.map((reason) => reason.Code) ??
          message
            ?.match(/\[([a-zA-Z, ]+)\]$/u)?.[1]
            .split(",")
            .map((code) => code.trim());
        if (
          codes?.length === items.length &&
          codes[reservationIndex] === "ConditionalCheckFailed"
        ) {
          throw new Error(aliasTaken, { cause: error });
        }
        if (
          codes?.includes("ConditionalCheckFailed") ||
          message?.includes("ConditionalCheckFailed")
        ) {
          throw new Error(staleProfile, { cause: error });
        }
        if (!codes?.includes("TransactionConflict") && !message?.includes("TransactionConflict")) {
          throw error;
        }
      } else if (!(error instanceof Error && error.name === "TransactionConflictException")) {
        throw error;
      }
      // Only a known aborted transaction is safe to repeat automatically.
      if (attempt >= 3) {
        throw new Error(staleProfile, { cause: error });
      }
      await new Promise((resolve) => {
        setTimeout(resolve, 30 * (attempt + 1));
      });
    }
  }
}
