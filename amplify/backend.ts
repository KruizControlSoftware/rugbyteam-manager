import { defineBackend } from "@aws-amplify/backend";
import { auth } from "./auth/resource";
import { data } from "./data/resource";
import * as sfn from "aws-cdk-lib/aws-stepfunctions";
import * as tasks from "aws-cdk-lib/aws-stepfunctions-tasks";
import * as iam from "aws-cdk-lib/aws-iam";
import * as scheduler from "aws-cdk-lib/aws-scheduler";
import * as sqs from "aws-cdk-lib/aws-sqs";
import * as events from "aws-cdk-lib/aws-events";
import * as targets from "aws-cdk-lib/aws-events-targets";
import * as logs from "aws-cdk-lib/aws-logs";
import { Duration, RemovalPolicy, Stack } from "aws-cdk-lib";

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
import { weeklyTrainingCycle } from "./functions/weekly-training-cycle/resource";
import { recomputeLeagueStandings } from "./functions/recompute-league-standings/resource";
import { weeklyCupDraw } from "./functions/weekly-cup-draw/resource";
import { saveManagerLineup } from "./functions/save-manager-lineup/resource";
import { getManagerSeasonView } from "./functions/get-manager-season-view/resource";
import { getTodayMatchState } from "./functions/get-today-match-state/resource";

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
  weeklyTrainingCycle,
  recomputeLeagueStandings,
  weeklyCupDraw,
  saveManagerLineup,
  getManagerSeasonView,
  getTodayMatchState,
});

// Transient records use one DynamoDB TTL attribute. Completed journals and
// season-scoped rows are also explicitly pruned by the monthly rollover so
// cleanup does not depend on the asynchronous TTL worker.
const ttlModels = [
  "DailySettlement",
  "WeeklyCycleRun",
  "TrainingSchedule",
  "MonthlyRolloverRun",
  "LeagueStanding",
  "BotTeam",
  "MatchSimulation",
  "Match",
] as const;
for (const modelName of ttlModels) {
  backend.data.resources.cfnResources.amplifyDynamoDbTables[modelName].timeToLiveAttribute = {
    attributeName: "expiresAt",
    enabled: true,
  };
}

// Keep the simulator in the function stack with its Lambda integrations. This
// avoids a cross-stack cycle between the dispatcher environment and simulator.
const matchEngineStack = Stack.of(backend.simulateSingleMatch.resources.lambda);

// Task invoking simulateSingleMatch Lambda for each item in the Map state
const simulateMatchTask = new tasks.LambdaInvoke(matchEngineStack, "SimulateSingleMatchTask", {
  lambdaFunction: backend.simulateSingleMatch.resources.lambda,
  payloadResponseOnly: true,
});

// Match side effects are serialized so dependent fixture work observes prior writes.
const sequentialMatchesMap = new sfn.Map(matchEngineStack, "SequentialMatchesMap", {
  itemsPath: "$.matches",
  // Serialize results so cup progression and persisted league ranks observe prior writes.
  maxConcurrency: 1,
});
sequentialMatchesMap.itemProcessor(simulateMatchTask);

const matchSimulatorStateMachine = new sfn.StateMachine(
  matchEngineStack,
  "MatchSimulatorStateMachine",
  {
    definitionBody: sfn.DefinitionBody.fromChainable(sequentialMatchesMap),
  },
);

// Pass State Machine ARN and grant StartExecution permission to dailyMatchDispatcher
backend.dailyMatchDispatcher.addEnvironment(
  "MATCH_SIMULATOR_STATE_MACHINE_ARN",
  matchSimulatorStateMachine.stateMachineArn,
);
matchSimulatorStateMachine.grantStartExecution(backend.dailyMatchDispatcher.resources.lambda);
backend.dailyNeglectDecay.resources.lambda.grantInvoke(
  backend.dailyMatchDispatcher.resources.lambda,
);
backend.dailyNeglectDecay.resources.lambda.grantInvoke(
  backend.simulateSingleMatch.resources.lambda,
);
backend.dailyMatchDispatcher.addEnvironment(
  "DAILY_NEGLECT_DECAY_FUNCTION_NAME",
  backend.dailyNeglectDecay.resources.lambda.functionName,
);
backend.simulateSingleMatch.addEnvironment(
  "DAILY_NEGLECT_DECAY_FUNCTION_NAME",
  backend.dailyNeglectDecay.resources.lambda.functionName,
);

const midnightJobsStack = backend.createStack("MidnightSeasonJobsStack");
const midnightJobFailureQueue = new sqs.Queue(midnightJobsStack, "MidnightJobFailureQueue", {
  retentionPeriod: Duration.days(14),
  encryption: sqs.QueueEncryption.SQS_MANAGED,
});
const failedEventDeliveryQueue = new sqs.Queue(midnightJobsStack, "FailedEventDeliveryQueue", {
  retentionPeriod: Duration.days(14),
  encryption: sqs.QueueEncryption.SQS_MANAGED,
});

const midnightJobsLogGroup = new logs.LogGroup(midnightJobsStack, "MidnightJobsLogGroup", {
  retention: logs.RetentionDays.ONE_MONTH,
  removalPolicy: RemovalPolicy.RETAIN,
});

