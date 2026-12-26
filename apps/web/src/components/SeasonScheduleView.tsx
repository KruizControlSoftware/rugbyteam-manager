import { Tabs, TabsContent, TabsList, TabsTrigger } from "./ui/tabs";
import { TableContainer } from "./ui/table";
import { readSeasonView, seasonFixtures, seasonViewCacheSchema } from "@/lib/season-view";
import { useRecovery } from "@/components/RecoveryProvider";
import { DashboardResults } from "./DashboardResults";
import { MatchCalendar } from "./MatchCalendar";
import { BotAvatar, TeamName } from "./BotAvatar";
import { localDateTime, kickoffOptions, kickoffChangeDate, matchInstant } from "@/lib/local-time";
import { useDayStart } from "@/lib/use-day-start";
import { projectPendingKickoff } from "@/lib/fixture-kickoff";
import { useDashboardRevision, useDashboardWrite } from "./DashboardRefresh";
import { assertServiceResult, readManagerCache, writeManagerCache } from "@/lib/manager-data";
import { useEffect, useMemo, useRef, useState } from "react";
import { z } from "zod";
import { loadAmplifyDataClient } from "@/lib/load-amplify-data-client";
import {
  DEFAULT_MATCH_TIME_GMT,
  LeagueStandingRowSchema,
  TEAMS_PER_LEAGUE,
} from "@rugbyteam-manager/schemas";
import type { LeagueStandingRow, ScheduledMatchFixture } from "@rugbyteam-manager/schemas";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

export interface SeasonMatchItem extends ScheduledMatchFixture {
  id: string;
  initiatedByHomeTeam?: boolean;
  initiatorTeamId?: string;
  initiatorFriendlySlot?: number;
  initiatorFriendlyWeek?: string;
}

export interface ArchivedSeasonItem {
  id: string;
  seasonMonth: string;
  division: number;
  standings: Array<LeagueStandingRow>;
}

export interface SeasonScheduleViewProps {
  displayMode: "schedule" | "leaderboard" | "home";
  myTeamId: string;
  myAvatarUrl?: string;
  currentDivision: number;
  seasonMonth: string;
  preferredMatchTimeGmt?: string;
  pendingPreferredMatchTimeGmt?: string | null;
  preferredMatchTimeEffectiveDateGmt?: string | null;
  showKickoffTimeControl?: boolean;
  matches: ReadonlyArray<SeasonMatchItem>;
  archives: ReadonlyArray<ArchivedSeasonItem>;
  onRefresh?: () => void | Promise<void>;
  onMatchesLoaded?: (matches: ReadonlyArray<SeasonMatchItem>) => void;
  matchEventVersion?: number;
}

