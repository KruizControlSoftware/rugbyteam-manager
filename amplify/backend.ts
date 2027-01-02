import { onboardingPlayerFields } from "./functions/shared/onboarding-fields";
import { defineBackend } from "@aws-amplify/backend";
import { auth } from "./auth/resource";
import { data } from "./data/resource";
import { restrictDataAccess } from "./data/function-access";
import { verifyManagerProfileReads } from "./data/manager-profile-response";
import { deliveryLimit, monitorJobs, rolloverLimit } from "./job-monitoring";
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
import {
  LEASE_RETRY,
  MATCH_BUSY_ERROR,
  MATCH_WORKER_RETRY_ERROR,
} from "./functions/shared/match-recovery";
import { POST_MATCH_RETRY_ERROR } from "./functions/shared/match-settlement";
import { weeklyTrainingCycle } from "./functions/weekly-training-cycle/resource";
import { recomputeLeagueStandings } from "./functions/recompute-league-standings/resource";
import { weeklyCupDraw } from "./functions/weekly-cup-draw/resource";
import {
  lineupClubFields,
  lineupPlayerFields,
  matchOwnerFields,
  seasonProfileFields,
  heartbeatFields,
  matchControlFields,
} from "./functions/shared/lineup-fields";
import { saveManagerLineup } from "./functions/save-manager-lineup/resource";
import { getManagerSeasonView } from "./functions/get-manager-season-view/resource";
import { getTodayMatchState } from "./functions/get-today-match-state/resource";
import { deleteManagerProfile } from "./functions/delete-manager-profile/resource";
import {
  cleanupFields,
  deletionFields,
  deletionRunFields,
} from "./functions/shared/deletion-fields";
import { reconcileManagerLogins } from "./functions/reconcile-manager-logins/resource";
import {
  aliasScanAttributes,
  managerAliasPartitionKey,
  managerIdentityFields,
} from "./functions/reconcile-manager-logins/fields";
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
  reconcileManagerLogins,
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

restrictDataAccess(backend.data.resources.graphqlApi, backend);
verifyManagerProfileReads(backend.data.resources.cfnResources.cfnResolvers);

