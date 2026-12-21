import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { getBotKitColor, normalizeKitColor } from "@rugbyteam-manager/schemas";
import { z } from "zod";
import { env } from "$amplify/env/get-match-session";
import type { Schema } from "../../data/resource";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();

const kitSnapshotSchema = z.object({
  teams: z
    .array(
      z.object({
        teamId: z.string(),
        jerseyColor: z.unknown().optional(),
        shortsColor: z.unknown().optional(),
      }),
    )
    .optional(),
});

function readKitSnapshot(
  value: unknown,
): Map<string, { jerseyColor: string; shortsColor: string }> {
  let parsed = value;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed) as unknown;
    } catch {
      return new Map();
    }
  }
  const result = kitSnapshotSchema.safeParse(parsed);
  if (!result.success || !result.data.teams) {
    return new Map();
  }
  const kitByTeamId = new Map<string, { jerseyColor: string; shortsColor: string }>();
  for (const team of result.data.teams) {
    kitByTeamId.set(team.teamId, {
      jerseyColor: normalizeKitColor(team.jerseyColor),
      shortsColor: normalizeKitColor(team.shortsColor),
    });
  }
  return kitByTeamId;
}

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
  const snapshottedKits = readKitSnapshot(sessionResult.data?.initialStateJson);
  let homeKit = snapshottedKits.get(String(match.homeTeamId));
  let awayKit = snapshottedKits.get(String(match.awayTeamId));
  if (!homeKit || !awayKit) {
    // Older sessions predate kit snapshots. Resolve colors from the profiles
    // once for this response while newly started sessions stay consistent.
    const humanProfileIds = [
      ...new Set(
        [
          !match.homeIsBot ? String(match.homeTeamId) : "",
          !match.awayIsBot ? String(match.awayTeamId) : "",
        ].filter(Boolean),
      ),
    ];
    const humanProfiles = await Promise.all(
      humanProfileIds.map((id) => client.models.ManagerProfile.get({ id })),
    );
    const humanProfileError = humanProfiles.find((result) => result.errors?.length)?.errors?.[0];
    if (humanProfileError) {
      throw new Error(humanProfileError.message ?? "Could not load match kit colors.");
    }
    const profileById = new Map(
      humanProfiles.flatMap((result) =>
        result.data ? [[String(result.data.id), result.data] as const] : [],
      ),
    );
    const homeProfile = profileById.get(String(match.homeTeamId));
    const awayProfile = profileById.get(String(match.awayTeamId));
    const humanHomeJersey = normalizeKitColor(homeProfile?.jerseyColor);
    const humanHomeShorts = normalizeKitColor(homeProfile?.shortsColor);
    const humanAwayJersey = normalizeKitColor(awayProfile?.jerseyColor);
    const humanAwayShorts = normalizeKitColor(awayProfile?.shortsColor);
    const homeBotControlled = Boolean(match.homeIsBot || !homeProfile || homeProfile.deletionDate);
    const awayBotControlled = Boolean(match.awayIsBot || !awayProfile || awayProfile.deletionDate);
    homeKit ??= {
      jerseyColor: homeBotControlled
        ? getBotKitColor(humanAwayJersey, !awayBotControlled)
        : humanHomeJersey,
      shortsColor: homeBotControlled
        ? getBotKitColor(humanAwayShorts, !awayBotControlled)
        : humanHomeShorts,
    };
    awayKit ??= {
      jerseyColor: awayBotControlled
        ? getBotKitColor(humanHomeJersey, !homeBotControlled)
        : humanAwayJersey,
      shortsColor: awayBotControlled
        ? getBotKitColor(humanHomeShorts, !homeBotControlled)
        : humanAwayShorts,
    };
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
      homeJerseyColor: homeKit.jerseyColor,
      homeShortsColor: homeKit.shortsColor,
      awayJerseyColor: awayKit.jerseyColor,
      awayShortsColor: awayKit.shortsColor,
    },
  };
};
