import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { env } from "$amplify/env/get-match-session";
import type { Schema } from "../../data/resource";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();

export const handler: Schema["getActiveMatchSession"]["functionHandler"] = async (event) => {
  const identity = event.identity;
  if (!identity || !("sub" in identity) || typeof identity.sub !== "string") {
    throw new Error("Unauthorized");
  }
  const matchId = String(event.arguments.matchId ?? "");
  const managerProfileId = String(event.arguments.managerProfileId ?? "");
  const [matchResult, profileResult, sessionResult] = await Promise.all([
    client.models.Match.get({ id: matchId }),
    client.models.ManagerProfile.get({ id: managerProfileId }),
    client.models.MatchSession.get({ id: matchId }),
  ]);
  if (matchResult.errors?.length || profileResult.errors?.length || sessionResult.errors?.length) {
    throw new Error("Could not load the current match session.");
  }
  const match = matchResult.data;
  const profile = profileResult.data;
  if (
    !match ||
    !profile ||
    !(
      profile.owner === identity.sub || String(profile.owner ?? "").startsWith(`${identity.sub}::`)
    ) ||
    (match.homeTeamId !== managerProfileId && match.awayTeamId !== managerProfileId)
  ) {
    throw new Error("Not authorized to view this match.");
  }
  return {
    matchId,
    status: String(sessionResult.data?.status ?? match.status ?? "scheduled"),
    startedAtIso: String(sessionResult.data?.startedAtIso ?? match.liveStartedAtIso ?? ""),
    completedAtIso: sessionResult.data?.completedAtIso ?? null,
    homeTries: Number(sessionResult.data?.homeTries ?? 0),
    awayTries: Number(sessionResult.data?.awayTries ?? 0),
    eventSequence: Number(sessionResult.data?.eventSequence ?? 0),
    winners: String(sessionResult.data?.tryWinnersJson ?? "[]"),
    match: {
      homeTeamId: match.homeTeamId,
      homeTeamName: match.homeTeamName,
      homeScore: match.homeScore,
      awayTeamId: match.awayTeamId,
      awayTeamName: match.awayTeamName,
      awayScore: match.awayScore,
      status: match.status,
    },
  };
};
