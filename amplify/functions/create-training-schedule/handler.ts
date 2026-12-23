import { builtinDrill } from "@rugbyteam-manager/schemas";
import { Amplify } from "aws-amplify";
import { z } from "zod";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { TrainingScheduleEntrySchema } from "@rugbyteam-manager/schemas";
import { env } from "$amplify/env/create-training-schedule";
import type { Schema } from "../../data/resource";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();
const participantIdsSchema = z.array(z.string().min(1)).max(35);

function parseParticipantIds(value: unknown): Array<string> {
  let candidate: unknown = value;
  if (typeof value === "string") {
    try {
      candidate = JSON.parse(value) as unknown;
    } catch {
      throw new Error("Training participant data is not valid JSON.");
    }
  }
  return participantIdsSchema.parse(candidate);
}

export const handler: Schema["createTrainingScheduleForManager"]["functionHandler"] = async (
  event,
) => {
  const identity = event.identity;
  if (!identity || !("sub" in identity) || typeof identity.sub !== "string") {
    throw new Error("Unauthorized");
  }
  const managerProfileId = String(event.arguments.managerProfileId);
  const { data: profile, errors: profileErrors } = await client.models.ManagerProfile.get({
    id: managerProfileId,
  });
  if (profileErrors?.length) {
    throw new Error(profileErrors[0]?.message ?? "Could not verify the manager profile.");
  }
  if (
    !profile ||
    !(profile.owner === identity.sub || String(profile.owner ?? "").startsWith(`${identity.sub}::`))
  ) {
    throw new Error("Not authorized to create a training schedule for this profile.");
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

  const participantIds = parseParticipantIds(event.arguments.participantIds);
  const entry = TrainingScheduleEntrySchema.parse({
    id: `user-${managerProfileId}-${event.arguments.weekNumber}-${event.arguments.startDay}-${event.arguments.laneIndex}`,
    ...event.arguments,
    managerProfileId,
    participantIds,
    daysCompleted: 0,
    status: "scheduled",
  });
  if (entry.weekNumber !== Number(profile.currentWeek ?? 1)) {
    throw new Error("Training can only be scheduled for the current training week.");
  }
  const builtin = builtinDrill(entry.trainingOptionId);
  const { data: option, errors: optionErrors } = builtin
    ? { data: { ...builtin, managerProfileId, owner: profile.owner }, errors: undefined }
    : await client.models.TrainingOption.get({
        id: entry.trainingOptionId,
      });
  if (optionErrors?.length) {
    throw new Error(optionErrors[0]?.message ?? "Could not verify the selected training option.");
  }
  if (
    !option ||
    String(option.managerProfileId) !== managerProfileId ||
    String(option.owner ?? "") !== String(profile.owner ?? "") ||
    option.isActive === false
  ) {
    throw new Error("The selected training option is unavailable for this manager profile.");
  }
  if (
    entry.exerciseName !== option.name ||
    entry.durationDays !== Number(option.durationDays) ||
    entry.trainingLanes !== Number(option.trainingLanes) ||
    participantIds.length > Number(option.maxParticipants)
  ) {
    throw new Error("The selected training option does not match the submitted schedule.");
  }
  if (new Set(participantIds).size !== participantIds.length) {
    throw new Error("A player cannot be assigned to the same drill more than once.");
  }
  for (const playerId of participantIds) {
    const { data: player, errors: playerErrors } = await client.models.Player.get({ id: playerId });
    if (playerErrors?.length) {
      throw new Error(playerErrors[0]?.message ?? "Could not verify a training participant.");
    }
    if (
      !player ||
      String(player.managerProfileId) !== managerProfileId ||
      String(player.owner ?? "") !== String(profile.owner ?? "") ||
      (option.eligible === "active" && player.status !== "active")
    ) {
      throw new Error("A training participant does not belong to this manager profile.");
    }
  }

  const { data: existingSchedule, errors: existingErrors } =
    await client.models.TrainingSchedule.get({
      id: entry.id,
    });
  if (existingErrors?.length) {
    throw new Error(existingErrors[0]?.message ?? "Could not check the selected training slot.");
  }
  if (existingSchedule) {
    if (
      String(existingSchedule.managerProfileId) === managerProfileId &&
      String(existingSchedule.owner ?? "") === String(profile.owner ?? "") &&
      String(existingSchedule.trainingOptionId) === entry.trainingOptionId &&
      Number(existingSchedule.weekNumber) === entry.weekNumber &&
      Number(existingSchedule.startDay) === entry.startDay &&
      Number(existingSchedule.laneIndex) === entry.laneIndex
    ) {
      return true;
    }
    throw new Error("This training slot is already occupied.");
  }

  const created = await client.models.TrainingSchedule.create({
    ...entry,
    owner: String(profile.owner),
    expiresAt: Math.floor(Date.now() / 1000) + 90 * 24 * 60 * 60,
  });
  if (created.errors?.length || !created.data) {
    const recovered = await client.models.TrainingSchedule.get({ id: entry.id });
    if (
      recovered.errors?.length ||
      !recovered.data ||
      String(recovered.data.managerProfileId) !== managerProfileId ||
      String(recovered.data.owner ?? "") !== String(profile.owner ?? "") ||
      String(recovered.data.trainingOptionId) !== entry.trainingOptionId
    ) {
      throw new Error(created.errors?.[0]?.message ?? "Could not create the training schedule.");
    }
  }
  const [profileAfterCreate, deletionAfterCreate] = await Promise.all([
    client.models.ManagerProfile.get({ id: managerProfileId }),
    client.models.ProfileDeletionRun.get({ id: managerProfileId }),
  ]);
  if (profileAfterCreate.errors?.length || deletionAfterCreate.errors?.length) {
    const cleanup = await client.models.TrainingSchedule.delete({ id: entry.id });
    if (cleanup.errors?.length) {
      throw new Error(cleanup.errors[0]?.message ?? "Could not roll back schedule creation.");
    }
    throw new Error("Could not confirm the manager profile is still active.");
  }
  if (!profileAfterCreate.data || deletionAfterCreate.data) {
    const cleanup = await client.models.TrainingSchedule.delete({ id: entry.id });
    if (cleanup.errors?.length) {
      throw new Error(cleanup.errors[0]?.message ?? "Could not roll back schedule creation.");
    }
    throw new Error("This manager profile is being deleted.");
  }
  return true;
};
