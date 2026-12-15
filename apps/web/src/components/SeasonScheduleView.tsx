import { useState } from "react";
import type { LeagueStandingRow, ScheduledMatchFixture } from "@rugbyteam-manager/schemas";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";

export interface SeasonMatchItem extends ScheduledMatchFixture {
  id: string;
}

export interface ArchivedSeasonItem {
  id: string;
  seasonMonth: string;
  leagueLevel: number;
  standings: Array<LeagueStandingRow>;
}

interface SeasonScheduleViewProps {
  myTeamId: string;
  currentLeagueLevel: number;
  seasonMonth: string;
  matches: ReadonlyArray<SeasonMatchItem>;
  archives: ReadonlyArray<ArchivedSeasonItem>;
}

type FilterMode = "all" | "league" | "cup" | "archives";

const CUP_ROUND_LABELS = {
  1: "Round of 16 (Sat 1)",
  2: "Quarter-Final (Sat 2)",
  3: "Semi-Final (Sat 3)",
  4: "Cup Final (Sat 4)",
} as const;

function getCupRoundLabel(round: number | undefined): string {
  if (round === 1 || round === 2 || round === 3 || round === 4) {
    return CUP_ROUND_LABELS[round];
  }
  return "Knockout";
}

export function SeasonScheduleView({
  myTeamId,
  currentLeagueLevel,
  seasonMonth,
  matches,
  archives,
}: SeasonScheduleViewProps) {
  const [filter, setFilter] = useState<FilterMode>("all");

  const myMatches = matches
    .filter((m) => m.homeTeamId === myTeamId || m.awayTeamId === myTeamId)
    .sort((a, b) => a.matchDateGmt.localeCompare(b.matchDateGmt));

  const visibleMatches = myMatches.filter((m) => {
    if (filter === "league") {
      return m.competitionType === "league";
    }
    if (filter === "cup") {
      return m.competitionType === "cup";
    }
    return true;
  });

  return (
    <Card className="border-slate-800 bg-slate-900 text-slate-100">
      <CardHeader className="flex flex-col gap-3 border-b border-slate-800 pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <CardTitle className="text-xl font-bold">
            Season Fixtures &amp; Results — {seasonMonth} (Division {currentLeagueLevel})
          </CardTitle>
          <CardDescription className="text-slate-400">
            Integrated Championship League (20 workdays) and Knock-Out Cup (Saturdays) calendar.
          </CardDescription>
        </div>

        <div className="flex flex-wrap gap-1.5">
          <Button
            type="button"
            size="sm"
            variant={filter === "all" ? "default" : "outline"}
            onClick={() => setFilter("all")}
          >
            All ({myMatches.length})
          </Button>
          <Button
            type="button"
            size="sm"
            variant={filter === "league" ? "default" : "outline"}
            onClick={() => setFilter("league")}
          >
            League
          </Button>
          <Button
            type="button"
            size="sm"
            variant={filter === "cup" ? "default" : "outline"}
            onClick={() => setFilter("cup")}
          >
            Cup
          </Button>
          <Button
            type="button"
            size="sm"
            variant={filter === "archives" ? "default" : "outline"}
            onClick={() => setFilter("archives")}
          >
            Past Seasons ({archives.length})
          </Button>
        </div>
      </CardHeader>

      <CardContent className="pt-5">
        {filter === "archives" ? (
          archives.length === 0 ? (
            <p className="text-xs text-slate-400">
              No archived championship standings yet. Archives are generated on the 1st of each
              month at 0:00 GMT.
            </p>
          ) : (
            <div className="space-y-4">
              {archives.map((arch) => (
                <div
                  key={arch.id}
                  className="rounded-lg border border-slate-800 bg-slate-950/60 p-3"
                >
                  <div className="mb-2 text-xs font-bold text-sky-300">
                    Season {arch.seasonMonth} — Division {arch.leagueLevel} Final Table
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-slate-800 text-[11px] text-slate-400">
                        <tr>
                          <th className="py-1 pr-2">#</th>
                          <th className="py-1 pr-2">Club</th>
                          <th className="py-1 pr-2">P</th>
                          <th className="py-1 pr-2">W-D-L</th>
                          <th className="py-1 pr-2">PF/PA</th>
                          <th className="py-1 pr-2">BP</th>
                          <th className="py-1">Pts</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/60">
                        {arch.standings.map((row) => (
                          <tr
                            key={row.teamId}
                            className={
                              row.teamId === myTeamId
                                ? "bg-sky-950/30 font-semibold text-sky-200"
                                : "text-slate-300"
                            }
                          >
                            <td className="py-1 pr-2">{row.rank}</td>
                            <td className="py-1 pr-2">
                              {row.teamName}
                              {row.isBot ? " (Bot)" : ""}
                            </td>
                            <td className="py-1 pr-2">{row.played}</td>
                            <td className="py-1 pr-2">
                              {row.won}-{row.drawn}-{row.lost}
                            </td>
                            <td className="py-1 pr-2">
                              {row.pointsFor}/{row.pointsAgainst}
                            </td>
                            <td className="py-1 pr-2">{row.bonusPoints}</td>
                            <td className="py-1 font-bold text-amber-300">{row.tablePoints}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ))}
            </div>
          )
        ) : visibleMatches.length === 0 ? (
          <p className="text-xs text-slate-400">
            No fixtures scheduled yet for {seasonMonth}. Fixtures are generated automatically on the
            1st of every month at 0:00 GMT.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800 text-[11px] uppercase text-slate-400">
                <tr>
                  <th className="py-2 pr-3">Date (GMT)</th>
                  <th className="py-2 pr-3">Competition</th>
                  <th className="py-2 pr-3">Home</th>
                  <th className="py-2 pr-3">Away</th>
                  <th className="py-2 text-right">Result</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {visibleMatches.map((m) => {
                  const isHome = m.homeTeamId === myTeamId;
                  return (
                    <tr key={m.id} className="hover:bg-slate-950/50">
                      <td className="py-2 pr-3 font-mono text-slate-300">{m.matchDateGmt}</td>
                      <td className="py-2 pr-3">
                        {m.competitionType === "league" ? (
                          <span className="rounded bg-emerald-950 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                            League Div {m.leagueLevel ?? currentLeagueLevel}
                          </span>
                        ) : m.competitionType === "cup" ? (
                          <span className="rounded bg-amber-950 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
                            Cup Tier {m.cupLevel ?? 1} • {getCupRoundLabel(m.cupRound)}
                          </span>
                        ) : (
                          <span className="rounded bg-sky-950 px-2 py-0.5 text-[10px] font-semibold text-sky-300">
                            Ladder Challenge
                          </span>
                        )}
                      </td>
                      <td
                        className={`py-2 pr-3 ${isHome ? "font-bold text-sky-300" : "text-slate-200"}`}
                      >
                        {m.homeTeamName}
                      </td>
                      <td
                        className={`py-2 pr-3 ${!isHome ? "font-bold text-sky-300" : "text-slate-200"}`}
                      >
                        {m.awayTeamName}
                      </td>
                      <td className="py-2 text-right font-mono font-bold">
                        {m.status === "completed" &&
                        m.homeScore !== null &&
                        m.awayScore !== null ? (
                          <span className="text-emerald-300">
                            {m.homeScore} – {m.awayScore}
                          </span>
                        ) : (
                          <span className="text-slate-500">Scheduled</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
