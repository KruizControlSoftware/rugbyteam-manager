import { defineBackend } from "@aws-amplify/backend";
import { auth } from "./auth/resource";
import { data } from "./data/resource";
import * as sfn from "aws-cdk-lib/aws-stepfunctions";
import * as tasks from "aws-cdk-lib/aws-stepfunctions-tasks";
import * as dynamodb from "aws-cdk-lib/aws-dynamodb";
import * as iam from "aws-cdk-lib/aws-iam";
import * as scheduler from "aws-cdk-lib/aws-scheduler";
import * as sqs from "aws-cdk-lib/aws-sqs";
import * as events from "aws-cdk-lib/aws-events";
import * as targets from "aws-cdk-lib/aws-events-targets";
import * as logs from "aws-cdk-lib/aws-logs";
import { AspectPriority, Aspects, CfnResource, Duration, RemovalPolicy, Stack } from "aws-cdk-lib";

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
import { deleteManagerProfile } from "./functions/delete-manager-profile/resource";
import { deleteTrainingSchedule } from "./functions/delete-training-schedule/resource";
import { createTrainingOption } from "./functions/create-training-option/resource";
import { createTrainingSchedule } from "./functions/create-training-schedule/resource";
import { updateTrainingParticipants } from "./functions/update-training-participants/resource";
import { scheduleProfileDeletion } from "./functions/schedule-profile-deletion/resource";
import { cancelProfileDeletion } from "./functions/cancel-profile-deletion/resource";
import { updateUserProfile } from "./functions/update-user-profile/resource";
import { getMatchMenuAvailability } from "./functions/get-match-menu-availability/resource";
import { getOrderedGlobalRanking } from "./functions/get-ordered-global-ranking/resource";
import { getManagerMatchHistory } from "./functions/get-manager-match-history/resource";
import { getFriendlyMatchOptions } from "./functions/get-friendly-match-options/resource";
import { claimDailyChallenge } from "./functions/claim-daily-challenge/resource";
import { claimFriendlyMatch } from "./functions/claim-friendly-match/resource";
import { getMatchSession } from "./functions/get-match-session/resource";
import { submitMatchCommand } from "./functions/submit-match-command/resource";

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
  deleteManagerProfile,
  deleteTrainingSchedule,
  createTrainingOption,
  createTrainingSchedule,
  updateTrainingParticipants,
  scheduleProfileDeletion,
  cancelProfileDeletion,
  updateUserProfile,
  getMatchMenuAvailability,
  getOrderedGlobalRanking,
  getManagerMatchHistory,
  getFriendlyMatchOptions,
  claimDailyChallenge,
  claimFriendlyMatch,
  getMatchSession,
  submitMatchCommand,
});

backend.storage.resources.bucket.grantDelete(
  backend.deleteManagerProfile.resources.lambda,
  "avatars/*",
);
backend.storage.resources.bucket.grantDelete(
  backend.updateUserProfile.resources.lambda,
  "avatars/*",
);
backend.storage.resources.bucket.grantReadWrite(
  backend.updateUserProfile.resources.lambda,
  "avatars/*",
);
backend.storage.resources.bucket.grantReadWrite(
  backend.updateUserProfile.resources.lambda,
  "avatar-staging/*",
);
backend.storage.resources.bucket.grantDelete(
  backend.updateUserProfile.resources.lambda,
  "avatar-staging/*",
);
backend.storage.resources.cfnResources.cfnBucket.lifecycleConfiguration = {
  rules: [
    {
      id: "ExpireUnclaimedAvatarUploads",
      prefix: "avatar-staging/",
      status: "Enabled",
      expirationInDays: 1,
    },
  ],
};
backend.deleteManagerProfile.addEnvironment(
  "AVATAR_BUCKET_NAME",
  backend.storage.resources.bucket.bucketName,
);
backend.updateUserProfile.addEnvironment(
  "AVATAR_BUCKET_NAME",
  backend.storage.resources.bucket.bucketName,
);

// Two small allocation counters, private to the first-season function. No player
// or profile records are stored here. Existing ranking/division numbers seed them.
const allocations = new dynamodb.Table(
  Stack.of(backend.initializeFirstSeason.resources.lambda),
  "OnboardingAllocations",
  {
    partitionKey: { name: "id", type: dynamodb.AttributeType.STRING },
    billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
    removalPolicy: RemovalPolicy.DESTROY,
  },
);
// A club draft precedes ManagerProfile. It must never enter standings, rollovers or profile lists.
const clubDrafts = new dynamodb.Table(
  Stack.of(backend.createInitialSquad.resources.lambda),
  "ClubDrafts",
  {
    partitionKey: { name: "id", type: dynamodb.AttributeType.STRING },
    billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
    removalPolicy: RemovalPolicy.DESTROY,
  },
);
function onboardingAccess(fn: typeof backend.createPlayer, model: string, actions: Array<string>) {
  const target =
    model === "Allocation"
      ? allocations
      : model === "ClubDraft"
        ? clubDrafts
        : backend.data.resources.tables[model];
  fn.addEnvironment("ONBOARDING_" + model, target.tableName);
  fn.resources.lambda.addToRolePolicy(
    new iam.PolicyStatement({
      resources: [target.tableArn],
      actions: actions.map((action) => "dynamodb:" + action),
    }),
  );
}
onboardingAccess(backend.createInitialSquad, "ClubDraft", ["GetItem", "PutItem", "DeleteItem"]);
onboardingAccess(backend.createInitialSquad, "ManagerProfile", ["ConditionCheckItem", "PutItem"]);
onboardingAccess(backend.createInitialSquad, "ProfileDeletionRun", ["ConditionCheckItem"]);
for (const fn of [backend.createPlayer, backend.initializeFirstSeason]) {
  onboardingAccess(fn, "ManagerProfile", ["GetItem", "UpdateItem"]);
  onboardingAccess(fn, "ProfileDeletionRun", ["ConditionCheckItem"]);
}
onboardingAccess(backend.createPlayer, "Player", ["GetItem", "PutItem", "UpdateItem"]);
onboardingAccess(backend.initializeFirstSeason, "Player", ["UpdateItem", "ConditionCheckItem"]);
onboardingAccess(backend.initializeFirstSeason, "Allocation", ["GetItem", "PutItem"]);
onboardingAccess(backend.initializeFirstSeason, "GlobalRanking", [
  "GetItem",
  "Scan",
  "PutItem",
  "ConditionCheckItem",
]);
onboardingAccess(backend.initializeFirstSeason, "BotTeam", ["DeleteItem"]);
onboardingAccess(backend.initializeFirstSeason, "Match", ["Scan", "UpdateItem"]);

