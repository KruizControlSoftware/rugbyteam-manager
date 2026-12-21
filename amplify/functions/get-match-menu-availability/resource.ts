import { defineFunction } from "@aws-amplify/backend";

export const getMatchMenuAvailability = defineFunction({
  name: "get-match-menu-availability",
  entry: "./handler.ts",
  timeoutSeconds: 30,
});
