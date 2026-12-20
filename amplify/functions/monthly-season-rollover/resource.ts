import { defineFunction } from "@aws-amplify/backend";

export const monthlySeasonRollover = defineFunction({
  name: "monthly-season-rollover",
  entry: "./handler.ts",
  timeoutSeconds: 300,
});