// Profile updates inspect and copy a staged object, then remove obsolete keys.
// Neither worker needs bucket listing, version access or permanent avatar reads.
const avatarObjects = backend.storage.resources.bucket.arnForObjects("avatars/*");
const stagedObjects = backend.storage.resources.bucket.arnForObjects("avatar-staging/*");
backend.deleteManagerProfile.resources.lambda.addToRolePolicy(
  new iam.PolicyStatement({ resources: [avatarObjects], actions: ["s3:DeleteObject"] }),
);
backend.updateUserProfile.resources.lambda.addToRolePolicy(
  new iam.PolicyStatement({
    resources: [avatarObjects],
    actions: ["s3:PutObject", "s3:DeleteObject"],
  }),
);
backend.updateUserProfile.resources.lambda.addToRolePolicy(
  new iam.PolicyStatement({
    resources: [stagedObjects],
    actions: ["s3:GetObject", "s3:DeleteObject"],
  }),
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
const managerPool = backend.auth.resources.userPool;
backend.deleteManagerProfile.addEnvironment("MANAGER_USER_POOL_ID", managerPool.userPoolId);
backend.deleteManagerProfile.resources.lambda.addToRolePolicy(
  new iam.PolicyStatement({
    resources: [managerPool.userPoolArn],
    actions: ["cognito-idp:AdminDeleteUser", "cognito-idp:AdminGetUser"],
  }),
);
const loginCheck = backend.reconcileManagerLogins;
loginCheck.addEnvironment("MANAGER_USER_POOL_ID", managerPool.userPoolId);
loginCheck.resources.lambda.addToRolePolicy(
  new iam.PolicyStatement({
    resources: [managerPool.userPoolArn],
    actions: ["cognito-idp:ListUsers", "cognito-idp:AdminGetUser"],
  }),
);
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
    timeToLiveAttribute: "expiresAt",
    billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
    removalPolicy: RemovalPolicy.DESTROY,
  },
);
// A reservation is an internal uniqueness constraint, never a public profile.
const managerAliases = new dynamodb.Table(
  Stack.of(backend.createInitialSquad.resources.lambda),
  "ManagerAliases",
  {
    partitionKey: { name: managerAliasPartitionKey, type: dynamodb.AttributeType.STRING },
    billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
    removalPolicy: RemovalPolicy.DESTROY,
  },
);
function tableAccess(
  fn: typeof backend.createPlayer,
  model: string,
  actions: Array<string>,
  conditions?: iam.PolicyStatementProps["conditions"],
) {
  const target =
    model === "Allocation"
      ? allocations
      : model === "ClubDraft"
        ? clubDrafts
        : model === "ManagerAlias"
          ? managerAliases
          : backend.data.resources.tables[model];
  fn.addEnvironment("ONBOARDING_" + model, target.tableName);
  fn.resources.lambda.addToRolePolicy(
    new iam.PolicyStatement({
      resources: [target.tableArn],
      actions: actions.map((action) => "dynamodb:" + action),
      conditions,
    }),
  );
}
tableAccess(backend.createInitialSquad, "ClubDraft", ["GetItem", "PutItem", "DeleteItem"]);
const inTransaction = { StringEquals: { "dynamodb:EnclosingOperation": "TransactWriteItems" } };
tableAccess(backend.recomputeLeagueStandings, "LeagueStanding", ["UpdateItem"], inTransaction);
tableAccess(backend.recomputeLeagueStandings, "LeagueStanding", ["GetItem"]);
tableAccess(backend.recomputeLeagueStandings, "Match", ["GetItem"]);
// Only the standings snapshot prefix is writable here. The season lease,
// phase and deletion checkpoints use bare month keys and remain inaccessible.
const standingsKeys = {
  "ForAllValues:StringLike": { "dynamodb:LeadingKeys": ["standings:*"] },
  Null: { "dynamodb:LeadingKeys": "false" },
};
tableAccess(backend.recomputeLeagueStandings, "MonthlyRolloverRun", ["GetItem"], standingsKeys);
tableAccess(backend.recomputeLeagueStandings, "MonthlyRolloverRun", ["PutItem"], {
  ...standingsKeys,
  ...inTransaction,
});
// Temporary Cup handovers share expiry storage with the rollover checkpoints.
// Neither club setup nor the draw may access the actual season checkpoints.
const cupHandoverKeys = {
  "ForAllValues:StringLike": { "dynamodb:LeadingKeys": ["cup-handover:*"] },
  Null: { "dynamodb:LeadingKeys": "false" },
};
tableAccess(backend.initializeFirstSeason, "MonthlyRolloverRun", ["PutItem"], {
  ...cupHandoverKeys,
  ...inTransaction,
});
tableAccess(backend.initializeFirstSeason, "Match", ["ConditionCheckItem"], inTransaction);
tableAccess(backend.weeklyCupDraw, "MonthlyRolloverRun", ["GetItem"], cupHandoverKeys);
tableAccess(backend.weeklyCupDraw, "MonthlyRolloverRun", ["ConditionCheckItem"], {
  ...cupHandoverKeys,
  ...inTransaction,
});
tableAccess(backend.weeklyCupDraw, "Match", ["PutItem", "ConditionCheckItem"], inTransaction);
tableAccess(backend.weeklyCupDraw, "Match", ["GetItem"]);
tableAccess(backend.weeklyCupDraw, "ManagerProfile", ["ConditionCheckItem"], inTransaction);
tableAccess(
  backend.createInitialSquad,
  "ManagerProfile",
  ["ConditionCheckItem", "PutItem"],
  inTransaction,
);
tableAccess(backend.createInitialSquad, "ProfileDeletionRun", ["ConditionCheckItem"]);
tableAccess(backend.createInitialSquad, "ManagerAlias", ["PutItem"], inTransaction);
tableAccess(backend.updateUserProfile, "ManagerAlias", ["PutItem", "DeleteItem"], inTransaction);
tableAccess(backend.updateUserProfile, "ManagerProfile", ["UpdateItem"], inTransaction);
tableAccess(backend.deleteManagerProfile, "ManagerAlias", ["DeleteItem"], inTransaction);
for (const fn of [backend.scheduleProfileDeletion, backend.cancelProfileDeletion]) {
  tableAccess(fn, "ManagerProfile", ["GetItem"], projectedRead(deletionFields));
}
tableAccess(
  backend.deleteManagerProfile,
  "ManagerProfile",
  ["GetItem"],
  projectedRead(cleanupFields),
);
tableAccess(
  backend.deleteManagerProfile,
  "ProfileDeletionRun",
  ["GetItem"],
  projectedRead(deletionRunFields),
);
tableAccess(backend.deleteManagerProfile, "ManagerProfile", ["DeleteItem"], inTransaction);
tableAccess(
  backend.deleteManagerProfile,
  "ProfileDeletionRun",
  ["ConditionCheckItem", "DeleteItem"],
  inTransaction,
);
tableAccess(backend.deleteManagerProfile, "ClubDraft", ["PutItem"], inTransaction);

