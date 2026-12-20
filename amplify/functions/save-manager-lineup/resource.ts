import { defineFunction } from "@aws-amplify/backend";

export const saveManagerLineup = defineFunction({
  name: "save-manager-lineup",
  entry: "./handler.ts",
  timeoutSeconds: 60,
});
