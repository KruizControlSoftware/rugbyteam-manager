import type { TransactWriteItem } from "@aws-sdk/client-dynamodb";
import {
  TrainingScheduleEntrySchema,
  builtinDrill,
  getGmtDayInfo,
  sharesTrainingDay,
} from "@rugbyteam-manager/schemas";
import type { TrainingScheduleEntry } from "@rugbyteam-manager/schemas";
import { commit, guardDeletion, key, read, table, valueOf } from "./onboarding-store";
import {
  bookingCheck,
  changeWeek,
  checkBooking,
  loadWeek,
  participants,
  putBooking,
  staleTraining,
  trainingManager,
} from "./training-week";
import { z } from "zod";
import type { Row } from "./onboarding-store";
import type { Booking, DataClient, TrainingManager } from "./training-week";

const base = z.object({
  managerProfileId: z.string().min(1),
  expectedRevision: z.string().min(1).max(64),
});
const target = base.extend({
  trainingScheduleId: z.string().min(1),
  expectedUpdatedAt: z.string().min(1),
});
const requestSchema = z.discriminatedUnion("kind", [
  base.extend({
    kind: z.literal("create"),
    weekNumber: z.number().int().positive(),
    startDay: z.number().int(),
    laneIndex: z.number().int(),
    trainingOptionId: z.string().min(1),
    exerciseName: z.string().min(1),
    durationDays: z.number().int(),
    trainingLanes: z.number().int(),
    participantIds: z.unknown(),
  }),
  target.extend({ kind: z.literal("participants"), participantIds: z.unknown() }),
  target.extend({ kind: z.literal("remove") }),
]);
type Request = z.infer<typeof requestSchema>;

async function validateTraining(manager: TrainingManager, entry: TrainingScheduleEntry) {
  const checks: Array<TransactWriteItem> = [];
  const drill = builtinDrill(entry.trainingOptionId);
  let activeOnly: boolean;
  if (drill) {
    activeOnly = drill.eligible === "active";
    if (
      drill.name !== entry.exerciseName ||
      drill.durationDays !== entry.durationDays ||
      drill.trainingLanes !== entry.trainingLanes ||
      entry.participantIds.length > drill.maxParticipants
    ) {
      throw new Error("The exercise does not match the selected training option.");
    }
  } else {
    const row = await read("TrainingOption", entry.trainingOptionId);
    if (
      !row ||
      row.managerProfileId?.S !== manager.id ||
      row.owner?.S !== manager.owner ||
      row.isActive?.BOOL === false ||
      !row.updatedAt?.S ||
      row.name?.S !== entry.exerciseName ||
      Number(row.durationDays?.N) !== entry.durationDays ||
      Number(row.trainingLanes?.N) !== entry.trainingLanes ||
      !(entry.participantIds.length <= Number(row.maxParticipants?.N))
    ) {
      throw new Error("This training option is unavailable. Please reload.");
    }
    activeOnly = row.eligible?.S === "active";
    checks.push({
      ConditionCheck: {
        TableName: table("TrainingOption"),
        Key: key(entry.trainingOptionId),
        ConditionExpression:
          "managerProfileId = :club AND #owner = :owner AND updatedAt = :version",
        ExpressionAttributeNames: { "#owner": "owner" },
        ExpressionAttributeValues: {
          ":club": valueOf(manager.id),
          ":owner": valueOf(manager.owner),
          ":version": row.updatedAt,
        },
      },
    });
  }
  const values: Row = { ":club": valueOf(manager.id), ":owner": valueOf(manager.owner) };
  if (activeOnly) {
    values[":active"] = valueOf("active");
  }
  for (const id of entry.participantIds) {
    checks.push({
      ConditionCheck: {
        TableName: table("Player"),
        Key: key(id),
        ConditionExpression:
          "managerProfileId = :club AND #owner = :owner" +
          (activeOnly ? " AND #status = :active" : ""),
        ExpressionAttributeNames: activeOnly
          ? { "#owner": "owner", "#status": "status" }
          : { "#owner": "owner" },
        ExpressionAttributeValues: values,
      },
    });
  }
  return checks;
}