// Registration checks one owner's key. Only avatar cleanup scans the profile table.
function projectedRead(attributes: Array<string>) {
  return {
    "ForAllValues:StringEquals": { "dynamodb:Attributes": attributes },
    Null: { "dynamodb:Attributes": "false" },
    StringEqualsIfExists: { "dynamodb:Select": "SPECIFIC_ATTRIBUTES" },
  };
}
tableAccess(loginCheck, "ManagerAlias", ["Scan"], projectedRead(aliasScanAttributes));
tableAccess(loginCheck, "ManagerProfile", ["GetItem"], projectedRead(managerIdentityFields));
tableAccess(loginCheck, "ManagerProfile", ["UpdateItem"], {
  ...projectedRead([...managerIdentityFields, "updatedAt"]),
  StringEqualsIfExists: { "dynamodb:ReturnValues": "NONE" },
});
for (const fn of [
  backend.createInitialSquad,
  backend.updateUserProfile,
  backend.createTrainingOption,
  backend.getManagerMatchHistory,
  backend.getTodayMatchState,
]) {
  tableAccess(fn, "ManagerProfile", ["GetItem"], projectedRead(matchOwnerFields));
}
tableAccess(
  backend.getManagerSeasonView,
  "ManagerProfile",
  ["GetItem"],
  projectedRead(seasonProfileFields),
);
tableAccess(
  backend.recordManagerHeartbeat,
  "ManagerProfile",
  ["GetItem"],
  projectedRead(heartbeatFields),
);
tableAccess(backend.recordManagerHeartbeat, "ManagerProfile", ["UpdateItem"], {
  ...projectedRead([...heartbeatFields, "lastActiveAtIso", "updatedAt"]),
  StringEqualsIfExists: { "dynamodb:ReturnValues": "NONE" },
});
tableAccess(
  backend.createTrainingOption,
  "TrainingOption",
  ["GetItem"],
  projectedRead(["id", "managerProfileId", "owner", "updatedAt"]),
);
tableAccess(
  backend.updateUserProfile,
  "ManagerProfile",
  ["Scan"],
  projectedRead(["id", "avatarKey", "avatarCleanupKey"]),
);
tableAccess(
  backend.deleteManagerProfile,
  "SeasonArchive",
  ["Scan"],
  projectedRead(["id", "standings"]),
);
tableAccess(
  backend.deleteManagerProfile,
  "ManagerProfile",
  ["Scan"],
  projectedRead([
    "id",
    "avatarKey",
    "avatarCleanupKey",
    "dailyChallengeOpponentTeamId",
    "friendlyMatchClaimsJson",
  ]),
);
tableAccess(backend.deleteManagerProfile, "SeasonArchive", ["UpdateItem"], inTransaction);
for (const fn of [backend.createPlayer, backend.initializeFirstSeason]) {
  tableAccess(fn, "ManagerProfile", ["GetItem", "UpdateItem"]);
  tableAccess(fn, "ProfileDeletionRun", ["ConditionCheckItem"]);
}
tableAccess(backend.createPlayer, "Player", ["GetItem", "PutItem", "UpdateItem"]);
tableAccess(backend.createPlayer, "Player", ["ConditionCheckItem"], inTransaction);
tableAccess(
  backend.initializeFirstSeason,
  "Player",
  ["GetItem"],
  transactionRead(onboardingPlayerFields),
);
tableAccess(backend.initializeFirstSeason, "Player", ["UpdateItem", "ConditionCheckItem"]);
tableAccess(backend.initializeFirstSeason, "Allocation", ["GetItem", "PutItem"]);
tableAccess(backend.initializeFirstSeason, "GlobalRanking", [
  "GetItem",
  "Scan",
  "PutItem",
  "ConditionCheckItem",
]);
tableAccess(backend.initializeFirstSeason, "BotTeam", ["DeleteItem"]);
tableAccess(backend.initializeFirstSeason, "Match", ["Scan", "UpdateItem"]);

