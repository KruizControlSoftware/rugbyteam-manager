import type { TransactWriteItem } from "@aws-sdk/client-dynamodb";
import type { generateClient } from "aws-amplify/data";
import { z } from "zod";
import {
  TrainingScheduleEntrySchema,
  hasPartialTraining,
  readTrainingCredits,
  trainingSlotsOverlap,
  sharesTrainingDay,
} from "@rugbyteam-manager/schemas";
import type { TrainingScheduleEntry } from "@rugbyteam-manager/schemas";
import type { Schema } from "../../data/resource";
import { listAllPages } from "./list-all-pages";
import { fieldsForUpdate, key, notDeleting, read, table, valueOf } from "./onboarding-store";
import type { Row } from "./onboarding-store";
import { isTrainingOwner, staleTraining } from "./training-ownership";

export { staleTraining };

export type DataClient = ReturnType<typeof generateClient<Schema>>;

export function trainingManager(row: Row | undefined) {
  const id = row?.id?.S;
  const owner = row?.owner?.S;
  if (
    !id ||
    !isTrainingOwner(id, owner) ||
    !row.isSquadInitialized?.BOOL ||
    row.deletionDate?.S ||
    row.deletionStartedAt?.S
  ) {
    return;
  }
  return {
    id,
    owner,
    week: Number(row.currentWeek?.N ?? 1),
    processed: row.lastProcessedGmtDate?.S,
    pendingCredits: row.pendingTrainingCredits?.S,
    nextPlan: row.nextTrainingPlan?.S,
    weekStart: row.lastTrainingWeekStart?.S,
    revision: row.trainingRevision?.S ?? "initial",
    ids: row.trainingScheduleIds?.L?.map((attr) => z.string().min(1).parse(attr.S)),
  };
}
export type TrainingManager = NonNullable<ReturnType<typeof trainingManager>>;

export function participants(raw: unknown) {
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      throw new Error("Training participant data is not valid JSON.");
    }
  }
  const values = z.array(z.string().min(1)).max(35).safeParse(raw);
  if (!values.success || values.data.length !== new Set(values.data).size) {
    throw new Error("Please select each training participant only once.");
  }
  return values.data;
}

export async function readBooking(manager: TrainingManager, id: string) {
  return parseBooking(manager, id, await read("TrainingSchedule", id));
}

type BookingManager = Pick<TrainingManager, "id" | "week" | "owner">;

function bookingIdentity(manager: BookingManager, id: string, row: Row) {
  // The old weekly job omitted owner. Only accept that specific key form,
  // and still verify the manager link and week on the record and in the write.
  const legacyCopy = !row.owner && id.startsWith("weekly-" + manager.id + "-" + manager.week + "-");
  if (
    row.id?.S !== id ||
    row.managerProfileId?.S !== manager.id ||
    (!legacyCopy && !isTrainingOwner(manager.id, row.owner?.S)) ||
    Number(row.weekNumber?.N) !== manager.week ||
    row.cleanupStartedAt?.S
  ) {
    throw new Error(staleTraining);
  }
  return {
    id,
    legacyCopy,
    owner: row.owner?.S ?? manager.owner,
    updatedAt: z.string().min(1).parse(row.updatedAt?.S),
  };
}

export function parseBooking(manager: TrainingManager, id: string, row: Row | undefined) {
  if (!row) {
    throw new Error(staleTraining);
  }
  const identity = bookingIdentity(manager, id, row);
  const parsed = TrainingScheduleEntrySchema.parse({
    id,
    managerProfileId: manager.id,
    weekNumber: manager.week,
    exerciseName: row.exerciseName?.S,
    trainingOptionId: row.trainingOptionId?.S,
    startDay: Number(row.startDay?.N),
    laneIndex: Number(row.laneIndex?.N),
    durationDays: Number(row.durationDays?.N),
    laneMasks: row.laneMasks?.S,
    originalStartDay: row.originalStartDay?.N ? Number(row.originalStartDay.N) : undefined,
    originalDurationDays: row.originalDurationDays?.N
      ? Number(row.originalDurationDays.N)
      : undefined,
    trainingLanes: Number(row.trainingLanes?.N),
    daysCompleted: Number(row.daysCompleted?.N ?? 0),
    status: row.status?.S,
    participantIds: participants(row.participantIds?.L?.map((v) => v.S) ?? row.participantIds?.S),
  });
  return {
    ...parsed,
    ...identity,
    cleanupStartedAt: null,
  };
}
export type Booking = Awaited<ReturnType<typeof readBooking>>;

