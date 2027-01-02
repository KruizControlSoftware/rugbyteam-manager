import { defineFunction } from "@aws-amplify/backend";

export const getManagerMatchHistory = defineFunction({
  name: "get-manager-match-history",
  resourceGroupName: "data",
  entry: "./handler.ts",
  timeoutSeconds: 30,
});
