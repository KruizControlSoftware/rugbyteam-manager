import { defineFunction } from "@aws-amplify/backend";

export const getTodayMatchState = defineFunction({
  name: "get-today-match-state",
  entry: "./handler.ts",
  timeoutSeconds: 30,
});
