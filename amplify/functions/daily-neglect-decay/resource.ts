import { defineFunction } from "@aws-amplify/backend";

export const dailyNeglectDecay = defineFunction({
  name: "daily-neglect-decay",
  resourceGroupName: "data",
  entry: "./handler.ts",
  schedule: "59 23 * * ?",
  timeoutSeconds: 60,
});
