import { defineFunction } from "@aws-amplify/backend";

export const simulateSingleMatch = defineFunction({
  name: "simulate-single-match",
  entry: "./handler.ts",
  resourceGroupName: "data",
  environment: {
    DAILY_NEGLECT_DECAY_FUNCTION_NAME: "",
    GLOBAL_RANKING_TABLE_NAME: "",
    MATCH_SESSION_TABLE_NAME: "",
  },
  // Four-minute game clock plus startup/finalization margin. Retries resume from MatchSession.
  timeoutSeconds: 360,
});
