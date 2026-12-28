import type { SFNClient } from "@aws-sdk/client-sfn";
import { StartExecutionCommand } from "@aws-sdk/client-sfn";
import type { generateClient } from "aws-amplify/data";
import type { Schema } from "../../data/resource";
import { assertFreeMatchDay } from "./match-availability";
import { matchIndexDivision, fixtureExpiryEpoch } from "./match-index";
import { admit, attributes, conditionalFailure } from "./match-admission";
import type { OutgoingClaim } from "./match-admission";
import { read, table } from "./onboarding-store";
import type { Row } from "./onboarding-store";

type BackendDataClient = ReturnType<typeof generateClient<Schema>>;
type AdHocMatchInput = {
  id: string;
  competitionType: "friendly" | "challenge";
  homeTeamId: string;
  homeTeamName: string;
  awayTeamId: string;
  awayTeamName: string;
  awayIsBot: boolean;
  matchDateGmt: string;
  initiatorFriendlySlot?: number;
  initiatorFriendlyWeek?: string;
};

export async function startMatchWorkflow(
  sfnClient: SFNClient,
  stateMachineArn: string,
  matchId: string,
  now = new Date(),
  purpose: "play" | "finalize" = "play",
) {
  // Standard workflows deduplicate the same name and input. A terminal
  // repair must not collide with an already failed hourly execution.
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(matchId));
  const hash = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  const name =
    purpose === "finalize"
      ? "end-" + hash + "-" + Math.floor(now.getTime() / 300_000)
      : "match-" + hash + "-" + Math.floor(now.getTime() / 3_600_000);
  try {
    await sfnClient.send(
      new StartExecutionCommand({
        stateMachineArn,
        name,
        input: JSON.stringify({
          matches: [purpose === "finalize" ? { matchId, finalizeOnly: true } : { matchId }],
        }),
      }),
    );
  } catch (error) {
    if (!(error instanceof Error) || error.name !== "ExecutionAlreadyExists") {
      throw error;
    }
  }
}

export interface AdHocMatchStart {
  alreadyClaimed: boolean;
  liveStartedAtIso?: string;
}

// A workflow start cannot share DynamoDB's transaction. Keep the durable live
// match on interruption. Reopening or the dispatcher can start that same game.
export async function startAdHocMatch(
  client: BackendDataClient,
  sfnClient: SFNClient,
  stateMachineArn: string,
  input: AdHocMatchInput,
  claim: OutgoingClaim,
): Promise<AdHocMatchStart> {
  if (!stateMachineArn || input.homeTeamId === input.awayTeamId || !claim.owner) {
    throw new Error("Cannot start this match.");
  }
  async function resume(match: Row) {
    if (
      match.competitionType?.S !== input.competitionType ||
      match.initiatorTeamId?.S !== input.homeTeamId ||
      match.homeTeamId?.S !== input.homeTeamId ||
      match.awayTeamId?.S !== input.awayTeamId
    ) {
      throw new Error("The match was updated elsewhere. Please reload.");
    }
    if (match.status?.S === "live") {
      await startMatchWorkflow(
        sfnClient,
        stateMachineArn,
        input.id,
        new Date(match.liveStartedAtIso?.S ?? Date.now()),
      );
    } else if (match.status?.S !== "completed") {
      throw new Error("Please reload to check the match status.");
    }
    // A retry can land in a different minute, day or season.
    return { alreadyClaimed: true, liveStartedAtIso: match.liveStartedAtIso?.S };
  }
  const current = await read("Match", input.id);
  if (current) {
    return resume(current);
  }
  let now: Date;
  try {
    now = await assertFreeMatchDay(client, input.homeTeamId, input.awayTeamId, input.matchDateGmt);
    const iso = now.toISOString();
    const seasonMonth = iso.slice(0, 7);
    const division = matchIndexDivision(input);
    await admit({
      matchId: input.id,
      profileIds: [input.homeTeamId, input.awayTeamId],
      outgoing: { claim, opponent: { name: input.awayTeamName, bot: input.awayIsBot } },
      game: {
        Put: {
          TableName: table("Match"),
          ConditionExpression: "attribute_not_exists(id)",
          Item: attributes({
            ...input,
            __typename: "Match",
            matchPartition: "GLOBAL",
            seasonMonth,
            division,
            "division#competitionType": division + "#" + input.competitionType,
            matchTimeGmt: iso.slice(11, 16),
            homeIsBot: false,
            initiatorTeamId: input.homeTeamId,
            initiatedByHomeTeam: true,
            status: "live",
            liveStartedAtIso: iso,
            createdAt: iso,
            updatedAt: iso,
            expiresAt: Math.max(
              fixtureExpiryEpoch(seasonMonth),
              Math.floor(now.getTime() / 1000) + 3600,
            ),
          }),
        },
      },
    });
  } catch (error) {
    // Another tab can win during eligibility checks or the write can lose its response.
    const winner = await read("Match", input.id);
    if (winner) {
      return resume(winner);
    }
    if (conditionalFailure(error)) {
      throw new Error("The opponent or match was updated elsewhere. Please reload.", {
        cause: error,
      });
    }
    throw error;
  }
  await startMatchWorkflow(sfnClient, stateMachineArn, input.id, now);
  return { alreadyClaimed: false, liveStartedAtIso: now.toISOString() };
}
