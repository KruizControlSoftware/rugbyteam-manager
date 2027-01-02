import { Stack } from "aws-cdk-lib";
import type { IGraphqlApi } from "aws-cdk-lib/aws-appsync";
import { CfnPolicy } from "aws-cdk-lib/aws-iam";
import type { IFunction } from "aws-cdk-lib/aws-lambda";
import { z } from "zod";

// The allowlist is reviewed source. Never expand permissions automatically from
// handler code. The regression test compares it with each bundled entry point.
const profileUpdate = ["getManagerProfile", "updateManagerProfile"];
const matchClaim = [
  "getGlobalRanking",
  "getManagerProfile",
  "listGlobalRankingsByGlobalRankingPartition",
  "listMatchesByAwayTeamAndDate",
  "listMatchesByHomeTeamAndDate",
  "listMatchesByStatusAndDate",
  "listPlayersByManagerProfileId",
];

export const dataFields = {
  createPlayer: ["getPlayer", "listPlayersByManagerProfileId"],
  createInitialSquad: ["listProfileDeletionRunsByOwnerSub"],
  saveManagerLineup: ["listPlayersByManagerProfileId"],
  getManagerSeasonView: [
    "getMatchSession",
    "listMatchesBySeasonDivisionAndCompetition",
    "listMatchesByCupLevelAndSeason",
    "listArchivesByDivisionAndSeason",
    "listBotsBySeasonAndDivision",
    "listMatchesByAwayTeamAndDate",
    "listMatchesByHomeTeamAndDate",
    "listStandingsBySeasonAndDivision",
  ],
  getTodayMatchState: ["listMatchesByAwayTeamAndDate", "listMatchesByHomeTeamAndDate"],
  getMatchMenuAvailability: [
    "getGlobalRanking",
    "getManagerProfile",
    "listGlobalRankingsByGlobalRankingPartition",
    "listMatchesByAwayTeamAndDate",
    "listMatchesByHomeTeamAndDate",
    "listMatchesByStatusAndDate",
  ],
  getOrderedGlobalRanking: ["getManagerProfile", "listGlobalRankingsByGlobalRankingPartition"],
  getManagerMatchHistory: [
    "listMatchHistoryByManagerAndDate",
    "listMatchesByAwayTeamAndDate",
    "listMatchesByHomeTeamAndDate",
  ],
  getFriendlyMatchOptions: [
    "getGlobalRanking",
    "getManagerProfile",
    "listGlobalRankingsByGlobalRankingPartition",
    "listManagersBySquadState",
    "listMatchHistoryByManagerAndDate",
    "listMatchesByAwayTeamAndDate",
    "listMatchesByHomeTeamAndDate",
    "listMatchesByStatusAndDate",
    "listPlayersByManagerProfileId",
  ],
  claimDailyChallenge: matchClaim,
  claimFriendlyMatch: matchClaim,
  submitMatchCommand: ["getMatch", "updateMatchCommand"],
  getMatchSession: [
    "getManagerProfile",
    "getMatch",
    "getMatchSession",
    "listMatchCommandsByMatchAndTime",
  ],
  dailyNeglectDecay: [
    "getDailySettlement",
    "getManagerProfile",
    "getMatch",
    "getProfileDeletionRun",
    "listDailySettlementsByStatusAndDate",
    "listManagerProfiles",
    "listMatchesByAwayTeamAndDate",
    "listMatchesByHomeTeamAndDate",
    "listPlayersByManagerProfileId",
    "listTrainingOptionsByManagerProfileId",
    "listTrainingSchedulesByManagerAndWeek",
  ],
  weeklyTrainingCycle: [
    "listManagerProfiles",
    "listMatchesByAwayTeamAndDate",
    "listMatchesByHomeTeamAndDate",
    "listTrainingSchedulesByManagerAndWeek",
  ],
  monthlySeasonRollover: [
    "createBotTeam",
    "createMatch",
    "createMatchHistory",
    "createSeasonArchive",
    "deleteBotTeam",
    "deleteDailySettlement",
    "deleteLeagueStanding",
    "deleteMatch",
    "deleteMatchCommand",
    "deleteMatchLiveEvent",
    "deleteMatchSession",
    "deleteMatchSimulation",
    "deleteWeeklyCycleRun",
    "getBotTeam",
    "getMatch",
    "getMatchHistory",
    "getMatchSession",
    "getMatchSimulation",
    "getSeasonArchive",
    "listArchivesByDivisionAndSeason",
    "listBotsBySeasonAndDivision",
    "listDailySettlementsByManagerAndStatus",
    "listDailySettlementsByStatusAndDate",
    "listManagerProfiles",
    "listManagersByPartitionAndDeletionDate",
    "listManagersBySquadState",
    "listMatchCommandsByMatchAndTime",
    "listMatchLiveEventsByMatchAndSequence",
    "listMatchesBySeasonAndCompetition",
    "listMatchesBySeasonDivisionAndCompetition",
    "listPlayersByManagerProfileId",
    "listProfileDeletionRuns",
    "listStandingsBySeasonAndDivision",
    "listTrainingSchedules",
    "listTrainingSchedulesByManagerAndWeek",
    "listWeeklyCycleRunsByManagerAndStatus",
    "listWeeklyCycleRunsByStatusAndWeek",
    "updateDailySettlement",
    "updateWeeklyCycleRun",
  ],
  initializeFirstSeason: [
    "createBotTeam",
    "createMatch",
    "getBotTeam",
    "getMatch",
    "listBotsBySeasonAndDivision",
    "listManagerProfiles",
    "listMatchesBySeasonAndCompetition",
    "listPlayersByManagerProfileId",
  ],
  simulateSingleMatch: [
    "createMatchHistory",
    "createMatchLiveEvent",
    "createMatchSession",
    "createMatchSimulation",
    "getBotTeam",
    "getGlobalRanking",
    "getManagerProfile",
    "getMatch",
    "getMatchHistory",
    "getMatchLiveEvent",
    "getMatchSession",
    "getMatchSimulation",
    "listMatchCommandsByMatchAndTime",
    "listPlayersByManagerProfileId",
    "onUpdateMatchCommand",
    "updateManagerProfile",
    "updateMatchSession",
  ],
  dailyMatchDispatcher: ["getManagerProfile", "listMatchesByStatusAndDate"],
  recomputeLeagueStandings: [
    "listMatchesBySeasonAndCompetition",
    "listMatchesBySeasonDivisionAndCompetition",
  ],
  weeklyCupDraw: [
    "getManagerProfile",
    "listMatchesBySeasonAndCompetition",
    "listMatchesByStatusAndDate",
  ],
  deleteManagerProfile: [
    "createProfileDeletionRun",
    "deleteDailySettlement",
    "deleteGlobalRanking",
    "deleteLeagueStanding",
    "deleteMatch",
    "deleteMatchCommand",
    "deleteMatchHistory",
    "deleteMatchLiveEvent",
    "deleteMatchSession",
    "deleteMatchSimulation",
    "deletePlayer",
    "deleteTrainingOption",
    "deleteTrainingSchedule",
    "deleteWeeklyCycleRun",
    "getManagerProfile",
    "getMatch",
    "getMatchSession",
    "getMatchSimulation",
    "listDailySettlementsByManagerAndStatus",
    "listMatchCommandsByMatchAndTime",
    "listMatchHistoryByManagerAndDate",
    "listMatchLiveEventsByMatchAndSequence",
    "listMatchesByAwayTeamAndDate",
    "listMatchesByHomeTeamAndDate",
    "listPlayersByManagerProfileId",
    "listStandingsByTeamId",
    "listTrainingOptionsByManagerProfileId",
    "listTrainingSchedulesByManagerAndWeek",
    "listWeeklyCycleRunsByManagerAndStatus",
    "updateManagerProfile",
    "updateProfileDeletionRun",
  ],
  scheduleProfileDeletion: ["updateManagerProfile"],
  cancelProfileDeletion: ["updateManagerProfile"],
  updateUserProfile: profileUpdate,
  deleteTrainingSchedule: [
    "listDailySettlementsByManagerAndStatus",
    "listTrainingSchedulesByManagerAndWeek",
    "listWeeklyCycleRunsByManagerAndStatus",
  ],
  createTrainingOption: [
    "createTrainingOption",
    "deleteTrainingOption",
    "getManagerProfile",
    "getProfileDeletionRun",
    "updateTrainingOption",
  ],
  createTrainingSchedule: ["listTrainingSchedulesByManagerAndWeek"],
  updateTrainingParticipants: ["listTrainingSchedulesByManagerAndWeek"],
} as const;

