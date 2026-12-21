import { defineFunction } from "@aws-amplify/backend";

export const deleteManagerProfile = defineFunction({
  name: "delete-manager-profile",
  entry: "./handler.ts",
  timeoutSeconds: 300,
});
