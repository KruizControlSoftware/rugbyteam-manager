import { useMemo, useState } from "react";
import { generateClient } from "aws-amplify/data";
import { DEFAULT_MATCH_TIME_GMT, TEAMS_PER_LEAGUE } from "@rugbyteam-manager/schemas";
import type { LeagueStandingRow, ScheduledMatchFixture } from "@rugbyteam-manager/schemas";
import type { Schema } from "../../../../amplify/data/resource";

const client = generateClient<Schema>();

const KICKOFF_TIME_OPTIONS_GMT: ReadonlyArray<string> = [
  "01:00",
  "02:00",
  "03:00",
  "04:00",
  "05:00",
  "06:00",
  "07:00",
  "08:00",
  "09:00",
  "10:00",
  "11:00",
  "12:00",
  "13:00",
  "14:00",
  "15:00",
  "16:00",
  "17:00",
  "18:00",
  "19:00",
  "20:00",
  "21:00",
  "22:00",
  "23:00",
];

export interface SeasonMatchItem extends ScheduledMatchFixture {
  id: string;
}

export interface ArchivedSeasonItem {
  id: string;
  seasonMonth: string;
  leagueLevel: number;
  standings: Array<LeagueStandingRow>;
}

export interface SeasonScheduleViewProps {
  myTeamId: string;
  currentLeagueLevel: number;
  seasonMonth: string;
  preferredMatchTimeGmt: string;
  matches: ReadonlyArray<SeasonMatchItem>;
  archives: ReadonlyArray<ArchivedSeasonItem>;
  onRefresh: () => void;
}

function getCupRoundLabel(cupRound: number | undefined): string {
  switch (cupRound) {
    case 1:
      return "Round of 16";
    case 2:
      return "Quarter-Final";
    case 3:
      return "Semi-Final";
    case 4:
      return "Cup Final";
    default:
      return typeof cupRound === "number" ? `Round ${cupRound}` : "Cup";
  }
}

function getCompetitionLabel(match: SeasonMatchItem): string {
  if (match.competitionType === "league") {
    return `League Div ${match.leagueLevel ?? 1}`;
  }
  if (match.competitionType === "cup") {
    const roundLabel = getCupRoundLabel(match.cupRound);
    return `Cup #${match.cupLevel ?? 1} · ${roundLabel}`;
  }
  return "Challenge";
}