type FunctionName = keyof typeof dataFields;
// Amplify numbers grants by their order in the schema. Removing a grant can
// then move every subsequent inline policy to a different role during an
// update, temporarily exceeding IAM's per-role limit. Keep the existing CDK
// logical IDs attached to their functions. New functions get a name-based ID.
const deployedPolicyIds: Partial<Record<FunctionName, string>> = {
  createPlayer: "GraphqlAccessPolicy11EF5618C",
  createInitialSquad: "GraphqlAccessPolicy2990D371F",
  saveManagerLineup: "GraphqlAccessPolicy3BD16E2F4",
  getManagerSeasonView: "GraphqlAccessPolicy4F8621382",
  getTodayMatchState: "GraphqlAccessPolicy5A6E9D2F2",
  getMatchMenuAvailability: "GraphqlAccessPolicy62259CAE8",
  getOrderedGlobalRanking: "GraphqlAccessPolicy7D6F30896",
  getManagerMatchHistory: "GraphqlAccessPolicy80DBA7F8D",
  getFriendlyMatchOptions: "GraphqlAccessPolicy9985CE73C",
  claimDailyChallenge: "GraphqlAccessPolicy10076BA543",
  claimFriendlyMatch: "GraphqlAccessPolicy114D0C9041",
  submitMatchCommand: "GraphqlAccessPolicy12AB7233AF",
  getMatchSession: "GraphqlAccessPolicy13E8FC8136",
  dailyNeglectDecay: "GraphqlAccessPolicy148EE967A3",
  weeklyTrainingCycle: "GraphqlAccessPolicy15B7A602DD",
  monthlySeasonRollover: "GraphqlAccessPolicy16765F31CC",
  initializeFirstSeason: "GraphqlAccessPolicy17AAB787CC",
  simulateSingleMatch: "GraphqlAccessPolicy1918E4C6AC",
  dailyMatchDispatcher: "GraphqlAccessPolicy20F4074B94",
  recomputeLeagueStandings: "GraphqlAccessPolicy21DCE81505",
  weeklyCupDraw: "GraphqlAccessPolicy2257B17D5C",
  deleteManagerProfile: "GraphqlAccessPolicy2335B71D75",
  scheduleProfileDeletion: "GraphqlAccessPolicy2470CE992E",
  cancelProfileDeletion: "GraphqlAccessPolicy25DEC1CBF4",
  updateUserProfile: "GraphqlAccessPolicy268372D9A5",
  deleteTrainingSchedule: "GraphqlAccessPolicy27A7307E50",
  createTrainingOption: "GraphqlAccessPolicy2861135174",
  createTrainingSchedule: "GraphqlAccessPolicy2929AD4B06",
  updateTrainingParticipants: "GraphqlAccessPolicy301764015A",
};

