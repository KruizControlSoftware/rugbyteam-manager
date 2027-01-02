import { defineFunction } from "@aws-amplify/backend";

export const scheduleProfileDeletion = defineFunction({
  name: "schedule-profile-deletion",
  resourceGroupName: "data",
  entry: "./handler.ts",
});
