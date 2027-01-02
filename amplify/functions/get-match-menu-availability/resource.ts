import { defineFunction } from "@aws-amplify/backend";

export const getMatchMenuAvailability = defineFunction({
  name: "get-match-menu-availability",
  resourceGroupName: "data",
  entry: "./handler.ts",
  timeoutSeconds: 30,
});
