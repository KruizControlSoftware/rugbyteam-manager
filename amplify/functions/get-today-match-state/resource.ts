import { defineFunction } from "@aws-amplify/backend";

export const getTodayMatchState = defineFunction({
  name: "get-today-match-state",
  resourceGroupName: "data",
  entry: "./handler.ts",
  timeoutSeconds: 30,
});
