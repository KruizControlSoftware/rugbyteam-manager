import { Amplify } from "aws-amplify";
import { z } from "zod";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { TrainingScheduleEntrySchema, getGmtWeekStartDate } from "@rugbyteam-manager/schemas";
import { env } from "$amplify/env/weekly-training-cycle";
import type { Schema } from "../../data/resource";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();

const WeeklyCyclePlanSchema = z.object({
  managerProfileId: z.string(),
  weekStartGmt: z.string(),
  nextWeek: z.number().int().min(1),
  scheduleCreates: z.array(TrainingScheduleEntrySchema),
});

type WeeklyCyclePlan = z.infer<typeof WeeklyCyclePlanSchema>;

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
      scheduleCreates.push(parsed.data);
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
  const { data: existing } = await client.models.TrainingSchedule.get({ id: input.id });
  if (existing) {
    return;
  }
  const created = await client.models.TrainingSchedule.create({
    ...input,
    expiresAt: Math.floor(Date.now() / 1000) + 90 * 24 * 60 * 60,
  });
  if (
    created.errors?.length &&
    !(await client.models.TrainingSchedule.get({ id: input.id })).data
  ) {
    throw new Error(
      created.errors[0]?.message ?? `Could not persist weekly schedule item ${input.id}.`,
    );
  }
}

async function applyPlan(rawPlan: unknown): Promise<void> {
  const plan = parsePlan(rawPlan);
  for (const entry of plan.scheduleCreates) {
    await ensureSchedule(entry);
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
  const runId = `${managerProfileId}-${weekStartGmt}`;
  let { data: run } = await client.models.WeeklyCycleRun.get({ id: runId });
  if (run?.status === "completed") {
    return;
  }

  const { data: profile } = await client.models.ManagerProfile.get({ id: managerProfileId });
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
  if (run?.status === "planned") {
    await applyPlan(run.plan);
  }
}

export const handler = async (): Promise<void> => {
  const now = new Date();
  const weekStartGmt = getGmtWeekStartDate(now);
  const { data: profiles } = await client.models.ManagerProfile.list();
  for (const profile of profiles) {
    if (profile.isSquadInitialized) {
      await processManager(String(profile.id), weekStartGmt);
    }
  }
};
