import { defineFunction } from "@aws-amplify/backend";

export const getFriendlyMatchOptions = defineFunction({
  name: "get-friendly-match-options",
  resourceGroupName: "data",
  entry: "./handler.ts",
  timeoutSeconds: 30,
});
