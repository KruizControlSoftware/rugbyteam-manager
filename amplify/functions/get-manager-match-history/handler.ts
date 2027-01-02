import { readOwnManager } from "../shared/manager-access";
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

export async function handler(event: {
  identity?: unknown;
  arguments: Parameters<Schema["getManagerMatchHistory"]["functionHandler"]>[0]["arguments"];
}) {
  const before = z.iso.date().nullish().parse(event.arguments.beforeDate);
  const { id: managerProfileId } = await readOwnManager(
    event.identity,
    event.arguments.managerProfileId,
    "Not authorized to view this manager's match history.",
  );
  return readMatchResults(client, managerProfileId, before);
}
