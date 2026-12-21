import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { env } from "$amplify/env/get-match-menu-availability";
import { listLiveMatchParticipantIds } from "../shared/list-live-match-participants";
import type { Schema } from "../../data/resource";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();

interface MatchMenuAvailability {
  hasOtherHumans: boolean;
  hasHigherRankedHumans: boolean;
  hasChallengeClaimToday: boolean;
  hasChallengePlayedToday: boolean;
  friendlyMatchesRemaining: number;
}

function currentGmtWeek(date = new Date()) {
  const monday = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  return monday.toISOString().slice(0, 10);
}

export const handler: Schema["getMatchMenuAvailability"]["functionHandler"] = async (event) => {
  const identity = event.identity;
  if (!identity || !("sub" in identity) || typeof identity.sub !== "string") {
    throw new Error("Unauthorized");
  }

  const managerProfileId = String(event.arguments.managerProfileId ?? "");
  if (!managerProfileId) {
    throw new Error("managerProfileId is required.");
  }

  const { data: profile, errors: profileErrors } = await client.models.ManagerProfile.get({
    id: managerProfileId,
  });
  if (profileErrors?.length) {
    throw new Error(profileErrors[0]?.message ?? "Could not load manager profile.");
  }
  if (
    !profile ||
    !(profile.owner === identity.sub || String(profile.owner ?? "").startsWith(`${identity.sub}::`))
  ) {
    throw new Error("Not authorized to inspect this manager's match options.");
  }

  const rankings: Array<{ teamId: string; ranking: number; delta: number }> = [];
  let nextToken: string | null | undefined;
  do {
    const page = await client.models.GlobalRanking.listGlobalRankingsByGlobalRankingPartition({
      globalRankingPartition: "GLOBAL",
      nextToken,
    });
    if (page.errors?.length) {
      throw new Error(page.errors[0]?.message ?? "Could not load global rankings.");
    }
    rankings.push(
      ...page.data.flatMap((item) =>
        typeof item.teamId === "string" && typeof item.ranking === "number"
          ? [{ teamId: item.teamId, ranking: item.ranking, delta: Number(item.delta ?? 0) }]
          : [],
      ),
    );
    nextToken = page.nextToken;
  } while (nextToken);

  const liveParticipantIds = await listLiveMatchParticipantIds(client);
  const currentRanking = rankings.find((entry) => entry.teamId === managerProfileId)?.ranking;
  const now = new Date();
  const todayGmt = now.toISOString().slice(0, 10);
  let friendlyMatchCount = 0;
  if (profile.friendlyMatchGmtWeek === currentGmtWeek(now)) {
    try {
      const rawClaims = profile.friendlyMatchClaimsJson;
      if (rawClaims !== null && rawClaims !== undefined && typeof rawClaims !== "string") {
        throw new Error("Invalid friendly match counter.");
      }
      const claims: unknown = JSON.parse(rawClaims ?? "[]");
      const validClaims =
        Array.isArray(claims) &&
        claims.length <= 5 &&
        claims.every(
          (claim: unknown) =>
            typeof claim === "object" &&
            claim !== null &&
            "slot" in claim &&
            typeof claim.slot === "number" &&
            "opponentTeamId" in claim &&
            typeof claim.opponentTeamId === "string" &&
            "status" in claim &&
            (claim.status === "claimed" || claim.status === "played"),
        );
      if (validClaims) {
        friendlyMatchCount = claims.length;
      } else {
        friendlyMatchCount = 5;
      }
    } catch {
      // Hide the option if stored counter data is malformed; the claim mutation
      // also rejects malformed data rather than allowing a sixth match.
      friendlyMatchCount = 5;
    }
  }
  const otherRankings = rankings.filter(
    (entry) => entry.teamId !== managerProfileId && !liveParticipantIds.has(entry.teamId),
  );
  const result: MatchMenuAvailability = {
    hasOtherHumans: otherRankings.length > 0,
    hasHigherRankedHumans:
      typeof currentRanking === "number" &&
      otherRankings.some((entry) => entry.ranking > currentRanking),
    hasChallengeClaimToday:
      profile.dailyChallengeGmtDate === todayGmt && profile.dailyChallengeStatus === "claimed",
    hasChallengePlayedToday:
      profile.dailyChallengeGmtDate === todayGmt && profile.dailyChallengeStatus === "played",
    friendlyMatchesRemaining: Math.max(0, 5 - friendlyMatchCount),
  };

  return result;
};
