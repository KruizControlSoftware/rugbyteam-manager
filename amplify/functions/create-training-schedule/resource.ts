import { defineFunction } from "@aws-amplify/backend";

export const createTrainingSchedule = defineFunction({
  name: "create-training-schedule",
  resourceGroupName: "data",
  entry: "./handler.ts",
  timeoutSeconds: 30,
});
