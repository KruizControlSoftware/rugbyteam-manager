import { defineFunction } from "@aws-amplify/backend";

export const submitMatchCommand = defineFunction({
  name: "submit-match-command",
  entry: "./handler.ts",
  resourceGroupName: "data",
  timeoutSeconds: 30,
});
