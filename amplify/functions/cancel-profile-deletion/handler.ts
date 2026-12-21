import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { env } from "$amplify/env/cancel-profile-deletion";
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

export const handler: Schema["cancelProfileDeletion"]["functionHandler"] = async (event) => {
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
    throw new Error("Not authorized to cancel this profile deletion.");
  }
  if (!profile.deletionDate) {
    return true;
  }
  const result = await client.graphql({
    query: CONDITIONAL_PROFILE_UPDATE,
    variables: {
      input: { id, deletionDate: null },
      condition: {
        deletionDate: { eq: String(profile.deletionDate) },
        deletionStartedAt: { attributeExists: false },
      },
    },
  });
  if ("errors" in result && result.errors?.length) {
    throw new Error(
      "The scheduled deletion has started or has already changed and cannot be undone.",
    );
  }
  return true;
};
