import { defineFunction } from "@aws-amplify/backend";

export const cancelProfileDeletion = defineFunction({
  name: "cancel-profile-deletion",
  entry: "./handler.ts",
});
