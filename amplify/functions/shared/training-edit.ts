import type { TransactWriteItem } from "@aws-sdk/client-dynamodb";
import {
  TrainingScheduleEntrySchema,
  BUILTIN_TRAINING_OPTIONS,
  TacticalUnitsSchema,
  tacticalPositions,
  builtinDrill,
  activeTrainingRemovalLock,
  releasedTrainingDay,
  resolveTrainingLanes,
  findEntryOccupyingCell,
  coversTrainingDay,
  trainingLaneMask,
  trainingSlotsOverlap,
  DAYS_PER_TRAINING_WEEK,
  finishedDisplacedDrill,
  trainingWeekOutdated,
  nextTrainingEntries,
  nextTrainingLayout,
  nextTrainingWeekStart,
  readTrainingPlan,
  trainingCellKey,
  reviewedSeed,
  getGmtDayInfo,
  sharesTrainingDay,
  trainingDayWarning,
} from "@rugbyteam-manager/schemas";
import type { TrainingScheduleEntry, NextTrainingPlan } from "@rugbyteam-manager/schemas";
import { commit, guardDeletion, key, read, table, valueOf } from "./onboarding-store";
import { isTrainingOwner, participantOwners } from "./training-ownership";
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
  settledTrainingDate: z.iso.date().nullish(),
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

