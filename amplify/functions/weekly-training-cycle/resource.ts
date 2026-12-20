import { defineFunction } from "@aws-amplify/backend";

export const weeklyTrainingCycle = defineFunction({
  name: "weekly-training-cycle",
  entry: "./handler.ts",
  timeoutSeconds: 300,
});
