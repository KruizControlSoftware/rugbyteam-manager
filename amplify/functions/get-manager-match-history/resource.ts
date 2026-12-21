import { defineFunction } from "@aws-amplify/backend";

export const getManagerMatchHistory = defineFunction({
  name: "get-manager-match-history",
  entry: "./handler.ts",
  timeoutSeconds: 30,
});
