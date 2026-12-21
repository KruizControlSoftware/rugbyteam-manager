import { Amplify } from "aws-amplify";
import { z } from "zod";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { getGmtDayInfo } from "@rugbyteam-manager/schemas";
import { env } from "$amplify/env/delete-training-schedule";
import type { Schema } from "../../data/resource";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();

const dailyPlanSchema = z
  .object({
    playerUpdates: z.array(z.unknown()),
    scheduleUpdates: z.array(z.object({ id: z.string() }).passthrough()),
    profileUpdate: z.unknown(),
  })
  .passthrough();
const weeklyPlanSchema = z
  .object({
    managerProfileId: z.string(),
    weekStartGmt: z.string(),
    nextWeek: z.number(),
    scheduleCreates: z.array(z.object({ id: z.string() }).passthrough()),
  })
  .passthrough();

function parseWithSchema<T>(value: unknown, schema: z.ZodType<T>): T {
  let candidate: unknown = value;
  if (typeof value === "string") {
    try {
      candidate = JSON.parse(value) as unknown;
    } catch {
      throw new Error("A training journal contains invalid JSON and cannot be cleaned safely.");
    }
  }
  const parsed = schema.safeParse(candidate);
  if (!parsed.success) {
    throw new Error("A training journal cannot be cleaned safely because its shape is invalid.");
  }
  return parsed.data;
}

function belongsToUser(owner: unknown, sub: string): boolean {
  return owner === sub || String(owner ?? "").startsWith(`${sub}::`);
}

function isDescendantScheduleId(id: string, rootScheduleId: string): boolean {
  return id === rootScheduleId || id.endsWith(`-${rootScheduleId}`);
}

