import { defineFunction } from "@aws-amplify/backend";

export const createTrainingOption = defineFunction({
  name: "create-training-option",
  resourceGroupName: "data",
  entry: "./handler.ts",
  timeoutSeconds: 30,
});
