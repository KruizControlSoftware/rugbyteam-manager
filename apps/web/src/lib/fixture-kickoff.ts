import type { ScheduledMatchFixture } from "@rugbyteam-manager/schemas";
import { getGmtWeekStartDate } from "@rugbyteam-manager/schemas";
import { z } from "zod";

export interface ClaimedOpponent {
  matchId: string;
  opponentTeamId: string;
  teamName: string;
  botControlled?: boolean;
  liveStartedAtIso?: string;
  slot?: number;
  matchesRemaining?: number;
}

// For ad hoc matches the server records the fixture minute and the live clock
// from one UTC instant. A claim can arrive much later, including after midnight.
export function fixtureFromClaim(
  mode: "challenge" | "friendly",
  home: { id: string; teamName: string },
  claim: ClaimedOpponent,
): ScheduledMatchFixture & { id: string } {
  const start = z.iso.datetime().safeParse(claim.liveStartedAtIso);
  if (!start.success) {
    throw new Error("Please reload to check the match kick-off time.");
  }
  const liveStartedAtIso = start.data;
  return {
    id: claim.matchId,
    competitionType: mode,
    seasonMonth: liveStartedAtIso.slice(0, 7),
    matchDateGmt: liveStartedAtIso.slice(0, 10),
    matchTimeGmt: liveStartedAtIso.slice(11, 16),
    liveStartedAtIso,
    homeTeamId: home.id,
    homeTeamName: home.teamName,
    homeIsBot: false,
    awayTeamId: claim.opponentTeamId,
    awayTeamName: claim.teamName,
    awayIsBot: Boolean(claim.botControlled),
    initiatedByHomeTeam: true,
    initiatorTeamId: home.id,
    initiatorFriendlySlot: mode === "friendly" ? claim.slot : undefined,
    initiatorFriendlyWeek:
      mode === "friendly" ? getGmtWeekStartDate(new Date(liveStartedAtIso)) : undefined,
    homeScore: null,
    awayScore: null,
    status: "live",
  };
}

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