// Only the two server functions can commit these multi-record changes.
// DynamoDB authorizes each operation in a transaction against its own table.
for (const fn of [backend.dailyNeglectDecay, backend.saveManagerLineup]) {
  tableAccess(fn, "ProfileDeletionRun", ["ConditionCheckItem"]);
}
tableAccess(backend.saveManagerLineup, "ManagerProfile", [
  "GetItem",
  "UpdateItem",
  "ConditionCheckItem",
]);
tableAccess(backend.dailyNeglectDecay, "ManagerProfile", [
  "GetItem",
  "UpdateItem",
  "ConditionCheckItem",
]);
tableAccess(backend.saveManagerLineup, "Player", ["UpdateItem", "ConditionCheckItem"]);

// Read the same slot assignments for the owner, opponent previews and kick-off.
// No access to private drafts through these additional grants.
function transactionRead(fields: Array<string>) {
  return {
    ...projectedRead(fields),
    StringEquals: { "dynamodb:EnclosingOperation": "TransactGetItems" },
  };
}
for (const fn of [
  backend.simulateSingleMatch,
  backend.getFriendlyMatchOptions,
  backend.claimFriendlyMatch,
  backend.claimDailyChallenge,
  backend.saveManagerLineup,
]) {
  tableAccess(fn, "Player", ["GetItem"], transactionRead(lineupPlayerFields));
}
// Claim and save handlers already have GetItem on ManagerProfile.
tableAccess(
  backend.getMatchMenuAvailability,
  "ManagerProfile",
  ["GetItem"],
  transactionRead(matchOwnerFields),
);
for (const fn of [backend.getMatchSession, backend.submitMatchCommand]) {
  tableAccess(fn, "ManagerProfile", ["GetItem"], transactionRead(matchControlFields));
}
tableAccess(
  backend.simulateSingleMatch,
  "ManagerProfile",
  ["GetItem"],
  transactionRead(lineupClubFields),
);
// A ranked club may still be awaiting the squad-state index backfill.
tableAccess(
  backend.getFriendlyMatchOptions,
  "ManagerProfile",
  ["GetItem"],
  transactionRead([...lineupClubFields, "teamName"]),
);

tableAccess(backend.dailyNeglectDecay, "Player", ["UpdateItem"]);
for (const model of ["Player", "TrainingSchedule", "TrainingOption"]) {
  tableAccess(
    backend.dailyNeglectDecay,
    model,
    ["BatchGetItem"],
    projectedRead(["id", "owner", "managerProfileId", "updatedAt"]),
  );
}
tableAccess(backend.dailyNeglectDecay, "DailySettlement", ["GetItem", "PutItem", "UpdateItem"]);
tableAccess(backend.dailyNeglectDecay, "TrainingSchedule", ["GetItem", "UpdateItem"]);

// Each planner mutation compares the same manager revision in its transaction.
for (const fn of [
  backend.createTrainingSchedule,
  backend.updateTrainingParticipants,
  backend.deleteTrainingSchedule,
  backend.weeklyTrainingCycle,
]) {
  tableAccess(fn, "ManagerProfile", ["GetItem", "UpdateItem"]);
  tableAccess(fn, "ProfileDeletionRun", ["ConditionCheckItem"]);
}
for (const fn of [backend.createTrainingSchedule, backend.updateTrainingParticipants]) {
  tableAccess(fn, "TrainingOption", ["GetItem", "ConditionCheckItem"]);
  tableAccess(fn, "Player", ["BatchGetItem"], projectedRead(["id", "owner", "managerProfileId"]));
  tableAccess(fn, "Player", ["ConditionCheckItem"]);
}
tableAccess(backend.createTrainingSchedule, "TrainingSchedule", [
  "GetItem",
  "PutItem",
  "ConditionCheckItem",
]);
tableAccess(backend.updateTrainingParticipants, "TrainingSchedule", [
  "GetItem",
  "UpdateItem",
  "ConditionCheckItem",
]);
tableAccess(backend.deleteTrainingSchedule, "TrainingSchedule", [
  "GetItem",
  "DeleteItem",
  "ConditionCheckItem",
]);
tableAccess(backend.deleteTrainingSchedule, "DailySettlement", ["GetItem", "UpdateItem"]);
tableAccess(backend.deleteTrainingSchedule, "WeeklyCycleRun", ["GetItem", "UpdateItem"]);
tableAccess(backend.weeklyTrainingCycle, "TrainingSchedule", [
  "GetItem",
  "ConditionCheckItem",
  "PutItem",
  "DeleteItem",
]);
tableAccess(backend.weeklyTrainingCycle, "WeeklyCycleRun", ["GetItem", "PutItem"]);

