import { defineFunction } from "@aws-amplify/backend";

export const simulateSingleMatch = defineFunction({
  name: "simulate-single-match",
  entry: "./handler.ts",
  timeoutSeconds: 60,
});
