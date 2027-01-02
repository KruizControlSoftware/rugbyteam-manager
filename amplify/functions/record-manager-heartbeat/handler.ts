import { UpdateItemCommand } from "@aws-sdk/client-dynamodb";
import type { Schema } from "../../data/resource";
import { heartbeatFields } from "../shared/lineup-fields";
import { readOwnManager } from "../shared/manager-access";
import { db, key, notDeleting, table, valueOf } from "../shared/onboarding-store";

export const handler: Schema["recordManagerHeartbeat"]["functionHandler"] = async (event) => {
  const { id, owner, row } = await readOwnManager(
    event.identity,
    event.arguments.managerProfileId,
    "Not authorized to update this manager profile.",
    heartbeatFields,
  );
  if (!row.createdAt?.S) {
    throw new Error("Could not verify the manager profile.");
  }
  if (row.deletionDate?.S || row.deletionStartedAt?.S) {
    throw new Error("A profile scheduled for deletion is managed as a bot.");
  }

  // Never recreate a deleted profile or overwrite more recent activity.
  const nowIso = new Date().toISOString();
  await db.send(
    new UpdateItemCommand({
      TableName: table("ManagerProfile"),
      Key: key(id),
      UpdateExpression: "SET lastActiveAtIso = :now, updatedAt = :now",
      ConditionExpression: [
        "#owner = :owner",
        "createdAt = :created",
        notDeleting,
        "(attribute_not_exists(deletionStartedAt) OR attribute_type(deletionStartedAt, :nullType))",
        "(attribute_not_exists(lastActiveAtIso) OR attribute_type(lastActiveAtIso, :nullType) OR lastActiveAtIso <= :now)",
      ].join(" AND "),
      ExpressionAttributeNames: { "#owner": "owner" },
      ExpressionAttributeValues: {
        ":owner": valueOf(owner),
        ":created": row.createdAt,
        ":now": valueOf(nowIso),
        ":nullType": valueOf("NULL"),
      },
    }),
  );
  return nowIso;
};
