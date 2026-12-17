import { defineBackend } from "@aws-amplify/backend";
import { auth } from "./auth/resource";
import { data } from "./data/resource";
import * as sfn from "aws-cdk-lib/aws-stepfunctions";
import * as tasks from "aws-cdk-lib/aws-stepfunctions-tasks";

import { storage } from "./storage/resource";
import { createInitialSquad } from "./functions/create-initial-squad/resource";
import { createPlayer } from "./functions/create-player/resource";
import { dailyNeglectDecay } from "./functions/daily-neglect-decay/resource";
import { monthlySeasonRollover } from "./functions/monthly-season-rollover/resource";
import { initializeFirstSeason } from "./functions/initialize-first-season/resource";
import { updatePreferredMatchTime } from "./functions/update-preferred-match-time/resource";
import { dailyMatchDispatcher } from "./functions/daily-match-dispatcher/resource";
import { recordManagerHeartbeat } from "./functions/record-manager-heartbeat/resource";
import { simulateSingleMatch } from "./functions/simulate-single-match/resource";

/**
 * @see https://docs.amplify.aws/react/build-a-backend/ to add storage, functions, and more
 */
const backend = defineBackend({
  auth,
  data,
  storage,
  createInitialSquad,
  createPlayer,
  dailyNeglectDecay,
  monthlySeasonRollover,
  initializeFirstSeason,
  updatePreferredMatchTime,
  recordManagerHeartbeat,
  simulateSingleMatch,
  dailyMatchDispatcher,
});

// Create a dedicated CDK stack for the Step Functions parallel match simulator
const matchEngineStack = backend.createStack("MatchSimulatorStack");

// Task invoking simulateSingleMatch Lambda for each item in the Map state
const simulateMatchTask = new tasks.LambdaInvoke(matchEngineStack, "SimulateSingleMatchTask", {
  lambdaFunction: backend.simulateSingleMatch.resources.lambda,
  payloadResponseOnly: true,
});

// Parallel Map state processing up to 25 matches concurrently
const parallelMatchesMap = new sfn.Map(matchEngineStack, "ParallelMatchesMap", {
  itemsPath: "$.matches",
  maxConcurrency: 25,
});
parallelMatchesMap.itemProcessor(simulateMatchTask);

const matchSimulatorStateMachine = new sfn.StateMachine(
  matchEngineStack,
  "MatchSimulatorStateMachine",
  {
    definitionBody: sfn.DefinitionBody.fromChainable(parallelMatchesMap),
  },
);

// Pass State Machine ARN and grant StartExecution permission to dailyMatchDispatcher
backend.dailyMatchDispatcher.addEnvironment(
  "MATCH_SIMULATOR_STATE_MACHINE_ARN",
  matchSimulatorStateMachine.stateMachineArn,
);
matchSimulatorStateMachine.grantStartExecution(backend.dailyMatchDispatcher.resources.lambda);
