import { defineFunction } from "@aws-amplify/backend";

export const dailyNeglectDecay = defineFunction({
  name: "daily-neglect-decay",
  entry: "./handler.ts",
  schedule: "0 0 * * ?",
  timeoutSeconds: 60,
});
