import { instructionVersion, parseTactic, savedTactic } from "../shared/match-tactics";
import { matchSubject, ownsTeam } from "../shared/match-identity";
import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { env } from "$amplify/env/submit-match-command";
import type { Schema } from "../../data/resource";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();

export async function handler(event: {
  arguments: Parameters<Schema["submitMatchCommand"]["functionHandler"]>[0]["arguments"];
  identity?: unknown;
}) {
  const subject = matchSubject(event.identity);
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

  const tactic = commandType === "strategy" ? parseTactic(event.arguments.payload) : undefined;
  if (commandType === "strategy" && !tactic) {
    throw new Error("A valid tactical switch and value are required.");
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
  if (!profile || !ownsTeam(subject, profile.owner)) {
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
  function previousReceipt(row: {
    matchId: unknown;
    managerProfileId: unknown;
    commandType: unknown;
    payload: unknown;
    submittedAtIso: unknown;
  }) {
    if (
      row.matchId !== matchId ||
      row.managerProfileId !== managerProfileId ||
      row.commandType !== commandType
    ) {
      throw new Error("This command reference is already used.");
    }
    return {
      accepted: true,
      commandId,
      duplicate: true,
      engineApplied: false,
      tactic:
        commandType === "strategy"
          ? savedTactic(row.payload, instructionVersion(id, row.submittedAtIso))
          : undefined,
    };
  }
  const existing = await client.models.MatchCommand.get({ id });
  if (existing.errors?.length) {
    throw new Error(existing.errors[0]?.message ?? "Could not inspect the previous command.");
  }
  if (existing.data) {
    return previousReceipt(existing.data);
  }

  const expiresAt = Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 35;
  const submittedAtIso = new Date().toISOString();
  const created = await client.models.MatchCommand.create({
    id,
    matchId,
    managerProfileId,
    commandId,
    commandType,
    payload: tactic ? JSON.stringify(tactic) : serializedPayload,
    submittedAtIso,
    expiresAt,
  });
  if (created.errors?.length || !created.data) {
    const recovered = await client.models.MatchCommand.get({ id });
    if (recovered.errors?.length || !recovered.data) {
      throw new Error(created.errors?.[0]?.message ?? "Could not accept the match command.");
    }
    return previousReceipt(recovered.data);
  }

  return {
    accepted: true,
    tactic: tactic ? { ...tactic, version: instructionVersion(id, submittedAtIso) } : undefined,
    commandId,
    duplicate: false,
    engineApplied: false,
    note:
      commandType === "trigger"
        ? "Trigger evaluation is a placeholder until the match engine is implemented."
        : "The server recorded this command; the placeholder engine does not yet apply tactics.",
  };
}
