import { defineFunction } from "@aws-amplify/backend";

export const claimDailyChallenge = defineFunction({
  name: "claim-daily-challenge",
  entry: "./handler.ts",
  resourceGroupName: "data",
  environment: { MATCH_SIMULATOR_STATE_MACHINE_ARN: "" },
  timeoutSeconds: 30,
});
