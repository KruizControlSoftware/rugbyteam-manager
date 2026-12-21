import { defineFunction } from "@aws-amplify/backend";

export const scheduleProfileDeletion = defineFunction({
  name: "schedule-profile-deletion",
  entry: "./handler.ts",
});
