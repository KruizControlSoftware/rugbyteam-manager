import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { env } from "$amplify/env/schedule-profile-deletion";
import type { Schema } from "../../data/resource";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();

const CONDITIONAL_PROFILE_UPDATE = `
  mutation ConditionalProfileUpdate(
    $input: UpdateManagerProfileInput!
    $condition: ModelManagerProfileConditionInput
  ) {
    updateManagerProfile(input: $input, condition: $condition) {
      id
      deletionDate
      deletionStartedAt
    }
  }
`;

export const handler: Schema["scheduleProfileDeletion"]["functionHandler"] = async (event) => {
  const sub = event.identity && "sub" in event.identity ? event.identity.sub : undefined;
  if (typeof sub !== "string") {
    throw new Error("Unauthorized");
  }
  const id = String(event.arguments.managerProfileId);
  const { data: profile, errors } = await client.models.ManagerProfile.get({ id });
  if (errors?.length) {
    throw new Error(errors[0]?.message ?? "Could not load manager profile.");
  }
  if (!profile || !(profile.owner === sub || String(profile.owner ?? "").startsWith(`${sub}::`))) {
    throw new Error("Not authorized to schedule this profile for deletion.");
  }
  if (
    String(event.arguments.confirmationAlias).trim().toLocaleLowerCase() !==
    String(profile.alias).trim().toLocaleLowerCase()
  ) {
    throw new Error("The confirmation alias does not match this manager profile.");
  }
  if (profile.deletionDate) {
    return String(profile.deletionDate);
  }

  const confirmedAt = new Date();
  const afterGrace = new Date(confirmedAt.getTime() + 32 * 24 * 60 * 60 * 1000);
  const effective = new Date(
    Date.UTC(afterGrace.getUTCFullYear(), afterGrace.getUTCMonth() + 1, 1),
  );
  const deletionDate = effective.toISOString().slice(0, 10);
  const result = await client.graphql({
    query: CONDITIONAL_PROFILE_UPDATE,
    variables: {
      input: { id, deletionDate },
      condition: {
        deletionDate: { attributeExists: false },
        deletionStartedAt: { attributeExists: false },
      },
    },
  });
  if ("errors" in result && result.errors?.length) {
    const current = await client.models.ManagerProfile.get({ id });
    if (current.errors?.length) {
      throw new Error(current.errors[0]?.message ?? "Could not verify the deletion date.");
    }
    if (current.data?.deletionDate) {
      return String(current.data.deletionDate);
    }
    throw new Error(result.errors[0]?.message ?? "Could not schedule profile deletion.");
  }
  const verified = await client.models.ManagerProfile.get({ id });
  if (verified.errors?.length || verified.data?.deletionDate !== deletionDate) {
    throw new Error(
      verified.errors?.[0]?.message ?? "Could not verify the scheduled deletion date.",
    );
  }
  return deletionDate;
};