// Bind a retry to the exact operation, including the version seen by the caller.
// Removing and replacing the same drill never brings back an old revision.
async function revisionFor(request: Request, id: string, ids: Array<string>) {
  const details =
    request.kind === "create"
      ? [
          request.trainingOptionId,
          request.exerciseName,
          request.durationDays,
          request.trainingLanes,
        ]
      : [request.expectedUpdatedAt];
  const payload = JSON.stringify([
    request.managerProfileId,
    request.expectedRevision,
    request.kind,
    id,
    details,
    ids,
  ]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function updateParticipants(
  manager: TrainingManager,
  prior: Booking,
  ids: Array<string>,
  at: string,
): TransactWriteItem {
  const guard = bookingCheck(manager, prior);
  return {
    Update: {
      ...guard,
      UpdateExpression:
        "SET participantIds = :players, updatedAt = :at, #owner = if_not_exists(#owner, :owner)",
      ExpressionAttributeValues: {
        ...guard.ExpressionAttributeValues,
        ":players": { L: ids.map(valueOf) },
        ":at": valueOf(at),
      },
    },
  };
}

export async function editTraining(
  client: DataClient,
  identity: unknown,
  raw: unknown,
  cleanup?: (manager: TrainingManager, id: string) => Promise<Array<TransactWriteItem>>,
) {
  const request = requestSchema.parse(raw);
  if (
    !identity ||
    typeof identity !== "object" ||
    !("sub" in identity) ||
    typeof identity.sub !== "string" ||
    !identity.sub
  ) {
    throw new Error("Unauthorized");
  }
  const club = request.managerProfileId;
  const manager = trainingManager(await read("ManagerProfile", club));
  if (
    !manager ||
    (manager.owner !== identity.sub && !manager.owner.startsWith(identity.sub + "::"))
  ) {
    throw new Error("Not authorized to edit this training schedule.");
  }
  const id =
    request.kind === "create"
      ? ["user", club, request.weekNumber, request.startDay, request.laneIndex].join("-")
      : request.trainingScheduleId;
  const ids = request.kind === "remove" ? [] : participants(request.participantIds);
  const revision = await revisionFor(request, id, ids);
  async function confirmed(current: TrainingManager | undefined) {
    if (current?.revision !== revision || current.owner !== manager?.owner) {
      return false;
    }
    const row = await read("TrainingSchedule", id);
    if (request.kind === "remove") {
      return !row;
    }
    return (
      row?.managerProfileId?.S === club &&
      row.owner?.S === current.owner &&
      !row.cleanupStartedAt?.S &&
      JSON.stringify(row.participantIds?.L?.map((v) => v.S)) === JSON.stringify(ids)
    );
  }
  if (request.expectedRevision !== manager.revision) {
    if (await confirmed(manager)) {
      return true;
    }
    throw new Error(staleTraining);
  }
  const week = await loadWeek(client, manager);
  const prior = week.find((s) => s.id === id);
  const others = week.filter((s) => s.id !== id);
  const items: Array<TransactWriteItem> = [guardDeletion(club)];
  const at = new Date(
    Math.max(Date.now(), prior ? Date.parse(prior.updatedAt) + 1 : 0),
  ).toISOString();
  if (request.kind === "create") {
    if (prior || request.weekNumber !== manager.week) {
      throw new Error(staleTraining);
    }
  } else if (!prior || prior.updatedAt !== request.expectedUpdatedAt) {
    throw new Error(staleTraining);
  }
  const today = getGmtDayInfo().dayOfWeek;
  if (request.kind === "remove") {
    if (!prior || !cleanup || prior.startDay === today) {
      throw new Error("A training drill cannot be removed on its scheduled day.");
    }
    items.push({ Delete: bookingCheck(manager, prior) }, ...(await cleanup(manager, id)));
  } else {
    const entry = TrainingScheduleEntrySchema.parse({
      ...(request.kind === "create" ? request : prior),
      id,
      participantIds: ids,
    });
    if (entry.startDay === today) {
      throw new Error("Today's training slots are locked.");
    }
    checkBooking(others, entry);
    items.push(...(await validateTraining(manager, entry)));
    for (const other of others) {
      if (sharesTrainingDay(entry, other)) {
        items.push({ ConditionCheck: bookingCheck(manager, other) });
      }
    }
    items.push(
      prior ? updateParticipants(manager, prior, ids, at) : putBooking(manager, entry, at),
    );
  }
  const keys = others.map((s) => s.id);
  if (request.kind !== "remove") {
    keys.push(id);
  }
  items.push(changeWeek(manager, revision, keys, at));
  try {
    await commit(items);
  } catch (error) {
    // A timeout may happen after a commit. Never compensate by deleting a row.
    const latest = trainingManager(await read("ManagerProfile", club));
    if (await confirmed(latest)) {
      return true;
    }
    throw new Error("Could not verify the training change. Please reload.", { cause: error });
  }
  return true;
}
