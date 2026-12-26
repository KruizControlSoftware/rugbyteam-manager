import type { SFNClient } from "@aws-sdk/client-sfn";
import { StartExecutionCommand } from "@aws-sdk/client-sfn";
import type { generateClient } from "aws-amplify/data";
import type { Schema } from "../../data/resource";
import { assertFreeMatchDay } from "./match-availability";
import { matchIndexDivision, fixtureExpiryEpoch } from "./match-index";

type BackendDataClient = ReturnType<typeof generateClient<Schema>>;
type AdHocMatchInput = Omit<Schema["Match"]["type"], "createdAt" | "updatedAt"> & {
  homeTeamId: string;
  awayTeamId: string;
  matchDateGmt: string;
};

export async function startMatchWorkflow(
  sfnClient: SFNClient,
  stateMachineArn: string,
  matchId: string,
  now = new Date(),
) {
  let hash = 2_166_136_261;
  for (const char of matchId) {
    hash = Math.imul(hash ^ char.charCodeAt(0), 16_777_619) >>> 0;
  }
  const name = `match-${hash.toString(16)}-${Math.floor(now.getTime() / 3_600_000)}`;
  try {
    await sfnClient.send(
      new StartExecutionCommand({
        stateMachineArn,
        name,
        input: JSON.stringify({ matches: [{ matchId }] }),
      }),
    );
  } catch (error) {
    // Same match/hour retries may reach StartExecution while its first execution
    // is already running. A different worker is unnecessary; the next hourly
    // dispatch gets a new name if the first execution failed after closing.
    if (!(error instanceof Error) || !error.name.includes("ExecutionAlreadyExists")) {
      throw error;
    }
  }
}

export async function startAdHocMatch(
  client: BackendDataClient,
  sfnClient: SFNClient,
  stateMachineArn: string,
  input: AdHocMatchInput,
) {
  const { data: current, errors: getErrors } = await client.models.Match.get({
    id: String(input.id),
  });
  if (getErrors?.length) {
    throw new Error(getErrors[0]?.message ?? "Could not inspect match claim.");
  }
  if (current) {
    if (
      current.competitionType !== input.competitionType ||
      current.initiatorTeamId !== input.initiatorTeamId ||
      current.homeTeamId !== input.homeTeamId ||
      current.awayTeamId !== input.awayTeamId
    ) {
      throw new Error("The idempotent match claim conflicts with another match.");
    }
    if (current.status !== "completed") {
      await startMatchWorkflow(sfnClient, stateMachineArn, String(current.id));
    }
    return String(current.id);
  }

  // An interrupted claim can be resumed later, even after the cup buffer
  // has begun. Recheck before creating a game, never when reopening one.
  await assertFreeMatchDay(client, input.homeTeamId, input.awayTeamId, input.matchDateGmt);
  const created = await client.models.Match.create({
    ...input,
    division: matchIndexDivision(input),
    status: "live",
    liveStartedAtIso: new Date().toISOString(),
    // Keep a match that starts just before month rollover long enough to finish.
    expiresAt: Math.max(
      fixtureExpiryEpoch(String(input.seasonMonth)),
      Math.floor(Date.now() / 1000) + 3600,
    ),
  });
  let matchId = created.data ? String(created.data.id) : "";
  if (created.errors?.length || !matchId) {
    const recovered = await client.models.Match.get({ id: String(input.id) });
    if (recovered.errors?.length || !recovered.data) {
      throw new Error(created.errors?.[0]?.message ?? "Could not create the shared match.");
    }
    if (
      recovered.data.competitionType !== input.competitionType ||
      recovered.data.initiatorTeamId !== input.initiatorTeamId ||
      recovered.data.homeTeamId !== input.homeTeamId ||
      recovered.data.awayTeamId !== input.awayTeamId
    ) {
      throw new Error("A competing request created a different match for this claim.");
    }
    matchId = String(recovered.data.id);
  }

  // The Step Functions worker is the single server-side match authority.
  // Duplicate executions are safe because MatchSession and event IDs are stable.
  await startMatchWorkflow(sfnClient, stateMachineArn, matchId);
  return matchId;
}
