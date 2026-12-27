import { defineFunction } from "@aws-amplify/backend";

export const updatePreferredMatchTime = defineFunction({
  name: "update-preferred-match-time",
  resourceGroupName: "data",
  entry: "./handler.ts",
  timeoutSeconds: 60,
});
