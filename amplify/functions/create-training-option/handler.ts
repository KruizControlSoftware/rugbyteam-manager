import { Amplify } from "aws-amplify";
import { z } from "zod";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import {
  PlayerTrainingBenefitSchema,
  TeamTrainingBenefitSchema,
  TrainingOptionInputSchema,
} from "@rugbyteam-manager/schemas";
import { env } from "$amplify/env/create-training-option";
import type { Schema } from "../../data/resource";
import { read } from "../shared/onboarding-store";
import { isTrainingOwner, storedManagerOwner } from "../shared/training-ownership";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();

const editOption = `
  mutation EditTrainingOption($input: UpdateTrainingOptionInput!, $condition: ModelTrainingOptionConditionInput!) {
    updateTrainingOption(input: $input, condition: $condition) { id }
  }
`;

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
  if (identity.sub !== managerProfileId) {
    throw new Error("Not authorized to create a training option for this profile.");
  }
  const [{ data: profile, errors: profileErrors }, owner] = await Promise.all([
    client.models.ManagerProfile.get({ id: managerProfileId }),
    storedManagerOwner(managerProfileId),
  ]);
  if (profileErrors?.length) {
    throw new Error(profileErrors[0]?.message ?? "Could not verify the manager profile.");
  }
  if (profile?.id !== managerProfileId || !isTrainingOwner(managerProfileId, owner)) {
    throw new Error("Not authorized to create a training option for this profile.");
  }
  const { data: deletionRun, errors: deletionErrors } = await client.models.ProfileDeletionRun.get({
    id: managerProfileId,
  });
  if (deletionErrors?.length) {
    throw new Error(deletionErrors[0]?.message ?? "Could not verify profile deletion state.");
  }
  if (deletionRun || profile.deletionDate || profile.deletionStartedAt) {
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
    const option = await read("TrainingOption", id, [
      "id",
      "managerProfileId",
      "owner",
      "updatedAt",
    ]);
    if (
      option?.id?.S !== id ||
      option.managerProfileId?.S !== managerProfileId ||
      !isTrainingOwner(managerProfileId, option.owner?.S) ||
      !option.updatedAt?.S
    ) {
      throw new Error("Cannot edit this training option.");
    }
    const updated = await client.graphql({
      query: editOption,
      variables: {
        input: { id, ...fields },
        condition: {
          managerProfileId: { eq: managerProfileId },
          owner: { eq: option.owner.S },
          updatedAt: { eq: option.updatedAt.S },
        },
      },
    });
    if (
      !("data" in updated) ||
      updated.errors?.length ||
      !z.object({ updateTrainingOption: z.object({ id: z.literal(id) }) }).safeParse(updated.data)
        .success
    ) {
      throw new Error("Could not save this training option.");
    }
    return true;
  }
  const created = await client.models.TrainingOption.create({
    ...fields,
    managerProfileId,
    owner,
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
  if (
    profileAfterCreate.data?.id !== managerProfileId ||
    profileAfterCreate.data.deletionDate ||
    profileAfterCreate.data.deletionStartedAt ||
    deletionAfterCreate.data
  ) {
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
