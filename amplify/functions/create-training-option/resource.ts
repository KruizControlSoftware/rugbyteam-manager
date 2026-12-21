import { defineFunction } from "@aws-amplify/backend";

export const createTrainingOption = defineFunction({
  name: "create-training-option",
  entry: "./handler.ts",
  timeoutSeconds: 30,
});