const createMidnightTask = (
  id: string,
  lambdaFunction: typeof backend.monthlySeasonRollover.resources.lambda,
): tasks.LambdaInvoke => {
  const task = new tasks.LambdaInvoke(midnightJobsStack, id, {
    lambdaFunction,
    payload: sfn.TaskInput.fromObject({}),
    payloadResponseOnly: true,
    retryOnServiceExceptions: false,
    outputs: { scheduledTime: "{% $states.input.scheduledTime %}" },
  });
  task.addRetry({
    errors: [
      "Lambda.ServiceException",
      "Lambda.AWSLambdaException",
      "Lambda.SdkClientException",
      "Lambda.TooManyRequestsException",
    ],
    interval: Duration.seconds(2),
    backoffRate: 2,
    maxAttempts: 3,
  });
  return task;
};

const monthlyRolloverTask = createMidnightTask(
  "RunMonthlyRollover",
  backend.monthlySeasonRollover.resources.lambda,
);
const weeklyTrainingTask = createMidnightTask(
  "RunWeeklyTrainingRollover",
  backend.weeklyTrainingCycle.resources.lambda,
);
const leagueStandingsTask = createMidnightTask(
  "RecomputeLeagueStandings",
  backend.recomputeLeagueStandings.resources.lambda,
);
const cupDrawTask = createMidnightTask("DrawNextCupRound", backend.weeklyCupDraw.resources.lambda);

const succeeded = new sfn.Succeed(midnightJobsStack, "MidnightJobsCompleted");
const isMonday = sfn.Condition.jsonata(
  "{% ($floor($toMillis($states.input.scheduledTime) / 86400000) + 4) % 7 = 1 %}",
);
const scheduledWeekday = "($floor($toMillis($states.input.scheduledTime) / 86400000) + 4) % 7";
const isStandingsDay = sfn.Condition.jsonata(
  `{% (${scheduledWeekday} >= 2) and (${scheduledWeekday} <= 6) %}`,
);
const isFirstOfMonth = sfn.Condition.jsonata(
  "{% $substring($states.input.scheduledTime, 8, 2) = '01' %}",
);

const cupDrawChoice = new sfn.Choice(midnightJobsStack, "IsMondayForCupDraw")
  .when(isMonday, cupDrawTask)
  .otherwise(succeeded);
const standingsChoice = new sfn.Choice(midnightJobsStack, "IsTuesdayThroughSaturdayForStandings")
  .when(isStandingsDay, leagueStandingsTask.next(cupDrawChoice))
  .otherwise(cupDrawChoice);
const trainingChoice = new sfn.Choice(midnightJobsStack, "IsMondayForTraining")
  .when(isMonday, weeklyTrainingTask.next(standingsChoice))
  .otherwise(standingsChoice);
const monthlyChoice = new sfn.Choice(midnightJobsStack, "IsFirstOfMonth")
  .when(isFirstOfMonth, monthlyRolloverTask.next(trainingChoice))
  .otherwise(trainingChoice);

const midnightSeasonStateMachine = new sfn.StateMachine(
  midnightJobsStack,
  "MidnightSeasonJobsStateMachine",
  {
    stateMachineName: "rugbyteam-manager-midnight-season-jobs",
    stateMachineType: sfn.StateMachineType.STANDARD,
    queryLanguage: sfn.QueryLanguage.JSONATA,
    definitionBody: sfn.DefinitionBody.fromChainable(monthlyChoice),
    timeout: Duration.hours(2),
    logs: {
      destination: midnightJobsLogGroup,
      level: sfn.LogLevel.ERROR,
      includeExecutionData: true,
    },
  },
);

for (const lambdaFunction of [
  backend.monthlySeasonRollover.resources.lambda,
  backend.weeklyTrainingCycle.resources.lambda,
  backend.recomputeLeagueStandings.resources.lambda,
  backend.weeklyCupDraw.resources.lambda,
]) {
  lambdaFunction.grantInvoke(midnightSeasonStateMachine);
}

const schedulerRole = new iam.Role(midnightJobsStack, "MidnightSeasonSchedulerRole", {
  assumedBy: new iam.ServicePrincipal("scheduler.amazonaws.com"),
});
midnightSeasonStateMachine.grantStartExecution(schedulerRole);
schedulerRole.addToPolicy(
  new iam.PolicyStatement({
    actions: ["sqs:SendMessage"],
    resources: [midnightJobFailureQueue.queueArn],
  }),
);

new scheduler.CfnSchedule(midnightJobsStack, "MidnightSeasonSchedule", {
  name: "rugbyteam-manager-midnight-season-jobs",
  description: "Runs the ordered daily, weekly, and monthly season jobs at 00:00 UTC.",
  scheduleExpression: "cron(0 0 * * ? *)",
  scheduleExpressionTimezone: "UTC",
  flexibleTimeWindow: { mode: "OFF" },
  target: {
    arn: midnightSeasonStateMachine.stateMachineArn,
    roleArn: schedulerRole.roleArn,
    input: JSON.stringify({ scheduledTime: scheduler.ContextAttribute.scheduledTime }),
    retryPolicy: {
      // Avoid replaying an old midnight event on the following UTC date; that
      // would make the job payload's date disagree with the handlers' UTC clock.
      maximumEventAgeInSeconds: 10_800,
      maximumRetryAttempts: 5,
    },
    deadLetterConfig: { arn: midnightJobFailureQueue.queueArn },
  },
});

const failedExecutionRule = new events.Rule(midnightJobsStack, "MidnightJobsFailedExecutionRule", {
  eventPattern: {
    source: ["aws.states"],
    detailType: ["Step Functions Execution Status Change"],
    detail: {
      stateMachineArn: [midnightSeasonStateMachine.stateMachineArn],
      status: ["FAILED", "TIMED_OUT", "ABORTED"],
    },
  },
});
failedExecutionRule.addTarget(
  new targets.SqsQueue(midnightJobFailureQueue, { deadLetterQueue: failedEventDeliveryQueue }),
);
