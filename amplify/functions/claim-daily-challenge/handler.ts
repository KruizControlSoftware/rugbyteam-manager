import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { SFNClient } from "@aws-sdk/client-sfn";
import { env } from "$amplify/env/claim-daily-challenge";
import { startAdHocMatch } from "../shared/start-ad-hoc-match";
import { listLiveMatchParticipantIds } from "../shared/list-live-match-participants";
import type { Schema } from "../../data/resource";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();
const sfnClient = new SFNClient({});

async function ensureClaimMatchStarted(profile: Awaited<ReturnType<typeof getOwnedProfile>>) {
  const date = String(profile.dailyChallengeGmtDate ?? "");
  const opponentTeamId = String(profile.dailyChallengeOpponentTeamId ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !opponentTeamId) {
    throw new Error("The daily challenge claim is missing match participants.");
  }
  const now = new Date();
  return startAdHocMatch(client, sfnClient, env.MATCH_SIMULATOR_STATE_MACHINE_ARN, {
    id: `challenge-${profile.id}-${date}`,
    matchPartition: "GLOBAL",
    seasonMonth: date.slice(0, 7),
    competitionType: "challenge",
    leagueLevel: null,
    cupLevel: null,
    cupRound: null,
    matchDateGmt: date,
    matchTimeGmt: `${String(now.getUTCHours()).padStart(2, "0")}:${String(now.getUTCMinutes()).padStart(2, "0")}`,
    homeTeamId: String(profile.id),
    homeTeamName: String(profile.teamName),
    homeIsBot: false,
    awayTeamId: opponentTeamId,
    awayTeamName: String(profile.dailyChallengeOpponentName),
    awayIsBot: Boolean(profile.dailyChallengeOpponentBotControlled),
    initiatedByHomeTeam: true,
    initiatorTeamId: String(profile.id),
    initiatorFriendlySlot: null,
    homeScore: null,
    awayScore: null,
    liveStartedAtIso: now.toISOString(),
    expiresAt: Math.floor(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1) / 1000),
  });
}

const CONDITIONAL_PROFILE_UPDATE = /* GraphQL */ `
  mutation ClaimDailyChallenge(
    $input: UpdateManagerProfileInput!
    $condition: ModelManagerProfileConditionInput
  ) {
    updateManagerProfile(input: $input, condition: $condition) {
      id
      dailyChallengeGmtDate
      dailyChallengeOpponentTeamId
      dailyChallengeOpponentName
      dailyChallengeOpponentDivision
      dailyChallengeOpponentBotControlled
      dailyChallengeOpponentRanking
      dailyChallengeSeed
      dailyChallengeStatus
    }
  }
`;

interface CompactLineupPlayer {
  name: string;
  position: string;
  lineupSlot: number;
}

async function getOwnedProfile(managerProfileId: string, ownerSub: string) {
  const { data: profile, errors } = await client.models.ManagerProfile.get({
    id: managerProfileId,
  });
  if (errors?.length) {
    throw new Error(errors[0]?.message ?? "Could not load your team profile.");
  }
  if (
    !profile ||
    !(profile.owner === ownerSub || String(profile.owner ?? "").startsWith(`${ownerSub}::`))
  ) {
    throw new Error("Not authorized to claim a daily challenge.");
  }
  if (profile.deletionStartedAt) {
    throw new Error("This profile is already being deleted.");
  }
  return profile;
}

