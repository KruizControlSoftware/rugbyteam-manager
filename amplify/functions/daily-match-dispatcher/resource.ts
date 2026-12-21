import { defineFunction } from "@aws-amplify/backend";

export const dailyMatchDispatcher = defineFunction({
  name: "daily-match-dispatcher",
  entry: "./handler.ts",
  resourceGroupName: "data",
  environment: { DAILY_NEGLECT_DECAY_FUNCTION_NAME: "" },
  schedule: "0 * * * ? *", // Runs every hour at :00 GMT
  timeoutSeconds: 60,
});
