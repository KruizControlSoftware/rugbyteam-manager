import { defineFunction } from "@aws-amplify/backend";

export const updateTrainingParticipants = defineFunction({
  name: "update-training-participants",
  resourceGroupName: "data",
  entry: "./handler.ts",
  timeoutSeconds: 30,
});
