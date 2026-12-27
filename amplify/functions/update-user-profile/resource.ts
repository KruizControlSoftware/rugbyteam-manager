import { defineFunction } from "@aws-amplify/backend";

export const updateUserProfile = defineFunction({
  name: "update-user-profile",
  resourceGroupName: "data",
  entry: "./handler.ts",
  timeoutSeconds: 60,
});
