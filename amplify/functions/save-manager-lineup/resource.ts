import { defineFunction } from "@aws-amplify/backend";

export const saveManagerLineup = defineFunction({
  name: "save-manager-lineup",
  resourceGroupName: "data",
  entry: "./handler.ts",
  timeoutSeconds: 60,
});