// The bounded list of keys is private and changes atomically with the week. After
// the first edit even a severely delayed secondary index cannot hide a booking.
export async function loadWeek(client: DataClient, manager: TrainingManager) {
  let ids = manager.ids;
  if (!ids) {
    if (manager.revision !== "initial") {
      throw new Error(staleTraining);
    }
    const legacy = await listAllPages(
      (nextToken) =>
        client.models.TrainingSchedule.listTrainingSchedulesByManagerAndWeek({
          managerProfileId: manager.id,
          weekNumber: { eq: manager.week },
          nextToken,
        }),
      "Could not load the training week.",
    );
    ids = legacy.filter((s) => !s.cleanupStartedAt).map((s) => s.id);
  }
  return Promise.all(ids.map((id) => readBooking(manager, id)));
}

export function checkBooking(
  others: ReadonlyArray<TrainingScheduleEntry>,
  entry: TrainingScheduleEntry,
) {
  if (others.some((other) => trainingSlotsOverlap(entry, other))) {
    throw new Error("One or more training slots are occupied. Please reload.");
  }
  if (
    others.some(
      (other) =>
        sharesTrainingDay(entry, other) &&
        entry.participantIds.some((id) => other.participantIds.includes(id)),
    )
  ) {
    throw new Error("A player is already training on one of these days. Please reload.");
  }
}

export function changeWeek(
  manager: TrainingManager,
  revision: string,
  ids: Array<string>,
  at: string,
  {
    weekStart,
    advance,
    plan,
    ended = [],
  }: {
    weekStart?: string;
    advance?: boolean;
    plan?: { raw: string; settledDate: string };
    ended?: ReadonlyArray<Booking>;
  } = {},
): TransactWriteItem {
  const fields: Row = {
    trainingRevision: valueOf(revision),
    trainingScheduleIds: { L: ids.map(valueOf) },
    updatedAt: valueOf(at),
  };
  if (weekStart) {
    fields.lastTrainingWeekStart = valueOf(weekStart);
  }
  if (plan || (advance && manager.nextPlan)) {
    fields.nextTrainingPlan = valueOf(plan?.raw);
  }
  if (advance) {
    fields.currentWeek = valueOf(manager.week + 1);
    fields.currentTrainingDay = valueOf(1);
  }
  const credits = ended.filter(hasPartialTraining).map((entry) => ({
    dueFrom: weekStart ?? at.slice(0, 10),
    entry: TrainingScheduleEntrySchema.parse(entry),
  }));
  if (credits.length) {
    fields.pendingTrainingCredits = valueOf(
      JSON.stringify([...readTrainingCredits(manager.pendingCredits), ...credits]),
    );
  }
  const update = fieldsForUpdate(fields);
  // A concurrent settlement can consume credits without changing the schedule revision.
  if (credits.length && manager.pendingCredits) {
    update.ExpressionAttributeValues[":credits"] = valueOf(manager.pendingCredits);
  }
  if (plan) {
    update.ExpressionAttributeValues[":settled"] = valueOf(plan.settledDate);
  }
  const first = manager.revision === "initial";
  if (!first) {
    update.ExpressionAttributeValues[":prior"] = valueOf(manager.revision);
  }
  return {
    Update: {
      ...update,
      TableName: table("ManagerProfile"),
      Key: key(manager.id),
      ConditionExpression:
        "#owner = :owner AND isSquadInitialized = :yes AND " +
        notDeleting +
        " AND (attribute_not_exists(deletionStartedAt) OR attribute_type(deletionStartedAt, :nullType)) AND " +
        (manager.week === 1
          ? "(attribute_not_exists(currentWeek) OR currentWeek = :week)"
          : "currentWeek = :week") +
        " AND " +
        (first
          ? "(attribute_not_exists(trainingRevision) OR attribute_type(trainingRevision, :nullType))"
          : "trainingRevision = :prior") +
        (plan ? " AND lastProcessedGmtDate = :settled" : "") +
        (credits.length
          ? manager.pendingCredits
            ? " AND pendingTrainingCredits = :credits"
            : " AND (attribute_not_exists(pendingTrainingCredits) OR attribute_type(pendingTrainingCredits, :nullType))"
          : ""),
      ExpressionAttributeNames: { ...update.ExpressionAttributeNames, "#owner": "owner" },
      ExpressionAttributeValues: {
        ...update.ExpressionAttributeValues,
        ":owner": valueOf(manager.owner),
        ":yes": valueOf(true),
        ":nullType": valueOf("NULL"),
        ":week": valueOf(manager.week),
      },
    },
  };
}

