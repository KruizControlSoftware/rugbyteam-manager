import {
  DEFAULT_TACTICS,
  SavedTacticSchema,
  LIVE_MATCH_WINDOW_MS,
  WATCH_WINDOW_MS,
} from "@rugbyteam-manager/schemas/match-tactics";
import type { SavedTactic, TacticId } from "@rugbyteam-manager/schemas/match-tactics";
import { z } from "zod";

export const COUNTDOWN_WINDOW_MS = 300_000;
export { LIVE_MATCH_WINDOW_MS };

export function matchClock(
  now: number,
  kickoff: number,
  started: number | null,
  finished: boolean,
) {
  const before = !finished && started === null && now < kickoff;
  const remaining = before
    ? kickoff - now
    : LIVE_MATCH_WINDOW_MS - Math.max(0, now - (started ?? now));
  const seconds = finished ? 0 : Math.max(0, Math.ceil(remaining / 1000));
  return {
    visible: !finished && (!before || remaining <= COUNTDOWN_WINDOW_MS),
    canWatch: !finished && (!before || remaining <= WATCH_WINDOW_MS),
    label: finished ? "Full Time" : before ? "Kick-off in" : started === null ? "Starting" : "Live",
    time:
      String(Math.floor(seconds / 60)).padStart(2, "0") +
      ":" +
      String(seconds % 60).padStart(2, "0"),
  };
}

interface TryScore {
  sequence: number;
  home: boolean;
  homeScore: number;
  awayScore: number;
}
export interface MatchProgress {
  sequence: number;
  started: number | null;
  finished: boolean;
  homeScore: number;
  awayScore: number;
  tries: Array<TryScore>;
}

export function initialProgress(startIso?: string): MatchProgress {
  const started = Date.parse(startIso ?? "");
  return {
    sequence: Number.isFinite(started) ? 0 : -1,
    started: Number.isFinite(started) ? started : null,
    finished: false,
    homeScore: 0,
    awayScore: 0,
    tries: [],
  };
}

const fromJson = z.unknown().transform((raw) => {
  if (typeof raw !== "string") {
    return raw;
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
});

const points = z.number().int().nonnegative();
const snapshotSchema = z.object({
  status: z.string(),
  startedAtIso: z.string(),
  eventSequence: points,
  homeTries: points,
  awayTries: points,
  winners: z.unknown().optional(),
  managerStrategy: z.array(z.unknown()).optional(),
  tacticsAvailable: z.boolean().optional(),
  canManage: z.boolean().optional(),
  lineupWarning: z.boolean().optional(),
  instructionAt: z.iso.datetime().nullish(),
  match: z.object({
    homeTeamId: z.string(),
    awayTeamId: z.string(),
    homeScore: points.nullish(),
    awayScore: points.nullish(),
    status: z.string(),
    homeJerseyColor: z.string().nullish(),
    homeShortsColor: z.string().nullish(),
    awayJerseyColor: z.string().nullish(),
    awayShortsColor: z.string().nullish(),
  }),
});

// The Match row only receives scores at full-time. While playing, the server
// checkpoints try counts and the last published sequence in MatchSession.
export function readMatchSnapshot(raw: unknown) {
  const {
    match,
    status,
    startedAtIso,
    eventSequence,
    homeTries,
    awayTries,
    winners,
    managerStrategy,
    tacticsAvailable,
    canManage,
    lineupWarning,
    instructionAt,
  } = snapshotSchema.parse(fromJson.parse(raw));
  const progress = initialProgress(startedAtIso);
  progress.finished = status === "completed" || match.status === "completed";
  // A pre-start read with sequence zero must not consume the actual start event.
  if (status === "starting" && !progress.finished && eventSequence === 0) {
    progress.sequence = -1;
  } else if (progress.finished || eventSequence > 0) {
    progress.sequence = progress.finished ? 4 : eventSequence;
  }
  progress.homeScore = (progress.finished ? match.homeScore : null) ?? homeTries * 5;
  progress.awayScore = (progress.finished ? match.awayScore : null) ?? awayTries * 5;
  const published = z
    .array(z.string())
    .catch([])
    .parse(fromJson.parse(winners))
    .slice(0, eventSequence);
  let homeScore = 0;
  let awayScore = 0;
  published.forEach((teamId, index) => {
    if (teamId === match.homeTeamId) {
      homeScore += 5;
    } else if (teamId === match.awayTeamId) {
      awayScore += 5;
    } else {
      return;
    }
    progress.tries.push({
      sequence: index + 1,
      home: teamId === match.homeTeamId,
      homeScore,
      awayScore,
    });
  });
  const tactics = (managerStrategy ?? []).flatMap((rawSetting) => {
    const parsed = SavedTacticSchema.safeParse(rawSetting);
    return parsed.success ? [parsed.data] : [];
  });
  return {
    match,
    progress,
    tactics,
    tacticsAvailable: tacticsAvailable !== false,
    canManage: canManage === true,
    lineupWarning: lineupWarning === true && !progress.finished,
    instructionAt: instructionAt ? Date.parse(instructionAt) : 0,
  };
}

const receiptSchema = z.object({
  accepted: z.literal(true),
  commandId: z.string(),
  tactic: SavedTacticSchema.required(),
});

export function readTacticReceipt(raw: unknown, commandId: string, switchId: TacticId) {
  const receipt = receiptSchema.safeParse(fromJson.parse(raw));
  if (
    !receipt.success ||
    receipt.data.commandId !== commandId ||
    receipt.data.tactic.switchId !== switchId
  ) {
    throw new Error("Could not reconnect to the saved tactical setting.");
  }
  return receipt.data.tactic;
}

// Render only acknowledged changes. An in-flight switch has no staged value.
export function displayedTactics(saved: ReadonlyArray<SavedTactic>) {
  const values = { ...DEFAULT_TACTICS };
  for (const setting of saved) {
    values[setting.switchId] = setting.enabled;
  }
  return values;
}

const scoreEvent = z.object({
  homeScore: points,
  awayScore: points,
  teamId: z.string().optional(),
});

export function applyMatchEvent(
  current: MatchProgress,
  homeId: string,
  sequence: number,
  type: string,
  raw: unknown,
): MatchProgress {
  if (current.finished || !Number.isInteger(sequence) || sequence <= current.sequence) {
    return current;
  }
  const payload = fromJson.parse(raw);
  if (type === "started") {
    const start = z.object({ startedAtIso: z.string() }).safeParse(payload);
    return start.success ? initialProgress(start.data.startedAtIso) : current;
  }
  const scores = scoreEvent.safeParse(payload);
  if (!scores.success || (type !== "try" && type !== "completed")) {
    return current;
  }
  const { homeScore, awayScore, teamId } = scores.data;
  return {
    ...current,
    sequence,
    homeScore,
    awayScore,
    finished: type === "completed",
    tries:
      type === "try"
        ? [...current.tries, { sequence, home: teamId === homeId, homeScore, awayScore }]
        : current.tries,
  };
}

export function mergeMatchSnapshot(current: MatchProgress, snapshot: MatchProgress): MatchProgress {
  if (current.finished) {
    return current;
  }
  // A subscription update can arrive while the session query is in flight.
  const newer = snapshot.sequence > current.sequence || snapshot.finished;
  const tries = [
    ...snapshot.tries,
    ...current.tries.filter((t) => !snapshot.tries.some((item) => item.sequence === t.sequence)),
  ];
  return { ...(newer ? snapshot : current), started: snapshot.started ?? current.started, tries };
}
