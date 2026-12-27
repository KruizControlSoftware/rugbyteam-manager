import { defineFunction } from "@aws-amplify/backend";

export const weeklyCupDraw = defineFunction({
  name: "weekly-cup-draw",
  entry: "./handler.ts",
  resourceGroupName: "data",
  timeoutSeconds: 300,
});