// Only weekly rollover can activate a pending kick-off and reschedule fixtures.
tableAccess(backend.updatePreferredMatchTime, "ManagerProfile", ["GetItem", "UpdateItem"]);
tableAccess(backend.updatePreferredMatchTime, "ProfileDeletionRun", ["ConditionCheckItem"]);
tableAccess(backend.weeklyTrainingCycle, "Match", ["UpdateItem"]);

// Monthly checkpoints and per-club changes share the existing tables.
const monthly = backend.monthlySeasonRollover;
tableAccess(monthly, "MonthlyRolloverRun", ["GetItem", "UpdateItem"]);
tableAccess(monthly, "ManagerProfile", ["GetItem", "UpdateItem", "ConditionCheckItem"]);
tableAccess(monthly, "ProfileDeletionRun", ["ConditionCheckItem"]);
tableAccess(monthly, "Player", ["UpdateItem", "DeleteItem"]);
tableAccess(
  monthly,
  "Player",
  ["BatchGetItem"],
  projectedRead(["id", "owner", "managerProfileId", "updatedAt"]),
);
tableAccess(monthly, "TrainingSchedule", ["UpdateItem", "DeleteItem"]);
tableAccess(
  monthly,
  "TrainingSchedule",
  ["GetItem"],
  projectedRead(["id", "managerProfileId", "weekNumber", "owner", "updatedAt", "cleanupStartedAt"]),
);
tableAccess(monthly, "Match", ["GetItem"]);
tableAccess(monthly, "MatchSession", ["BatchGetItem"], {
  "ForAllValues:StringEquals": { "dynamodb:Attributes": ["id", "status"] },
  StringEqualsIfExists: { "dynamodb:Select": "SPECIFIC_ATTRIBUTES" },
  Null: { "dynamodb:Attributes": "false" },
});
monthly.addEnvironment(
  "RECOVERY_DISPATCHER_NAME",
  backend.dailyMatchDispatcher.resources.lambda.functionName,
);
backend.dailyMatchDispatcher.resources.lambda.grantInvoke(monthly.resources.lambda);

// All paths to a live game share the same per-manager reservation.
for (const fn of [
  backend.claimFriendlyMatch,
  backend.claimDailyChallenge,
  backend.dailyMatchDispatcher,
]) {
  tableAccess(fn, "ManagerProfile", ["GetItem", "UpdateItem"]);
  tableAccess(fn, "ProfileDeletionRun", ["ConditionCheckItem"]);
}
for (const fn of [backend.claimFriendlyMatch, backend.claimDailyChallenge]) {
  tableAccess(fn, "Match", ["GetItem", "PutItem", "ConditionCheckItem"]);
  tableAccess(fn, "GlobalRanking", ["ConditionCheckItem"]);
}
tableAccess(backend.dailyMatchDispatcher, "Match", ["GetItem", "UpdateItem", "ConditionCheckItem"]);
tableAccess(backend.simulateSingleMatch, "Match", ["GetItem", "UpdateItem"]);
tableAccess(backend.simulateSingleMatch, "ManagerProfile", ["UpdateItem"]);

// A command and its receipt must always commit together. The worker only needs
// the command table for strongly consistent catch-up at the end of play.
tableAccess(backend.submitMatchCommand, "MatchCommand", ["PutItem"], inTransaction);
tableAccess(backend.submitMatchCommand, "MatchCommand", ["GetItem"]);
tableAccess(backend.submitMatchCommand, "MatchSession", ["UpdateItem"], {
  ...inTransaction,
  StringEqualsIfExists: { "dynamodb:ReturnValues": "NONE" },
  "ForAllValues:StringEquals": {
    "dynamodb:Attributes": [
      "id",
      "matchId",
      "startedAtIso",
      "status",
      "commandsClosed",
      "acceptedCommandIds",
      "homeCommandBytesLeft",
      "awayCommandBytesLeft",
      "homeInstructionAt",
      "awayInstructionAt",
    ],
  },
  Null: { "dynamodb:Attributes": "false" },
});
tableAccess(backend.simulateSingleMatch, "MatchCommand", ["BatchGetItem"]);

