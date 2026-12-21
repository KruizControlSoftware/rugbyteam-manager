import { defineFunction } from "@aws-amplify/backend";

export const updateTrainingParticipants = defineFunction({
  name: "update-training-participants",
  entry: "./handler.ts",
  timeoutSeconds: 30,
});
