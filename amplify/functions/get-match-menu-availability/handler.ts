import { getGmtWeekStartDate } from "@rugbyteam-manager/schemas";
import { hasChallengeOpponent } from "../shared/challenge-rankings";
import { listPages } from "../shared/list-all-pages";
import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { env } from "$amplify/env/get-match-menu-availability";
import { hasBlockingFixture } from "../shared/match-availability";
import { listUnavailableParticipants } from "../shared/list-live-match-participants";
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

type Handler = Schema["getMatchMenuAvailability"]["functionHandler"];
export const handler = (async (event: {
  arguments: Parameters<Handler>[0]["arguments"];
  identity?: unknown;
}) => {
  const identity = event.identity;
  if (
    !identity ||
    typeof identity !== "object" ||
    !("sub" in identity) ||
    typeof identity.sub !== "string"
  ) {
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

  const now = new Date();
  const todayGmt = now.toISOString().slice(0, 10);
  const hidden: MatchMenuAvailability = {
    hasOtherHumans: false,
    hasHigherRankedHumans: false,
    hasChallengeClaimToday: false,
    hasChallengePlayedToday: false,
    friendlyMatchesRemaining: 0,
  };
  if (
    !profile.isSquadInitialized ||
    profile.deletionDate ||
    profile.deletionStartedAt ||
    (await hasBlockingFixture(client, managerProfileId, now))
  ) {
    return hidden;
  }
  // Only the first available opponent is needed for each menu action.
  // Read the ranking in ascending order, so the owner's row ends the
  // search for higher-ranked clubs even when none of those clubs can play.
  const sunday = now.getUTCDay() === 0;
  let hasOtherHumans = false;
  let hasHigherRankedHumans = false;
  let busy: Set<string> | undefined;
  const ranking = sunday
    ? await client.models.GlobalRanking.get({ id: managerProfileId }, { selectionSet: ["ranking"] })
    : undefined;
  if (ranking?.errors?.length) {
    throw new Error("Could not verify the current ranking.");
  }
  const currentRanking = ranking?.data?.ranking;
  for await (const page of listPages(
    (nextToken) =>
      client.models.GlobalRanking.listGlobalRankingsByGlobalRankingPartition({
        globalRankingPartition: "GLOBAL",
        sortDirection: "ASC",
        limit: 50,
        nextToken,
        selectionSet: ["teamId", "ranking"],
      }),
    "Could not load global rankings.",
  )) {
    const rivals = page.flatMap((row) =>
      typeof row.teamId === "string" &&
      row.teamId !== managerProfileId &&
      typeof row.ranking === "number"
        ? [{ teamId: row.teamId, ranking: row.ranking }]
        : [],
    );
    if (rivals.length) {
      busy ??= await listUnavailableParticipants(client, now);
      if (busy.has(managerProfileId)) {
        return hidden;
      }
      const available = rivals.filter((rival) => !busy?.has(rival.teamId));
      hasOtherHumans ||= available.length > 0;
      hasHigherRankedHumans =
        typeof currentRanking === "number" &&
        (await hasChallengeOpponent(client, currentRanking, available));
    }
    if (
      hasOtherHumans &&
      (hasHigherRankedHumans ||
        typeof currentRanking !== "number" ||
        page.some((row) => row.teamId === managerProfileId))
    ) {
      break;
    }
  }
  let friendlyMatchCount = 0;
  if (profile.friendlyMatchGmtWeek === getGmtWeekStartDate(now)) {
    try {
      const rawClaims = profile.friendlyMatchClaimsJson ?? "[]";
      const claims: unknown = typeof rawClaims === "string" ? JSON.parse(rawClaims) : null;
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
  const result: MatchMenuAvailability = {
    hasOtherHumans,
    hasHigherRankedHumans,
    hasChallengeClaimToday:
      profile.dailyChallengeGmtDate === todayGmt && profile.dailyChallengeStatus === "claimed",
    hasChallengePlayedToday:
      profile.dailyChallengeGmtDate === todayGmt && profile.dailyChallengeStatus === "played",
    friendlyMatchesRemaining: Math.max(0, 5 - friendlyMatchCount),
  };

  return result;
}) satisfies Handler;
