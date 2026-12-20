import { Amplify } from "aws-amplify";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { DEFAULT_MATCH_TIME_GMT, generateFakeMatchResult } from "@rugbyteam-manager/schemas";
import type { FakeMatchResult } from "@rugbyteam-manager/schemas";
import { env } from "$amplify/env/simulate-single-match";
import type { Schema } from "../../data/resource";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);

Amplify.configure(resourceConfig, libraryOptions);

const client = generateClient<Schema>();
const lambdaClient = new LambdaClient({});

function monthExpiryEpoch(month: string): number {
  const [yearText, monthText] = month.split("-");
  return Math.floor(Date.UTC(Number(yearText), Number(monthText), 1) / 1000);
}

interface StepFunctionMatchEvent {
  matchId?: unknown;
  arguments?: {
    matchId?: unknown;
  };
}

function extractMatchId(event: StepFunctionMatchEvent): string {
  if (typeof event.matchId === "string" && event.matchId.length > 0) {
    return event.matchId;
  }
  if (
    event.arguments &&
    typeof event.arguments.matchId === "string" &&
    event.arguments.matchId.length > 0
  ) {
    return event.arguments.matchId;
  }
  throw new Error("matchId is required.");
}

function getCallerSub(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || !("identity" in value)) {
    return undefined;
  }
  const identity = value.identity;
  if (typeof identity !== "object" || identity === null || !("sub" in identity)) {
    return undefined;
  }
  return typeof identity.sub === "string" ? identity.sub : undefined;
}

type StoredMatchResult = Omit<FakeMatchResult, "homeScore" | "awayScore"> & {
  homeScore: number;
  awayScore: number;
};

function isFakeMatchResult(value: unknown): value is StoredMatchResult {
  return (
    typeof value === "object" &&
    value !== null &&
    "homeScore" in value &&
    typeof value.homeScore === "number" &&
    "awayScore" in value &&
    typeof value.awayScore === "number" &&
    "winnerTeamId" in value &&
    typeof value.winnerTeamId === "string" &&
    "winnerTeamName" in value &&
    typeof value.winnerTeamName === "string" &&
    "winnerIsBot" in value &&
    typeof value.winnerIsBot === "boolean"
  );
}

