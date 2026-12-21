import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { SFNClient } from "@aws-sdk/client-sfn";
import { env } from "$amplify/env/claim-friendly-match";
import { startAdHocMatch } from "../shared/start-ad-hoc-match";
import { listLiveMatchParticipantIds } from "../shared/list-live-match-participants";
import type { Schema } from "../../data/resource";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();
const sfnClient = new SFNClient({});

async function ensureClaimMatchStarted(
  profile: { id: string; teamName: string },
  claim: FriendlyClaim,
  week: string,
) {
  const now = new Date();
  return startAdHocMatch(client, sfnClient, env.MATCH_SIMULATOR_STATE_MACHINE_ARN, {
    id: `friendly-${profile.id}-${week}-${claim.slot}`,
    matchPartition: "GLOBAL",
    seasonMonth: now.toISOString().slice(0, 7),
    competitionType: "friendly",
    leagueLevel: null,
    cupLevel: null,
    cupRound: null,
    matchDateGmt: now.toISOString().slice(0, 10),
    matchTimeGmt: `${String(now.getUTCHours()).padStart(2, "0")}:${String(now.getUTCMinutes()).padStart(2, "0")}`,
    homeTeamId: String(profile.id),
    homeTeamName: String(profile.teamName),
    homeIsBot: false,
    awayTeamId: claim.opponentTeamId,
    awayTeamName: claim.teamName,
    awayIsBot: claim.botControlled,
    initiatedByHomeTeam: true,
    initiatorTeamId: String(profile.id),
    initiatorFriendlySlot: claim.slot,
    initiatorFriendlyWeek: week,
    homeScore: null,
    awayScore: null,
    liveStartedAtIso: now.toISOString(),
    expiresAt: Math.floor(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1) / 1000),
  });
}

const CONDITIONAL_PROFILE_UPDATE = /* GraphQL */ `
  mutation ClaimFriendlyMatch(
    $input: UpdateManagerProfileInput!
    $condition: ModelManagerProfileConditionInput
  ) {
    updateManagerProfile(input: $input, condition: $condition) {
      id
      friendlyMatchGmtWeek
      friendlyMatchClaimsJson
    }
  }
`;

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

interface CompactLineupPlayer {
  name: string;
  position: string;
  lineupSlot: number;
}

