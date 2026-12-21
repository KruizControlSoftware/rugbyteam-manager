import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { env } from "$amplify/env/submit-match-command";
import type { Schema } from "../../data/resource";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();

export const handler: Schema["submitMatchCommand"]["functionHandler"] = async (event) => {
  const identity = event.identity;
  if (!identity || !("sub" in identity) || typeof identity.sub !== "string") {
    throw new Error("Unauthorized");
  }

  const matchId = String(event.arguments.matchId ?? "");
  const managerProfileId = String(event.arguments.managerProfileId ?? "");
  const commandId = String(event.arguments.commandId ?? "");
  const commandType = event.arguments.commandType;
  if (
    !matchId ||
    !managerProfileId ||
    !/^[\w-]{8,100}$/.test(commandId) ||
    (commandType !== "strategy" && commandType !== "replacement" && commandType !== "trigger")
  ) {
    throw new Error("A valid match command is required.");
  }
  const serializedPayload = JSON.stringify(event.arguments.payload ?? {});
  if (serializedPayload.length > 12_000) {
    throw new Error("Match command payload is too large.");
  }

  const [profileResult, matchResult] = await Promise.all([
    client.models.ManagerProfile.get({ id: managerProfileId }),
    client.models.Match.get({ id: matchId }),
  ]);
  if (profileResult.errors?.length || matchResult.errors?.length) {
    throw new Error("Could not verify the match participant.");
  }
  const profile = profileResult.data;
  const match = matchResult.data;
  if (
    !profile ||
    !(profile.owner === identity.sub || String(profile.owner ?? "").startsWith(`${identity.sub}::`))
  ) {
    throw new Error("Not authorized to send commands for this team.");
  }
  if (
    !match ||
    match.status !== "live" ||
    (match.homeTeamId !== managerProfileId && match.awayTeamId !== managerProfileId) ||
    (match.homeTeamId === managerProfileId && match.homeIsBot) ||
    (match.awayTeamId === managerProfileId && match.awayIsBot) ||
    profile.deletionStartedAt ||
    profile.deletionDate
  ) {
    throw new Error("This team cannot issue commands for the active match.");
  }

  const id = `${matchId}-${managerProfileId}-${commandId}`;
  const existing = await client.models.MatchCommand.get({ id });
  if (existing.errors?.length) {
    throw new Error(existing.errors[0]?.message ?? "Could not inspect the previous command.");
  }
  if (existing.data) {
    return { accepted: true, commandId, duplicate: true, engineApplied: false };
  }

  const expiresAt = Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 35;
  const created = await client.models.MatchCommand.create({
    id,
    matchId,
    managerProfileId,
    commandId,
    commandType,
    payload: serializedPayload,
    submittedAtIso: new Date().toISOString(),
    expiresAt,
  });
  if (created.errors?.length) {
    const recovered = await client.models.MatchCommand.get({ id });
    if (recovered.errors?.length || !recovered.data) {
      throw new Error(created.errors[0]?.message ?? "Could not accept the match command.");
    }
  }

  return {
    accepted: true,
    commandId,
    duplicate: false,
    engineApplied: false,
    note:
      commandType === "trigger"
        ? "Trigger evaluation is a placeholder until the match engine is implemented."
        : "The server recorded this command; the placeholder engine does not yet apply tactics.",
  };
};
