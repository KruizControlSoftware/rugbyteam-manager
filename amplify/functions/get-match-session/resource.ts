import { defineFunction } from "@aws-amplify/backend";

export const getMatchSession = defineFunction({
  name: "get-match-session",
  entry: "./handler.ts",
  timeoutSeconds: 30,
});
