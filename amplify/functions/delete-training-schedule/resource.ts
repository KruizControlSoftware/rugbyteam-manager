import { defineFunction } from "@aws-amplify/backend";

export const deleteTrainingSchedule = defineFunction({
  name: "delete-training-schedule",
  entry: "./handler.ts",
  timeoutSeconds: 60,
});
