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

const schema = a
  .schema({
    ManagerProfile: a
      .model({
        alias: a.string().required(),
        teamName: a.string().required(),
        nationality: a.string().required(),
        preferredLanguage: a.string().required(),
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
      .authorization((allow) => [allow.owner(), allow.authenticated().to(["read"])]),

    Player: a
      .model({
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
        managerAttunement: a.integer().default(0),
        playerSynergies: a.json(),
        lastTrainedAttributes: a.json(),
        lastTrainedSynergies: a.json(),
      })
      .authorization((allow) => [allow.owner(), allow.authenticated().to(["read"])]),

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

    TrainingOption: a
      .model({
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
      .authorization((allow) => [allow.authenticated().to(["read", "create", "update", "delete"])]),

    TrainingSchedule: a
      .model({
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
      })
      .authorization((allow) => [allow.owner()]),

    BotTeam: a
      .model({
        seasonMonth: a.string().required(), // e.g. '2026-12'
        leagueLevel: a.integer().required(),
        name: a.string().required(),
        roster: a.json().required(), // 15 virtual players generated from human min/max attributes per position
      })
      .authorization((allow) => [allow.authenticated().to(["read"])]),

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
      })
      .authorization((allow) => [allow.authenticated().to(["read"])]),

    SeasonArchive: a
      .model({
        seasonMonth: a.string().required(), // e.g. '2026-11'
        leagueLevel: a.integer().required(),
        standings: a.json().required(), // Compact sorted array of final league table rows
      })
      .authorization((allow) => [allow.authenticated().to(["read"])]),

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
  })
  .authorization((allow) => [
    allow.resource(createPlayer),
    allow.resource(createInitialSquad),
    allow.resource(dailyNeglectDecay),
    allow.resource(monthlySeasonRollover),
    allow.resource(initializeFirstSeason),
    allow.resource(updatePreferredMatchTime),
    allow.resource(recordManagerHeartbeat),
    allow.resource(simulateSingleMatch),
    allow.resource(dailyMatchDispatcher),
  ]);

export type Schema = ClientSchema<typeof schema>;

export const data = defineData({
  schema,
  authorizationModes: {
    defaultAuthorizationMode: "userPool",
  },
});
