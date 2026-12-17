import { defineFunction } from "@aws-amplify/backend";

export const recordManagerHeartbeat = defineFunction({
  name: "record-manager-heartbeat",
  entry: "./handler.ts",
  timeoutSeconds: 30,
});
