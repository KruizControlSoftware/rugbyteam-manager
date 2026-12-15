import { defineFunction } from "@aws-amplify/backend";

export const initializeFirstSeason = defineFunction({
  name: "initialize-first-season",
  entry: "./handler.ts",
  timeoutSeconds: 60,
});
