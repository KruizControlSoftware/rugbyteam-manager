import { a, defineData } from "@aws-amplify/backend";
import type { ClientSchema } from "@aws-amplify/backend";
import { createInitialSquad } from "../functions/create-initial-squad/resource";
import { createPlayer } from "../functions/create-player/resource";
import { dailyNeglectDecay } from "../functions/daily-neglect-decay/resource";

const schema = a
  .schema({
    ManagerProfile: a
      .model({
        alias: a.string().required(),
        teamName: a.string().required(),
        nationality: a.string().required(),
        preferredLanguage: a.string().required(),
        avatarKey: a.string(),
        division: a.integer().default(1),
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
  })
  .authorization((allow) => [allow.resource(createPlayer), allow.resource(dailyNeglectDecay)]);

export type Schema = ClientSchema<typeof schema>;

export const data = defineData({
  schema,
  authorizationModes: {
    defaultAuthorizationMode: "userPool",
  },
});