export const handler = async (event: StepFunctionMatchEvent) => {
  const matchId = extractMatchId(event);
  const { data: match, errors: matchErrors } = await client.models.Match.get({ id: matchId });
  if (matchErrors?.length) {
    throw new Error(matchErrors[0]?.message ?? "Could not load the match fixture.");
  }

  if (!match) {
    return {
      matchId,
      status: "not_found",
    };
  }
  const alreadyCompleted = match.status === "completed";
  const homeTeamId = String(match.homeTeamId ?? "");
  const awayTeamId = String(match.awayTeamId ?? "");
  const homeIsBot = Boolean(match.homeIsBot);
  const awayIsBot = Boolean(match.awayIsBot);
  const humanTeamIds = [homeIsBot ? "" : homeTeamId, awayIsBot ? "" : awayTeamId].filter(Boolean);
  const profiles = await Promise.all(
    humanTeamIds.map((id) => client.models.ManagerProfile.get({ id })),
  );
  const profileError = profiles.find((result) => result.errors?.length)?.errors?.[0];
  if (profileError) {
    throw new Error(profileError.message ?? "Could not load participating managers.");
  }

  const callerSub = getCallerSub(event);
  if (callerSub) {
    if (
      !profiles.some(
        (p) =>
          p.data?.owner === callerSub || String(p.data?.owner ?? "").startsWith(`${callerSub}::`),
      )
    ) {
      throw new Error("Not authorized to complete this match.");
    }
  }

  const preferredTimeById = new Map<string, string>();
  for (const profile of profiles) {
    if (profile.data) {
      preferredTimeById.set(
        String(profile.data.id),
        String(profile.data.preferredMatchTimeGmt ?? DEFAULT_MATCH_TIME_GMT),
      );
    }
  }

  const completedResult: StoredMatchResult | null =
    alreadyCompleted && typeof match.homeScore === "number" && typeof match.awayScore === "number"
      ? {
          homeScore: match.homeScore,
          awayScore: match.awayScore,
          winnerTeamId: match.homeScore > match.awayScore ? homeTeamId : awayTeamId,
          winnerTeamName:
            match.homeScore > match.awayScore
              ? String(match.homeTeamName)
              : String(match.awayTeamName),
          winnerIsBot: match.homeScore > match.awayScore ? homeIsBot : awayIsBot,
          winnerPreferredTimeGmt:
            match.homeScore > match.awayScore
              ? preferredTimeById.get(homeTeamId)
              : preferredTimeById.get(awayTeamId),
        }
      : null;
  const simulated = generateFakeMatchResult({
    homeTeamId,
    homeTeamName: String(match.homeTeamName ?? "Home"),
    homeIsBot,
    homePreferredTimeGmt: preferredTimeById.get(homeTeamId),
    awayTeamId,
    awayTeamName: String(match.awayTeamName ?? "Away"),
    awayIsBot,
    awayPreferredTimeGmt: preferredTimeById.get(awayTeamId),
  });
  const { data: existingSimulation, errors: simulationErrors } =
    await client.models.MatchSimulation.get({ id: matchId });
  if (simulationErrors?.length) {
    throw new Error(
      simulationErrors[0]?.message ?? "Could not inspect the persisted match result.",
    );
  }
  let result = completedResult ?? simulated;
  const matchSeasonMonth = String(match.seasonMonth ?? "");
  const simulationExpiresAt =
    typeof match.expiresAt === "number" ? match.expiresAt : monthExpiryEpoch(matchSeasonMonth);
  if (existingSimulation) {
    const raw: unknown =
      typeof existingSimulation.result === "string"
        ? JSON.parse(existingSimulation.result)
        : existingSimulation.result;
    if (isFakeMatchResult(raw)) {
      result = raw;
    }
    const refreshed = await client.models.MatchSimulation.update({
      id: matchId,
      expiresAt: simulationExpiresAt,
    });
    if (refreshed.errors?.length) {
      throw new Error(refreshed.errors[0]?.message ?? "Could not refresh match result retention.");
    }
  } else {
    const createdSimulation = await client.models.MatchSimulation.create({
      id: matchId,
      matchId,
      result: JSON.stringify(result),
      expiresAt: simulationExpiresAt,
    });
    if (createdSimulation.errors?.length) {
      const { data: raceWinner } = await client.models.MatchSimulation.get({ id: matchId });
      const raw: unknown =
        typeof raceWinner?.result === "string" ? JSON.parse(raceWinner.result) : raceWinner?.result;
      if (!isFakeMatchResult(raw)) {
        throw new Error("Match result could not be claimed or recovered.");
      }
      result = raw;
    }
  }

  if (!alreadyCompleted || typeof match.expiresAt !== "number") {
    const updated = await client.models.Match.update({
      id: matchId,
      homeScore: result.homeScore,
      awayScore: result.awayScore,
      status: "completed",
      expiresAt: simulationExpiresAt,
    });
    if (updated.errors?.length) {
      throw new Error(updated.errors[0]?.message ?? "Could not persist the match result.");
    }
  }

  // For matches before the 16:00 cutoff, settle the human managers' day immediately after full time.
  if (String(match.matchTimeGmt ?? "19:00") < "16:00") {
    for (const teamId of [!homeIsBot ? homeTeamId : "", !awayIsBot ? awayTeamId : ""].filter(
      Boolean,
    )) {
      const settlement = await lambdaClient.send(
        new InvokeCommand({
          FunctionName: env.DAILY_NEGLECT_DECAY_FUNCTION_NAME,
          InvocationType: "RequestResponse",
          Payload: new TextEncoder().encode(
            JSON.stringify({ managerProfileId: teamId, trigger: "post-match", matchId }),
          ),
        }),
      );
      if (settlement.FunctionError) {
        throw new Error(`Post-match settlement failed for manager ${teamId}.`);
      }
    }
  }

  return {
    matchId,
    homeScore: result.homeScore,
    awayScore: result.awayScore,
    winnerTeamId: result.winnerTeamId,
  };
};
