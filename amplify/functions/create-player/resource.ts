import { defineFunction } from "@aws-amplify/backend";

export const createPlayer = defineFunction({
  name: "create-player",
  entry: "./handler.ts",
});
