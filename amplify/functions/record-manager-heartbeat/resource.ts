import { defineFunction } from "@aws-amplify/backend";

export const recordManagerHeartbeat = defineFunction({
  name: "record-manager-heartbeat",
  resourceGroupName: "data",
  entry: "./handler.ts",
  timeoutSeconds: 30,
});
