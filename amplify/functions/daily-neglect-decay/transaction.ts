import type { TransactWriteItem } from "@aws-sdk/client-dynamodb";
import { z } from "zod";
import type { Row } from "../shared/onboarding-store";
import {
  commit,
  fieldsForUpdate,
  guardDeletion,
  key,
  notDeleting,
  table,
  valueOf,
} from "../shared/onboarding-store";

type Manager = {
  id: string;
  owner: string;
  updatedAt: string;
  currentWeek?: number | null;
  trainingRevision?: string | null;
  lastProcessedGmtDate?: string | null;
};
type Journal = { id: string; gmtDate: string; updatedAt: string };
const jsonMap = z.record(z.string(), z.union([z.string(), z.number()]));

function managerCheck(profile: Manager) {
  const prior = profile.lastProcessedGmtDate;
  const attrs: Row = {
    ":owner": valueOf(profile.owner),
    ":yes": valueOf(true),
    ":version": valueOf(profile.updatedAt),
    ":nullType": valueOf("NULL"),
  };
  if (prior) {
    attrs[":prior"] = valueOf(prior);
  }
  if (profile.trainingRevision) {
    attrs[":training"] = valueOf(profile.trainingRevision);
  }
  return {
    TableName: table("ManagerProfile"),
    Key: key(profile.id),
    ConditionExpression:
      "#owner = :owner AND isSquadInitialized = :yes AND updatedAt = :version AND " +
      notDeleting +
      (profile.trainingRevision
        ? " AND trainingRevision = :training"
        : " AND (attribute_not_exists(trainingRevision) OR attribute_type(trainingRevision, :nullType))") +
      " AND (attribute_not_exists(deletionStartedAt) OR attribute_type(deletionStartedAt, :nullType)) AND " +
      (prior
        ? "lastProcessedGmtDate = :prior"
        : "(attribute_not_exists(lastProcessedGmtDate) OR attribute_type(lastProcessedGmtDate, :nullType))"),
    ExpressionAttributeNames: { "#owner": "owner" },
    ExpressionAttributeValues: attrs,
  };
}

// A pending journal records the original day and week. Until the final transaction
// succeeds no effects have been written, so retries can safely reload changed inputs.
export async function beginDay(
  profile: Manager,
  day: string,
  at: string,
  matchDay: boolean,
  week: number,
  login = false,
) {
  const journal = {
    id: profile.id + "-" + day,
    managerProfileId: profile.id,
    gmtDate: day,
    createdAt: at,
    updatedAt: at,
    status: "planned",
    dailySettlementPartition: "GLOBAL",
    __typename: "DailySettlement",
    expiresAt: Math.floor(Date.now() / 1000) + 400 * 86_400,
  };
  // The participant indexes can still be empty just after admission. Remember
  // the verified fixture so retries never grant lineup players a rest bonus.
  const plan = { kind: "atomic", at, week, matchDay, ...(login && { login }) };
  await commit([
    guardDeletion(profile.id),
    { ConditionCheck: managerCheck(profile) },
    {
      Put: {
        TableName: table("DailySettlement"),
        Item: { ...values(journal), plan: { M: values(plan) } },
        ConditionExpression: "attribute_not_exists(id)",
      },
    },
  ]);
  return { ...journal, plan };
}

function values(fields: Record<string, number | string | boolean>): Row {
  return Object.fromEntries(
    Object.entries(fields).map(([field, value]) => [field, valueOf(value)]),
  );
}

// Store AWSJSON objects as DynamoDB maps, just like initial squad admission.
export function effectValues(fields: Record<string, number | string>): Row {
  const result = values(fields);
  for (const name of [
    "playerSynergies",
    "lastTrainedAttributes",
    "lastTrainedSynergies",
    "lastTrainedSkills",
    "appliedTeamGains",
  ]) {
    const raw = fields[name];
    if (typeof raw === "string") {
      const map = jsonMap.parse(JSON.parse(raw));
      result[name] = { M: values(map) };
    }
  }
  return result;
}

