import { defineFunction } from "@aws-amplify/backend";

export const monthlySeasonRollover = defineFunction({
  name: "monthly-season-rollover",
  entry: "./handler.ts",
  schedule: "0 0 1 * ?",
  timeoutSeconds: 300,
});