function currentGmtWeek(date = new Date()) {
  const monday = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  return monday.toISOString().slice(0, 10);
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
  let lineup: Array<CompactLineupPlayer> = [];
  // Keep the claim recoverable if the opponent disappears or a lineup read fails.
  const { data: opponent } = await client.models.ManagerProfile.get({ id: claim.opponentTeamId });
  if (opponent?.isSquadInitialized && !opponent.deletionStartedAt) {
    const players = await client.models.Player.listPlayersByManagerProfileId({
      managerProfileId: claim.opponentTeamId,
      limit: 100,
    });
    if (!players.errors?.length) {
      lineup = players.data
        .filter(
          (player) =>
            player.status === "active" &&
            typeof player.lineupSlot === "number" &&
            player.lineupSlot >= 1 &&
            player.lineupSlot <= 25,
        )
        .map((player) => ({
          name: String(player.name),
          position: String(player.positionGroup),
          lineupSlot: Number(player.lineupSlot),
        }))
        .sort((left, right) => left.lineupSlot - right.lineupSlot);
    }
  }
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

function profileUpdateCondition(
  currentWeek: string | null,
  oldClaims: string | null,
  allowScheduledDeletion = false,
) {
  return {
    and: [
      currentWeek
        ? { friendlyMatchGmtWeek: { eq: currentWeek } }
        : {
            or: [
              { friendlyMatchGmtWeek: { attributeExists: false } },
              { friendlyMatchGmtWeek: { eq: null } },
            ],
          },
      oldClaims
        ? { friendlyMatchClaimsJson: { eq: oldClaims } }
        : {
            or: [
              { friendlyMatchClaimsJson: { attributeExists: false } },
              { friendlyMatchClaimsJson: { eq: null } },
            ],
          },
      {
        or: [
          { deletionStartedAt: { attributeExists: false } },
          { deletionStartedAt: { eq: null } },
        ],
      },
      ...(allowScheduledDeletion
        ? []
        : [
            {
              or: [{ deletionDate: { attributeExists: false } }, { deletionDate: { eq: null } }],
            },
          ]),
    ],
  };
}

export const handler: Schema["claimFriendlyMatch"]["functionHandler"] = async (event) => {
  const identity = event.identity;
  if (!identity || !("sub" in identity) || typeof identity.sub !== "string") {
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
  if (profile.deletionStartedAt || (action === "claim" && profile.deletionDate)) {
    throw new Error("This profile cannot start or resume a friendly match.");
  }

  const week = currentGmtWeek();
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

    const nextClaims = claims.map((item) =>
      item.slot === slot ? { ...item, status: "played" } : item,
    );
    const result = await client.graphql({
      query: CONDITIONAL_PROFILE_UPDATE,
      variables: {
        input: {
          id: managerProfileId,
          friendlyMatchGmtWeek: week,
          friendlyMatchClaimsJson: JSON.stringify(nextClaims),
        },
        condition: profileUpdateCondition(
          week,
          readClaimsField(profile.friendlyMatchClaimsJson),
          true,
        ),
      },
    });
    if ("errors" in result && result.errors?.length) {
      const { data: latest, errors } = await client.models.ManagerProfile.get({
        id: managerProfileId,
      });
      if (errors?.length || !latest) {
        throw new Error(errors?.[0]?.message ?? "Could not complete the friendly-match slot.");
      }
      const latestClaims =
        latest.friendlyMatchGmtWeek === week
          ? readClaims(readClaimsField(latest.friendlyMatchClaimsJson))
          : [];
      if (latestClaims.find((item) => item.slot === slot)?.status !== "played") {
        throw new Error(result.errors[0]?.message ?? "Could not complete the friendly-match slot.");
      }
    }
    return { kind: "completed", slot };
  }

  const savedClaim = claims.find((item) => item.slot === slot);
  if (savedClaim) {
    await ensureClaimMatchStarted(
      { id: String(profile.id), teamName: String(profile.teamName) },
      savedClaim,
      week,
    );
    return getClaimPreview(managerProfileId, savedClaim, week, claims.length, true);
  }
  // Only one claimed-but-not-yet-finished match may be active. A fresh device
  // therefore resumes that slot instead of allocating a second slot after a
  // lost response or while the first device is still rendering the fake match.
  const pendingClaim = claims.find((item) => item.status === "claimed");
  if (pendingClaim) {
    await ensureClaimMatchStarted(
      { id: String(profile.id), teamName: String(profile.teamName) },
      pendingClaim,
      week,
    );
    return getClaimPreview(managerProfileId, pendingClaim, week, claims.length, true);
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
  if ((await listLiveMatchParticipantIds(client)).has(opponentTeamId)) {
    throw new Error("this player is currently already playing another match.");
  }

  const seedValues = new Uint32Array(1);
  crypto.getRandomValues(seedValues);
  // This seed is enough for every client to render the same fake result. The
  // game engine must replace it with an authoritative Match keyed by profile,
  // GMT week, and slot, then persist the real score and event log on that Match.
  const newClaim: FriendlyClaim = {
    slot,
    opponentTeamId,
    teamName: String(opponent.teamName),
    ranking,
    division: Number(opponent.leagueLevel ?? 1),
    botControlled: Boolean(opponent.deletionDate),
    seed: (seedValues[0] % 2_147_483_646) + 1,
    status: "claimed",
  };

  const oldClaims = readClaimsField(profile.friendlyMatchClaimsJson);
  const nextClaims = [...claims, newClaim];
  const result = await client.graphql({
    query: CONDITIONAL_PROFILE_UPDATE,
    variables: {
      input: {
        id: managerProfileId,
        friendlyMatchGmtWeek: week,
        friendlyMatchClaimsJson: JSON.stringify(nextClaims),
      },
      condition: profileUpdateCondition(storedWeek, oldClaims),
    },
  });
  if (!("errors" in result) || !result.errors?.length) {
    await ensureClaimMatchStarted(
      { id: String(profile.id), teamName: String(profile.teamName) },
      newClaim,
      week,
    );
    return getClaimPreview(managerProfileId, newClaim, week, nextClaims.length, false);
  }

  // A concurrent request may have won this same slot. Return its claim even
  // when its selected opponent differs; the caller reviews the winner's data.
  const { data: latest, errors: latestErrors } = await client.models.ManagerProfile.get({
    id: managerProfileId,
  });
  if (latestErrors?.length || !latest) {
    throw new Error(latestErrors?.[0]?.message ?? "Could not recover the friendly-match slot.");
  }
  const latestClaims =
    latest.friendlyMatchGmtWeek === week
      ? readClaims(readClaimsField(latest.friendlyMatchClaimsJson))
      : [];
  const winner =
    latestClaims.find((item) => item.slot === slot) ??
    latestClaims.find((item) => item.status === "claimed");
  if (winner) {
    await ensureClaimMatchStarted(
      { id: String(latest.id), teamName: String(latest.teamName) },
      winner,
      week,
    );
    return getClaimPreview(managerProfileId, winner, week, latestClaims.length, true);
  }
  throw new Error(result.errors[0]?.message ?? "Could not claim the friendly-match slot.");
};
