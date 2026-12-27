import { createHash } from "node:crypto";
import { LeagueStandingRowSchema } from "@rugbyteam-manager/schemas";
import type { LeagueStandingRow } from "@rugbyteam-manager/schemas";
import type { CompetitionFixture } from "./competition-job";
import { read } from "./onboarding-store";

const scoreRow = LeagueStandingRowSchema.omit({ rank: true, teamName: true, isBot: true });
type Score = Omit<LeagueStandingRow, "rank" | "teamName" | "isBot">;
type TeamStandingAccumulator = Omit<LeagueStandingRow, "rank">;

export function snapshotKey(month: string, division: number) {
  return "standings:" + month + ":" + division;
}

// Fingerprint the actual scored fixtures, including participant handovers.
// The two indexes need not return the same page boundaries or item order.
export function fixtureVersion(m: Partial<CompetitionFixture>) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        m.id,
        m.seasonMonth,
        m.division,
        m.competitionType,
        m.matchDateGmt,
        m.status,
        m.homeTeamId,
        m.awayTeamId,
        m.homeTeamName,
        m.awayTeamName,
        m.homeIsBot,
        m.awayIsBot,
        m.homeScore,
        m.awayScore,
        m.updatedAt,
      ]),
    )
    .digest("hex");
}
export function divisionVersion(versions: ReadonlyArray<string>) {
  // A checkpoint written under the old ordering must not suppress the next
  // standings update, even if the fixtures themselves are unchanged.
  return createHash("sha256")
    .update("championship-v2:")
    .update([...versions].sort().join(""))
    .digest("hex");
}

export function prepareTotals(rows: ReadonlyArray<LeagueStandingRow>) {
  return JSON.stringify(scoreRow.array().parse(rows));
}

// No club names, admission decisions or promotions are taken from the early
// snapshot. Reconcile those against actual month-end membership every time.
export async function confirmedTotals(
  month: string,
  division: number,
  versions: ReadonlyArray<string>,
) {
  if (!versions.length) {
    return;
  }
  const snapshot = await read("MonthlyRolloverRun", snapshotKey(month, division));
  if (
    !snapshot?.totals?.S ||
    snapshot.inputVersion?.S !== divisionVersion(versions) ||
    snapshot.month?.S !== month ||
    snapshot.phase?.S !== "standings"
  ) {
    return;
  }
  try {
    const rows = scoreRow.array().parse(JSON.parse(snapshot.totals.S));
    const totals = new Map(rows.map((row) => [row.teamId, row]));
    if (
      totals.size === rows.length &&
      rows.every(
        (row) => row.division === division && row.played === row.won + row.lost + row.drawn,
      ) &&
      rows.reduce((sum, row) => sum + row.played, 0) === versions.length * 2
    ) {
      return totals;
    }
  } catch {
    // An invalid optional snapshot requires the normal independent index read.
  }
}

export function buildLeagueStandings(
  seasonMonth: string,
  division: number,
  teamsInLevel: ReadonlyArray<{ id: string; name: string; isBot: boolean }>,
  completedLeagueMatches: ReadonlyArray<{
    homeTeamId: string;
    awayTeamId: string;
    homeScore: number;
    awayScore: number;
  }>,
  totals?: ReadonlyMap<string, Score>,
): Array<LeagueStandingRow> {
  const table = new Map<string, TeamStandingAccumulator>();

  for (const t of teamsInLevel) {
    table.set(t.id, {
      teamId: t.id,
      teamName: t.name,
      isBot: t.isBot,
      division,
      played: 0,
      won: 0,
      drawn: 0,
      lost: 0,
      pointsFor: 0,
      pointsAgainst: 0,
      bonusPoints: 0,
      tablePoints: 0,
      ...totals?.get(t.id),
    });
  }

  // A mid-season admission can retire a bot after it played. Its completed
  // games still count for opponents, never for the newly admitted club.
  function record(id: string, scored: number, conceded: number) {
    const row = table.get(id);
    if (!row) {
      return;
    }
    row.played++;
    row.pointsFor += scored;
    row.pointsAgainst += conceded;
    if (scored > conceded) {
      row.won++;
      row.tablePoints += 4;
    } else if (scored === conceded) {
      row.drawn++;
      row.tablePoints += 2;
    } else {
      row.lost++;
      if (conceded - scored <= 7) {
        row.bonusPoints++;
        row.tablePoints++;
      }
    }
  }
  for (const match of completedLeagueMatches) {
    record(match.homeTeamId, match.homeScore, match.awayScore);
    record(match.awayTeamId, match.awayScore, match.homeScore);
  }

  // Draw once per club for the season. Its relative order survives a rename,
  // a different query order and the removal of a retired bot at rollover.
  const sorted = Array.from(table.values(), (row) => ({
    row,
    draw: createHash("sha256")
      .update(JSON.stringify([seasonMonth, row.teamId]))
      .digest(),
  }));
  sorted.sort(({ row: a, draw: drawA }, { row: b, draw: drawB }) => {
    if (b.tablePoints !== a.tablePoints) {
      return b.tablePoints - a.tablePoints;
    }
    const diffA = a.pointsFor - a.pointsAgainst;
    const diffB = b.pointsFor - b.pointsAgainst;
    if (diffB !== diffA) {
      return diffB - diffA;
    }
    if (b.pointsFor !== a.pointsFor) {
      return b.pointsFor - a.pointsFor;
    }
    if (b.won !== a.won) {
      return b.won - a.won;
    }
    const order = drawA.compare(drawB);
    if (order !== 0 || a.teamId === b.teamId) {
      return order;
    }
    return a.teamId < b.teamId ? -1 : 1;
  });

  return sorted.map(({ row }, idx) => ({
    ...row,
    rank: idx + 1,
  }));
}
