import { Amplify } from "aws-amplify";
import type { z } from "zod";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import {
  PlayerTrainingBenefitSchema,
  TeamTrainingBenefitSchema,
  TrainingOptionInputSchema,
} from "@rugbyteam-manager/schemas";
import { env } from "$amplify/env/create-training-option";
import type { Schema } from "../../data/resource";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();

function parseJsonField<T>(value: unknown, schema: z.ZodType<T>): T {
  let candidate: unknown = value;
  if (typeof value === "string") {
    try {
      candidate = JSON.parse(value) as unknown;
    } catch {
      throw new Error("Training benefit data is not valid JSON.");
    }
  }
  return schema.parse(candidate);
}

export const handler: Schema["createTrainingOptionForManager"]["functionHandler"] = async (
  event,
) => {
  const identity = event.identity;
  if (!identity || !("sub" in identity) || typeof identity.sub !== "string") {
    throw new Error("Unauthorized");
  }
  if (
    !("groups" in identity) ||
    !Array.isArray(identity.groups) ||
    !identity.groups.includes("Admin")
  ) {
    throw new Error("Training catalog changes require administrator access.");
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
    throw new Error("Not authorized to create a training option for this profile.");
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

  const input = TrainingOptionInputSchema.parse({
    ...event.arguments,
    teamBenefit: parseJsonField(event.arguments.teamBenefit, TeamTrainingBenefitSchema),
    playerBenefit: parseJsonField(event.arguments.playerBenefit, PlayerTrainingBenefitSchema),
  });
  const fields = {
    name: input.name,
    description: input.description,
    level: input.level,
    eligible: input.eligible,
    tacticalUnits: input.tacticalUnits,
    maxParticipants: input.maxParticipants,
    durationDays: input.durationDays,
    trainingLanes: input.trainingLanes,
    teamBenefit: JSON.stringify(input.teamBenefit),
    playerBenefit: JSON.stringify(input.playerBenefit),
    isActive: true,
  };
  const id = event.arguments.optionId;
  if (typeof id === "string" && id) {
    const option = await client.models.TrainingOption.get({ id });
    if (
      option.errors?.length ||
      !option.data ||
      option.data.managerProfileId !== managerProfileId ||
      option.data.owner !== profile.owner
    ) {
      throw new Error("Cannot edit this training option.");
    }
    const updated = await client.models.TrainingOption.update({ id, ...fields });
    if (updated.errors?.length || !updated.data) {
      throw new Error("Could not save this training option.");
    }
    return true;
  }
  const created = await client.models.TrainingOption.create({
    ...fields,
    managerProfileId,
    owner: String(profile.owner),
  });
  if (created.errors?.length || !created.data) {
    throw new Error(created.errors?.[0]?.message ?? "Could not create the training option.");
  }
  const [profileAfterCreate, deletionAfterCreate] = await Promise.all([
    client.models.ManagerProfile.get({ id: managerProfileId }),
    client.models.ProfileDeletionRun.get({ id: managerProfileId }),
  ]);
  if (profileAfterCreate.errors?.length || deletionAfterCreate.errors?.length) {
    const cleanup = await client.models.TrainingOption.delete({ id: String(created.data.id) });
    if (cleanup.errors?.length) {
      throw new Error(
        cleanup.errors[0]?.message ?? "Could not roll back training option creation.",
      );
    }
    throw new Error("Could not confirm the manager profile is still active.");
  }
  if (!profileAfterCreate.data || deletionAfterCreate.data) {
    const cleanup = await client.models.TrainingOption.delete({ id: String(created.data.id) });
    if (cleanup.errors?.length) {
      throw new Error(
        cleanup.errors[0]?.message ?? "Could not roll back training option creation.",
      );
    }
    throw new Error("This manager profile is being deleted.");
  }
  return true;
};
