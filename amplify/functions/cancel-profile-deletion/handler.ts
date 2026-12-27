import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { env } from "$amplify/env/cancel-profile-deletion";
import { changeProfileDeletion } from "../shared/profile-deletion";
import type { Schema } from "../../data/resource";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();

export async function handler(event: {
  identity?: unknown;
  arguments: Parameters<Schema["cancelProfileDeletion"]["functionHandler"]>[0]["arguments"];
}) {
  await changeProfileDeletion(client, event, "undo");
  return true;
}
