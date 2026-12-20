import { a, defineData } from "@aws-amplify/backend";
import type { ClientSchema } from "@aws-amplify/backend";
import { createInitialSquad } from "../functions/create-initial-squad/resource";
import { createPlayer } from "../functions/create-player/resource";
import { dailyNeglectDecay } from "../functions/daily-neglect-decay/resource";
import { monthlySeasonRollover } from "../functions/monthly-season-rollover/resource";
import { initializeFirstSeason } from "../functions/initialize-first-season/resource";
import { updatePreferredMatchTime } from "../functions/update-preferred-match-time/resource";
import { dailyMatchDispatcher } from "../functions/daily-match-dispatcher/resource";
import { recordManagerHeartbeat } from "../functions/record-manager-heartbeat/resource";
import { simulateSingleMatch } from "../functions/simulate-single-match/resource";
import { recomputeLeagueStandings } from "../functions/recompute-league-standings/resource";
import { weeklyCupDraw } from "../functions/weekly-cup-draw/resource";
import { saveManagerLineup } from "../functions/save-manager-lineup/resource";
import { getManagerSeasonView } from "../functions/get-manager-season-view/resource";
import { getTodayMatchState } from "../functions/get-today-match-state/resource";
import { weeklyTrainingCycle } from "../functions/weekly-training-cycle/resource";

// ToDo
// I tested a minimal `.secondaryIndexes((index) => [index("managerProfileId")])` declaration
// using the installed package and TypeScript 7.1.1-rc. It still fails because Amplify infers
// the index field type as `never`. So there isn’t a newer package version to try, and the
// workaround should stay for now.
//
// We can remove it once a newer Amplify release makes that minimal declaration pass `vp check`
// without a cast. The indexed query call-site casts are already removed.
/* oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Each use below names a scalar field declared in its model. */
const amplifyIndexField = (field: string): never => field as never;
// These tables are accessed by server functions using IAM schema rules only.
// A reserved Cognito group satisfies Amplify's model-level @auth requirement
// without granting access to ordinary signed-in clients.
const BACKEND_ONLY_AUTH_GROUP = "__backend_functions_only__";

