import { defineFunction } from "@aws-amplify/backend";

export const claimFriendlyMatch = defineFunction({
  name: "claim-friendly-match",
  entry: "./handler.ts",
  resourceGroupName: "data",
  environment: { MATCH_SIMULATOR_STATE_MACHINE_ARN: "" },
  timeoutSeconds: 30,
});
