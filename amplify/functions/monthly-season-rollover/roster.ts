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
import {
  checkedOwner,
  isTrainingOwner,
  storedManagerOwner,
  staleTraining,
} from "../shared/training-ownership";
import { bookingCheck, indexedBooking } from "../shared/training-week";

type Club = { id: string; currentWeek?: number | null };
type Manager = { id: string; owner: string; week: number };
type LinkedRecord = { id: string; updatedAt: string; managerProfileId: unknown };
type Version = LinkedRecord & { owner: string };
type Schedule = LinkedRecord & { weekNumber: unknown };
type BookingIdentity = NonNullable<Awaited<ReturnType<typeof indexedBooking>>>;

// These writes also run outside the roster phase, including on checkpoint retries.
export async function updateMonthlyProfile(
  id: string,
  changes:
    | { squadState: "active" | "inactive" }
    | { previousDivision: number; previousDivisionSeasonMonth: string; division: number }
    | { lastMonthlyRolloverMonth: string },
) {
  const owner = checkedOwner(id, await storedManagerOwner(id));
  const fields: Row = { updatedAt: valueOf(new Date().toISOString()) };
  for (const [field, value] of Object.entries(changes)) {
    fields[field] = valueOf(value);
  }
  const update = fieldsForUpdate(fields);
  await commit([
    {
      Update: {
        ...update,
        TableName: table("ManagerProfile"),
        Key: key(id),
        ConditionExpression: "#owner = :owner",
        ExpressionAttributeNames: { ...update.ExpressionAttributeNames, "#owner": "owner" },
        ExpressionAttributeValues: {
          ...update.ExpressionAttributeValues,
          ":owner": valueOf(owner),
        },
      },
    },
  ]);
}

export function mapAttribute(map: Record<string, string | number>) {
  return { M: Object.fromEntries(Object.entries(map).map(([k, v]) => [k, valueOf(v)])) };
}

// Capture the manager revisions before reading any indexed children. The final
// write checks the same snapshot, without conflicting with presence heartbeats.
export async function beginRoster(club: Club, month: string) {
  const prior = await read("ManagerProfile", club.id);
  const week = club.currentWeek ?? 1;
  if (
    prior?.id?.S !== club.id ||
    !isTrainingOwner(club.id, prior.owner?.S) ||
    !Number.isSafeInteger(week) ||
    week < 1 ||
    !prior.isSquadInitialized?.BOOL ||
    prior.deletionStartedAt?.S ||
    Number(prior.currentWeek?.N ?? 1) !== week ||
    (prior.playersRolledMonth?.S ?? "") > month
  ) {
    throw new Error("Club changed during monthly rollover.");
  }
  const manager = { id: club.id, owner: prior.owner.S, week };
  return {
    manager,
    roster:
      prior.playersRolledMonth?.S === month ? undefined : rosterChanges(manager, month, prior),
  };
}

function rosterChanges(club: Manager, month: string, prior: Row) {
  const { week } = club;
  const departing = new Set<string>();
  const writes: Array<TransactWriteItem> = [];
  const now = valueOf(new Date().toISOString());
  const managerFields: Row = { playersRolledMonth: valueOf(month), updatedAt: now };
  const matchVersion = (player: Version) => {
    if (player.managerProfileId !== club.id) {
      throw new Error("Player belongs to another club.");
    }
    return {
      TableName: table("Player"),
      Key: key(player.id),
      ConditionExpression: "managerProfileId = :club AND #owner = :owner AND updatedAt = :version",
      ExpressionAttributeNames: { "#owner": "owner" },
      ExpressionAttributeValues: {
        ":club": valueOf(club.id),
        ":owner": valueOf(checkedOwner(club.id, player.owner)),
        ":version": valueOf(player.updatedAt),
      },
    };
  };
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
    schedule(schedule: BookingIdentity, expiresAt: number, participants?: Array<string>) {
      const fields: Row = { updatedAt: now, expiresAt: valueOf(expiresAt) };
      if (participants) {
        fields.participantIds = { L: participants.map(valueOf) };
        managerFields.trainingRevision = valueOf(crypto.randomUUID());
      }
      writes.push(scheduleChange(club, schedule, fields));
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

function scheduleChange(manager: Manager, identity: BookingIdentity, fields: Row) {
  const check = bookingCheck(manager, identity);
  const update = fieldsForUpdate(fields);
  return {
    Update: {
      ...check,
      ...update,
      ExpressionAttributeNames: {
        ...check.ExpressionAttributeNames,
        ...update.ExpressionAttributeNames,
      },
      ExpressionAttributeValues: {
        ...check.ExpressionAttributeValues,
        ...update.ExpressionAttributeValues,
      },
    },
  };
}

export async function currentBooking<T extends Schedule>(manager: Manager, row: T) {
  if (row.managerProfileId !== manager.id || row.weekNumber !== manager.week) {
    throw new Error(staleTraining);
  }
  const identity = await indexedBooking(manager, row);
  if (!identity) {
    throw new Error(staleTraining);
  }
  return { ...row, ...identity };
}

export async function backfillScheduleExpiry(
  row: Schedule & { cleanupStartedAt?: unknown },
  expiresAt: number,
) {
  if (row.cleanupStartedAt) {
    return;
  }
  const { managerProfileId: id, weekNumber: week } = row;
  if (
    typeof id !== "string" ||
    !id ||
    typeof week !== "number" ||
    !Number.isSafeInteger(week) ||
    week < 1
  ) {
    throw new Error(staleTraining);
  }
  const manager = { id, week, owner: id };
  const identity = await indexedBooking(manager, row);
  if (identity) {
    await commit([
      scheduleChange(manager, identity, {
        updatedAt: valueOf(new Date().toISOString()),
        expiresAt: valueOf(expiresAt),
      }),
    ]);
  }
}

// Never delete a booking by index key alone. The week may have advanced
// between pages, or the indexed copy may have been replaced or removed.
export async function removeObsoleteBooking(
  manager: Manager,
  row: Schedule,
  direction: "lt" | "gt",
) {
  const { id, week } = manager;
  const targetWeek = row.weekNumber;
  if (
    row.managerProfileId !== id ||
    typeof targetWeek !== "number" ||
    !Number.isSafeInteger(targetWeek) ||
    targetWeek < 1 ||
    (direction === "lt"
      ? targetWeek >= week
      : targetWeek <= week || !row.id.startsWith("weekly-" + id + "-" + targetWeek + "-"))
  ) {
    throw new Error(staleTraining);
  }
  const target = { ...manager, week: targetWeek };
  const identity = await indexedBooking(target, row);
  if (!identity) {
    return;
  }
  await commit([
    guardDeletion(id),
    {
      ConditionCheck: {
        TableName: table("ManagerProfile"),
        Key: key(id),
        ConditionExpression:
          "#owner = :owner AND " +
          (week === 1
            ? "(attribute_not_exists(currentWeek) OR currentWeek = :week)"
            : "currentWeek = :week"),
        ExpressionAttributeNames: { "#owner": "owner" },
        ExpressionAttributeValues: {
          ":owner": valueOf(checkedOwner(id, manager.owner)),
          ":week": valueOf(week),
        },
      },
    },
    { Delete: bookingCheck(target, identity) },
  ]);
}
