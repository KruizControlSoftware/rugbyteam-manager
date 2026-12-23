import { Amplify } from "aws-amplify";
import { z } from "zod";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { TrainingScheduleEntrySchema, getGmtWeekStartDate } from "@rugbyteam-manager/schemas";
import { env } from "$amplify/env/weekly-training-cycle";
import { applyDuePreferredMatchTime } from "../shared/apply-due-preferred-match-time";
import type { Schema } from "../../data/resource";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();

const WeeklyCyclePlanSchema = z.object({
  managerProfileId: z.string(),
  weekStartGmt: z.string(),
  nextWeek: z.number().int().min(1),
  scheduleCreates: z.array(
    TrainingScheduleEntrySchema.safeExtend({ sourceScheduleId: z.string().optional() }),
  ),
});

type WeeklyCyclePlan = z.infer<typeof WeeklyCyclePlanSchema>;

async function isProfileDeleting(managerProfileId: string): Promise<boolean> {
  const [deletion, profile] = await Promise.all([
    client.models.ProfileDeletionRun.get({ id: managerProfileId }),
    client.models.ManagerProfile.get({ id: managerProfileId }),
  ]);
  if (deletion.errors?.length || profile.errors?.length) {
    throw new Error(
      deletion.errors?.[0]?.message ??
        profile.errors?.[0]?.message ??
        "Could not verify profile deletion state.",
    );
  }
  return Boolean(deletion.data) || !profile.data || Boolean(profile.data.deletionDate);
}

function parsePlan(raw: unknown): WeeklyCyclePlan {
  let value: unknown = raw;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value) as unknown;
    } catch {
      throw new Error("Weekly cycle plan is not valid JSON.");
    }
  }
  const parsed = WeeklyCyclePlanSchema.safeParse(value);
  if (!parsed.success) {
    throw new Error("Weekly cycle plan is invalid.");
  }
  return parsed.data;
}

function parseStringArray(raw: unknown): Array<string> {
  let value: unknown = raw;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value) as unknown;
    } catch {
      return [];
    }
  }
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

async function buildPlan(managerProfileId: string, weekStartGmt: string): Promise<WeeklyCyclePlan> {
  const { data: profile, errors: profileErrors } = await client.models.ManagerProfile.get({
    id: managerProfileId,
  });
  if (profileErrors?.length) {
    throw new Error(profileErrors[0]?.message ?? "Could not load manager profile.");
  }
  if (!profile?.isSquadInitialized) {
    throw new Error("Manager profile is not initialized.");
  }

  const currentWeek = Number(profile.currentWeek ?? 1);
  type CurrentSchedule = Pick<
    Schema["TrainingSchedule"]["type"],
    | "id"
    | "trainingOptionId"
    | "exerciseName"
    | "weekNumber"
    | "startDay"
    | "laneIndex"
    | "durationDays"
    | "trainingLanes"
    | "participantIds"
    | "cleanupStartedAt"
  >;
  const allSchedules: Array<CurrentSchedule> = [];
  let nextToken: string | undefined;
  const seenTokens = new Set<string>();
  do {
    const page = await client.models.TrainingSchedule.listTrainingSchedulesByManagerAndWeek({
      managerProfileId,
      weekNumber: { eq: currentWeek },
      nextToken,
    });
    if (page.errors?.length) {
      throw new Error(page.errors[0]?.message ?? "Could not load current training schedules.");
    }
    allSchedules.push(
      ...page.data.map(
        ({
          id,
          trainingOptionId,
          exerciseName,
          weekNumber,
          startDay,
          laneIndex,
          durationDays,
          trainingLanes,
          participantIds,
          cleanupStartedAt,
        }) => ({
          id,
          trainingOptionId,
          exerciseName,
          weekNumber,
          startDay,
          laneIndex,
          durationDays,
          trainingLanes,
          participantIds,
          cleanupStartedAt,
        }),
      ),
    );
    nextToken = page.nextToken ?? undefined;
    if (nextToken) {
      if (seenTokens.has(nextToken)) {
        throw new Error("Schedule query returned a repeated continuation token.");
      }
      seenTokens.add(nextToken);
    }
  } while (nextToken);
  const nextWeek = currentWeek + 1;
  const scheduleCreates: WeeklyCyclePlan["scheduleCreates"] = [];
  for (const item of allSchedules) {
    if (item.cleanupStartedAt) {
      continue;
    }
    const parsed = TrainingScheduleEntrySchema.safeParse({
      id: `weekly-${managerProfileId}-${nextWeek}-${String(item.id)}`,
      managerProfileId,
      trainingOptionId: String(item.trainingOptionId),
      exerciseName: String(item.exerciseName),
      weekNumber: nextWeek,
      startDay: Number(item.startDay ?? 1),
      laneIndex: Number(item.laneIndex ?? 0),
      durationDays: Number(item.durationDays ?? 1),
      trainingLanes: Number(item.trainingLanes ?? 1),
      participantIds: parseStringArray(item.participantIds),
      daysCompleted: 0,
      status: "scheduled",
    });
    if (parsed.success) {
      scheduleCreates.push({ ...parsed.data, sourceScheduleId: String(item.id) });
    }
  }

  return {
    managerProfileId,
    weekStartGmt,
    nextWeek,
    scheduleCreates,
  };
}

