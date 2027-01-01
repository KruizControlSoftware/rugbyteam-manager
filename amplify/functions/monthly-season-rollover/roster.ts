import { readTrainingPlan } from "@rugbyteam-manager/schemas";
import type { TransactWriteItem } from "@aws-sdk/client-dynamodb";
import {
  commit,
  fieldsForUpdate,
  guardDeletion,
  key,
  read,
  table,
  valueOf,
} from "../shared/onboarding-store";
import type { Row } from "../shared/onboarding-store";

type Club = { id: string; owner: string | null; currentWeek?: number | null };
type Version = { id: string; updatedAt: string };

export function mapAttribute(map: Record<string, string | number>) {
  return { M: Object.fromEntries(Object.entries(map).map(([k, v]) => [k, valueOf(v)])) };
}

// Capture the manager revisions before reading any indexed children. The final
// write checks the same snapshot, without conflicting with presence heartbeats.
export async function beginRoster(club: Club, month: string) {
  const prior = await read("ManagerProfile", club.id);
  const week = club.currentWeek ?? 1;
  if (
    !club.owner ||
    prior?.owner?.S !== club.owner ||
    !prior.isSquadInitialized?.BOOL ||
    prior.deletionStartedAt?.S ||
    Number(prior.currentWeek?.N ?? 1) !== week ||
    (prior.playersRolledMonth?.S ?? "") > month
  ) {
    throw new Error("Club changed during monthly rollover.");
  }
  if (prior.playersRolledMonth?.S === month) {
    return;
  }
  const departing = new Set<string>();
  const writes: Array<TransactWriteItem> = [];
  const now = valueOf(new Date().toISOString());
  const managerFields: Row = { playersRolledMonth: valueOf(month), updatedAt: now };
  const matchVersion = (player: Version) => ({
    TableName: table("Player"),
    Key: key(player.id),
    ConditionExpression: "managerProfileId = :club AND #owner = :owner AND updatedAt = :version",
    ExpressionAttributeNames: { "#owner": "owner" },
    ExpressionAttributeValues: {
      ":club": valueOf(club.id),
      ":owner": valueOf(club.owner),
      ":version": valueOf(player.updatedAt),
    },
  });
  const bumpLineup = () => {
    managerFields.lineupRevision = valueOf(Number(prior.lineupRevision?.N ?? 0) + 1);
  };
  return {
    expectedCount: prior.playersRolledCount?.N ? Number(prior.playersRolledCount.N) : undefined,
    remove(player: Version) {
      departing.add(player.id);
      writes.push({ Delete: matchVersion(player) });
      bumpLineup();
    },
    update(player: Version, changes: Row, promoted: boolean) {
      const check = matchVersion(player);
      const change = fieldsForUpdate({ ...changes, updatedAt: now });
      writes.push({
        Update: {
          ...check,
          ...change,
          ExpressionAttributeNames: {
            ...check.ExpressionAttributeNames,
            ...change.ExpressionAttributeNames,
          },
          ExpressionAttributeValues: {
            ...check.ExpressionAttributeValues,
            ...change.ExpressionAttributeValues,
          },
        },
      });
      if (promoted) {
        bumpLineup();
      }
    },
    schedule(schedule: Version, expiresAt: number, participants?: Array<string>) {
      const fields: Row = { updatedAt: now, expiresAt: valueOf(expiresAt) };
      if (participants) {
        fields.participantIds = { L: participants.map(valueOf) };
        managerFields.trainingRevision = valueOf(crypto.randomUUID());
      }
      const change = fieldsForUpdate(fields);
      writes.push({
        Update: {
          ...change,
          TableName: table("TrainingSchedule"),
          Key: key(schedule.id),
          ConditionExpression:
            "managerProfileId = :club AND weekNumber = :week AND updatedAt = :version AND attribute_not_exists(cleanupStartedAt)",
          ExpressionAttributeValues: {
            ...change.ExpressionAttributeValues,
            ":club": valueOf(club.id),
            ":week": valueOf(week),
            ":version": valueOf(schedule.updatedAt),
          },
        },
      });
    },
    async save(scheduleIds: ReadonlySet<string>, remaining: number) {
      managerFields.playersRolledCount = valueOf(remaining);
      const ids = prior.trainingScheduleIds?.L;
      if (
        ids &&
        (ids.length !== scheduleIds.size || ids.some((id) => !id.S || !scheduleIds.has(id.S)))
      ) {
        throw new Error("Training bookings changed during rollover.");
      }
      const plan = readTrainingPlan(prior.nextTrainingPlan?.S);
      if (plan && departing.size) {
        for (const entry of Object.values(plan.changes)) {
          if (entry && entry.participantIds.some((id) => departing.has(id))) {
            entry.participantIds = entry.participantIds.filter((id) => !departing.has(id));
            entry.updatedAt = now.S;
            managerFields.trainingRevision = valueOf(crypto.randomUUID());
            managerFields.nextTrainingPlan = valueOf(JSON.stringify(plan));
          }
        }
      }
      if (managerFields.trainingRevision) {
        managerFields.trainingScheduleIds = { L: [...scheduleIds].map(valueOf) };
      }
      const update = fieldsForUpdate(managerFields);
      const values: Row = {
        ...update.ExpressionAttributeValues,
        ":owner": valueOf(club.owner),
        ":yes": valueOf(true),
        ":week": valueOf(week),
        ":month": valueOf(month),
        ":nullType": valueOf("NULL"),
      };
      const conditions = [
        "#owner = :owner AND isSquadInitialized = :yes",
        "(attribute_not_exists(deletionStartedAt) OR attribute_type(deletionStartedAt, :nullType))",
        "(attribute_not_exists(playersRolledMonth) OR playersRolledMonth < :month)",
        week === 1
          ? "(attribute_not_exists(currentWeek) OR currentWeek = :week)"
          : "currentWeek = :week",
      ];
      for (const field of ["lineupRevision", "trainingRevision"]) {
        if (prior[field] && !prior[field].NULL) {
          values[":" + field] = prior[field];
          conditions.push(field + " = :" + field);
        } else {
          conditions.push(
            "(attribute_not_exists(" + field + ") OR attribute_type(" + field + ", :nullType))",
          );
        }
      }
      // A lost response is safe. A retry sees playersRolledMonth and still
      // finishes the remaining journal cleanup before advancing the checkpoint.
      await commit([
        guardDeletion(club.id),
        {
          Update: {
            ...update,
            TableName: table("ManagerProfile"),
            Key: key(club.id),
            ConditionExpression: conditions.join(" AND "),
            ExpressionAttributeNames: { ...update.ExpressionAttributeNames, "#owner": "owner" },
            ExpressionAttributeValues: values,
          },
        },
        ...writes,
      ]);
    },
  };
}

// A legacy weekly copy can become current while cleanup is paging through
// the index. Check the owning manager's week again at the actual deletion.
export async function removeFutureCopy(id: string, week: number, scheduleId: string) {
  await commit([
    guardDeletion(id),
    {
      ConditionCheck: {
        TableName: table("ManagerProfile"),
        Key: key(id),
        ConditionExpression:
          "attribute_exists(id) AND " +
          (week === 1
            ? "(attribute_not_exists(currentWeek) OR currentWeek = :week)"
            : "currentWeek = :week"),
        ExpressionAttributeValues: { ":week": valueOf(week) },
      },
    },
    {
      Delete: {
        TableName: table("TrainingSchedule"),
        Key: key(scheduleId),
        ConditionExpression:
          "attribute_not_exists(id) OR (managerProfileId = :club AND weekNumber > :week)",
        ExpressionAttributeValues: { ":club": valueOf(id), ":week": valueOf(week) },
      },
    },
  ]);
}