const globalRankingTable = backend.data.resources.tables.GlobalRanking;
const matchSessionTable = backend.data.resources.tables.MatchSession;
backend.simulateSingleMatch.addEnvironment(
  "GLOBAL_RANKING_TABLE_NAME",
  globalRankingTable.tableName,
);
backend.simulateSingleMatch.addEnvironment("MATCH_SESSION_TABLE_NAME", matchSessionTable.tableName);
backend.simulateSingleMatch.resources.lambda.addToRolePolicy(
  new iam.PolicyStatement({
    actions: ["dynamodb:TransactWriteItems"],
    resources: [globalRankingTable.tableArn, matchSessionTable.tableArn],
  }),
);
backend.monthlySeasonRollover.addEnvironment(
  "DELETE_MANAGER_PROFILE_FUNCTION_NAME",
  backend.deleteManagerProfile.resources.lambda.functionName,
);
backend.deleteManagerProfile.resources.lambda.grantInvoke(
  backend.monthlySeasonRollover.resources.lambda,
);

// Amplify enables table replacement on index changes in a sandbox. Run after
// its default aspect so index updates are iterative and primary key changes fail safely.
Aspects.of(Stack.of(backend.data.resources.graphqlApi)).add(
  {
    visit(resource) {
      if (
        CfnResource.isCfnResource(resource) &&
        resource.cfnResourceType === "Custom::AmplifyDynamoDBTable"
      ) {
        resource.addPropertyOverride("replaceTableUponGsiUpdate", false);
        resource.addPropertyOverride("allowDestructiveGraphqlSchemaUpdates", false);
      }
    },
  },
  { priority: AspectPriority.DEFAULT + 1 },
);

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
  "MatchSession",
  "MatchLiveEvent",
  "MatchCommand",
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
  retryOnServiceExceptions: false,
});
simulateMatchTask.addRetry({
  errors: [
    "Lambda.ServiceException",
    "Lambda.AWSLambdaException",
    "Lambda.SdkClientException",
    "Lambda.TooManyRequestsException",
    "Lambda.Unknown",
    "States.Timeout",
  ],
  interval: Duration.seconds(5),
  backoffRate: 2,
  maxAttempts: 4,
  maxDelay: Duration.seconds(30),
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
for (const claimFunction of [backend.claimDailyChallenge, backend.claimFriendlyMatch]) {
  claimFunction.addEnvironment(
    "MATCH_SIMULATOR_STATE_MACHINE_ARN",
    matchSimulatorStateMachine.stateMachineArn,
  );
  matchSimulatorStateMachine.grantStartExecution(claimFunction.resources.lambda);
}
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
  payload = sfn.TaskInput.fromObject({}),
): tasks.LambdaInvoke => {
  const task = new tasks.LambdaInvoke(midnightJobsStack, id, {
    lambdaFunction,
    payload,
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
  sfn.TaskInput.fromObject({ scheduledTime: "{% $states.input.scheduledTime %}" }),
);
const cupDrawTask = createMidnightTask("DrawNextCupRound", backend.weeklyCupDraw.resources.lambda);

const succeeded = new sfn.Succeed(midnightJobsStack, "MidnightJobsCompleted");
const isMonday = sfn.Condition.jsonata(
  "{% ($floor($toMillis($states.input.scheduledTime) / 86400000) + 4) % 7 = 1 %}",
);
const scheduledWeekday = "($floor($toMillis($states.input.scheduledTime) / 86400000) + 4) % 7";
const isStandingsDay = sfn.Condition.jsonata(`{% ${scheduledWeekday} != 1 %}`);
const isFirstOfMonth = sfn.Condition.jsonata(
  "{% $substring($states.input.scheduledTime, 8, 2) = '01' %}",
);

const cupDrawChoice = new sfn.Choice(midnightJobsStack, "IsMondayForCupDraw")
  .when(isMonday, cupDrawTask)
  .otherwise(succeeded);
const standingsChoice = new sfn.Choice(midnightJobsStack, "IsTuesdayThroughSundayForStandings")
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