export const handler: Schema["removeOwnedTrainingSchedule"]["functionHandler"] = async (event) => {
  const identity = event.identity;
  if (!identity || !("sub" in identity) || typeof identity.sub !== "string") {
    throw new Error("Unauthorized");
  }
  const managerProfileId = String(event.arguments.managerProfileId);
  const scheduleId = String(event.arguments.trainingScheduleId);
  const [{ data: profile, errors: profileErrors }, { data: target, errors: targetErrors }] =
    await Promise.all([
      client.models.ManagerProfile.get({ id: managerProfileId }),
      client.models.TrainingSchedule.get({ id: scheduleId }),
    ]);
  if (profileErrors?.length || targetErrors?.length) {
    throw new Error(
      profileErrors?.[0]?.message ?? targetErrors?.[0]?.message ?? "Could not verify the schedule.",
    );
  }
  if (!profile || !belongsToUser(profile.owner, identity.sub)) {
    throw new Error("Not authorized to remove this training schedule.");
  }
  const { data: deletionRun, errors: deletionErrors } = await client.models.ProfileDeletionRun.get({
    id: managerProfileId,
  });
  if (deletionErrors?.length) {
    throw new Error(deletionErrors[0]?.message ?? "Could not verify profile deletion state.");
  }
  if (deletionRun || profile.deletionDate) {
    throw new Error("This manager profile is being deleted.");
  }
  if (
    target &&
    (String(target.managerProfileId) !== managerProfileId ||
      String(target.owner ?? "") !== String(profile.owner ?? ""))
  ) {
    throw new Error("The training schedule does not belong to this manager profile.");
  }
  if (target && Number(target.startDay) === getGmtDayInfo().dayOfWeek) {
    throw new Error("A training drill cannot be removed on the day it is scheduled.");
  }

  // Keep retrying descendant cleanup when a prior invocation deleted the root
  // row before failing on one of its weekly copies.
  const allScheduleIds = new Set<string>(target ? [scheduleId] : []);
  let scheduleToken: string | undefined;
  const seenScheduleTokens = new Set<string>();
  do {
    const page = await client.models.TrainingSchedule.listTrainingSchedulesByManagerAndWeek({
      managerProfileId,
      nextToken: scheduleToken,
    });
    if (page.errors?.length) {
      throw new Error(page.errors[0]?.message ?? "Could not load related training schedules.");
    }
    for (const item of page.data) {
      if (isDescendantScheduleId(String(item.id), scheduleId)) {
        allScheduleIds.add(String(item.id));
      }
    }
    scheduleToken = page.nextToken ?? undefined;
    if (scheduleToken && seenScheduleTokens.has(scheduleToken)) {
      throw new Error("Training schedule query returned a repeated continuation token.");
    }
    if (scheduleToken) {
      seenScheduleTokens.add(scheduleToken);
    }
  } while (scheduleToken);

  // Mark rows before rewriting journals or deleting. A weekly rollover that
  // already holds a stale plan checks this marker both before and after each
  // copy, so it cannot leave a new descendant behind the deletion scan.
  const cleanupStartedAt = new Date().toISOString();
  for (const id of allScheduleIds) {
    const marked = await client.models.TrainingSchedule.update({ id, cleanupStartedAt });
    if (marked.errors?.length) {
      throw new Error(
        marked.errors[0]?.message ?? `Could not mark training schedule ${id} for cleanup.`,
      );
    }
  }

  for (const status of ["planned", "completed"] as const) {
    let dailyToken: string | undefined;
    const seenDailyTokens = new Set<string>();
    do {
      const page = await client.models.DailySettlement.listDailySettlementsByManagerAndStatus({
        managerProfileId,
        status,
        nextToken: dailyToken,
      });
      if (page.errors?.length) {
        throw new Error(page.errors[0]?.message ?? "Could not load daily settlement journals.");
      }
      for (const journal of page.data) {
        const parsed = parseWithSchema(journal.plan, dailyPlanSchema);
        const scheduleUpdates = parsed.scheduleUpdates.filter(
          (update) => !isDescendantScheduleId(update.id, scheduleId),
        );
        if (scheduleUpdates.length === parsed.scheduleUpdates.length) {
          continue;
        }
        const updated = await client.models.DailySettlement.update({
          id: String(journal.id),
          plan: JSON.stringify({ ...parsed, scheduleUpdates }),
        });
        if (updated.errors?.length) {
          throw new Error(
            updated.errors[0]?.message ?? `Could not clean daily settlement ${String(journal.id)}.`,
          );
        }
      }
      dailyToken = page.nextToken ?? undefined;
      if (dailyToken && seenDailyTokens.has(dailyToken)) {
        throw new Error("Daily journal query returned a repeated continuation token.");
      }
      if (dailyToken) {
        seenDailyTokens.add(dailyToken);
      }
    } while (dailyToken);

    let weeklyToken: string | undefined;
    const seenWeeklyTokens = new Set<string>();
    do {
      const page = await client.models.WeeklyCycleRun.listWeeklyCycleRunsByManagerAndStatus({
        managerProfileId,
        status,
        nextToken: weeklyToken,
      });
      if (page.errors?.length) {
        throw new Error(page.errors[0]?.message ?? "Could not load weekly cycle journals.");
      }
      for (const journal of page.data) {
        const parsed = parseWithSchema(journal.plan, weeklyPlanSchema);
        const scheduleCreates = parsed.scheduleCreates.filter(
          (entry) => !isDescendantScheduleId(entry.id, scheduleId),
        );
        if (scheduleCreates.length === parsed.scheduleCreates.length) {
          continue;
        }
        const updated = await client.models.WeeklyCycleRun.update({
          id: String(journal.id),
          plan: JSON.stringify({ ...parsed, scheduleCreates }),
        });
        if (updated.errors?.length) {
          throw new Error(
            updated.errors[0]?.message ?? `Could not clean weekly journal ${String(journal.id)}.`,
          );
        }
      }
      weeklyToken = page.nextToken ?? undefined;
      if (weeklyToken && seenWeeklyTokens.has(weeklyToken)) {
        throw new Error("Weekly journal query returned a repeated continuation token.");
      }
      if (weeklyToken) {
        seenWeeklyTokens.add(weeklyToken);
      }
    } while (weeklyToken);
  }

  for (const id of allScheduleIds) {
    const deleted = await client.models.TrainingSchedule.delete({ id });
    if (deleted.errors?.length) {
      throw new Error(deleted.errors[0]?.message ?? `Could not delete training schedule ${id}.`);
    }
  }
  return true;
};
