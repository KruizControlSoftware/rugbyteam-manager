import { opponentReference, verifyOpponent } from "../shared/opponent-reference";
import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { SFNClient } from "@aws-sdk/client-sfn";
import { env } from "$amplify/env/claim-daily-challenge";
import { challengeOpponents, selectedChallengeOpponent } from "../shared/challenge-rankings";
import { listUnavailableParticipants } from "../shared/list-live-match-participants";
import { startAdHocMatch } from "../shared/start-ad-hoc-match";
import type { AdHocMatchStart } from "../shared/start-ad-hoc-match";
import { read } from "../shared/onboarding-store";
import { readOpponentLineup } from "../shared/match-availability";
import type { Schema } from "../../data/resource";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();
const sfnClient = new SFNClient({});

type Profile = Awaited<ReturnType<typeof getOwnedProfile>>;

type NewChallenge = {
  dailyChallengeGmtDate: string;
  dailyChallengeOpponentTeamId: string;
  dailyChallengeOpponentName: string;
  dailyChallengeOpponentDivision: number;
  dailyChallengeOpponentBotControlled: boolean;
  dailyChallengeOpponentRanking: number;
  dailyChallengeSeed: number;
  dailyChallengeStatus: "claimed";
};
async function start(profile: Profile, next?: { changes: NewChallenge; homeRanking: number }) {
  const claim = next?.changes ?? profile;
  const date = String(claim.dailyChallengeGmtDate ?? "");
  const opponentTeamId = String(claim.dailyChallengeOpponentTeamId ?? "");
  const priorDate = profile.dailyChallengeGmtDate;
  return startAdHocMatch(
    client,
    sfnClient,
    env.MATCH_SIMULATOR_STATE_MACHINE_ARN,
    {
      id: `challenge-${profile.id}-${date}`,
      competitionType: "challenge",
      matchDateGmt: date,
      homeTeamId: profile.id,
      homeTeamName: String(profile.teamName),
      awayTeamId: opponentTeamId,
      awayTeamName: String(claim.dailyChallengeOpponentName),
      awayIsBot: Boolean(claim.dailyChallengeOpponentBotControlled),
    },
    {
      owner: String(profile.owner ?? ""),
      expected: next
        ? { dailyChallengeGmtDate: typeof priorDate === "string" ? priorDate : null }
        : {
            dailyChallengeGmtDate: date,
            dailyChallengeOpponentTeamId: opponentTeamId,
            dailyChallengeStatus: "claimed",
          },
      changes: next?.changes,
      rankings: next
        ? { home: next.homeRanking, away: next.changes.dailyChallengeOpponentRanking }
        : undefined,
    },
  );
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
  startInfo: AdHocMatchStart,
) {
  const lineup = await readOpponentLineup(client, opponentTeamId, "claim");
  return {
    kind: "claim",
    matchId: `challenge-${managerProfileId}-${challengeDateGmt}`,
    opponentTeamId,
    opponentRef: opponentReference(managerProfileId, opponentTeamId),
    challengeDateGmt,
    ranking,
    seed,
    status,
    ...startInfo,
    teamName: claimedTeamName,
    division: claimedDivision,
    botControlled: claimedBotControlled,
    lineup,
  };
}

async function recoverExistingClaim(
  profile: Awaited<ReturnType<typeof getOwnedProfile>>,
  todayGmt: string,
  startInfo: AdHocMatchStart = { alreadyClaimed: true },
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
    startInfo,
  );
}

type Handler = Schema["claimDailyChallenge"]["functionHandler"];
export const handler = (async (event: Pick<Parameters<Handler>[0], "identity" | "arguments">) => {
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

  const now = new Date();
  const todayGmt = now.toISOString().slice(0, 10);
  const profile = await getOwnedProfile(managerProfileId, identity.sub);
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
    throw new Error("The challenge match is still being finalized. Please reload.");
  }

  if (action === "claim" && profile.dailyChallengeGmtDate === todayGmt) {
    verifyOpponent(
      managerProfileId,
      String(profile.dailyChallengeOpponentTeamId ?? ""),
      event.arguments.expectedOpponentRef,
    );
  }
  const existingClaim = await recoverExistingClaim(profile, todayGmt);
  if (existingClaim) {
    if (profile.dailyChallengeStatus === "claimed") {
      const { liveStartedAtIso } = await start(profile);
      return { ...existingClaim, liveStartedAtIso };
    }
    return existingClaim;
  }
  if (action === "recover") {
    return { kind: "none" };
  }
  if (now.getUTCDay() !== 0) {
    throw new Error("Ranking challenges are only available on Sundays.");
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
  const homeRanking = Number(requesterRanking?.ranking);
  const busy = await listUnavailableParticipants(client, now);
  const teams = await challengeOpponents(
    client,
    managerProfileId,
    homeRanking,
    busy,
    requestedRanking,
  );
  const opponent = selectedChallengeOpponent(teams, requestedRanking, expectedTeamName);
  const opponentTeamId = opponent.teamId;
  verifyOpponent(managerProfileId, opponentTeamId, event.arguments.expectedOpponentRef);

  const seedValues = new Uint32Array(1);
  crypto.getRandomValues(seedValues);
  const seed = (seedValues[0] % 2_147_483_646) + 1;
  const claimInput: NewChallenge = {
    dailyChallengeGmtDate: todayGmt,
    dailyChallengeOpponentTeamId: opponentTeamId,
    dailyChallengeOpponentName: opponent.teamName,
    dailyChallengeOpponentDivision: opponent.division,
    dailyChallengeOpponentBotControlled: opponent.botControlled,
    dailyChallengeOpponentRanking: requestedRanking,
    dailyChallengeSeed: seed,
    dailyChallengeStatus: "claimed",
  };
  const startInfo = await start(profile, {
    changes: claimInput,
    homeRanking,
  });
  if (startInfo.alreadyClaimed) {
    const saved = await read("ManagerProfile", managerProfileId);
    if (
      saved?.dailyChallengeGmtDate?.S !== todayGmt ||
      saved.dailyChallengeOpponentTeamId?.S !== opponentTeamId
    ) {
      throw new Error("The challenge was updated elsewhere. Please reload.");
    }
    return recoverExistingClaim(
      {
        ...profile,
        ...claimInput,
        dailyChallengeSeed: Number(saved.dailyChallengeSeed?.N),
        dailyChallengeStatus: saved.dailyChallengeStatus?.S ?? null,
        dailyChallengeOpponentDivision: Number(saved.dailyChallengeOpponentDivision?.N),
        dailyChallengeOpponentName: saved.dailyChallengeOpponentName?.S ?? null,
        dailyChallengeOpponentRanking: Number(saved.dailyChallengeOpponentRanking?.N),
        dailyChallengeOpponentBotControlled:
          saved.dailyChallengeOpponentBotControlled?.BOOL ?? null,
      },
      todayGmt,
      startInfo,
    );
  }
  return getClaimPreview(
    managerProfileId,
    opponentTeamId,
    opponent.teamName,
    opponent.division,
    opponent.botControlled,
    requestedRanking,
    todayGmt,
    seed,
    "claimed",
    startInfo,
  );
}) satisfies Handler;