function calculateStandings(
  standings: ReadonlyArray<LeagueStandingRow>,
  viewMatches: ReadonlyArray<SeasonMatchItem>,
  currentDivision: number,
) {
  if (standings.length > 0) {
    return [...standings].sort((a, b) => a.rank - b.rank);
  }
  const divisionLeagueMatches = viewMatches.filter(
    (m) => m.competitionType === "league" && (m.division ?? 1) === currentDivision,
  );

  const rowsById = new Map<string, LeagueStandingRow>();

  for (const m of divisionLeagueMatches) {
    if (!rowsById.has(m.homeTeamId)) {
      rowsById.set(m.homeTeamId, {
        teamId: m.homeTeamId,
        teamName: m.homeTeamName,
        isBot: m.homeIsBot,
        division: currentDivision,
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
        division: currentDivision,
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
}

export function SeasonScheduleView({
  displayMode,
  myTeamId,
  myAvatarUrl,
  currentDivision,
  seasonMonth,
  preferredMatchTimeGmt = DEFAULT_MATCH_TIME_GMT,
  pendingPreferredMatchTimeGmt,
  preferredMatchTimeEffectiveDateGmt,
  showKickoffTimeControl = true,
  matches,
  archives,
  onRefresh,
  onMatchesLoaded,
  matchEventVersion = 0,
}: SeasonScheduleViewProps) {
  const [selectedArchiveId, setSelectedArchiveId] = useState<string>(archives[0]?.id ?? "");
  const [viewMatches, setViewMatches] = useState<ReadonlyArray<SeasonMatchItem>>(matches);
  const [viewArchives, setViewArchives] = useState<ReadonlyArray<ArchivedSeasonItem>>(archives);
  const [viewStandings, setViewStandings] = useState<ReadonlyArray<LeagueStandingRow>>([]);
  const [viewLoading, setViewLoading] = useState(false);
  const recover = useRecovery();
  const [viewError, setViewError] = useState<string | null>(null);
  const [loadedQueryKey, setLoadedQueryKey] = useState<string | null>(null);
  const loadRequestId = useRef(0);
  const queryKey = `${displayMode}:${myTeamId}:${seasonMonth}:${currentDivision}:${preferredMatchTimeGmt}`;
  const viewLoaded = loadedQueryKey === queryKey;
  const [kickoffError, setKickoffError] = useState<string | null>(null);
  const [savingTime, setSavingTime] = useState<string | null>(null);
  const isSavingTime = savingTime !== null;
  const persistedPreferredTime =
    pendingPreferredMatchTimeGmt || preferredMatchTimeGmt || DEFAULT_MATCH_TIME_GMT;
  const selectedTimeGmt = savingTime ?? persistedPreferredTime;
  const revision = useDashboardRevision();
  useDashboardWrite(isSavingTime);

  const todayGmt = useDayStart("GMT", displayMode === "schedule" && showKickoffTimeControl);
  const changeDate = kickoffChangeDate(new Date(todayGmt));
  const pendingDate =
    pendingPreferredMatchTimeGmt &&
    pendingPreferredMatchTimeGmt !== preferredMatchTimeGmt &&
    preferredMatchTimeEffectiveDateGmt &&
    matchInstant(preferredMatchTimeEffectiveDateGmt).getTime() > todayGmt
      ? preferredMatchTimeEffectiveDateGmt
      : null;

  useEffect(() => {
    const requestId = ++loadRequestId.current;
    void loadSeasonView(requestId, true);
    return () => {
      if (loadRequestId.current === requestId) {
        loadRequestId.current += 1;
      }
    };
    // Reload when the active preference rolls over to replace projected times. The loader is deliberately
    // not a dependency because it closes over this exact query identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryKey, revision, matchEventVersion]);

  async function loadSeasonView(requestId?: number, force = false) {
    const activeRequestId = requestId ?? loadRequestId.current;
    if (!force && (viewLoaded || viewLoading)) {
      return;
    }
    const gmtDate = new Date().toISOString().slice(0, 10);
    const cacheKey = `rugbyteam:season-view:v3:${myTeamId}:${seasonMonth}:${currentDivision}:${gmtDate}`;
    const cachePrefix = "rugbyteam:season-view:";
    try {
      for (let index = localStorage.length - 1; index >= 0; index -= 1) {
        const cachedKey = localStorage.key(index);
        if (cachedKey?.startsWith(cachePrefix) && !cachedKey.endsWith(`:${gmtDate}`)) {
          localStorage.removeItem(cachedKey);
        }
      }
    } catch {
      // Storage is an optional cache; the server query remains authoritative.
    }
    setViewLoading(true);
    setViewError(null);
    try {
      const cached =
        displayMode === "leaderboard" && revision === 0 && matchEventVersion === 0
          ? readManagerCache(cacheKey, seasonViewCacheSchema)
          : undefined;
      const record = cached ?? (await readSeasonView(myTeamId, seasonMonth, currentDivision));
      if (activeRequestId !== loadRequestId.current) {
        return;
      }
      if (!cached && displayMode === "leaderboard") {
        writeManagerCache(cacheKey, record);
      }
      const loadedMatches = seasonFixtures(record);
      setViewMatches(loadedMatches);
      onMatchesLoaded?.(loadedMatches);
      setViewStandings(
        (record.standings ?? []).flatMap((row) => {
          const parsed = LeagueStandingRowSchema.safeParse(row);
          return parsed.success ? [parsed.data] : [];
        }),
      );
      setViewArchives(
        (record.archives ?? []).flatMap((item) => {
          const standingsRaw = item.standings;
          let parsedStandings = standingsRaw;
          if (typeof standingsRaw === "string") {
            try {
              parsedStandings = JSON.parse(standingsRaw);
            } catch {
              parsedStandings = [];
            }
          }
          const standingRows = z.array(LeagueStandingRowSchema).safeParse(parsedStandings);
          return typeof item.id === "string" &&
            typeof item.seasonMonth === "string" &&
            typeof item.division === "number"
            ? [
                {
                  id: item.id,
                  seasonMonth: item.seasonMonth,
                  division: item.division,
                  standings: standingRows.success ? standingRows.data : [],
                },
              ]
            : [];
        }),
      );
      setLoadedQueryKey(queryKey);
    } catch (error) {
      if (activeRequestId === loadRequestId.current) {
        if (recover(error, () => loadSeasonView(activeRequestId, true))) {
          return;
        }
        setViewError(error instanceof Error ? error.message : "Could not load season data.");
      }
    } finally {
      if (activeRequestId === loadRequestId.current) {
        setViewLoading(false);
      }
    }
  }

  async function handleKickoffTimeChange(nextTime: string) {
    setSavingTime(nextTime);
    setKickoffError(null);
    try {
      const client = await loadAmplifyDataClient();
      const { errors } = await client.mutations.updatePreferredMatchTime({
        managerProfileId: myTeamId,
        preferredMatchTimeGmt: nextTime,
      });
      assertServiceResult(errors, "Could not save the kickoff preference.");
    } catch (error) {
      setSavingTime(null);
      if (recover(error, () => handleKickoffTimeChange(nextTime))) {
        return;
      }
      setKickoffError(error instanceof Error ? error.message : "Could not save the kickoff time.");
      return;
    }
    // The mutation succeeded. Retrying a failed refresh must never repeat the write.
    try {
      await onRefresh?.();
    } catch (error) {
      recover(error, onRefresh);
    } finally {
      setSavingTime(null);
    }
  }

  const myFixtures = useMemo(
    () =>
      viewMatches
        .filter((m) => m.homeTeamId === myTeamId || m.awayTeamId === myTeamId)
        .map((match) =>
          projectPendingKickoff(
            match,
            myTeamId,
            pendingPreferredMatchTimeGmt,
            preferredMatchTimeEffectiveDateGmt,
          ),
        )
        .sort((a, b) => {
          const dateCmp = a.matchDateGmt.localeCompare(b.matchDateGmt);
          if (dateCmp !== 0) {
            return dateCmp;
          }
          return a.matchTimeGmt.localeCompare(b.matchTimeGmt);
        }),
    [viewMatches, myTeamId, pendingPreferredMatchTimeGmt, preferredMatchTimeEffectiveDateGmt],
  );

  const selectedArchive = useMemo(
    () => viewArchives.find((arch) => arch.id === selectedArchiveId) ?? viewArchives[0],
    [viewArchives, selectedArchiveId],
  );

  if (displayMode === "home") {
    if (viewError) {
      return (
        <p role="alert">
          Could not load match results.{" "}
          <button type="button" className="underline" onClick={() => void loadSeasonView()}>
            Retry
          </button>
        </p>
      );
    }
    if (!viewLoaded) {
      return <p role="status">Loading match results…</p>;
    }
    const results = myFixtures.filter(
      (match) =>
        match.status === "completed" &&
        typeof match.homeScore === "number" &&
        typeof match.awayScore === "number",
    );
    if (!results.length) {
      return <p>There are no match results yet.</p>;
    }
    return <DashboardResults matches={results} myTeamId={myTeamId} myAvatarUrl={myAvatarUrl} />;
  }
  const liveStandings =
    displayMode === "leaderboard" && viewLoaded
      ? calculateStandings(viewStandings, viewMatches, currentDivision)
      : [];
  const feedback = viewError ? (
    <p
      role="alert"
      className="rounded border border-rose-500/40 bg-rose-950/30 p-3 text-xs text-rose-300"
    >
      {viewError}
    </p>
  ) : !viewLoaded ? (
    <p className="rounded-lg border border-slate-800 bg-card-deep p-4 text-xs text-slate-400">
      {viewLoading
        ? "Loading your fixtures and division results…"
        : "Loading current month results…"}
    </p>
  ) : null;
  return (
    <section className="min-w-0 rounded-xl border border-slate-800 bg-card p-4 sm:p-6">
      <div className="mb-section flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-white">
            {displayMode === "schedule" ? "Match Schedule" : "Leaderboard"}
          </h2>
          <p className="text-xs text-slate-400">
            {displayMode === "leaderboard" && <>Division {currentDivision} · </>}Season{" "}
            {seasonMonth}
          </p>
        </div>

        {displayMode === "schedule" && showKickoffTimeControl && (
          <div className="flex flex-col items-start gap-1 sm:items-end">
            <label htmlFor="reviewKickoffTimeGmt" className="text-xs font-medium text-slate-300">
              Home Kick-Off (local time)
            </label>
            <select
              id="reviewKickoffTimeGmt"
              value={selectedTimeGmt}
              disabled={isSavingTime}
              onChange={(event) => void handleKickoffTimeChange(event.target.value)}
              className="min-h-10 rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm text-slate-100 focus:border-emerald-500 focus:outline-none disabled:opacity-50"
            >
              {kickoffOptions(pendingDate ?? changeDate).map(({ value: slot, label }) => (
                <option key={slot} value={slot}>
                  {label}
                </option>
              ))}
            </select>
            <span
              className={`max-w-64 text-right text-[11px] ${kickoffError ? "text-rose-300" : pendingDate && !isSavingTime ? "text-amber-300" : "text-slate-400"}`}
            >
              {kickoffError ??
                (isSavingTime
                  ? "Saving kickoff preference…"
                  : pendingDate
                    ? `Pending change applies ${localDateTime(pendingDate)}`
                    : `Changes take effect on ${localDateTime(changeDate)}`)}
            </span>
          </div>
        )}
      </div>
      {displayMode === "schedule" ? (
        (feedback ?? (
          <MatchCalendar seasonMonth={seasonMonth} fixtures={myFixtures} myTeamId={myTeamId} />
        ))
      ) : (
        <Tabs defaultValue="current" onValueChange={() => void loadSeasonView()}>
          <TabsList aria-label="Standings by season">
            <TabsTrigger value="current">Current Season</TabsTrigger>
            <TabsTrigger value="archives">Past Seasons ({viewArchives.length})</TabsTrigger>
          </TabsList>
          <TabsContent value="current">
            {feedback ?? (
              <div>
                <h3 className="mb-2 text-sm font-semibold text-slate-200">
                  Division {currentDivision} Standings ({TEAMS_PER_LEAGUE} Clubs)
                </h3>
                {liveStandings.length === 0 ? (
                  <p className="rounded-lg border border-slate-800 bg-card-deep p-4 text-xs text-slate-400">
                    There are no standings yet. Standings update overnight after each league match
                    day.
                  </p>
                ) : (
                  <>
                    <TableContainer className="hidden rounded-lg border border-slate-800 lg:block">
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
                        <tbody className="divide-y divide-slate-800/80 bg-card-deep">
                          {liveStandings.map((row, idx) => {
                            const rank = idx + 1;
                            const isMe = row.teamId === myTeamId;
                            const isPromoZone = rank <= 3 && currentDivision > 1;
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
                                  <TeamName name={row.teamName} bot={row.isBot} />
                                  {row.isBot && <BotAvatar />}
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
                    </TableContainer>
                    <div className="space-y-2 lg:hidden">
                      {liveStandings.map((row, index) => {
                        const rank = index + 1;
                        const pointsDiff = row.pointsFor - row.pointsAgainst;
                        const isMe = row.teamId === myTeamId;
                        return (
                          <article
                            key={row.teamId}
                            className={`rounded-lg border border-slate-800 p-3 text-xs ${isMe ? "bg-emerald-500/10 text-emerald-200" : "bg-card-deep text-slate-200"}`}
                          >
                            <div className="flex items-center justify-between gap-3">
                              <div className="min-w-0">
                                <span className="mr-2 font-mono text-slate-400">#{rank}</span>
                                <span className="font-semibold">
                                  <TeamName name={row.teamName} bot={row.isBot} />
                                </span>
                                {row.isBot && <BotAvatar />}
                              </div>
                              <span className="shrink-0 font-mono font-semibold">
                                {row.tablePoints} pts
                              </span>
                            </div>
                            <div className="mt-2 flex items-center justify-between text-slate-400">
                              <span>Played: {row.played}</span>
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <button
                                    type="button"
                                    className="text-sky-300 underline decoration-dotted underline-offset-2"
                                  >
                                    More stats
                                  </button>
                                </TooltipTrigger>
                                <TooltipContent className="border-slate-700 bg-slate-950 text-xs text-slate-200">
                                  Won {row.won} · Drawn {row.drawn} · Lost {row.lost} · Point
                                  difference {pointsDiff > 0 ? `+${pointsDiff}` : pointsDiff}
                                </TooltipContent>
                              </Tooltip>
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  </>
                )}
              </div>
            )}
          </TabsContent>
          <TabsContent value="archives">
            {feedback ??
              (viewArchives.length === 0 ? (
                <p className="rounded-lg border border-slate-800 bg-card-deep p-4 text-xs text-slate-400">
                  No completed seasons have been archived yet. Final standings are archived
                  automatically on the 1st of each month.
                </p>
              ) : (
                <div className="space-y-4">
                  <div className="flex items-center gap-3">
                    <label
                      htmlFor="archiveSeasonSelect"
                      className="text-xs font-medium text-slate-300"
                    >
                      Archived Division:
                    </label>
                    <select
                      id="archiveSeasonSelect"
                      value={selectedArchive?.id ?? ""}
                      onChange={(e) => setSelectedArchiveId(e.target.value)}
                      className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
                    >
                      {viewArchives.map((arch) => (
                        <option key={arch.id} value={arch.id}>
                          {arch.seasonMonth} · Division {arch.division}
                        </option>
                      ))}
                    </select>
                  </div>

                  {selectedArchive && (
                    <>
                      <TableContainer className="hidden rounded-lg border border-slate-800 lg:block">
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
                          <tbody className="divide-y divide-slate-800/80 bg-card-deep">
                            {selectedArchive.standings.map((row, idx) => {
                              const pointsDiff = row.pointsFor - row.pointsAgainst;

                              return (
                                <tr key={row.teamId} className="text-slate-200">
                                  <td className="px-3 py-2 font-mono text-slate-400">{idx + 1}</td>
                                  <td className="px-3 py-2">
                                    <TeamName name={row.teamName} bot={row.isBot} />
                                    {row.isBot && <BotAvatar />}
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
                      </TableContainer>
                      <div className="space-y-2 lg:hidden">
                        {selectedArchive.standings.map((row, index) => {
                          const pointsDiff = row.pointsFor - row.pointsAgainst;
                          return (
                            <article
                              key={row.teamId}
                              className="rounded-lg border border-slate-800 bg-card-deep p-3 text-xs text-slate-200"
                            >
                              <div className="flex items-center justify-between gap-3">
                                <span className="min-w-0">
                                  <span className="mr-2 font-mono text-slate-400">
                                    #{index + 1}
                                  </span>
                                  <span className="font-semibold">
                                    <TeamName name={row.teamName} bot={row.isBot} />
                                  </span>
                                  {row.isBot && <BotAvatar />}
                                </span>
                                <span className="shrink-0 font-mono font-semibold">
                                  {row.tablePoints} pts
                                </span>
                              </div>
                              <div className="mt-2 flex items-center justify-between text-slate-400">
                                <span>Played: {row.played}</span>
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <button
                                      type="button"
                                      className="text-sky-300 underline decoration-dotted underline-offset-2"
                                    >
                                      More stats
                                    </button>
                                  </TooltipTrigger>
                                  <TooltipContent className="border-slate-700 bg-slate-950 text-xs text-slate-200">
                                    Won {row.won} · Drawn {row.drawn} · Lost {row.lost} · Point
                                    difference {pointsDiff > 0 ? `+${pointsDiff}` : pointsDiff}
                                  </TooltipContent>
                                </Tooltip>
                              </div>
                            </article>
                          );
                        })}
                      </div>
                    </>
                  )}
                </div>
              ))}
          </TabsContent>
        </Tabs>
      )}
    </section>
  );
}