function isDataFunction(name: string): name is FunctionName {
  return Object.hasOwn(dataFields, name);
}

type DataFunctions = Record<FunctionName, { resources: { lambda: IFunction } }>;

const generatedGrant = z.object({
  Statement: z.tuple([
    z.object({ Action: z.literal("appsync:GraphQL"), Effect: z.literal("Allow") }),
    z.object({ Action: z.literal("s3:GetObject"), Effect: z.literal("Allow") }),
  ]),
});

function fieldArn(api: IGraphqlApi, field: string) {
  if (!/^[a-zA-Z][a-zA-Z0-9_]*$/.test(field)) {
    throw new Error("Invalid AppSync field: " + field);
  }
  const base = api.arn + "/types/";
  if (/^(get|list)[A-Z]/.test(field)) {
    return base + "Query/fields/" + field;
  }
  if (/^(create|update|delete)[A-Z]/.test(field)) {
    return base + "Mutation/fields/" + field;
  }
  if (field === "onUpdateMatchCommand") {
    return base + "Subscription/fields/" + field;
  }
  throw new Error("Unknown AppSync operation: " + field);
}

// Amplify's allow.resource only scopes to whole operation types. Retain the
// generated role attachment, SSM configuration and model introspection grant.
// Match on role, never on creation order. Fail synthesis on unexpected grants
// so an Amplify upgrade cannot silently restore API-wide access.
export function restrictDataAccess(api: IGraphqlApi, functions: DataFunctions) {
  const stack = Stack.of(api);
  const byRole = new Map<string, FunctionName>();
  for (const name in dataFields) {
    if (!isDataFunction(name)) {
      continue;
    }
    const role = functions[name].resources.lambda.role;
    if (!role) {
      throw new Error("Missing execution role for " + name);
    }
    const key = JSON.stringify(stack.resolve(role.roleName));
    if (byRole.has(key)) {
      throw new Error("Unexpected shared execution role for " + name);
    }
    byRole.set(key, name);
  }

  for (const policy of stack.node.children) {
    if (!policy.node.id.startsWith("GraphqlAccessPolicy")) {
      continue;
    }
    const resource = policy.node.defaultChild;
    if (!CfnPolicy.isCfnPolicy(resource)) {
      throw new Error("Unexpected Amplify IAM policy");
    }
    const [role] = z.array(z.unknown()).length(1).parse(stack.resolve(resource.roles));
    const key = JSON.stringify(role);
    const name = byRole.get(key);
    if (!name || !dataFields[name].length) {
      throw new Error("Missing field allowlist for " + policy.node.id);
    }
    byRole.delete(key);
    generatedGrant.parse(stack.resolve(resource.policyDocument));
    resource.overrideLogicalId(deployedPolicyIds[name] ?? "GraphqlAccessPolicy" + name);
    resource.addPropertyOverride(
      "PolicyDocument.Statement.0.Resource",
      dataFields[name].map((field) => fieldArn(api, field)),
    );
  }
  if (byRole.size) {
    throw new Error("Unmatched backend function permissions");
  }
}
