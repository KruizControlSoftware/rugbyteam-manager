import { editTraining } from "../shared/training-edit";
import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { env } from "$amplify/env/update-training-participants";
import type { Schema } from "../../data/resource";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();

export const handler: Schema["updateTrainingParticipants"]["functionHandler"] = async (event) =>
  editTraining(client, event.identity, { ...event.arguments, kind: "participants" });