async function getClaimPreview(
  managerProfileId: string,
  opponentTeamId: string,
  claimedTeamName: string,
  claimedDivision: number,
  claimedBotControlled: boolean,
  ranking: number,
  challengeDateGmt: string,
  seed: number,
  status: string,
  alreadyClaimed = true,
) {
  let lineup: Array<CompactLineupPlayer> = [];
  // The claim's opponent name/division/bot status are snapshots. Keep recovery
  // available even if the opponent is deleted or a lineup read temporarily fails.
  const { data: opponent } = await client.models.ManagerProfile.get({ id: opponentTeamId });
  if (opponent?.isSquadInitialized && !opponent.deletionStartedAt) {
    const players = await client.models.Player.listPlayersByManagerProfileId({
      managerProfileId: opponentTeamId,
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
    matchId: `challenge-${managerProfileId}-${challengeDateGmt}`,
    opponentTeamId,
    challengeDateGmt,
    ranking,
    seed,
    status,
    alreadyClaimed,
    teamName: claimedTeamName,
    division: claimedDivision,
    botControlled: claimedBotControlled,
    lineup,
  };
}

async function recoverExistingClaim(
  profile: Awaited<ReturnType<typeof getOwnedProfile>>,
  todayGmt: string,
) {
  if (profile.dailyChallengeGmtDate !== todayGmt) {
    return null;
  }
  const opponentTeamId = String(profile.dailyChallengeOpponentTeamId ?? "");
  const claimedTeamName = String(profile.dailyChallengeOpponentName ?? "");
  const claimedDivision = Number(profile.dailyChallengeOpponentDivision);
  const claimedBotControlled = Boolean(profile.dailyChallengeOpponentBotControlled);
  const ranking = Number(profile.dailyChallengeOpponentRanking);
  const seed = Number(profile.dailyChallengeSeed);
  const status = String(profile.dailyChallengeStatus ?? "");
  if (
    !opponentTeamId ||
    !claimedTeamName ||
    !Number.isInteger(claimedDivision) ||
    !Number.isInteger(ranking) ||
    !Number.isInteger(seed)
  ) {
    throw new Error("Today's challenge claim is incomplete and needs support.");
  }
  if (status !== "claimed" && status !== "played") {
    throw new Error("Today's challenge claim has an invalid status and needs support.");
  }
  return getClaimPreview(
    String(profile.id),
    opponentTeamId,
    claimedTeamName,
    claimedDivision,
    claimedBotControlled,
    ranking,
    todayGmt,
    seed,
    status,
  );
}

export const handler: Schema["claimDailyChallenge"]["functionHandler"] = async (event) => {
  const identity = event.identity;
  if (!identity || !("sub" in identity) || typeof identity.sub !== "string") {
    throw new Error("Unauthorized");
  }
  const managerProfileId = String(event.arguments.managerProfileId ?? "");
  const action = String(event.arguments.action ?? "");
  const requestedChallengeDateGmt = event.arguments.challengeDateGmt;
  const rawRanking = event.arguments.ranking;
  const expectedTeamName = String(event.arguments.expectedTeamName ?? "");
  if (!managerProfileId || !["recover", "claim", "complete"].includes(action)) {
    throw new Error("A valid manager profile and challenge action are required.");
  }

  const todayGmt = new Date().toISOString().slice(0, 10);
  const profile = await getOwnedProfile(managerProfileId, identity.sub);
  if (action === "recover") {
    const recovered = await recoverExistingClaim(profile, todayGmt);
    if (recovered && profile.dailyChallengeStatus === "claimed") {
      await ensureClaimMatchStarted(profile);
    }
    return recovered ?? { kind: "none" };
  }
  if (action === "complete") {
    const challengeDateGmt =
      typeof requestedChallengeDateGmt === "string" ? requestedChallengeDateGmt : todayGmt;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(challengeDateGmt)) {
      throw new Error("A valid GMT challenge date is required.");
    }
    if (profile.dailyChallengeGmtDate !== challengeDateGmt) {
      return { kind: "expired", challengeDateGmt };
    }
    if (profile.dailyChallengeStatus === "played") {
      return { kind: "completed", challengeDateGmt };
    }
    if (profile.dailyChallengeStatus !== "claimed") {
      throw new Error("There is no active challenge claim to complete.");
    }
    if (!Number.isInteger(profile.dailyChallengeOpponentRanking)) {
      throw new Error("Today's challenge claim is incomplete and needs support.");
    }
    const result = await client.graphql({
      query: CONDITIONAL_PROFILE_UPDATE,
      variables: {
        input: { id: managerProfileId, dailyChallengeStatus: "played" },
        condition: {
          and: [
            { dailyChallengeGmtDate: { eq: challengeDateGmt } },
            { dailyChallengeStatus: { eq: "claimed" } },
            { dailyChallengeOpponentRanking: { eq: profile.dailyChallengeOpponentRanking } },
            { deletionStartedAt: { attributeExists: false } },
          ],
        },
      },
    });
    if ("errors" in result && result.errors?.length) {
      const { data: latest, errors } = await client.models.ManagerProfile.get({
        id: managerProfileId,
      });
      if (errors?.length || latest?.dailyChallengeGmtDate !== challengeDateGmt) {
        throw new Error(errors?.[0]?.message ?? "Could not finish the daily challenge claim.");
      }
      if (latest.dailyChallengeStatus !== "played") {
        throw new Error(result.errors[0]?.message ?? "Could not finish the daily challenge claim.");
      }
    }
    return { kind: "completed", challengeDateGmt };
  }

  const existingClaim = await recoverExistingClaim(profile, todayGmt);
  if (existingClaim) {
    if (profile.dailyChallengeStatus === "claimed") {
      await ensureClaimMatchStarted(profile);
    }
    return existingClaim;
  }
  if (typeof rawRanking !== "number" || !Number.isInteger(rawRanking) || rawRanking < 1) {
    throw new Error("A valid opponent ranking is required.");
  }
  const requestedRanking = rawRanking;
  if (profile.deletionDate) {
    throw new Error("A profile marked for deletion cannot start a new challenge.");
  }

  const { data: requesterRanking, errors: requesterRankingErrors } =
    await client.models.GlobalRanking.get({ id: managerProfileId });
  if (requesterRankingErrors?.length) {
    throw new Error(requesterRankingErrors[0]?.message ?? "Could not load your ranking.");
  }
  if (
    typeof requesterRanking?.ranking !== "number" ||
    requestedRanking <= requesterRanking.ranking
  ) {
    throw new Error("Challenge matches are available only against higher-ranked teams.");
  }

  const rankedOpponent =
    await client.models.GlobalRanking.listGlobalRankingsByGlobalRankingPartition({
      globalRankingPartition: "GLOBAL",
      ranking: { eq: requestedRanking },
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
    throw new Error("That team is not available for a challenge.");
  }

  const { data: opponent, errors: opponentErrors } = await client.models.ManagerProfile.get({
    id: opponentTeamId,
  });
  if (opponentErrors?.length) {
    throw new Error(opponentErrors[0]?.message ?? "Could not load the selected opponent.");
  }
  if (!opponent || !opponent.isSquadInitialized || opponent.deletionStartedAt) {
    throw new Error("That team is no longer available for a challenge.");
  }
  if (String(opponent.teamName) !== expectedTeamName) {
    throw new Error("The team ranking changed. Refresh the opponent list and try again.");
  }
  if ((await listLiveMatchParticipantIds(client)).has(opponentTeamId)) {
    throw new Error("this player is currently already playing another match.");
  }

  const seedValues = new Uint32Array(1);
  crypto.getRandomValues(seedValues);
  const seed = (seedValues[0] % 2_147_483_646) + 1;
  const claimInput = {
    id: managerProfileId,
    dailyChallengeGmtDate: todayGmt,
    dailyChallengeOpponentTeamId: opponentTeamId,
    dailyChallengeOpponentName: String(opponent.teamName),
    dailyChallengeOpponentDivision: Number(opponent.leagueLevel ?? 1),
    dailyChallengeOpponentBotControlled: Boolean(opponent.deletionDate),
    dailyChallengeOpponentRanking: requestedRanking,
    dailyChallengeSeed: seed,
    dailyChallengeStatus: "claimed",
  };
  const expectedClaimDate = profile.dailyChallengeGmtDate;
  const condition = {
    and: [
      expectedClaimDate
        ? { dailyChallengeGmtDate: { eq: expectedClaimDate } }
        : {
            or: [
              { dailyChallengeGmtDate: { attributeExists: false } },
              { dailyChallengeGmtDate: { eq: null } },
            ],
          },
      { deletionStartedAt: { attributeExists: false } },
      {
        or: [{ deletionDate: { attributeExists: false } }, { deletionDate: { eq: null } }],
      },
    ],
  };

  const claimResult = await client.graphql({
    query: CONDITIONAL_PROFILE_UPDATE,
    variables: { input: claimInput, condition },
  });
  if ("errors" in claimResult && claimResult.errors?.length) {
    // Concurrent clients may have claimed this profile/date. Read the winner's
    // claim and return it, rather than producing a second challenge result.
    const { data: currentProfile, errors } = await client.models.ManagerProfile.get({
      id: managerProfileId,
    });
    if (errors?.length || !currentProfile) {
      throw new Error(errors?.[0]?.message ?? "Could not recover the daily challenge claim.");
    }
    const recovered = await recoverExistingClaim(currentProfile, todayGmt);
    if (recovered) {
      await ensureClaimMatchStarted(currentProfile);
      return recovered;
    }
    throw new Error(claimResult.errors[0]?.message ?? "Could not claim today's challenge.");
  }

  const { data: claimedProfile, errors: claimedProfileErrors } =
    await client.models.ManagerProfile.get({ id: managerProfileId });
  if (claimedProfileErrors?.length || !claimedProfile) {
    throw new Error(claimedProfileErrors?.[0]?.message ?? "Could not reload the challenge claim.");
  }
  await ensureClaimMatchStarted(claimedProfile);
  return getClaimPreview(
    managerProfileId,
    opponentTeamId,
    String(opponent.teamName),
    Number(opponent.leagueLevel ?? 1),
    Boolean(opponent.deletionDate),
    requestedRanking,
    todayGmt,
    seed,
    "claimed",
    false,
  );
};
