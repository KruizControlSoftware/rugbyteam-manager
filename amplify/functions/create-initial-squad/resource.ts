import { defineFunction } from "@aws-amplify/backend";

export const createInitialSquad = defineFunction({
  name: "create-initial-squad",
  resourceGroupName: "data",
  timeoutSeconds: 15,
  entry: "./handler.ts",
});