export function effectUpdate(
  model: "Player" | "TrainingSchedule",
  profile: Manager,
  record: { id: string; updatedAt: string; owner: string },
  changes: Row,
  now: string,
): TransactWriteItem {
  const isSchedule = model === "TrainingSchedule";
  if (isSchedule) {
    changes.expiresAt = valueOf(Math.floor(Date.now() / 1000) + 90 * 86_400);
  }
  const update = fieldsForUpdate({ ...changes, updatedAt: valueOf(now) });
  return {
    Update: {
      ...update,
      TableName: table(model),
      Key: key(record.id),
      ConditionExpression:
        "managerProfileId = :club AND #owner = :owner AND updatedAt = :version" +
        (isSchedule ? " AND attribute_not_exists(cleanupStartedAt)" : ""),
      ExpressionAttributeNames: { ...update.ExpressionAttributeNames, "#owner": "owner" },
      ExpressionAttributeValues: {
        ...update.ExpressionAttributeValues,
        ":club": valueOf(profile.id),
        ":owner": valueOf(record.owner),
        ":version": valueOf(record.updatedAt),
      },
    },
  };
}

export async function finishDay(
  profile: Manager,
  journal: Journal,
  effects?: { rows: Array<TransactWriteItem>; manager: Row },
) {
  const now = new Date().toISOString();
  const check = managerCheck(profile);
  const items: Array<TransactWriteItem> = [guardDeletion(profile.id)];
  if (effects) {
    const updated = fieldsForUpdate({ ...effects.manager, updatedAt: valueOf(now) });
    items.push(...effects.rows, {
      Update: {
        ...check,
        ...updated,
        ExpressionAttributeNames: {
          ...check.ExpressionAttributeNames,
          ...updated.ExpressionAttributeNames,
        },
        ExpressionAttributeValues: {
          ...check.ExpressionAttributeValues,
          ...updated.ExpressionAttributeValues,
        },
      },
    });
  } else {
    // A previous or already processed date may only close its own journal.
    items.push({ ConditionCheck: check });
  }
  const [year, month] = journal.gmtDate.split("-").map(Number);
  items.push({
    Update: {
      TableName: table("DailySettlement"),
      Key: key(journal.id),
      ConditionExpression:
        "managerProfileId = :club AND gmtDate = :day AND #status = :planned AND updatedAt = :version",
      UpdateExpression: "SET #status = :completed, updatedAt = :now, expiresAt = :expiry",
      ExpressionAttributeNames: { "#status": "status" },
      ExpressionAttributeValues: {
        ":club": valueOf(profile.id),
        ":day": valueOf(journal.gmtDate),
        ":version": valueOf(journal.updatedAt),
        ":planned": valueOf("planned"),
        ":completed": valueOf("completed"),
        ":now": valueOf(now),
        ":expiry": valueOf(Date.UTC(year, month, 1) / 1000),
      },
    },
  });
  await commit(items);
}

// Team and player losses have a separate midnight checkpoint. Settlement may have
// finished hours earlier, and a delayed settlement may still be in flight.
export async function finishDecay(
  profile: Manager,
  through: string,
  rows: Array<TransactWriteItem>,
  skills: Record<string, number | string>,
) {
  const check = managerCheck(profile);
  const updates = fieldsForUpdate({
    ...effectValues(skills),
    updatedAt: valueOf(new Date().toISOString()),
  });
  await commit([
    guardDeletion(profile.id),
    ...rows,
    {
      Update: {
        ...check,
        UpdateExpression: updates.UpdateExpression + ", lastDecayCheckedGmtDate = :through",
        ExpressionAttributeNames: {
          ...check.ExpressionAttributeNames,
          ...updates.ExpressionAttributeNames,
        },
        ConditionExpression:
          check.ConditionExpression +
          " AND (attribute_not_exists(lastDecayCheckedGmtDate) OR attribute_type(lastDecayCheckedGmtDate, :nullType) OR lastDecayCheckedGmtDate < :through)",
        ExpressionAttributeValues: {
          ...check.ExpressionAttributeValues,
          ":through": valueOf(through),
          ...updates.ExpressionAttributeValues,
        },
      },
    },
  ]);
}
