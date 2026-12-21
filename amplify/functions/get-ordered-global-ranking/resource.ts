import { defineFunction } from "@aws-amplify/backend";

export const getOrderedGlobalRanking = defineFunction({
  name: "get-ordered-global-ranking",
  entry: "./handler.ts",
  timeoutSeconds: 30,
});
