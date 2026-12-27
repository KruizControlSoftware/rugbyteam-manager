import { getGmtWeekStartDate } from "@rugbyteam-manager/schemas";
import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { SFNClient } from "@aws-sdk/client-sfn";
import { env } from "$amplify/env/claim-friendly-match";
import { startAdHocMatch } from "../shared/start-ad-hoc-match";
import { read } from "../shared/onboarding-store";
import { readOpponentLineup } from "../shared/match-availability";
import type { Schema } from "../../data/resource";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();
const sfnClient = new SFNClient({});

interface FriendlyClaim {
  slot: number;
  opponentTeamId: string;
  teamName: string;
  ranking: number;
  division: number;
  botControlled: boolean;
  seed: number;
  status: "claimed" | "played";
}

function isFriendlyClaim(value: unknown): value is FriendlyClaim {
  if (
    typeof value !== "object" ||
    value === null ||
    !("slot" in value) ||
    !("opponentTeamId" in value) ||
    !("teamName" in value) ||
    !("ranking" in value) ||
    !("division" in value) ||
    !("botControlled" in value) ||
    !("seed" in value) ||
    !("status" in value)
  ) {
    return false;
  }
  return (
    typeof value.slot === "number" &&
    Number.isInteger(value.slot) &&
    value.slot >= 1 &&
    value.slot <= 5 &&
    typeof value.opponentTeamId === "string" &&
    typeof value.teamName === "string" &&
    typeof value.ranking === "number" &&
    Number.isInteger(value.ranking) &&
    typeof value.division === "number" &&
    Number.isInteger(value.division) &&
    typeof value.botControlled === "boolean" &&
    typeof value.seed === "number" &&
    Number.isInteger(value.seed) &&
    (value.status === "claimed" || value.status === "played")
  );
}

function readClaimsField(raw: unknown) {
  if (raw === null || raw === undefined) {
    return null;
  }
  if (typeof raw !== "string") {
    throw new Error("The weekly friendly-match claim data is invalid and needs support.");
  }
  return raw;
}

function readWeekField(raw: unknown) {
  if (raw === null || raw === undefined) {
    return null;
  }
  if (typeof raw !== "string") {
    throw new Error("The weekly friendly-match claim data is invalid and needs support.");
  }
  return raw;
}

function readClaims(raw: string | null | undefined): Array<FriendlyClaim> {
  if (!raw) {
    return [];
  }
  let value: unknown;
  try {
    value = JSON.parse(raw) as unknown;
  } catch {
    throw new Error("The weekly friendly-match claim data is invalid and needs support.");
  }
  if (!Array.isArray(value) || value.length > 5) {
    throw new Error("The weekly friendly-match claim data is invalid and needs support.");
  }
  const claims: Array<FriendlyClaim> = [];
  for (const candidate of value as Array<unknown>) {
    if (!isFriendlyClaim(candidate)) {
      throw new Error("The weekly friendly-match claim data is invalid and needs support.");
    }
    claims.push(candidate);
  }
  if (claims.some((claim, index) => claim.slot !== index + 1)) {
    throw new Error("The weekly friendly-match slots are invalid and need support.");
  }
  return claims;
}

async function getClaimPreview(
  managerProfileId: string,
  claim: FriendlyClaim,
  week: string,
  count: number,
  alreadyClaimed: boolean,
) {
  const lineup = await readOpponentLineup(client, claim.opponentTeamId, "claim");
  return {
    kind: "claim",
    matchId: `friendly-${managerProfileId}-${week}-${claim.slot}`,
    opponentTeamId: claim.opponentTeamId,
    slot: claim.slot,
    teamName: claim.teamName,
    division: claim.division,
    ranking: claim.ranking,
    botControlled: claim.botControlled,
    seed: claim.seed,
    status: claim.status,
    lineup,
    matchesRemaining: Math.max(0, 5 - count),
    alreadyClaimed,
  };
}

