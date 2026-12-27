import { defineFunction } from "@aws-amplify/backend";

export const deleteTrainingSchedule = defineFunction({
  name: "delete-training-schedule",
  resourceGroupName: "data",
  entry: "./handler.ts",
  timeoutSeconds: 60,
});
