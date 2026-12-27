import type { ScheduledMatchFixture } from "@rugbyteam-manager/schemas";
import { z } from "zod";

type Status = ScheduledMatchFixture["status"];
type Fixture = Pick<ScheduledMatchFixture, "homeTeamId" | "awayTeamId" | "matchDateGmt" | "status">;

const dailyStatuses = z.array(z.object({ status: z.enum(["scheduled", "live", "completed"]) }));

// Keep the projection input stable across dashboard renders and repeated reads.
const projectionInputs = {
  none: [],
  scheduled: [{ status: "scheduled" }],
  live: [{ status: "live" }],
  completed: [{ status: "completed" }],
} as const;

// The daily query has no fixture IDs. Projection needs only "any match" and
// "any completed match", so never count the same fixture from two sources.
function strongestStatus(a?: Status, b?: Status): Status | undefined {
  if (a === "completed" || b === "completed") {
    return "completed";
  }
  return a === "live" || b === "live" ? "live" : (a ?? b);
}

export function readDailyStatus(data: unknown) {
  const rows = dailyStatuses.parse(typeof data === "string" ? JSON.parse(data) : data);
  return rows.reduce<Status | undefined>(
    (best, row) => strongestStatus(best, row.status),
    undefined,
  );
}

export function isClubMatchOn(match: Fixture, club: string, gmtDate: string) {
  return match.matchDateGmt === gmtDate && (match.homeTeamId === club || match.awayTeamId === club);
}

export function projectionMatches(
  club: string,
  gmtDate: string,
  fixtures: ReadonlyArray<Fixture>,
  claimed: Fixture | null,
  checked?: MatchDay,
) {
  let status = checked?.gmtDate === gmtDate ? checked.status : undefined;
  if (claimed && isClubMatchOn(claimed, club, gmtDate)) {
    status = strongestStatus(status, claimed.status);
  }
  for (const match of fixtures) {
    if (isClubMatchOn(match, club, gmtDate)) {
      status = strongestStatus(status, match.status);
    }
  }
  return projectionInputs[status ?? "none"];
}

export type MatchDay = { gmtDate: string; status?: Status };

export function rememberPlayedFixtures(
  previous: MatchDay | undefined,
  club: string,
  gmtDate: string,
  fixtures: ReadonlyArray<Fixture>,
) {
  const [known] = projectionMatches(club, gmtDate, fixtures, null);
  return known && known.status !== "scheduled"
    ? updateMatchDay(previous, gmtDate, known.status)
    : previous;
}

// A late index read can still be empty after a successful match claim.
// Once play has begun, the day cannot become a rest day again.
export function updateMatchDay(
  previous: MatchDay | undefined,
  gmtDate: string,
  status?: Status,
): MatchDay {
  if (previous && previous.gmtDate > gmtDate) {
    return previous;
  }
  const prior = previous?.gmtDate === gmtDate ? previous.status : undefined;
  return {
    gmtDate,
    status: prior === "scheduled" ? status : strongestStatus(prior, status),
  };
}
