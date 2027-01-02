import { defineFunction } from "@aws-amplify/backend";

export const cancelProfileDeletion = defineFunction({
  name: "cancel-profile-deletion",
  resourceGroupName: "data",
  entry: "./handler.ts",
});
