import {
  CognitoIdentityProviderClient,
  ListUsersCommand,
} from "@aws-sdk/client-cognito-identity-provider";
import { UpdateItemCommand } from "@aws-sdk/client-dynamodb";
import { db, key, read, scan, table, valueOf } from "../shared/onboarding-store";
import type { Row } from "../shared/onboarding-store";
import { missingLogin, orphanDeletionDate } from "../shared/missing-login";
import { aliasScanFields, managerIdentityFields } from "./fields";
import { isClubOwner } from "../shared/club-owner";

const cognito = new CognitoIdentityProviderClient({});

// The directory is a positive filter only. Avoid a billable individual
// lookup for every manager, including managers who never logged in this month.
async function listedSubjects(pool: string) {
  const subjects = new Set<string>();
  const tokens = new Set<string>();
  let token: string | undefined;
  do {
    const page = await cognito.send(
      new ListUsersCommand({
        UserPoolId: pool,
        AttributesToGet: ["sub"],
        Limit: 60,
        PaginationToken: token,
      }),
    );
    if (!page.Users) {
      throw new Error("Incomplete login directory.");
    }
    for (const user of page.Users) {
      const sub = user.Attributes?.find((a) => a.Name === "sub")?.Value;
      if (!sub) {
        throw new Error("Missing login subject.");
      }
      subjects.add(sub);
    }
    token = page.PaginationToken;
    if (token) {
      if (tokens.has(token)) {
        throw new Error("Repeated login directory cursor.");
      }
      tokens.add(token);
    }
  } while (token);
  return subjects;
}

async function reconcile(pool: string, id: string) {
  const profile = await read("ManagerProfile", id, managerIdentityFields);
  // Alias removal and profile removal are atomic. A support deferral retains
  // orphanedAt and advances the revision. Never reschedule either kind of claim.
  if (!profile || profile.orphanedAt?.S || profile.deletionStartedAt?.S) {
    return;
  }
  const owner = profile.owner?.S;
  const createdAt = profile.createdAt?.S;
  const revision = Number(profile.deletionRevision?.N ?? 0);
  if (
    profile.id?.S !== id ||
    !isClubOwner(id, owner) ||
    !createdAt ||
    profile.managerProfilePartition?.S !== "GLOBAL" ||
    !Number.isInteger(revision) ||
    revision < 0 ||
    revision >= 2_147_483_647
  ) {
    throw new Error("Could not verify the manager's original registration.");
  }
  if (!(await missingLogin(cognito, pool, id))) {
    return;
  }
  const confirmed = new Date();
  const now = confirmed.toISOString();
  // Never update a replacement club, an advanced deletion request or a
  // claimed cleanup. The existing due-date index needs no separate write.
  const priorRevision = profile.deletionRevision?.N !== undefined;
  const priorDate = profile.deletionDate?.S;
  const values: Row = {
    ":owner": valueOf(owner),
    ":created": valueOf(createdAt),
    ":partition": valueOf("GLOBAL"),
    ":now": valueOf(now),
    ":due": valueOf(orphanDeletionDate(confirmed)),
    ":next": valueOf(revision + 1),
  };
  if (priorRevision) {
    values[":rev"] = valueOf(revision);
  }
  if (priorDate) {
    values[":date"] = valueOf(priorDate);
  }
  if (!priorRevision || !priorDate) {
    values[":null"] = valueOf("NULL");
  }
  try {
    await db.send(
      new UpdateItemCommand({
        TableName: table("ManagerProfile"),
        Key: key(id),
        UpdateExpression:
          "SET orphanedAt = :now, deletionDate = :due, deletionRevision = :next, updatedAt = :now",
        ConditionExpression: [
          "#owner = :owner",
          "createdAt = :created",
          "managerProfilePartition = :partition",
          "attribute_not_exists(deletionStartedAt)",
          "attribute_not_exists(orphanedAt)",
          priorRevision
            ? "deletionRevision = :rev"
            : "(attribute_not_exists(deletionRevision) OR attribute_type(deletionRevision,:null))",
          priorDate
            ? "deletionDate = :date"
            : "(attribute_not_exists(deletionDate) OR attribute_type(deletionDate,:null))",
        ].join(" AND "),
        ExpressionAttributeNames: { "#owner": "owner" },
        ExpressionAttributeValues: values,
      }),
    );
  } catch (error) {
    if (!(error instanceof Error && error.name === "ConditionalCheckFailedException")) {
      throw error;
    }
    // A competing sweep or support action may already have won. A normal
    // Schedule/Undo race needs another read through the workflow retry.
    const current = await read("ManagerProfile", id, managerIdentityFields);
    if (current && !current.orphanedAt?.S && !current.deletionStartedAt?.S) {
      throw new Error("Manager changed during login verification.", { cause: error });
    }
  }
}

export async function handler() {
  const pool = process.env.MANAGER_USER_POOL_ID;
  if (!pool) {
    throw new Error("Missing manager user pool.");
  }
  const subjects = await listedSubjects(pool);
  let failed = 0;
  // Registration maintains one small alias reservation per manager, including
  // incomplete squads. Read only the club keys, never aliases or entire profiles.
  for await (const row of scan("ManagerAlias", aliasScanFields)) {
    const id = row.managerProfileId?.S;
    if (!id) {
      failed++;
    } else if (!subjects.has(id)) {
      try {
        await reconcile(pool, id);
      } catch {
        // Other clubs still get their grace period, even on a retry.
        failed++;
      }
    }
  }
  if (failed) {
    throw new Error("Could not verify all manager logins. Retry reconciliation.");
  }
}
