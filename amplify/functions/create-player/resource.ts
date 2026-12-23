import { defineFunction } from "@aws-amplify/backend";

export const createPlayer = defineFunction({
  name: "create-player",
  resourceGroupName: "data",
  timeoutSeconds: 15,
  entry: "./handler.ts",
});