async function ensureSchedule(input: WeeklyCyclePlan["scheduleCreates"][number]): Promise<void> {
  if (await isProfileDeleting(input.managerProfileId)) {
    return;
  }
  const generatedPrefix = `weekly-${input.managerProfileId}-${input.weekNumber}-`;
  const sourceScheduleId =
    input.sourceScheduleId ??
    (input.id.startsWith(generatedPrefix) ? input.id.slice(generatedPrefix.length) : undefined);
  const isSourceActive = async () => {
    if (!sourceScheduleId) {
      return true;
    }
    const source = await client.models.TrainingSchedule.get({ id: sourceScheduleId });
    if (source.errors?.length) {
      throw new Error(
        source.errors[0]?.message ?? "Could not recheck the source training schedule.",
      );
    }
    return Boolean(
      source.data &&
      String(source.data.managerProfileId) === input.managerProfileId &&
      !source.data.cleanupStartedAt,
    );
  };
  if (!(await isSourceActive())) {
    const stale = await client.models.TrainingSchedule.get({ id: input.id });
    if (stale.errors?.length) {
      throw new Error(stale.errors[0]?.message ?? "Could not inspect a stale weekly schedule.");
    }
    if (stale.data) {
      const deleted = await client.models.TrainingSchedule.delete({ id: input.id });
      if (deleted.errors?.length) {
        throw new Error(deleted.errors[0]?.message ?? "Could not remove a stale weekly schedule.");
      }
    }
    return;
  }
  const { data: existing, errors: existingErrors } = await client.models.TrainingSchedule.get({
    id: input.id,
  });
  if (existingErrors?.length) {
    throw new Error(existingErrors[0]?.message ?? "Could not check the weekly schedule item.");
  }
  if (existing) {
    return;
  }
  const created = await client.models.TrainingSchedule.create({
    id: input.id,
    managerProfileId: input.managerProfileId,
    trainingOptionId: input.trainingOptionId,
    exerciseName: input.exerciseName,
    weekNumber: input.weekNumber,
    startDay: input.startDay,
    laneIndex: input.laneIndex,
    durationDays: input.durationDays,
    trainingLanes: input.trainingLanes,
    participantIds: input.participantIds,
    daysCompleted: input.daysCompleted,
    status: input.status,
    expiresAt: Math.floor(Date.now() / 1000) + 90 * 24 * 60 * 60,
  });
  if (created.errors?.length) {
    const recovered = await client.models.TrainingSchedule.get({ id: input.id });
    if (recovered.errors?.length || !recovered.data) {
      throw new Error(
        created.errors[0]?.message ?? `Could not persist weekly schedule item ${input.id}.`,
      );
    }
  }
  if (!(await isSourceActive())) {
    const stale = await client.models.TrainingSchedule.delete({ id: input.id });
    if (stale.errors?.length) {
      throw new Error(stale.errors[0]?.message ?? "Could not remove a stale weekly schedule.");
    }
    return;
  }
  if (await isProfileDeleting(input.managerProfileId)) {
    const cleanup = await client.models.TrainingSchedule.delete({ id: input.id });
    if (cleanup.errors?.length) {
      throw new Error(cleanup.errors[0]?.message ?? "Could not clean a schedule during deletion.");
    }
  }
}

