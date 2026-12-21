import { defineFunction } from "@aws-amplify/backend";

export const getFriendlyMatchOptions = defineFunction({
  name: "get-friendly-match-options",
  entry: "./handler.ts",
  timeoutSeconds: 30,
});
