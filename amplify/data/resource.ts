import { a, defineData } from "@aws-amplify/backend";
import type { ClientSchema } from "@aws-amplify/backend";

import { createInitialSquad } from "../functions/create-initial-squad/resource";
import { createPlayer } from "../functions/create-player/resource";

const schema = a.schema({
  SupportedLanguage: a.enum(["en", "fr", "de", "es", "it", "nl"]),

  ManagerProfile: a
    .model({
      alias: a.string().required(),
      teamName: a.string().required(),
      nationality: a.string().required(), // ISO-3166 alpha-2 code (e.g., 'NL')
      preferredLanguage: a.string().required(),
      avatarKey: a.string(),
      division: a.integer().default(1),
      budget: a.integer().default(500_000),
      isSquadInitialized: a.boolean().default(false),
      players: a.hasMany("Player", "managerProfileId"),
    })
    .authorization((allow) => [
      allow.owner(),
      allow.authenticated().to(["read"]), // Other MMO managers can scout your team name/nationality
    ]),

  Player: a
    .model({
      managerProfileId: a.id().required(),
      managerProfile: a.belongsTo("ManagerProfile", "managerProfileId"),

      // 1. Static
      name: a.string().required(),

      // 2–8. Core Physical
      age: a.integer().required(),
      constitution: a.integer().required(),
      height: a.integer().required(), // 0: Short, 1: Medium, 2: Tall, 3: Huge
      strength: a.integer().required(),
      speed: a.integer().required(),
      agility: a.integer().required(),
      stamina: a.integer().required(),

      // 9–12. Technical Skill
      handling: a.integer().required(),
      tackling: a.integer().required(),
      rucking: a.integer().required(),
      kicking: a.integer().required(),

      // 13–16. Mental Skill
      vision: a.integer().required(),
      composure: a.integer().required(),
      discipline: a.integer().required(),
      aggression: a.integer().required(),

      // 17–18. Dynamic Skill
      energy: a.integer().required(),
      morale: a.integer().required(),

      // 19. Skill Improve
      availableTrainingPoints: a.integer().required(),
    })
    .authorization((allow) => [allow.owner(), allow.authenticated().to(["read"])]),

  // Custom mutation backed by a serverless Lambda to validate & initialize the team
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
});

export type Schema = ClientSchema<typeof schema>;

export const data = defineData({
  schema,
  authorizationModes: {
    defaultAuthorizationMode: "userPool",
  },
});