type Handler = Schema["claimFriendlyMatch"]["functionHandler"];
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
  const action = String(event.arguments.action ?? "");
  const slot = event.arguments.slot;
  const ranking = event.arguments.ranking;
  const expectedTeamName = String(event.arguments.expectedTeamName ?? "");
  if (
    !managerProfileId ||
    !["claim", "complete"].includes(action) ||
    typeof slot !== "number" ||
    !Number.isInteger(slot) ||
    slot < 1 ||
    slot > 5
  ) {
    throw new Error("A valid weekly friendly-match slot and action are required.");
  }

  const { data: profile, errors: profileErrors } = await client.models.ManagerProfile.get({
    id: managerProfileId,
  });
  if (profileErrors?.length) {
    throw new Error(profileErrors[0]?.message ?? "Could not load your team profile.");
  }
  if (
    !profile ||
    !(profile.owner === identity.sub || String(profile.owner ?? "").startsWith(`${identity.sub}::`))
  ) {
    throw new Error("Not authorized to claim a friendly match.");
  }
  if (
    profile.deletionStartedAt ||
    (action === "claim" && (profile.deletionDate || !profile.isSquadInitialized))
  ) {
    throw new Error("This profile cannot start or resume a friendly match.");
  }

  const now = new Date();
  const week = getGmtWeekStartDate(now);
  const todayGmt = now.toISOString().slice(0, 10);
  const storedWeek = readWeekField(profile.friendlyMatchGmtWeek);
  const claims =
    storedWeek === week ? readClaims(readClaimsField(profile.friendlyMatchClaimsJson)) : [];
  if (action === "complete") {
    const claim = claims.find((item) => item.slot === slot);
    if (!claim) {
      return { kind: "expired", slot };
    }
    if (claim.status === "played") {
      return { kind: "completed", slot };
    }

    // Completion belongs to the match worker. A client cannot free an active slot.
    throw new Error("The friendly match is still being finalized. Please reload.");
  }

  const oldClaims = readClaimsField(profile.friendlyMatchClaimsJson);
  const expected = { friendlyMatchGmtWeek: storedWeek, friendlyMatchClaimsJson: oldClaims };
  const existing =
    claims.find((item) => item.slot === slot) ?? claims.find((item) => item.status === "claimed");
  if (existing?.status === "played") {
    return getClaimPreview(managerProfileId, existing, week, claims.length, true);
  }
  async function start(claim: FriendlyClaim, rankingBefore?: number) {
    const changes =
      rankingBefore === undefined
        ? undefined
        : {
            friendlyMatchGmtWeek: week,
            friendlyMatchClaimsJson: JSON.stringify([...claims, claim]),
          };
    return startAdHocMatch(
      client,
      sfnClient,
      env.MATCH_SIMULATOR_STATE_MACHINE_ARN,
      {
        id: `friendly-${managerProfileId}-${week}-${claim.slot}`,
        competitionType: "friendly",
        matchDateGmt: todayGmt,
        homeTeamId: managerProfileId,
        homeTeamName: String(profile?.teamName),
        awayTeamId: claim.opponentTeamId,
        awayTeamName: claim.teamName,
        awayIsBot: claim.botControlled,
        initiatorFriendlySlot: claim.slot,
        initiatorFriendlyWeek: week,
      },
      {
        owner: String(profile?.owner ?? ""),
        expected,
        changes,
        rankings:
          rankingBefore === undefined ? undefined : { home: rankingBefore, away: claim.ranking },
      },
    );
  }
  if (existing) {
    await start(existing);
    return getClaimPreview(managerProfileId, existing, week, claims.length, true);
  }
  if (claims.length >= 5) {
    return { kind: "limit", matchesRemaining: 0 };
  }
  if (slot !== claims.length + 1) {
    return { kind: "stale", expectedSlot: claims.length + 1, matchesRemaining: 5 - claims.length };
  }
  if (
    typeof ranking !== "number" ||
    !Number.isInteger(ranking) ||
    ranking < 1 ||
    !expectedTeamName
  ) {
    throw new Error("A valid friendly-match opponent is required.");
  }

  const { data: requesterRanking, errors: requesterRankingErrors } =
    await client.models.GlobalRanking.get({ id: managerProfileId });
  if (requesterRankingErrors?.length) {
    throw new Error(requesterRankingErrors[0]?.message ?? "Could not load your ranking.");
  }
  if (typeof requesterRanking?.ranking !== "number") {
    throw new Error("Your team is not currently ranked.");
  }
  const rankedOpponent =
    await client.models.GlobalRanking.listGlobalRankingsByGlobalRankingPartition({
      globalRankingPartition: "GLOBAL",
      ranking: { eq: ranking },
      limit: 2,
    });
  if (rankedOpponent.errors?.length) {
    throw new Error(rankedOpponent.errors[0]?.message ?? "Could not verify the opponent ranking.");
  }
  if (rankedOpponent.data.length !== 1) {
    throw new Error("That ranking is no longer available. Refresh and try again.");
  }
  const opponentTeamId = String(rankedOpponent.data[0]?.teamId ?? "");
  if (!opponentTeamId || opponentTeamId === managerProfileId) {
    throw new Error("That team is not available for a friendly match.");
  }
  const { data: opponent, errors: opponentErrors } = await client.models.ManagerProfile.get({
    id: opponentTeamId,
  });
  if (opponentErrors?.length) {
    throw new Error(opponentErrors[0]?.message ?? "Could not load the selected opponent.");
  }
  if (
    !opponent ||
    !opponent.isSquadInitialized ||
    opponent.deletionStartedAt ||
    String(opponent.teamName) !== expectedTeamName
  ) {
    throw new Error("That team is no longer available. Refresh and try again.");
  }
  const seedValues = new Uint32Array(1);
  crypto.getRandomValues(seedValues);
  const newClaim: FriendlyClaim = {
    slot,
    opponentTeamId,
    teamName: String(opponent.teamName),
    ranking,
    division: Number(opponent.division ?? 1),
    botControlled: Boolean(opponent.deletionDate),
    seed: (seedValues[0] % 2_147_483_646) + 1,
    status: "claimed",
  };

  const replayed = await start(newClaim, requesterRanking.ranking);
  if (!replayed) {
    return getClaimPreview(managerProfileId, newClaim, week, claims.length + 1, false);
  }
  // An identical competing request chose its own seed. Return the committed one.
  const current = await read("ManagerProfile", managerProfileId);
  const latest =
    current?.friendlyMatchGmtWeek?.S === week ? readClaims(current.friendlyMatchClaimsJson?.S) : [];
  const winner = latest.find(
    (item) => item.slot === slot && item.opponentTeamId === opponentTeamId,
  );
  if (!winner) {
    throw new Error("The weekly friendly-match list changed. Please reload.");
  }
  return getClaimPreview(managerProfileId, winner, week, latest.length, true);
}) satisfies Handler;
