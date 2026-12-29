import { latestTactics, SavedTacticSchema } from "@rugbyteam-manager/schemas/match-tactics";
import type { SavedTactic } from "@rugbyteam-manager/schemas/match-tactics";
import { instructionVersion, savedTactic } from "../shared/match-tactics";
import { listPages } from "../shared/list-all-pages";
import { matchSubject, ownsTeam } from "../shared/match-identity";
import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { matchKit, normalizeKitColor } from "@rugbyteam-manager/schemas";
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
        vacanciesAtKickoff: z.boolean().optional(),
        attendedWithVacancies: z.boolean().optional(), // legacy snapshots
        jerseyColor: z.unknown().optional(),
        shortsColor: z.unknown().optional(),
      }),
    )
    .optional(),
});

type KickoffDetails = { jerseyColor: string; shortsColor: string; vacanciesAtKickoff?: boolean };
function readKickoffDetails(value: unknown): Map<string, KickoffDetails> {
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
  const kitByTeamId = new Map<string, KickoffDetails>();
  for (const team of result.data.teams) {
    kitByTeamId.set(team.teamId, {
      vacanciesAtKickoff: team.vacanciesAtKickoff ?? team.attendedWithVacancies,
      jerseyColor: normalizeKitColor(team.jerseyColor),
      shortsColor: normalizeKitColor(team.shortsColor),
    });
  }
  return kitByTeamId;
}

const privateSnapshot = z.object({
  matchId: z.string(),
  teams: z.array(
    z.object({
      teamId: z.string(),
      managerStrategy: z.array(z.unknown()).optional(),
    }),
  ),
});

function checkpointTactics(value: unknown, matchId: string, managerProfileId: string) {
  try {
    const snapshot = privateSnapshot.safeParse(
      typeof value === "string" ? JSON.parse(value) : value,
    );
    if (!snapshot.success || snapshot.data.matchId !== matchId) {
      return [];
    }
    const team = snapshot.data.teams.find((item) => item.teamId === managerProfileId);
    return (team?.managerStrategy ?? []).flatMap((entry) => {
      const parsed = SavedTacticSchema.safeParse(entry);
      return parsed.success ? [parsed.data] : [];
    });
  } catch {
    return [];
  }
}

// A manager can reconnect after a successful write but before the worker's
// next checkpoint. Read only their accepted settings, never return command rows.
async function acceptedTactics(
  matchId: string,
  managerProfileId: string,
  checkpoint: Array<SavedTactic>,
) {
  let latest = checkpoint;
  for await (const rows of listPages(
    (nextToken) =>
      client.models.MatchCommand.listMatchCommandsByMatchAndTime(
        {
          matchId,
          nextToken,
          limit: 100,
          filter: { managerProfileId: { eq: managerProfileId }, commandType: { eq: "strategy" } },
        },
        {
          selectionSet: [
            "id",
            "matchId",
            "managerProfileId",
            "commandType",
            "submittedAtIso",
            "payload",
          ],
        },
      ),
    "Could not reconnect to the team's tactical settings.",
  )) {
    for (const row of rows) {
      if (
        row.matchId !== matchId ||
        row.managerProfileId !== managerProfileId ||
        row.commandType !== "strategy"
      ) {
        continue;
      }
      const setting = savedTactic(row.payload, instructionVersion(row.id, row.submittedAtIso));
      if (setting) {
        latest = latestTactics(latest, [setting]);
      }
    }
  }
  return latest;
}

// The simulator keeps its full try plan for deterministic recovery. Only
// include events already published, even when reconnecting mid-match.
function publishedTries(raw: unknown, sequence: number, home: string, away: string) {
  if (
    typeof raw !== "string" ||
    !raw ||
    !Number.isSafeInteger(sequence) ||
    sequence < 1 ||
    sequence > 4
  ) {
    return "[]";
  }
  try {
    const plan: unknown = JSON.parse(raw);
    if (Array.isArray(plan)) {
      const tries: Array<unknown> = plan.slice(0, Math.min(3, sequence));
      if (tries.every((id) => id === home || id === away)) {
        return JSON.stringify(tries);
      }
    }
  } catch {
    // Keep the checkpoint scores available if legacy commentary is unreadable.
  }
  return "[]";
}

export async function handler(event: {
  arguments: Parameters<Schema["getActiveMatchSession"]["functionHandler"]>[0]["arguments"];
  identity?: unknown;
}) {
  const subject = matchSubject(event.identity);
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
    !ownsTeam(subject, profile.owner) ||
    (match.homeTeamId !== managerProfileId && match.awayTeamId !== managerProfileId)
  ) {
    throw new Error("Not authorized to view this match.");
  }
  const session = sessionResult.data;
  const eventSequence = Number(session?.eventSequence ?? 0);
  const botControlled = match.homeTeamId === managerProfileId ? match.homeIsBot : match.awayIsBot;
  const canManage = !botControlled && !profile.deletionDate && !profile.deletionStartedAt;
  let managerStrategy = canManage
    ? checkpointTactics(session?.currentStateJson, matchId, managerProfileId)
    : [];
  let tacticsAvailable = true;
  if (canManage && match.status === "live" && session?.status !== "completed") {
    try {
      managerStrategy = await acceptedTactics(matchId, managerProfileId, managerStrategy);
    } catch {
      // Preserve the scoreboard, kits and last complete checkpoint if a page fails.
      tacticsAvailable = false;
    }
  }
  const snapshottedKits = readKickoffDetails(session?.initialStateJson);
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
    const homeBotControlled = Boolean(match.homeIsBot || !homeProfile || homeProfile.deletionDate);
    const awayBotControlled = Boolean(match.awayIsBot || !awayProfile || awayProfile.deletionDate);
    homeKit ??= matchKit(homeBotControlled, homeProfile);
    awayKit ??= matchKit(awayBotControlled, awayProfile);
  }
  return {
    matchId,
    // Admission starts the clock. Instructions need the session created by the worker.
    status:
      match.status === "completed"
        ? "completed"
        : (session?.status ?? (match.status === "live" ? "starting" : match.status)),
    startedAtIso: String(session?.startedAtIso ?? match.liveStartedAtIso ?? ""),
    completedAtIso: session?.completedAtIso ?? null,
    homeTries: Number(session?.homeTries ?? 0),
    awayTries: Number(session?.awayTries ?? 0),
    eventSequence,
    managerStrategy,
    tacticsAvailable,
    canManage,
    lineupWarning:
      canManage &&
      match.status === "live" &&
      snapshottedKits.get(managerProfileId)?.vacanciesAtKickoff === true,
    instructionAt: canManage
      ? ((match.homeTeamId === managerProfileId
          ? session?.homeInstructionAt
          : session?.awayInstructionAt) ?? null)
      : null,
    winners: publishedTries(
      session?.tryWinnersJson,
      eventSequence,
      String(match.homeTeamId),
      String(match.awayTeamId),
    ),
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
}
