import type { Schema } from "../../data/resource";

type Match = Schema["Match"]["type"];

// Keep the Lambda error name stable when the handler is bundled.
export const POST_MATCH_RETRY_ERROR = "PostMatchRecoveryError";

export function isHumanParticipant(match: Match, id: string) {
  return (
    (match.homeTeamId === id && !match.homeIsBot) || (match.awayTeamId === id && !match.awayIsBot)
  );
}

function validKickoff(time: Match["matchTimeGmt"]): time is string {
  return typeof time === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time);
}

// Both dispatch and settlement must agree on the original UTC instant. A
// delayed dispatch changes the live start, never the date of the fixture.
export function scheduledKickoff(match: Match) {
  const { matchDateGmt: day, matchTimeGmt: time } = match;
  if (
    match.status !== "scheduled" ||
    (match.competitionType !== "league" && match.competitionType !== "cup") ||
    typeof day !== "string" ||
    !validKickoff(time)
  ) {
    return null;
  }
  const kickoff = new Date(`${day}T${time}:00Z`);
  return Number.isFinite(kickoff.getTime()) && kickoff.toISOString().slice(0, 10) === day
    ? kickoff
    : null;
}

export function isEarlyMatch(match: Match) {
  return validKickoff(match.matchTimeGmt) && match.matchTimeGmt < "16:00";
}

// Friendly and challenge claims go straight to live. Their stored GMT minute,
// including a kick-off exactly at 16:00, determines the settlement path on retry.
export function isLateAdHocMatch(match: Match) {
  return (
    (match.competitionType === "friendly" || match.competitionType === "challenge") &&
    validKickoff(match.matchTimeGmt) &&
    match.matchTimeGmt >= "16:00"
  );
}