const globalRankingTable = backend.data.resources.tables.GlobalRanking;
const matchSessionTable = backend.data.resources.tables.MatchSession;
backend.simulateSingleMatch.addEnvironment(
  "GLOBAL_RANKING_TABLE_NAME",
  globalRankingTable.tableName,
);
backend.simulateSingleMatch.addEnvironment("MATCH_SESSION_TABLE_NAME", matchSessionTable.tableName);
backend.simulateSingleMatch.resources.lambda.addToRolePolicy(
  new iam.PolicyStatement({
    actions: ["dynamodb:UpdateItem"],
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
// Legacy MatchHistory.expiresAt points at the very next month. Enabling
// that field would erase the previous season while it is still visible.
backend.data.resources.cfnResources.amplifyDynamoDbTables.MatchHistory.timeToLiveAttribute = {
  attributeName: "historyExpiresAt",
  enabled: true,
};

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
    "Lambda.ClientExecutionTimeoutException",
    "Runtime.ExitError",
    "Runtime.OutOfMemory",
    "Sandbox.Timedout",
    "States.Timeout",
    POST_MATCH_RETRY_ERROR,
    MATCH_WORKER_RETRY_ERROR,
  ],
  interval: Duration.seconds(5),
  backoffRate: 2,
  maxAttempts: 4,
  maxDelay: Duration.seconds(30),
});

