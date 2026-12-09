import { defineFunction } from "@aws-amplify/backend";

export const createInitialSquad = defineFunction({
  name: "create-initial-squad",
  entry: "./handler.ts",
});