export function bookingCheck(
  manager: Pick<TrainingManager, "id" | "week">,
  row: ReturnType<typeof bookingIdentity>,
) {
  const owner = row.legacyCopy ? "attribute_not_exists(#owner)" : "#owner = :owner";
  return {
    TableName: table("TrainingSchedule"),
    Key: key(row.id),
    ConditionExpression:
      "managerProfileId = :club AND " +
      owner +
      " AND weekNumber = :week AND updatedAt = :version AND attribute_not_exists(cleanupStartedAt)",
    ExpressionAttributeNames: { "#owner": "owner" },
    ExpressionAttributeValues: {
      ":club": valueOf(manager.id),
      ...(!row.legacyCopy && { ":owner": valueOf(row.owner) }),
      ":week": valueOf(manager.week),
      ":version": valueOf(row.updatedAt),
    },
  };
}

// AppSync may shorten the owner. Load just the original identity fields for
// callers that already have a versioned booking from the index.
function readBookingFields(id: string) {
  return read("TrainingSchedule", id, [
    "id",
    "managerProfileId",
    "weekNumber",
    "owner",
    "updatedAt",
    "cleanupStartedAt",
  ]);
}

export async function indexedBooking(
  manager: BookingManager,
  booking: { id: string; updatedAt: string },
) {
  const row = await readBookingFields(booking.id);
  if (!row) {
    return;
  }
  const identity = bookingIdentity(manager, booking.id, row);
  if (identity.updatedAt !== booking.updatedAt) {
    throw new Error(staleTraining);
  }
  return identity;
}

export async function deleteFutureCopy(
  manager: TrainingManager,
  copy: { id: string; updatedAt: string },
  expectedWeek?: number,
) {
  const row = await readBookingFields(copy.id);
  const week = Number(row?.weekNumber?.N);
  if (
    !row ||
    !Number.isSafeInteger(week) ||
    week <= manager.week ||
    (expectedWeek !== undefined && week !== expectedWeek) ||
    !copy.id.startsWith(`weekly-${manager.id}-${week}-`) ||
    copy.updatedAt !== row.updatedAt?.S
  ) {
    throw new Error(staleTraining);
  }
  const future = { ...manager, week };
  return { Delete: bookingCheck(future, bookingIdentity(future, copy.id, row)) };
}

export function putBooking(
  manager: TrainingManager,
  entry: TrainingScheduleEntry,
  at: string,
): TransactWriteItem {
  return {
    Put: {
      TableName: table("TrainingSchedule"),
      ConditionExpression: "attribute_not_exists(id)",
      Item: {
        ...key(entry.id),
        managerProfileId: valueOf(manager.id),
        owner: valueOf(manager.owner),
        trainingSchedulePartition: valueOf("GLOBAL"),
        __typename: valueOf("TrainingSchedule"),
        trainingOptionId: valueOf(entry.trainingOptionId),
        exerciseName: valueOf(entry.exerciseName),
        weekNumber: valueOf(entry.weekNumber),
        startDay: valueOf(entry.startDay),
        laneIndex: valueOf(entry.laneIndex),
        durationDays: valueOf(entry.durationDays),
        ...(entry.laneMasks && { laneMasks: valueOf(entry.laneMasks) }),
        ...(entry.originalStartDay && { originalStartDay: valueOf(entry.originalStartDay) }),
        ...(entry.originalDurationDays && {
          originalDurationDays: valueOf(entry.originalDurationDays),
        }),
        trainingLanes: valueOf(entry.trainingLanes),
        participantIds: { L: entry.participantIds.map(valueOf) },
        daysCompleted: valueOf(0),
        status: valueOf("scheduled"),
        createdAt: valueOf(at),
        updatedAt: valueOf(at),
        expiresAt: valueOf(Math.floor(Date.now() / 1000) + 90 * 86_400),
      },
    },
  };
}