// A hard stop can leave the entire lease outstanding. Give contention its
// own budget so recovery still runs after expiry, even on the last task retry.
simulateMatchTask.addRetry({
  errors: [MATCH_BUSY_ERROR],
  interval: Duration.seconds(LEASE_RETRY.intervalSeconds),
  backoffRate: LEASE_RETRY.backoffRate,
  maxAttempts: LEASE_RETRY.maxAttempts,
  maxDelay: Duration.seconds(LEASE_RETRY.maxDelaySeconds),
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

// Result signals are asynchronous. Their scheduled invocations remain the
// recovery path, so the match worker never needs to start a rollover.
for (const [variable, worker] of [
  ["RESULT_STANDINGS_FUNCTION", backend.recomputeLeagueStandings],
  ["RESULT_CUP_FUNCTION", backend.weeklyCupDraw],
] as const) {
  backend.simulateSingleMatch.addEnvironment(variable, worker.resources.lambda.functionName);
  backend.simulateSingleMatch.resources.lambda.addToRolePolicy(
    new iam.PolicyStatement({
      actions: ["lambda:InvokeFunction"],
      resources: [worker.resources.lambda.functionArn],
    }),
  );
}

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
    queryLanguage: sfn.QueryLanguage.JSONATA,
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
  sfn.TaskInput.fromObject({ scheduledTime: "{% $states.input.scheduledTime %}" }),
);
// Also retry a failed checkpoint, a live game delaying deletion, or a timed-out
// invocation. The final attempts outlast the five-minute worker and its lease.
monthlyRolloverTask.addRetry({
  errors: ["States.ALL"],
  interval: Duration.seconds(45),
  backoffRate: 2,
  maxAttempts: 4,
});
const weeklyTrainingTask = createMidnightTask(
  "RunWeeklyTrainingRollover",
  backend.weeklyTrainingCycle.resources.lambda,
);
const leagueStandingsTask = createMidnightTask(
  "RecomputeLeagueStandings",
  backend.recomputeLeagueStandings.resources.lambda,
  sfn.TaskInput.fromObject({ scheduledTime: "{% $states.input.scheduledTime %}" }),
);
const cupDrawTask = createMidnightTask(
  "DrawNextCupRound",
  backend.weeklyCupDraw.resources.lambda,
  sfn.TaskInput.fromObject({ scheduledTime: "{% $states.input.scheduledTime %}" }),
);
// Check once a day after the competition jobs. An unavailable directory
// must not postpone today's matches, training or Cup draw.
const loginCheckTask = createMidnightTask("ReconcileManagerLogins", loginCheck.resources.lambda);
// A transient read, transaction conflict or unfinished result needs another
// pass even when the Lambda service itself was reachable. Allow enough time
// for a four-minute game. Exhausted retries use the existing failure queue.
for (const task of [leagueStandingsTask, cupDrawTask, loginCheckTask]) {
  task.addRetry({
    errors: ["States.ALL"],
    interval: Duration.seconds(30),
    backoffRate: 2,
    maxAttempts: 4,
  });
}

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
  .when(isMonday, cupDrawTask.next(loginCheckTask))
  .otherwise(loginCheckTask);
loginCheckTask.next(succeeded);
const standingsChoice = new sfn.Choice(midnightJobsStack, "IsTuesdayThroughSundayForStandings")
  .when(isStandingsDay, leagueStandingsTask.next(cupDrawChoice))
  .otherwise(cupDrawChoice);
const trainingChoice = new sfn.Choice(midnightJobsStack, "IsMondayForTraining")
  .when(isMonday, weeklyTrainingTask.next(standingsChoice))
  .otherwise(standingsChoice);
const monthlyChoice = new sfn.Choice(midnightJobsStack, "IsFirstOfMonth")
  .when(isFirstOfMonth, monthlyRolloverTask.next(trainingChoice))
  .otherwise(trainingChoice);

// Keep the GMT date stable across page retries. Only a cursor and a failure
// flag cross task boundaries. No roster or manager identifiers in the workflow.
const lossesPage = new tasks.LambdaInvoke(midnightJobsStack, "ApplyDailyPlayerLosses", {
  lambdaFunction: backend.dailyNeglectDecay.resources.lambda,
  queryLanguage: sfn.QueryLanguage.JSONATA,
  payloadResponseOnly: true,
  retryOnServiceExceptions: false,
  payload: sfn.TaskInput.fromObject({
    trigger: "midnight",
    time: "{% $states.input.scheduledTime %}",
    nextToken: "{% $exists($states.input.nextToken) ? $states.input.nextToken : null %}",
    retry: "{% $states.context.State.RetryCount %}",
    failed: "{% $states.input.failed = true %}",
  }),
});
lossesPage.addRetry({
  errors: ["States.ALL"],
  interval: Duration.seconds(45),
  backoffRate: 2,
  maxAttempts: 3,
});
// Only advance the season after every page finished yesterday's training
// and decay. Preserve the scheduled time across all retries and pages.
lossesPage.next(
  new sfn.Choice(midnightJobsStack, "MorePlayerLosses")
    .when(sfn.Condition.jsonata("{% $states.input.nextToken != null %}"), lossesPage)
    .when(
      sfn.Condition.jsonata("{% $states.input.failed = true %}"),
      new sfn.Fail(midnightJobsStack, "TrainingSettlementFailed"),
    )
    .otherwise(monthlyChoice),
);

const midnightSeasonStateMachine = new sfn.StateMachine(
  midnightJobsStack,
  "MidnightSeasonJobsStateMachine",
  {
    stateMachineName: "rugbyteam-manager-midnight-season-jobs",
    stateMachineType: sfn.StateMachineType.STANDARD,
    queryLanguage: sfn.QueryLanguage.JSONATA,
    definitionBody: sfn.DefinitionBody.fromChainable(lossesPage),
    timeout: rolloverLimit,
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
  loginCheck.resources.lambda,
  backend.dailyNeglectDecay.resources.lambda,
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
      maximumEventAgeInSeconds: deliveryLimit.toSeconds(),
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
      stateMachineArn: [
        midnightSeasonStateMachine.stateMachineArn,
        matchSimulatorStateMachine.stateMachineArn,
      ],
      status: ["FAILED", "TIMED_OUT", "ABORTED"],
    },
  },
});
failedExecutionRule.addTarget(
  new targets.SqsQueue(midnightJobFailureQueue, {
    deadLetterQueue: failedEventDeliveryQueue,
    // Keep game input and output out of the operational notification.
    message: events.RuleTargetInput.fromObject({
      executionArn: events.EventField.fromPath("$.detail.executionArn"),
      stateMachineArn: events.EventField.fromPath("$.detail.stateMachineArn"),
      status: events.EventField.fromPath("$.detail.status"),
      time: events.EventField.time,
    }),
  }),
);

monitorJobs(midnightJobsStack, {
  midnightArn: midnightSeasonStateMachine.stateMachineArn,
  simulatorArn: matchSimulatorStateMachine.stateMachineArn,
  dispatcherName: backend.dailyMatchDispatcher.resources.lambda.functionName,
  failureRuleName: failedExecutionRule.ruleName,
  jobQueueName: midnightJobFailureQueue.queueName,
  deliveryQueueName: failedEventDeliveryQueue.queueName,
});
