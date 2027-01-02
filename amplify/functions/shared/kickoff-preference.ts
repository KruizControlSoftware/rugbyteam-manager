import type { TransactWriteItem } from "@aws-sdk/client-dynamodb";
import { z } from "zod";
import { MatchTimeGmtSchema } from "@rugbyteam-manager/schemas";
import { fieldsForUpdate, key, notDeleting, read, table, valueOf } from "./onboarding-store";
import type { Row } from "./onboarding-store";

export const staleKickoff = "The kick-off preference was updated elsewhere. Please reload.";

// Pre-revision managers start at zero. Other profile writes (e.g. presence)
// must not invalidate an otherwise current preference.
export async function readKickoff(id: string) {
  const row = await read("ManagerProfile", id);
  const owner = row?.owner?.S;
  if (
    row?.id?.S !== id ||
    !owner ||
    !row.isSquadInitialized?.BOOL ||
    row.deletionDate?.S ||
    row.deletionStartedAt?.S
  ) {
    return;
  }
  const pending = row.pendingPreferredMatchTimeGmt?.S;
  const effective = row.preferredMatchTimeEffectiveDateGmt?.S;
  if (pending !== undefined || effective !== undefined) {
    MatchTimeGmtSchema.unwrap().parse(pending);
    z.iso.date().parse(effective);
  }
  return {
    id,
    owner,
    revision: z
      .int()
      .nonnegative()
      .parse(Number(row.kickoffRevision?.N ?? 0)),
    pending,
    effective,
  };
}
export type Kickoff = NonNullable<Awaited<ReturnType<typeof readKickoff>>>;

// Staging and activation both advance the same counter. Also compare the old
// pending pair, including missing fields, for managers saved by an older worker.
export function changeKickoff(current: Kickoff, fields: Row): TransactWriteItem {
  const update = fieldsForUpdate({
    ...fields,
    kickoffRevision: valueOf(current.revision + 1),
    updatedAt: valueOf(new Date().toISOString()),
  });
  const values: Row = {
    ...update.ExpressionAttributeValues,
    ":owner": valueOf(current.owner),
    ":yes": valueOf(true),
    ":nullType": valueOf("NULL"),
    ":revision": valueOf(current.revision),
  };
  const conditions = [
    "#owner = :owner",
    "isSquadInitialized = :yes",
    notDeleting,
    "(attribute_not_exists(deletionStartedAt) OR attribute_type(deletionStartedAt, :nullType))",
    current.revision === 0
      ? "(attribute_not_exists(kickoffRevision) OR attribute_type(kickoffRevision, :nullType) OR kickoffRevision = :revision)"
      : "kickoffRevision = :revision",
  ];
  if (current.pending && current.effective) {
    conditions.push(
      "pendingPreferredMatchTimeGmt = :pending",
      "preferredMatchTimeEffectiveDateGmt = :date",
    );
    values[":pending"] = valueOf(current.pending);
    values[":date"] = valueOf(current.effective);
  } else {
    conditions.push(
      "(attribute_not_exists(pendingPreferredMatchTimeGmt) OR attribute_type(pendingPreferredMatchTimeGmt, :nullType))",
      "(attribute_not_exists(preferredMatchTimeEffectiveDateGmt) OR attribute_type(preferredMatchTimeEffectiveDateGmt, :nullType))",
    );
  }
  return {
    Update: {
      TableName: table("ManagerProfile"),
      Key: key(current.id),
      ...update,
      ConditionExpression: conditions.join(" AND "),
      ExpressionAttributeNames: { ...update.ExpressionAttributeNames, "#owner": "owner" },
      ExpressionAttributeValues: values,
    },
  };
}
