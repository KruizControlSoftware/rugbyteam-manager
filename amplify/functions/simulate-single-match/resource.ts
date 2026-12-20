import { defineFunction } from "@aws-amplify/backend";

export const simulateSingleMatch = defineFunction({
  name: "simulate-single-match",
  entry: "./handler.ts",
  environment: { DAILY_NEGLECT_DECAY_FUNCTION_NAME: "" },
  timeoutSeconds: 60,
});
