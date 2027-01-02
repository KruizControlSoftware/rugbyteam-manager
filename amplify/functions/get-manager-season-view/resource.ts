import { defineFunction } from "@aws-amplify/backend";

export const getManagerSeasonView = defineFunction({
  name: "get-manager-season-view",
  resourceGroupName: "data",
  entry: "./handler.ts",
  timeoutSeconds: 30,
});
