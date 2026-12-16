import { defineBackend } from "@aws-amplify/backend";
import { auth } from "./auth/resource";
import { data } from "./data/resource";

import { storage } from "./storage/resource";
import { createInitialSquad } from "./functions/create-initial-squad/resource";
import { createPlayer } from "./functions/create-player/resource";
import { dailyNeglectDecay } from "./functions/daily-neglect-decay/resource";
import { monthlySeasonRollover } from "./functions/monthly-season-rollover/resource";
import { initializeFirstSeason } from "./functions/initialize-first-season/resource";
import { updatePreferredMatchTime } from "./functions/update-preferred-match-time/resource";

/**
 * @see https://docs.amplify.aws/react/build-a-backend/ to add storage, functions, and more
 */
defineBackend({
  auth,
  data,
  storage,
  createInitialSquad,
  createPlayer,
  dailyNeglectDecay,
  monthlySeasonRollover,
  initializeFirstSeason,
  updatePreferredMatchTime,
});
