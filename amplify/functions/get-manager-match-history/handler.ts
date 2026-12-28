import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { z } from "zod";
import { env } from "$amplify/env/get-manager-match-history";
import type { Schema } from "../../data/resource";
import { readMatchResults } from "../shared/read-match-results";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();

const caller = z.object({ sub: z.string().min(1) });

export async function handler(event: {
  identity?: unknown;
  arguments: Parameters<Schema["getManagerMatchHistory"]["functionHandler"]>[0]["arguments"];
}) {
  const identity = caller.safeParse(event.identity);
  if (!identity.success) {
    throw new Error("Unauthorized");
  }
  const { sub } = identity.data;
  const managerProfileId = z.string().min(1).parse(event.arguments.managerProfileId);
  const before = z.iso.date().nullish().parse(event.arguments.beforeDate);
  const { data: profile, errors } = await client.models.ManagerProfile.get({
    id: managerProfileId,
  });
  if (errors?.length) {
    throw new Error("Could not load manager profile.", { cause: errors });
  }
  const owner = profile?.owner;
  if (typeof owner !== "string" || (owner !== sub && !owner.startsWith(sub + "::"))) {
    throw new Error("Not authorized to view this manager's match history.");
  }

  return readMatchResults(client, managerProfileId, before);
}
