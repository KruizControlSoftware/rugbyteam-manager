import { defineStorage } from "@aws-amplify/backend";

export const storage = defineStorage({
  name: "rugbyManagerAssets",
  access: (allow) => ({
    "avatars/{entity_id}/*": [allow.entity("identity").to(["read"])],
    "avatar-staging/{entity_id}/*": [allow.entity("identity").to(["read", "write", "delete"])],
  }),
});