export function SeasonScheduleView({
  myTeamId,
  currentLeagueLevel,
  seasonMonth,
  preferredMatchTimeGmt,
  matches,
  archives,
  onRefresh,
}: SeasonScheduleViewProps) {
  const [activeTab, setActiveTab] = useState<"current" | "archives">("current");
  const [selectedArchiveId, setSelectedArchiveId] = useState<string>(archives[0]?.id ?? "");
  const [selectedTimeGmt, setSelectedTimeGmt] = useState<string>(
    preferredMatchTimeGmt || DEFAULT_MATCH_TIME_GMT,
  );
  const [isSavingTime, setIsSavingTime] = useState(false);

  async function handleKickoffTimeChange(nextTime: string) {
    setSelectedTimeGmt(nextTime);
    setIsSavingTime(true);
    try {
      await client.mutations.updatePreferredMatchTime({
        managerProfileId: myTeamId,
        preferredMatchTimeGmt: nextTime,
      });
      onRefresh();
    } finally {
      setIsSavingTime(false);
    }
  }

  const myFixtures = useMemo(
    () =>
      matches
        .filter((m) => m.homeTeamId === myTeamId || m.awayTeamId === myTeamId)
        .sort((a, b) => {
          const dateCmp = a.matchDateGmt.localeCompare(b.matchDateGmt);
          if (dateCmp !== 0) {
            return dateCmp;
          }
          return a.matchTimeGmt.localeCompare(b.matchTimeGmt);
        }),
    [matches, myTeamId],
  );

  const liveStandings = useMemo(() => {
    const divisionLeagueMatches = matches.filter(
      (m) => m.competitionType === "league" && (m.leagueLevel ?? 1) === currentLeagueLevel,
    );

    const rowsById = new Map<string, LeagueStandingRow>();

    for (const m of divisionLeagueMatches) {
      if (!rowsById.has(m.homeTeamId)) {
        rowsById.set(m.homeTeamId, {
          teamId: m.homeTeamId,
          teamName: m.homeTeamName,
          isBot: m.homeIsBot,
          leagueLevel: currentLeagueLevel,
          rank: 0,
          played: 0,
          won: 0,
          drawn: 0,
          lost: 0,
          pointsFor: 0,
          pointsAgainst: 0,
          bonusPoints: 0,
          tablePoints: 0,
        });
      }
      if (!rowsById.has(m.awayTeamId)) {
        rowsById.set(m.awayTeamId, {
          teamId: m.awayTeamId,
          teamName: m.awayTeamName,
          isBot: m.awayIsBot,
          leagueLevel: currentLeagueLevel,
          rank: 0,
          played: 0,
          won: 0,
          drawn: 0,
          lost: 0,
          pointsFor: 0,
          pointsAgainst: 0,
          bonusPoints: 0,
          tablePoints: 0,
        });
      }

      if (
        m.status !== "completed" ||
        typeof m.homeScore !== "number" ||
        typeof m.awayScore !== "number"
      ) {
        continue;
      }

      const home = rowsById.get(m.homeTeamId);
      const away = rowsById.get(m.awayTeamId);
      if (!home || !away) {
        continue;
      }

      home.played += 1;
      away.played += 1;
      home.pointsFor += m.homeScore;
      home.pointsAgainst += m.awayScore;
      away.pointsFor += m.awayScore;
      away.pointsAgainst += m.homeScore;

      if (m.homeScore > m.awayScore) {
        home.won += 1;
        home.tablePoints += 4;
        away.lost += 1;
        if (m.homeScore - m.awayScore <= 7) {
          away.bonusPoints += 1;
          away.tablePoints += 1;
        }
      } else if (m.awayScore > m.homeScore) {
        away.won += 1;
        away.tablePoints += 4;
        home.lost += 1;
        if (m.awayScore - m.homeScore <= 7) {
          home.bonusPoints += 1;
          home.tablePoints += 1;
        }
      } else {
        home.drawn += 1;
        away.drawn += 1;
        home.tablePoints += 2;
        away.tablePoints += 2;
      }
    }

    const sorted = Array.from(rowsById.values()).sort((a, b) => {
      if (b.tablePoints !== a.tablePoints) {
        return b.tablePoints - a.tablePoints;
      }
      const diffA = a.pointsFor - a.pointsAgainst;
      const diffB = b.pointsFor - b.pointsAgainst;
      if (diffB !== diffA) {
        return diffB - diffA;
      }
      return b.pointsFor - a.pointsFor;
    });

    return sorted.map((row, idx) => ({
      ...row,
      rank: idx + 1,
    }));
  }, [matches, currentLeagueLevel]);

  const selectedArchive = useMemo(
    () => archives.find((arch) => arch.id === selectedArchiveId) ?? archives[0],
    [archives, selectedArchiveId],
  );

  return (
    <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-white">League &amp; Cup Schedule</h2>
          <p className="text-xs text-slate-400">
            Division {currentLeagueLevel} · Season {seasonMonth}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-4">
          <div className="flex flex-col items-end">
            <div className="flex items-center gap-2">
              <label
                htmlFor="dashboardKickoffTimeGmt"
                className="text-xs font-medium text-slate-300"
              >
                Home Kick-Off (GMT):
              </label>
              <select
                id="dashboardKickoffTimeGmt"
                value={selectedTimeGmt}
                disabled={isSavingTime}
                onChange={(e) => {
                  void handleKickoffTimeChange(e.target.value);
                }}
                className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none disabled:opacity-50"
              >
                {KICKOFF_TIME_OPTIONS_GMT.map((slot) => (
                  <option key={slot} value={slot}>
                    {slot} GMT
                  </option>
                ))}
              </select>
            </div>
            <span className="mt-0.5 text-[11px] text-slate-400">
              {isSavingTime
                ? "Saving kick-off preference..."
                : "Changes apply starting tomorrow at 0:00 GMT"}
            </span>
          </div>

          <div className="flex gap-1.5 rounded-lg border border-slate-800 bg-slate-950 p-1">
            <button
              type="button"
              onClick={() => setActiveTab("current")}
              className={`rounded-md px-3 py-1 text-xs font-medium transition ${
                activeTab === "current"
                  ? "bg-emerald-500 text-slate-950"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              Current Season
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("archives")}
              className={`rounded-md px-3 py-1 text-xs font-medium transition ${
                activeTab === "archives"
                  ? "bg-emerald-500 text-slate-950"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              Past Seasons ({archives.length})
            </button>
          </div>
        </div>
      </div>

      {activeTab === "current" ? (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <div>
            <h3 className="mb-2 text-sm font-semibold text-slate-200">
              Club Fixtures ({myFixtures.length})
            </h3>
            {myFixtures.length === 0 ? (
              <p className="rounded-lg border border-slate-800 bg-slate-950/60 p-4 text-xs text-slate-400">
                No competitive matches remaining this month. You can play friendly matches until the
                next season starts on the 1st of the month.
              </p>
            ) : (
              <div className="max-h-96 overflow-y-auto rounded-lg border border-slate-800">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-slate-950 text-slate-400">
                    <tr>
                      <th className="px-3 py-2 font-medium">Date / Time</th>
                      <th className="px-3 py-2 font-medium">Competition</th>
                      <th className="px-3 py-2 font-medium">Fixture</th>
                      <th className="px-3 py-2 text-right font-medium">Result</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80 bg-slate-950/40">
                    {myFixtures.map((m) => {
                      const isHome = m.homeTeamId === myTeamId;
                      return (
                        <tr key={m.id} className="hover:bg-slate-900/60">
                          <td className="px-3 py-2 font-mono text-xs text-slate-300">
                            {m.matchDateGmt} {m.matchTimeGmt} GMT
                          </td>
                          <td className="px-3 py-2 text-slate-300">{getCompetitionLabel(m)}</td>
                          <td className="px-3 py-2 text-slate-200">
                            <span className={isHome ? "font-semibold text-emerald-400" : ""}>
                              {m.homeTeamName}
                            </span>{" "}
                            <span className="text-slate-500">vs</span>{" "}
                            <span className={!isHome ? "font-semibold text-emerald-400" : ""}>
                              {m.awayTeamName}
                            </span>
                          </td>
                          <td className="px-3 py-2 text-right font-mono text-slate-200">
                            {m.status === "completed" &&
                            m.homeScore !== null &&
                            m.awayScore !== null
                              ? `${m.homeScore} - ${m.awayScore}`
                              : "Scheduled"}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div>
            <h3 className="mb-2 text-sm font-semibold text-slate-200">
              Division {currentLeagueLevel} Standings ({TEAMS_PER_LEAGUE} Clubs)
            </h3>
            {liveStandings.length === 0 ? (
              <p className="rounded-lg border border-slate-800 bg-slate-950/60 p-4 text-xs text-slate-400">
                Standings will populate once Division {currentLeagueLevel} matches are scheduled.
              </p>
            ) : (
              <div className="overflow-x-auto rounded-lg border border-slate-800">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-950 text-slate-400">
                    <tr>
                      <th className="px-3 py-2 font-medium">#</th>
                      <th className="px-3 py-2 font-medium">Club</th>
                      <th className="px-2 py-2 text-right font-medium">P</th>
                      <th className="px-2 py-2 text-right font-medium">W</th>
                      <th className="px-2 py-2 text-right font-medium">D</th>
                      <th className="px-2 py-2 text-right font-medium">L</th>
                      <th className="px-2 py-2 text-right font-medium">PD</th>
                      <th className="px-3 py-2 text-right font-medium">Pts</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80 bg-slate-950/40">
                    {liveStandings.map((row, idx) => {
                      const rank = idx + 1;
                      const isMe = row.teamId === myTeamId;
                      const isPromoZone = rank <= 3 && currentLeagueLevel > 1;
                      const isRelegationZone = rank >= 9;
                      const pointsDiff = row.pointsFor - row.pointsAgainst;

                      return (
                        <tr
                          key={row.teamId}
                          className={
                            isMe
                              ? "bg-emerald-500/10 font-semibold text-emerald-300"
                              : "text-slate-200"
                          }
                        >
                          <td className="px-3 py-2 font-mono">
                            <span
                              className={
                                isPromoZone
                                  ? "text-emerald-400"
                                  : isRelegationZone
                                    ? "text-rose-400"
                                    : "text-slate-400"
                              }
                            >
                              {rank}
                            </span>
                          </td>
                          <td className="px-3 py-2">
                            {row.teamName}
                            {row.isBot && (
                              <span className="ml-1.5 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-normal text-slate-400">
                                BOT
                              </span>
                            )}
                          </td>
                          <td className="px-2 py-2 text-right font-mono">{row.played}</td>
                          <td className="px-2 py-2 text-right font-mono">{row.won}</td>
                          <td className="px-2 py-2 text-right font-mono">{row.drawn}</td>
                          <td className="px-2 py-2 text-right font-mono">{row.lost}</td>
                          <td className="px-2 py-2 text-right font-mono">
                            {pointsDiff > 0 ? `+${pointsDiff}` : pointsDiff}
                          </td>
                          <td className="px-3 py-2 text-right font-mono font-semibold">
                            {row.tablePoints}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      ) : archives.length === 0 ? (
        <p className="rounded-lg border border-slate-800 bg-slate-950/60 p-4 text-xs text-slate-400">
          No completed seasons have been archived yet. Final standings are archived automatically on
          the 1st of each month.
        </p>
      ) : (
        <div className="space-y-4">
          <div className="flex items-center gap-3">
            <label htmlFor="archiveSeasonSelect" className="text-xs font-medium text-slate-300">
              Archived Division:
            </label>
            <select
              id="archiveSeasonSelect"
              value={selectedArchive?.id ?? ""}
              onChange={(e) => setSelectedArchiveId(e.target.value)}
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
            >
              {archives.map((arch) => (
                <option key={arch.id} value={arch.id}>
                  {arch.seasonMonth} · Division {arch.leagueLevel}
                </option>
              ))}
            </select>
          </div>

          {selectedArchive && (
            <div className="overflow-x-auto rounded-lg border border-slate-800">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-950 text-slate-400">
                  <tr>
                    <th className="px-3 py-2 font-medium">#</th>
                    <th className="px-3 py-2 font-medium">Club</th>
                    <th className="px-2 py-2 text-right font-medium">P</th>
                    <th className="px-2 py-2 text-right font-medium">W</th>
                    <th className="px-2 py-2 text-right font-medium">D</th>
                    <th className="px-2 py-2 text-right font-medium">L</th>
                    <th className="px-2 py-2 text-right font-medium">PD</th>
                    <th className="px-3 py-2 text-right font-medium">Pts</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/80 bg-slate-950/40">
                  {selectedArchive.standings.map((row, idx) => {
                    const pointsDiff = row.pointsFor - row.pointsAgainst;

                    return (
                      <tr key={row.teamId} className="text-slate-200">
                        <td className="px-3 py-2 font-mono text-slate-400">{idx + 1}</td>
                        <td className="px-3 py-2">{row.teamName}</td>
                        <td className="px-2 py-2 text-right font-mono">{row.played}</td>
                        <td className="px-2 py-2 text-right font-mono">{row.won}</td>
                        <td className="px-2 py-2 text-right font-mono">{row.drawn}</td>
                        <td className="px-2 py-2 text-right font-mono">{row.lost}</td>
                        <td className="px-2 py-2 text-right font-mono">
                          {pointsDiff > 0 ? `+${pointsDiff}` : pointsDiff}
                        </td>
                        <td className="px-3 py-2 text-right font-mono font-semibold">
                          {row.tablePoints}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
