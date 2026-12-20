import { defineFunction } from "@aws-amplify/backend";

export const weeklyCupDraw = defineFunction({
  name: "weekly-cup-draw",
  entry: "./handler.ts",
  timeoutSeconds: 300,
});
