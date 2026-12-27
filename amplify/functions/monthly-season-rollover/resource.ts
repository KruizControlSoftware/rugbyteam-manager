import { defineFunction } from "@aws-amplify/backend";

export const monthlySeasonRollover = defineFunction({
  name: "monthly-season-rollover",
  resourceGroupName: "data",
  entry: "./handler.ts",
  timeoutSeconds: 300,
});
