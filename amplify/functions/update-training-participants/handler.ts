import { builtinDrill } from "@rugbyteam-manager/schemas";
import { Amplify } from "aws-amplify";
import { z } from "zod";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { getGmtDayInfo } from "@rugbyteam-manager/schemas";
import { env } from "$amplify/env/update-training-participants";
import type { Schema } from "../../data/resource";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();
const participantIdsSchema = z.array(z.string().min(1)).max(35);
const CONDITIONAL_SCHEDULE_UPDATE = /* GraphQL */ `
  mutation ConditionalScheduleUpdate(
    $input: UpdateTrainingScheduleInput!
    $condition: ModelTrainingScheduleConditionInput
  ) {
    updateTrainingSchedule(input: $input, condition: $condition) {
      id
    }
  }
`;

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

export const handler: Schema["updateTrainingParticipants"]["functionHandler"] = async (event) => {
  const identity = event.identity;
  if (!identity || !("sub" in identity) || typeof identity.sub !== "string") {
    throw new Error("Unauthorized");
  }
  const managerProfileId = String(event.arguments.managerProfileId);
  const scheduleId = String(event.arguments.trainingScheduleId);
  const [{ data: profile, errors: profileErrors }, { data: schedule, errors: scheduleErrors }] =
    await Promise.all([
      client.models.ManagerProfile.get({ id: managerProfileId }),
      client.models.TrainingSchedule.get({ id: scheduleId }),
    ]);
  if (profileErrors?.length || scheduleErrors?.length) {
    throw new Error(
      profileErrors?.[0]?.message ?? scheduleErrors?.[0]?.message ?? "Could not load the schedule.",
    );
  }
  if (
    !profile ||
    !(profile.owner === identity.sub || String(profile.owner ?? "").startsWith(`${identity.sub}::`))
  ) {
    throw new Error("Not authorized to edit this training schedule.");
  }
  if (
    !schedule ||
    String(schedule.managerProfileId) !== managerProfileId ||
    String(schedule.owner ?? "") !== String(profile.owner ?? "")
  ) {
    throw new Error("This training schedule does not belong to the manager profile.");
  }
  if (schedule.cleanupStartedAt) {
    throw new Error("This training schedule is being removed. Please try again later.");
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
  if (Number(schedule.startDay) === getGmtDayInfo().dayOfWeek) {
    throw new Error("A training drill cannot be changed on the day it is scheduled.");
  }
  if (Number(schedule.weekNumber) !== Number(profile.currentWeek ?? 1)) {
    throw new Error("Participants can only be changed for the current training week.");
  }

  const participantIds = parseParticipantIds(event.arguments.participantIds);
  const builtin = builtinDrill(String(schedule.trainingOptionId));
  const { data: option, errors: optionErrors } = builtin
    ? { data: { ...builtin, managerProfileId, owner: profile.owner }, errors: undefined }
    : await client.models.TrainingOption.get({
        id: String(schedule.trainingOptionId),
      });
  if (optionErrors?.length) {
    throw new Error(optionErrors[0]?.message ?? "Could not verify the training option.");
  }
  if (
    !option ||
    String(option.managerProfileId) !== managerProfileId ||
    String(option.owner ?? "") !== String(profile.owner ?? "") ||
    option.isActive === false ||
    participantIds.length > Number(option.maxParticipants)
  ) {
    throw new Error("The participant list is not valid for this training option.");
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

  const updated = await client.graphql({
    query: CONDITIONAL_SCHEDULE_UPDATE,
    variables: {
      input: {
        id: scheduleId,
        participantIds: JSON.stringify(participantIds),
        expiresAt: Math.floor(Date.now() / 1000) + 90 * 24 * 60 * 60,
      },
      condition: { cleanupStartedAt: { attributeExists: false } },
    },
  });
  if ("errors" in updated && updated.errors?.length) {
    const current = await client.models.TrainingSchedule.get({ id: scheduleId });
    if (current.errors?.length) {
      throw new Error(current.errors[0]?.message ?? "Could not recheck the training schedule.");
    }
    if (!current.data || current.data.cleanupStartedAt) {
      throw new Error("This training schedule is being removed. Please try again later.");
    }
    throw new Error(updated.errors[0]?.message ?? "Could not save training participants.");
  }
  const [profileAfterUpdate, deletionAfterUpdate] = await Promise.all([
    client.models.ManagerProfile.get({ id: managerProfileId }),
    client.models.ProfileDeletionRun.get({ id: managerProfileId }),
  ]);
  if (profileAfterUpdate.errors?.length || deletionAfterUpdate.errors?.length) {
    throw new Error("Could not confirm the manager profile remains active.");
  }
  if (!profileAfterUpdate.data || deletionAfterUpdate.data) {
    throw new Error("This manager profile is being deleted.");
  }
  return true;
};
