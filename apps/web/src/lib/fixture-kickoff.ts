import type { ScheduledMatchFixture } from "@rugbyteam-manager/schemas";

// Mirror applyDuePreferredMatchTime for display before Monday's server rollover.
// Compare competition dates in GMT before placing matches on the local calendar.
export function projectPendingKickoff<T extends ScheduledMatchFixture>(
  match: T,
  teamId: string,
  pendingTime?: string | null,
  effectiveDate?: string | null,
): T {
  if (
    !pendingTime ||
    !effectiveDate ||
    match.status !== "scheduled" ||
    (match.competitionType !== "league" && match.competitionType !== "cup") ||
    match.matchDateGmt < effectiveDate ||
    match.matchTimeGmt === pendingTime
  ) {
    return match;
  }
  const controlsKickoff =
    match.homeTeamId === teamId || (match.homeIsBot && match.awayTeamId === teamId);
  return controlsKickoff ? { ...match, matchTimeGmt: pendingTime } : match;
}
