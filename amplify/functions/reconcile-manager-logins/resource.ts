import { defineFunction } from "@aws-amplify/backend";

export const reconcileManagerLogins = defineFunction({
  name: "reconcile-manager-logins",
  resourceGroupName: "data",
  entry: "./handler.ts",
  timeoutSeconds: 300,
});
