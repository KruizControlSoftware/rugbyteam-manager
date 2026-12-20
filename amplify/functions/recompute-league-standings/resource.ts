import { defineFunction } from "@aws-amplify/backend";

export const recomputeLeagueStandings = defineFunction({
  name: "recompute-league-standings",
  entry: "./handler.ts",
  timeoutSeconds: 300,
});
