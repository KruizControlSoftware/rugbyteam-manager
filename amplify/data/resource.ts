import { a, defineData } from "@aws-amplify/backend";
import type { ClientSchema } from "@aws-amplify/backend";

import { createInitialSquad } from "../functions/create-initial-squad/resource";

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
    })
    .authorization((allow) => [
      allow.owner(),
      allow.authenticated().to(["read"]), // Other MMO managers can scout your team name/nationality
    ]),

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
});

export type Schema = ClientSchema<typeof schema>;

export const data = defineData({
  schema,
  authorizationModes: {
    defaultAuthorizationMode: "userPool",
  },
});