async function applyPlan(rawPlan: unknown): Promise<void> {
  const plan = parsePlan(rawPlan);
  for (const entry of plan.scheduleCreates) {
    await ensureSchedule(entry);
  }
  if (await isProfileDeleting(plan.managerProfileId)) {
    return;
  }
  const { data: currentProfile, errors: profileErrors } = await client.models.ManagerProfile.get({
    id: plan.managerProfileId,
  });
  if (profileErrors?.length) {
    throw new Error(profileErrors[0]?.message ?? "Could not verify the manager profile.");
  }
  if (!currentProfile) {
    return;
  }
  const profileUpdate = await client.models.ManagerProfile.update({
    id: plan.managerProfileId,
    currentWeek: plan.nextWeek,
    currentTrainingDay: 1,
  });
  if (profileUpdate.errors?.length) {
    throw new Error(profileUpdate.errors[0]?.message ?? "Could not roll over the training week.");
  }
  const completed = await client.models.WeeklyCycleRun.update({
    id: `${plan.managerProfileId}-${plan.weekStartGmt}`,
    status: "completed",
    expiresAt: Math.floor(Date.now() / 1000) + 90 * 24 * 60 * 60,
  });
  if (completed.errors?.length) {
    throw new Error(completed.errors[0]?.message ?? "Could not complete the weekly cycle journal.");
  }
}

async function processManager(managerProfileId: string, weekStartGmt: string): Promise<void> {
  if (await isProfileDeleting(managerProfileId)) {
    return;
  }
  await applyDuePreferredMatchTime(client, managerProfileId, new Date().toISOString().slice(0, 10));
  const runId = `${managerProfileId}-${weekStartGmt}`;
  const firstRun = await client.models.WeeklyCycleRun.get({ id: runId });
  let run = firstRun.data;
  const runErrors = firstRun.errors;
  if (runErrors?.length) {
    throw new Error(runErrors[0]?.message ?? "Could not load the weekly cycle journal.");
  }
  if (run?.status === "completed") {
    return;
  }

  const { data: profile, errors: profileErrors } = await client.models.ManagerProfile.get({
    id: managerProfileId,
  });
  if (profileErrors?.length) {
    throw new Error(profileErrors[0]?.message ?? "Could not load the manager profile.");
  }
  if (!profile?.isSquadInitialized) {
    return;
  }

  if (!run) {
    const plan = await buildPlan(managerProfileId, weekStartGmt);
    const created = await client.models.WeeklyCycleRun.create({
      id: runId,
      managerProfileId,
      weekStartGmt,
      status: "planned",
      plan: JSON.stringify(plan),
      expiresAt: Math.floor(Date.now() / 1000) + 400 * 24 * 60 * 60,
    });
    if (created.errors?.length) {
      const recovered = await client.models.WeeklyCycleRun.get({ id: runId });
      if (!recovered.data) {
        throw new Error(created.errors[0]?.message ?? "Could not create weekly cycle journal.");
      }
      run = recovered.data;
    } else {
      run = created.data;
    }
  }
  if (await isProfileDeleting(managerProfileId)) {
    const cleanup = await client.models.WeeklyCycleRun.delete({ id: runId });
    if (cleanup.errors?.length) {
      throw new Error(
        cleanup.errors[0]?.message ?? "Could not clean a weekly cycle during deletion.",
      );
    }
    return;
  }
  if (run?.status === "planned") {
    await applyPlan(run.plan);
    if (await isProfileDeleting(managerProfileId)) {
      const cleanup = await client.models.WeeklyCycleRun.delete({ id: runId });
      if (cleanup.errors?.length) {
        throw new Error(
          cleanup.errors[0]?.message ?? "Could not clean a weekly cycle during deletion.",
        );
      }
    }
  }
}

export const handler = async (): Promise<void> => {
  const now = new Date();
  const weekStartGmt = getGmtWeekStartDate(now);
  let nextToken: string | undefined;
  const seenTokens = new Set<string>();
  do {
    const page = await client.models.ManagerProfile.list({ limit: 100, nextToken });
    if (page.errors?.length) {
      throw new Error(page.errors[0]?.message ?? "Could not load managers for weekly rollover.");
    }
    for (const profile of page.data) {
      if (profile.isSquadInitialized) {
        await processManager(String(profile.id), weekStartGmt);
      }
    }
    nextToken = page.nextToken ?? undefined;
    if (nextToken && seenTokens.has(nextToken)) {
      throw new Error("Weekly manager lookup returned a repeated continuation token.");
    }
    if (nextToken) {
      seenTokens.add(nextToken);
    }
  } while (nextToken);
};
