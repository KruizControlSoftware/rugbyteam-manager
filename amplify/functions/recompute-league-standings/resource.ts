import { defineFunction } from "@aws-amplify/backend";

export const recomputeLeagueStandings = defineFunction({
  name: "recompute-league-standings",
  entry: "./handler.ts",
  resourceGroupName: "data",
  timeoutSeconds: 300,
});