const schema = a
  .schema({
    ManagerProfile: a
      .model({
        owner: a.string().authorization((allow) => [allow.owner().to(["read", "delete"])]),
        alias: a.string().required(),
        teamName: a.string().required(),
        nationality: a.string().required(),
        preferredLanguage: a.string().required(),
        squadState: a.string().default("inactive"),
        avatarKey: a.string(),
        budget: a.integer().default(500_000),
        isPlayersLocked: a.boolean().default(false),
        isSquadInitialized: a.boolean().default(false),
        scrumCohesion: a.integer().default(0),
        lineoutSynchronisation: a.integer().default(0),
        halfbackLink: a.integer().default(0),
        defensiveLineChemistry: a.integer().default(0),
        setPieceRoutines: a.integer().default(0),
        phasePlayStructure: a.integer().default(0),
        lastTrainedSkills: a.json(),
        players: a.hasMany("Player", "managerProfileId"),
        currentWeek: a.integer().default(1),
        currentTrainingDay: a.integer().default(1),
        lastProcessedGmtDate: a.string(), // e.g. '2026-12-13' (0:00 GMT daily check)
        lastDecayCheckedGmtDate: a.string(),
        leagueLevel: a.integer().default(1), // 1 = Highest Tier
        lastMonthlyRolloverMonth: a.string(), // e.g. '2026-12'
        preferredMatchTimeGmt: a.string().default("19:00"), // 'HH:mm' in 24h GMT
        lastActiveAtIso: a.string(), // ISO timestamp updated by dashboard heartbeat
      })
      .secondaryIndexes((index) => [
        index(amplifyIndexField("squadState")).queryField("listManagersBySquadState"),
      ])
      .authorization((allow) => [allow.ownerDefinedIn("owner")]),

    Player: a
      .model({
        owner: a.string().authorization((allow) => [allow.owner().to(["read", "delete"])]),
        managerProfileId: a.id().required(),
        managerProfile: a.belongsTo("ManagerProfile", "managerProfileId"),
        name: a.string().required(),
        status: a.string().required(),
        positionGroup: a.string().required(),
        lineupSlot: a.integer(),
        age: a.integer().required(),
        constitution: a.integer().required(),
        height: a.integer().required(),
        strength: a.integer().required(),
        speed: a.integer().required(),
        agility: a.integer().required(),
        stamina: a.integer().required(),
        handling: a.integer().required(),
        tackling: a.integer().required(),
        rucking: a.integer().required(),
        kicking: a.integer().required(),
        vision: a.integer().required(),
        composure: a.integer().required(),
        discipline: a.integer().required(),
        aggression: a.integer().required(),
        energy: a.integer().required(),
        morale: a.integer().required(),
        availableTrainingPoints: a.integer().required(),
        managerAttunement: a
          .integer()
          .default(50)
          .validate((value) => value.gte(0).lte(100)),
        playerSynergies: a.json(),
        lastTrainedAttributes: a.json(),
        lastTrainedSynergies: a.json(),
        lastRolloverMonth: a.string(),
      })
      .secondaryIndexes((index) => [
        index(amplifyIndexField("managerProfileId")).queryField("listPlayersByManagerProfileId"),
      ])
      .authorization((allow) => [allow.ownerDefinedIn("owner")]),

    registerTeam: a
      .mutation()
      .arguments({
        alias: a.string().required(),
        teamName: a.string().required(),
        nationality: a.string().required(),
        preferredLanguage: a.string().required(),
        avatarKey: a.string(),
      })
      .returns(a.ref("ManagerProfile"))
      .authorization((allow) => [allow.authenticated()])
      .handler(a.handler.function(createInitialSquad)),

    createCustomPlayer: a
      .mutation()
      .arguments({
        managerProfileId: a.id().required(),
        playerId: a.id(),
        name: a.string().required(),
        status: a.string().required(),
        positionGroup: a.string().required(),
        age: a.integer().required(),
        constitution: a.integer().required(),
        height: a.integer().required(),
        strength: a.integer().required(),
        speed: a.integer().required(),
        agility: a.integer().required(),
        stamina: a.integer().required(),
        handling: a.integer().required(),
        tackling: a.integer().required(),
        rucking: a.integer().required(),
        kicking: a.integer().required(),
        vision: a.integer().required(),
        composure: a.integer().required(),
        discipline: a.integer().required(),
      })
      .returns(a.ref("Player"))
      .authorization((allow) => [allow.authenticated()])
      .handler(a.handler.function(createPlayer)),

    saveManagerLineup: a
      .mutation()
      .arguments({
        managerProfileId: a.id().required(),
        assignments: a.json().required(),
      })
      .returns(a.boolean())
      .authorization((allow) => [allow.authenticated()])
      .handler(a.handler.function(saveManagerLineup)),

    TrainingOption: a
      .model({
        owner: a.string().authorization((allow) => [allow.owner().to(["read", "delete"])]),
        managerProfileId: a.id().required(),
        name: a.string().required(),
        description: a.string().required(),
        level: a.string().required(), // 'Team' | 'Group' | 'Individual'
        eligible: a.string().required(), // 'active' | 'all'
        maxParticipants: a.integer().required(), // 1..25 or 1..35
        durationDays: a.integer().required(), // 1..5
        trainingLanes: a.integer().required(), // 1..3
        teamBenefit: a.json().required(),
        playerBenefit: a.json().required(),
        isActive: a.boolean().default(true),
      })
      .secondaryIndexes((index) => [
        index(amplifyIndexField("managerProfileId")).queryField(
          "listTrainingOptionsByManagerProfileId",
        ),
      ])
      .authorization((allow) => [allow.ownerDefinedIn("owner")]),

    TrainingSchedule: a
      .model({
        owner: a.string().authorization((allow) => [allow.owner().to(["read", "delete"])]),
        managerProfileId: a.id().required(),
        trainingOptionId: a.id().required(),
        exerciseName: a.string().required(),
        weekNumber: a.integer().required(),
        startDay: a.integer().required(), // 1..7
        laneIndex: a.integer().required(), // 0..2
        durationDays: a.integer().required(), // 1..5
        trainingLanes: a.integer().required(), // 1..3
        participantIds: a.json().required(), // string[]
        daysCompleted: a.integer().default(0),
        status: a.string().default("scheduled"),
        expiresAt: a.integer(),
      })
      .secondaryIndexes((index) => [
        index(amplifyIndexField("managerProfileId"))
          .sortKeys([amplifyIndexField("weekNumber")])
          .queryField("listTrainingSchedulesByManagerAndWeek"),
      ])
      .authorization((allow) => [allow.ownerDefinedIn("owner")]),

    DailySettlement: a
      .model({
        owner: a.string().authorization((allow) => [allow.owner().to(["read", "delete"])]),
        managerProfileId: a.id().required(),
        gmtDate: a.string().required(),
        status: a.string().required(),
        plan: a.json().required(),
        expiresAt: a.integer(),
      })
      .secondaryIndexes((index) => [
        index(amplifyIndexField("status"))
          .sortKeys([amplifyIndexField("gmtDate")])
          .queryField("listDailySettlementsByStatusAndDate"),
        index(amplifyIndexField("managerProfileId"))
          .sortKeys([amplifyIndexField("status")])
          .queryField("listDailySettlementsByManagerAndStatus"),
      ])
      .authorization((allow) => [allow.ownerDefinedIn("owner")]),

    WeeklyCycleRun: a
      .model({
        owner: a.string().authorization((allow) => [allow.owner().to(["read", "delete"])]),
        managerProfileId: a.id().required(),
        weekStartGmt: a.string().required(),
        status: a.string().required(),
        plan: a.json().required(),
        expiresAt: a.integer(),
      })
      .secondaryIndexes((index) => [
        index(amplifyIndexField("status"))
          .sortKeys([amplifyIndexField("weekStartGmt")])
          .queryField("listWeeklyCycleRunsByStatusAndWeek"),
        index(amplifyIndexField("managerProfileId"))
          .sortKeys([amplifyIndexField("status")])
          .queryField("listWeeklyCycleRunsByManagerAndStatus"),
      ])
      .authorization((allow) => [allow.ownerDefinedIn("owner")]),

    MonthlyRolloverRun: a
      .model({
        owner: a.string().authorization((allow) => [allow.owner().to(["read", "delete"])]),
        month: a.string().required(),
        phase: a.string().required(),
        managerIndexBackfilledAt: a.integer(),
        expiresAt: a.integer(),
      })
      .authorization((allow) => [allow.ownerDefinedIn("owner")]),

    LeagueStanding: a
      .model({
        seasonMonth: a.string().required(),
        leagueLevel: a.integer().required(),
        teamId: a.string().required(),
        teamName: a.string().required(),
        isBot: a.boolean().required(),
        rank: a.integer().required(),
        played: a.integer().required(),
        won: a.integer().required(),
        drawn: a.integer().required(),
        lost: a.integer().required(),
        pointsFor: a.integer().required(),
        pointsAgainst: a.integer().required(),
        bonusPoints: a.integer().required(),
        tablePoints: a.integer().required(),
        expiresAt: a.integer(),
      })
      .secondaryIndexes((index) => [
        index(amplifyIndexField("seasonMonth"))
          .sortKeys([amplifyIndexField("leagueLevel")])
          .queryField("listStandingsBySeasonAndLeague"),
      ])
      .authorization((allow) => [allow.groups([BACKEND_ONLY_AUTH_GROUP])]),

    BotTeam: a
      .model({
        seasonMonth: a.string().required(), // e.g. '2026-12'
        leagueLevel: a.integer().required(),
        name: a.string().required(),
        roster: a.json().required(), // 25 virtual players: 15 starters and 10 replacements
        expiresAt: a.integer(),
      })
      .secondaryIndexes((index) => [
        index(amplifyIndexField("seasonMonth"))
          .sortKeys([amplifyIndexField("leagueLevel")])
          .queryField("listBotsBySeasonAndLeague"),
      ])
      .authorization((allow) => [allow.groups([BACKEND_ONLY_AUTH_GROUP])]),

    MatchSimulation: a
      .model({
        matchId: a.id().required(),
        result: a.json().required(),
        expiresAt: a.integer(),
      })
      .authorization((allow) => [allow.groups([BACKEND_ONLY_AUTH_GROUP])]),

    Match: a
      .model({
        seasonMonth: a.string().required(),
        competitionType: a.string().required(), // 'league' | 'cup' | 'challenge'
        leagueLevel: a.integer(), // for league matches
        cupLevel: a.integer(), // 1 = Top 16 cup, 2 = Next 16, etc.
        cupRound: a.integer(), // 1 = R16 (Sat 1), 2 = QF (Sat 2), 3 = SF (Sat 3), 4 = Final (Sat 4)
        matchDateGmt: a.string().required(), // 'YYYY-MM-DD'
        matchTimeGmt: a.string().default("19:00"), // 'HH:mm' in 24h GMT
        homeTeamId: a.string().required(), // managerProfileId or botTeamId
        homeTeamName: a.string().required(),
        homeIsBot: a.boolean().default(false),
        awayTeamId: a.string().required(),
        awayTeamName: a.string().required(),
        awayIsBot: a.boolean().default(false),
        homeScore: a.integer(),
        awayScore: a.integer(),
        status: a.enum(["scheduled", "live", "completed"]),
        liveStartedAtIso: a.string(),
        expiresAt: a.integer(),
      })
      .secondaryIndexes((index) => [
        index(amplifyIndexField("status"))
          .sortKeys([amplifyIndexField("matchDateGmt")])
          .queryField("listMatchesByStatusAndDate"),
        index(amplifyIndexField("seasonMonth"))
          .sortKeys([amplifyIndexField("competitionType")])
          .queryField("listMatchesBySeasonAndCompetition"),
        index(amplifyIndexField("seasonMonth"))
          .sortKeys([amplifyIndexField("leagueLevel"), amplifyIndexField("competitionType")])
          .queryField("listMatchesBySeasonLeagueAndCompetition"),
        index(amplifyIndexField("homeTeamId"))
          .sortKeys([amplifyIndexField("matchDateGmt")])
          .queryField("listMatchesByHomeTeamAndDate"),
        index(amplifyIndexField("awayTeamId"))
          .sortKeys([amplifyIndexField("matchDateGmt")])
          .queryField("listMatchesByAwayTeamAndDate"),
      ])
      .authorization((allow) => [allow.groups([BACKEND_ONLY_AUTH_GROUP])]),

    SeasonArchive: a
      .model({
        seasonMonth: a.string().required(), // e.g. '2026-11'
        leagueLevel: a.integer().required(),
        standings: a.json().required(), // Compact sorted array of final league table rows
      })
      .secondaryIndexes((index) => [
        index(amplifyIndexField("leagueLevel"))
          .sortKeys([amplifyIndexField("seasonMonth")])
          .queryField("listArchivesByLeagueAndSeason"),
      ])
      .authorization((allow) => [allow.groups([BACKEND_ONLY_AUTH_GROUP])]),

    initializeFirstSeason: a
      .mutation()
      .arguments({
        managerProfileId: a.id().required(),
      })
      .returns(a.boolean())
      .authorization((allow) => [allow.authenticated()])
      .handler(a.handler.function(initializeFirstSeason)),

    updatePreferredMatchTime: a
      .mutation()
      .arguments({
        managerProfileId: a.id().required(),
        preferredMatchTimeGmt: a.string().required(),
      })
      .returns(a.string())
      .authorization((allow) => [allow.authenticated()])
      .handler(a.handler.function(updatePreferredMatchTime)),

    recordManagerHeartbeat: a
      .mutation()
      .arguments({
        managerProfileId: a.id().required(),
      })
      .returns(a.string())
      .authorization((allow) => [allow.authenticated()])
      .handler(a.handler.function(recordManagerHeartbeat)),

    completeFakeMatch: a
      .mutation()
      .arguments({
        matchId: a.id().required(),
      })
      .returns(a.json())
      .authorization((allow) => [allow.authenticated()])
      .handler(a.handler.function(simulateSingleMatch)),

    getManagerSeasonView: a
      .query()
      .arguments({
        managerProfileId: a.id().required(),
        seasonMonth: a.string().required(),
        leagueLevel: a.integer().required(),
      })
      .returns(a.json())
      .authorization((allow) => [allow.authenticated()])
      .handler(a.handler.function(getManagerSeasonView)),

    getTodayMatchState: a
      .query()
      .arguments({ managerProfileId: a.id().required(), gmtDate: a.string().required() })
      .returns(a.json())
      .authorization((allow) => [allow.authenticated()])
      .handler(a.handler.function(getTodayMatchState)),
  })
  .authorization((allow) => [
    allow.resource(createPlayer),
    allow.resource(createInitialSquad),
    allow.resource(saveManagerLineup),
    allow.resource(getManagerSeasonView),
    allow.resource(getTodayMatchState),
    allow.resource(dailyNeglectDecay),
    allow.resource(weeklyTrainingCycle),
    allow.resource(monthlySeasonRollover),
    allow.resource(initializeFirstSeason),
    allow.resource(updatePreferredMatchTime),
    allow.resource(recordManagerHeartbeat),
    allow.resource(simulateSingleMatch),
    allow.resource(dailyMatchDispatcher),
    allow.resource(recomputeLeagueStandings),
    allow.resource(weeklyCupDraw),
  ]);

export type Schema = ClientSchema<typeof schema>;

export const data = defineData({
  schema,
  authorizationModes: {
    defaultAuthorizationMode: "userPool",
  },
});