async function validateTraining(
  manager: TrainingManager,
  entry: TrainingScheduleEntry,
  prior?: TrainingScheduleEntry,
) {
  const checks: Array<TransactWriteItem> = [];
  const drill = builtinDrill(entry.trainingOptionId);
  // Previously accepted bookings may exceed a reduced cap. Permit only
  // strict removals while still above it, never replacements or additions.
  const onlyRemoving =
    prior &&
    entry.participantIds.length < prior.participantIds.length &&
    entry.participantIds.every((id) => prior.participantIds.includes(id));
  const fits = (limit: number) => entry.participantIds.length <= limit || onlyRemoving;
  let activeOnly: boolean;
  let units = drill?.tacticalUnits;
  if (drill) {
    activeOnly = drill.eligible === "active";
    if (
      drill.name !== entry.exerciseName ||
      drill.durationDays !== (entry.originalDurationDays ?? entry.durationDays) ||
      drill.trainingLanes !== entry.trainingLanes ||
      !fits(drill.maxParticipants)
    ) {
      throw new Error("The exercise does not match the selected training option.");
    }
  } else {
    const row = await read("TrainingOption", entry.trainingOptionId);
    if (
      !row ||
      row.managerProfileId?.S !== manager.id ||
      !isTrainingOwner(manager.id, row.owner?.S) ||
      row.isActive?.BOOL === false ||
      !row.updatedAt?.S ||
      row.name?.S !== entry.exerciseName ||
      Number(row.durationDays?.N) !== (entry.originalDurationDays ?? entry.durationDays) ||
      Number(row.trainingLanes?.N) !== entry.trainingLanes
    ) {
      throw new Error("This training option is unavailable. Please reload.");
    }
    const capacity = Number(row.maxParticipants?.N);
    const seed = reviewedSeed({
      name: entry.exerciseName,
      description: row.description?.S,
      eligible: row.eligible?.S,
      level: row.level?.S,
      durationDays: entry.originalDurationDays ?? entry.durationDays,
      trainingLanes: entry.trainingLanes,
      maxParticipants: capacity,
      createdAt: row.createdAt?.S,
      updatedAt: row.updatedAt?.S,
    });
    if (!fits(seed?.maxParticipants ?? capacity)) {
      throw new Error("This training option is unavailable. Please reload.");
    }
    activeOnly = row.eligible?.S === "active";
    units =
      row.tacticalUnits && !row.tacticalUnits.NULL
        ? TacticalUnitsSchema.parse(row.tacticalUnits.L?.map((v) => v.S))
        : BUILTIN_TRAINING_OPTIONS.find((opt) => opt.name === entry.exerciseName)?.tacticalUnits;
    checks.push({
      ConditionCheck: {
        TableName: table("TrainingOption"),
        Key: key(entry.trainingOptionId),
        ConditionExpression:
          "managerProfileId = :club AND #owner = :owner AND updatedAt = :version",
        ExpressionAttributeNames: { "#owner": "owner" },
        ExpressionAttributeValues: {
          ":club": valueOf(manager.id),
          ":owner": row.owner,
          ":version": row.updatedAt,
        },
      },
    });
  }
  const values: Row = { ":club": valueOf(manager.id) };
  if (activeOnly) {
    values[":active"] = valueOf("active");
  }
  const squadValues = { ...values };
  let positionCheck = "";
  if (units && !units.includes("All")) {
    const positions = Array.from(tacticalPositions(units), (slot) => {
      const token = ":slot" + slot;
      values[token] = valueOf(slot);
      return token;
    });
    values[":custom"] = { BOOL: false };
    // Mirror trainingPosition while the participant change commits. An unpositioned
    // custom player can train with any unit, including from the bench.
    values[":active"] = valueOf("active");
    values[":first"] = valueOf(1);
    values[":last"] = valueOf(15);
    values[":empty"] = valueOf(null);
    const starter = "(#status = :active AND lineupSlot BETWEEN :first AND :last)";
    const allowed = "(" + positions.join(", ") + ")";
    const custom =
      "(templateApplied = :custom OR attribute_not_exists(templatePosition) OR templatePosition = :empty)";
    positionCheck = ` AND ((${starter} AND lineupSlot IN ${allowed}) OR (NOT ${starter} AND (${custom} OR templatePosition IN ${allowed})))`;
  }
  const owners = await participantOwners(manager.id, entry.participantIds);
  for (const id of entry.participantIds) {
    // A lineup change must not prevent removing another participant. The
    // booking version guards the list of previously accepted participants.
    const tacticalCheck = prior?.participantIds.includes(id) ? "" : positionCheck;
    checks.push({
      ConditionCheck: {
        TableName: table("Player"),
        Key: key(id),
        ConditionExpression:
          "managerProfileId = :club AND #owner = :owner" +
          (activeOnly ? " AND #status = :active" : "") +
          tacticalCheck,
        ExpressionAttributeNames:
          activeOnly || tacticalCheck
            ? { "#owner": "owner", "#status": "status" }
            : { "#owner": "owner" },
        ExpressionAttributeValues: {
          ...(tacticalCheck ? values : squadValues),
          ":owner": valueOf(owners.get(id)),
        },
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
    ...(request.settledTrainingDate ? [request.settledTrainingDate] : []),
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
        ...(prior.legacyCopy && { ":owner": valueOf(manager.owner) }),
        ":players": { L: ids.map(valueOf) },
        ":at": valueOf(at),
      },
    },
  };
}

// A repeat retains its current booking ID even when moved. A deliberate
// next-week reservation has its own ID and cannot be displaced by a multi-day drill.
function checkExplicitBookings(
  week: ReadonlyArray<TrainingScheduleEntry>,
  next: ReadonlyArray<TrainingScheduleEntry>,
  entry: TrainingScheduleEntry,
) {
  if (
    entry.durationDays > 1 &&
    next.some((row) => !week.some((live) => live.id === row.id) && trainingSlotsOverlap(row, entry))
  ) {
    throw new Error("One or more training slots are occupied next week. Please reload.");
  }
}

// The same guarded manager revision owns both the active week and its
// overrides. Never write a future change to a live schedule or its journals.
async function planChange(
  manager: TrainingManager,
  week: Array<Booking>,
  request: Request,
  id: string,
  ids: Array<string>,
  revision: string,
  items: Array<TransactWriteItem>,
) {
  const now = new Date();
  const through = releasedTrainingDay(now, manager.processed, week);
  const weekStart = nextTrainingWeekStart(now);
  const plan: NextTrainingPlan = readTrainingPlan(manager.nextPlan) ?? { weekStart, changes: {} };
  if (
    !manager.processed ||
    request.settledTrainingDate !== manager.processed ||
    through === 0 ||
    plan.weekStart !== weekStart
  ) {
    throw new Error(staleTraining);
  }
  // Reserve the entire next-week footprint now. Only the rolling view is
  // clipped to the released days. Later deletion must not undo a relocation.
  const layout = nextTrainingLayout(week, plan, DAYS_PER_TRAINING_WEEK);
  const today = getGmtDayInfo(now).dayOfWeek;
  const releasedToday = today === through;
  const live = week.find((row) => row.id === id && releasedToday && coversTrainingDay(row, today));
  function clearLanes(entry: TrainingScheduleEntry) {
    if (!releasedToday || !coversTrainingDay(entry, today)) {
      return;
    }
    plan.clearedLanes ??= {};
    plan.clearedLanes[today] = (plan.clearedLanes[today] ?? 0) | trainingLaneMask(entry, today);
  }
  delete plan.lastDisplacements;
  const moved = new Set<string>();
  function freeze(result: ReturnType<typeof nextTrainingLayout>) {
    const affected = new Set<string>();
    for (const { source } of result.displacements) {
      if (!affected.has(source.id)) {
        plan.changes[trainingCellKey(source)] = null;
        moved.add(source.id);
        affected.add(source.id);
      }
    }
    for (const remaining of result.entries) {
      if (affected.has(remaining.id)) {
        plan.changes[trainingCellKey(remaining)] = remaining;
      }
    }
    if (affected.size) {
      plan.expandingIds = plan.expandingIds?.filter((key) => !affected.has(key));
    }
  }
  freeze(layout);
  // A finished drill may have lost its entire repeat while some of today's
  // overlays are still visible. Dismissing those must not delete its successor.
  const repeat = layout.entries.find((slot) => slot.id === id);
  const overlayOnly =
    request.kind === "remove" &&
    !repeat &&
    live &&
    live.daysCompleted >= live.durationDays &&
    (trainingLaneMask(live, today) & ~(plan.clearedLanes?.[today] ?? 0)) !== 0;
  const prior = overlayOnly ? live : repeat;
  if (
    request.kind === "create"
      ? request.weekNumber !== manager.week + 1
      : !prior || prior.updatedAt !== request.expectedUpdatedAt
  ) {
    throw new Error(staleTraining);
  }
  const slot = request.kind === "create" ? request : prior;
  if (!slot || slot.startDay > through) {
    throw new Error(staleTraining);
  }
  const at = new Date(
    Math.max(now.getTime(), prior?.updatedAt ? Date.parse(prior.updatedAt) + 1 : 0),
  ).toISOString();
  const key = trainingCellKey(slot);
  if (request.kind === "remove") {
    if (!overlayOnly) {
      plan.changes[key] = null;
    }
    if (prior) {
      clearLanes(prior);
    }
    if (live) {
      clearLanes(live);
    }
    plan.expandingIds = plan.expandingIds?.filter((keyId) => keyId !== id);
  } else {
    const entry = TrainingScheduleEntrySchema.parse({
      ...slot,
      // A prior reservation may have moved away from its original key.
      id: request.kind === "create" && repeat ? id + "-" + revision : id,
      updatedAt: at,
      participantIds: ids,
    });
    if (request.kind === "create") {
      checkExplicitBookings(week, layout.entries, entry);
      const occupying = findEntryOccupyingCell(layout.entries, entry.startDay, entry.laneIndex);
      const source = week.find((row) => row.id === occupying?.id);
      const overlay =
        releasedToday &&
        entry.startDay === today &&
        source &&
        (trainingLaneMask(source, today) & (1 << entry.laneIndex)) !== 0 &&
        !((plan.clearedLanes?.[today] ?? 0) & (1 << entry.laneIndex));
      if (occupying && !overlay) {
        throw new Error("One or more training slots are occupied. Please reload.");
      }
      const result = resolveTrainingLanes(layout.entries, [entry], DAYS_PER_TRAINING_WEEK, true);
      freeze(result);
      if (result.displacements.length) {
        plan.lastDisplacements = result.displacements.map(({ source, day, by, remaining }) => ({
          revision,
          source: source.id,
          name: source.exerciseName,
          day,
          endDay: source.startDay + source.durationDays - 1,
          mask: remaining ? trainingLaneMask(remaining, day) : 0,
          by: by.exerciseName,
        }));
      }
      clearLanes(entry);
      if (entry.durationDays > 1) {
        plan.expandingIds = [...(plan.expandingIds ?? []), entry.id];
      }
    }
    plan.changes[key] = entry;
    items.push(...(await validateTraining(manager, entry, prior)));
  }
  // An edit can also change where other drills will fit at rollover.
  const resolved = nextTrainingEntries(week, plan);
  for (const [index, entry] of resolved.entries()) {
    checkBooking(resolved.slice(0, index), entry);
  }
  for (const source of week) {
    if (source.id === id || moved.has(source.id) || source.startDay <= through) {
      items.push({ ConditionCheck: bookingCheck(manager, source) });
    }
  }
  items.push(
    changeWeek(
      manager,
      revision,
      week.map((row) => row.id),
      at,
      {
        plan: {
          raw: JSON.stringify(plan),
          settledDate: manager.processed,
        },
      },
    ),
  );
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
  if (!manager || manager.id !== club || identity.sub !== club) {
    throw new Error("Not authorized to edit this training schedule.");
  }
  const id =
    request.kind === "create"
      ? ["user", club, request.weekNumber, request.startDay, request.laneIndex].join("-")
      : request.trainingScheduleId;
  const ids = request.kind === "remove" ? [] : participants(request.participantIds);
  const revision = await revisionFor(request, id, ids);
  async function confirmed(current: TrainingManager | undefined) {
    if (current?.revision !== revision || current.id !== club) {
      return false;
    }
    // A next-week revision hashes the settled date, prior revision and
    // complete edit. No active booking is written for this path.
    if (request.settledTrainingDate) {
      return !!current.nextPlan;
    }
    const row = await read("TrainingSchedule", id);
    if (request.kind === "remove") {
      return !row;
    }
    return (
      row?.managerProfileId?.S === club &&
      isTrainingOwner(club, row.owner?.S) &&
      Number(row.weekNumber?.N) === current.week &&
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
  const now = new Date();
  const editDay = getGmtDayInfo(now);
  // Monday's clock can advance before the weekly transaction. Never treat
  // last week's rows as future bookings during that interval.
  const week = await loadWeek(client, manager);
  if (trainingWeekOutdated(now, manager.weekStart, manager.processed, week)) {
    throw new Error(staleTraining);
  }
  const prior = week.find((s) => s.id === id);
  const others = week.filter((s) => s.id !== id);
  const items: Array<TransactWriteItem> = [guardDeletion(club)];
  if (request.settledTrainingDate) {
    await planChange(manager, week, request, id, ids, revision, items);
  } else {
    const at = new Date(
      Math.max(Date.now(), prior ? Date.parse(prior.updatedAt) + 1 : 0),
    ).toISOString();
    if (request.kind === "create") {
      if (prior || request.weekNumber !== manager.week) {
        throw new Error(staleTraining);
      }
    } else if (
      !prior ||
      finishedDisplacedDrill(prior) ||
      prior.updatedAt !== request.expectedUpdatedAt
    ) {
      throw new Error(staleTraining);
    }
    const today = editDay.dayOfWeek;
    // At midnight the old day closes even if settlement is still pending.
    // Only the next-week path may change a repeat once its day is released.
    const released = releasedTrainingDay(now, manager.processed, week);
    if (request.kind === "remove") {
      if (!prior || !cleanup) {
        throw new Error(staleTraining);
      }
      const lock = activeTrainingRemovalLock(prior, today, released);
      if (lock === "past") {
        throw new Error(staleTraining);
      }
      if (lock === "active") {
        throw new Error(
          "This drill is locked until today's training has been confirmed after 16:00 GMT.",
        );
      }
      items.push({ Delete: bookingCheck(manager, prior) }, ...(await cleanup(manager, id)));
    } else {
      const slot = request.kind === "create" ? request : prior;
      if (!slot || slot.startDay + slot.durationDays <= today) {
        throw new Error(staleTraining);
      }
      const warning = trainingDayWarning(slot.startDay, slot.durationDays, today);
      if (warning) {
        throw new Error(request.kind === "create" ? warning : "Today's training slots are locked.");
      }
      const entry = TrainingScheduleEntrySchema.parse({
        ...slot,
        id,
        participantIds: ids,
      });
      checkBooking(
        others.filter((other) => !finishedDisplacedDrill(other)),
        entry,
      );
      if (manager.nextPlan) {
        // A later booking for this week must also fit when inherited on Monday.
        const plan = readTrainingPlan(manager.nextPlan);
        if (request.kind === "create") {
          checkExplicitBookings(week, nextTrainingEntries(week, plan), entry);
        }
        const next = nextTrainingEntries([...others, entry], plan);
        for (const [index, slot] of next.entries()) {
          checkBooking(next.slice(0, index), slot);
        }
      }
      items.push(...(await validateTraining(manager, entry, prior)));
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
    items.push(
      changeWeek(manager, revision, keys, at, {
        ended: request.kind === "remove" && prior ? [prior] : [],
      }),
    );
  }
  // Reads and cleanup preparation can cross midnight. Never commit an
  // edit against yesterday's locks. Confirmed retries return above.
  if (getGmtDayInfo().gmtDateStr !== editDay.gmtDateStr) {
    throw new Error(staleTraining);
  }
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
