import {
  matchInstant,
  localClock,
  localDateTime,
  kickoffOptions,
  kickoffChangeDate,
} from "@/lib/local-time";
import { readManagerCache, writeManagerCache } from "@/lib/manager-data";
import { useEffect, useMemo, useRef, useState } from "react";
import { z } from "zod";
import { loadAmplifyDataClient } from "@/lib/load-amplify-data-client";
import {
  DEFAULT_MATCH_TIME_GMT,
  LeagueStandingRowSchema,
  ScheduledMatchFixtureSchema,
  TEAMS_PER_LEAGUE,
} from "@rugbyteam-manager/schemas";
import type { LeagueStandingRow, ScheduledMatchFixture } from "@rugbyteam-manager/schemas";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

const seasonViewCacheSchema = z.object({
  matches: z.array(
    z.object({
      id: z.unknown(),
      seasonMonth: z.unknown(),
      competitionType: z.unknown(),
      leagueLevel: z.unknown().optional(),
      cupLevel: z.unknown().optional(),
      cupRound: z.unknown().optional(),
      matchDateGmt: z.unknown(),
      matchTimeGmt: z.unknown(),
      homeTeamId: z.unknown(),
      homeTeamName: z.unknown(),
      homeIsBot: z.unknown(),
      awayTeamId: z.unknown(),
      awayTeamName: z.unknown(),
      awayIsBot: z.unknown(),
      initiatedByHomeTeam: z.unknown().optional(),
      initiatorTeamId: z.unknown().optional(),
      initiatorFriendlySlot: z.unknown().optional(),
      initiatorFriendlyWeek: z.unknown().optional(),
      liveStartedAtIso: z.unknown().optional(),
      homeScore: z.unknown().optional(),
      awayScore: z.unknown().optional(),
      status: z.unknown(),
    }),
  ),
  standings: z.array(z.unknown()),
  archives: z.array(
    z.object({
      id: z.unknown(),
      seasonMonth: z.unknown(),
      leagueLevel: z.unknown(),
      standings: z.unknown(),
    }),
  ),
});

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
  leagueLevel: number;
  standings: Array<LeagueStandingRow>;
}

export interface SeasonScheduleViewProps {
  displayMode: "schedule" | "leaderboard" | "home";
  myTeamId: string;
  currentLeagueLevel: number;
  seasonMonth: string;
  preferredMatchTimeGmt?: string;
  pendingPreferredMatchTimeGmt?: string | null;
  preferredMatchTimeEffectiveDateGmt?: string | null;
  showKickoffTimeControl?: boolean;
  matches: ReadonlyArray<SeasonMatchItem>;
  archives: ReadonlyArray<ArchivedSeasonItem>;
  onRefresh?: () => void;
  onMatchesLoaded?: (matches: ReadonlyArray<SeasonMatchItem>) => void;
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
  if (match.competitionType === "friendly") {
    return "Friendly Match";
  }
  return "Challenge";
}

export function SeasonScheduleView({
  displayMode,
  myTeamId,
  currentLeagueLevel,
  seasonMonth,
  preferredMatchTimeGmt = DEFAULT_MATCH_TIME_GMT,
  pendingPreferredMatchTimeGmt,
  preferredMatchTimeEffectiveDateGmt,
  showKickoffTimeControl = true,
  matches,
  archives,
  onRefresh,
  onMatchesLoaded,
}: SeasonScheduleViewProps) {
  const [activeTab, setActiveTab] = useState<"current" | "archives">("current");
  const [selectedArchiveId, setSelectedArchiveId] = useState<string>(archives[0]?.id ?? "");
  const [viewMatches, setViewMatches] = useState<ReadonlyArray<SeasonMatchItem>>(matches);
  const [viewArchives, setViewArchives] = useState<ReadonlyArray<ArchivedSeasonItem>>(archives);
  const [viewStandings, setViewStandings] = useState<ReadonlyArray<LeagueStandingRow>>([]);
  const [viewLoading, setViewLoading] = useState(false);
  const [viewError, setViewError] = useState<string | null>(null);
  const [loadedQueryKey, setLoadedQueryKey] = useState<string | null>(null);
  const loadRequestId = useRef(0);
  const queryKey = `${displayMode}:${myTeamId}:${seasonMonth}:${currentLeagueLevel}`;
  const viewLoaded = loadedQueryKey === queryKey;
  const [kickoffError, setKickoffError] = useState<string | null>(null);
  const [isSavingTime, setIsSavingTime] = useState(false);
  const [kickoffTimingNotice, setKickoffTimingNotice] = useState<string | null>(null);
  const persistedPreferredTime =
    pendingPreferredMatchTimeGmt || preferredMatchTimeGmt || DEFAULT_MATCH_TIME_GMT;
  const [selectedTimeState, setSelectedTimeState] = useState({
    persistedPreferredTime,
    value: persistedPreferredTime,
  });
  const selectedTimeGmt =
    selectedTimeState.persistedPreferredTime === persistedPreferredTime
      ? selectedTimeState.value
      : persistedPreferredTime;

  const changeDate = kickoffChangeDate();
  function showKickoffTimingNotice() {
    setKickoffTimingNotice(
      `Changes made now apply on ${localDateTime(changeDate)}. Existing fixtures keep their scheduled times.`,
    );
  }

  useEffect(() => {
    const requestId = ++loadRequestId.current;
    void loadSeasonView(requestId, true);
    return () => {
      if (loadRequestId.current === requestId) {
        loadRequestId.current += 1;
      }
    };
    // Load once per manager, month, level, and view. The loader is deliberately
    // not a dependency because it closes over this exact query identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryKey]);

  async function loadSeasonView(requestId?: number, force = false) {
    const activeRequestId = requestId ?? loadRequestId.current;
    if (!force && (viewLoaded || viewLoading)) {
      return;
    }
    const gmtDate = new Date().toISOString().slice(0, 10);
    const cacheKey = `rugbyteam:season-view:${myTeamId}:${seasonMonth}:${currentLeagueLevel}:${gmtDate}`;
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
      let payload: unknown;
      // Fixtures can change when a match finishes during the current day, so
      // the schedule view always reads a fresh server snapshot. Standings can
      // use the existing daily cache because that screen already refreshes
      // after match completion through the authenticated route.
      const cached =
        displayMode !== "leaderboard"
          ? undefined
          : readManagerCache(cacheKey, seasonViewCacheSchema);
      if (cached) {
        payload = cached;
      } else {
        const client = await loadAmplifyDataClient();
        const { data, errors } = await client.queries.getManagerSeasonView({
          managerProfileId: myTeamId,
          seasonMonth,
          leagueLevel: currentLeagueLevel,
        });
        if (errors?.length || !data) {
          throw new Error(errors?.[0]?.message ?? "Could not load season data.");
        }
        payload = data;
      }
      if (typeof payload === "string") {
        payload = JSON.parse(payload);
      }
      if (!payload || typeof payload !== "object") {
        throw new Error("Season data was invalid.");
      }
      const validatedPayload = seasonViewCacheSchema.safeParse(payload);
      if (!validatedPayload.success) {
        throw new Error("Season data was invalid.");
      }
      if (activeRequestId !== loadRequestId.current) {
        return;
      }
      const record = validatedPayload.data;
      if (!cached && displayMode === "leaderboard") {
        writeManagerCache(cacheKey, record);
      }
      const loadedMatches = (record.matches ?? []).flatMap((item) => {
        const parsed = ScheduledMatchFixtureSchema.safeParse({
          seasonMonth: item.seasonMonth,
          competitionType: item.competitionType,
          leagueLevel: item.leagueLevel ?? undefined,
          cupLevel: item.cupLevel ?? undefined,
          cupRound: item.cupRound ?? undefined,
          matchDateGmt: item.matchDateGmt,
          matchTimeGmt: item.matchTimeGmt ?? "19:00",
          homeTeamId: item.homeTeamId,
          homeTeamName: item.homeTeamName,
          homeIsBot: item.homeIsBot,
          awayTeamId: item.awayTeamId,
          awayTeamName: item.awayTeamName,
          awayIsBot: item.awayIsBot,
          initiatedByHomeTeam:
            typeof item.initiatedByHomeTeam === "boolean" ? item.initiatedByHomeTeam : undefined,
          initiatorTeamId:
            typeof item.initiatorTeamId === "string" ? item.initiatorTeamId : undefined,
          initiatorFriendlySlot:
            typeof item.initiatorFriendlySlot === "number" ? item.initiatorFriendlySlot : undefined,
          initiatorFriendlyWeek:
            typeof item.initiatorFriendlyWeek === "string" ? item.initiatorFriendlyWeek : undefined,
          liveStartedAtIso:
            typeof item.liveStartedAtIso === "string" ? item.liveStartedAtIso : undefined,
          homeScore: item.homeScore ?? null,
          awayScore: item.awayScore ?? null,
          status: item.status,
        });
        return parsed.success && typeof item.id === "string"
          ? [{ id: item.id, ...parsed.data }]
          : [];
      });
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
            typeof item.leagueLevel === "number"
            ? [
                {
                  id: item.id,
                  seasonMonth: item.seasonMonth,
                  leagueLevel: item.leagueLevel,
                  standings: standingRows.success ? standingRows.data : [],
                },
              ]
            : [];
        }),
      );
      setLoadedQueryKey(queryKey);
    } catch (error) {
      if (activeRequestId === loadRequestId.current) {
        setViewError(error instanceof Error ? error.message : "Could not load season data.");
      }
    } finally {
      if (activeRequestId === loadRequestId.current) {
        setViewLoading(false);
      }
    }
  }

  async function handleKickoffTimeChange(nextTime: string) {
    setSelectedTimeState({ persistedPreferredTime, value: nextTime });
    setIsSavingTime(true);
    setKickoffError(null);
    try {
      const client = await loadAmplifyDataClient();
      const { errors } = await client.mutations.updatePreferredMatchTime({
        managerProfileId: myTeamId,
        preferredMatchTimeGmt: nextTime,
      });
      if (errors?.length) {
        throw new Error(errors[0]?.message ?? "Could not save the kickoff preference.");
      }
      onRefresh?.();
    } catch (error) {
      setSelectedTimeState({ persistedPreferredTime, value: persistedPreferredTime });
      setKickoffError(error instanceof Error ? error.message : "Could not save the kickoff time.");
    } finally {
      setIsSavingTime(false);
    }
  }

  const myFixtures = useMemo(
    () =>
      viewMatches
        .filter((m) => m.homeTeamId === myTeamId || m.awayTeamId === myTeamId)
        .sort((a, b) => {
          const dateCmp = a.matchDateGmt.localeCompare(b.matchDateGmt);
          if (dateCmp !== 0) {
            return dateCmp;
          }
          return a.matchTimeGmt.localeCompare(b.matchTimeGmt);
        }),
    [viewMatches, myTeamId],
  );

  const liveStandings = useMemo(() => {
    if (viewStandings.length > 0) {
      return [...viewStandings].sort((a, b) => a.rank - b.rank);
    }
    if (!viewLoaded) {
      return [];
    }
    const matches = viewMatches;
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
  }, [viewLoaded, viewMatches, viewStandings, currentLeagueLevel]);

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
    const results = myFixtures
      .filter(
        (match) =>
          match.status === "completed" &&
          typeof match.homeScore === "number" &&
          typeof match.awayScore === "number",
      )
      .reverse();
    if (!results.length) {
      return <p>There are no match results yet.</p>;
    }
    return (
      <ul className="divide-y divide-slate-700">
        {results.map((match) => (
          <li key={match.id} className="flex flex-wrap justify-between gap-2 py-2">
            <time
              className="text-slate-400"
              dateTime={matchInstant(match.matchDateGmt, match.matchTimeGmt).toISOString()}
            >
              {localDateTime(match.matchDateGmt, match.matchTimeGmt)}
            </time>
            <span className="break-words">
              {match.homeTeamName}{" "}
              <strong className="whitespace-nowrap text-white">
                {match.homeScore} – {match.awayScore}
              </strong>{" "}
              {match.awayTeamName}
            </span>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <section className="rounded-xl border border-slate-800 bg-slate-900 p-4 sm:p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-white">
            {displayMode === "schedule" ? "Review Match Schedule" : "Leaderboard"}
          </h2>
          <p className="text-xs text-slate-400">
            Division {currentLeagueLevel} · Season {seasonMonth}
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
              onFocus={showKickoffTimingNotice}
              onClick={showKickoffTimingNotice}
              onChange={(event) => void handleKickoffTimeChange(event.target.value)}
              className="min-h-10 rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm text-slate-100 focus:border-emerald-500 focus:outline-none disabled:opacity-50"
            >
              {kickoffOptions(changeDate).map(({ value: slot, label }) => (
                <option key={slot} value={slot}>
                  {label}
                </option>
              ))}
            </select>
            <span
              className={`max-w-64 text-right text-[11px] ${kickoffError ? "text-rose-300" : "text-slate-400"}`}
            >
              {kickoffError ??
                (isSavingTime
                  ? "Saving kickoff preference…"
                  : pendingPreferredMatchTimeGmt && preferredMatchTimeEffectiveDateGmt
                    ? `Pending change applies ${localDateTime(preferredMatchTimeEffectiveDateGmt)}`
                    : `Changes take effect on ${localDateTime(changeDate)}`)}
            </span>
            {kickoffTimingNotice && (
              <div
                role="tooltip"
                className="max-w-72 rounded-lg border border-amber-400/40 bg-slate-950 p-3 text-xs leading-relaxed text-slate-100 shadow-xl"
              >
                {kickoffTimingNotice}
                <button
                  type="button"
                  aria-label="Dismiss kickoff timing notice"
                  onClick={() => setKickoffTimingNotice(null)}
                  className="ml-2 rounded px-1 text-slate-300 hover:text-white"
                >
                  ×
                </button>
              </div>
            )}
          </div>
        )}

        {displayMode === "leaderboard" && (
          <div className="flex flex-wrap items-center gap-4">
            {displayMode === "leaderboard" && (
              <div className="flex gap-1.5 rounded-lg border border-slate-800 bg-slate-950 p-1">
                <button
                  type="button"
                  onClick={() => {
                    setActiveTab("current");
                    void loadSeasonView();
                  }}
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
                  onClick={() => {
                    setActiveTab("archives");
                    void loadSeasonView();
                  }}
                  className={`rounded-md px-3 py-1 text-xs font-medium transition ${
                    activeTab === "archives"
                      ? "bg-emerald-500 text-slate-950"
                      : "text-slate-400 hover:text-white"
                  }`}
                >
                  Past Seasons ({viewArchives.length})
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {viewError && (
        <p className="mb-3 rounded border border-rose-500/40 bg-rose-950/30 p-3 text-xs text-rose-300">
          {viewError}
        </p>
      )}
      {viewError ? null : !viewLoaded ? (
        <p className="rounded-lg border border-slate-800 bg-slate-950/60 p-4 text-xs text-slate-400">
          {viewLoading
            ? "Loading your fixtures and division results…"
            : "Loading current month results…"}
        </p>
      ) : activeTab === "current" ? (
        <div className="grid grid-cols-1 gap-6">
          {displayMode === "schedule" && (
            <div>
              {myFixtures.length === 0 ? (
                <p className="rounded-lg border border-slate-800 bg-slate-950/60 p-5 text-sm text-slate-400">
                  There are no fixtures for your team this month.
                </p>
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
                  {myFixtures.map((match) => {
                    const isHome = match.homeTeamId === myTeamId;
                    const matchDate = matchInstant(match.matchDateGmt, match.matchTimeGmt);
                    const dateLabel = new Intl.DateTimeFormat(undefined, {
                      weekday: "short",
                      month: "short",
                      day: "numeric",
                    }).format(matchDate);
                    const resultLabel =
                      match.status === "completed" &&
                      match.homeScore !== null &&
                      match.awayScore !== null
                        ? `${match.homeScore} – ${match.awayScore}`
                        : match.status === "live"
                          ? "In progress"
                          : "Scheduled";

                    return (
                      <article
                        key={match.id}
                        className="min-w-0 rounded-xl border border-slate-800 bg-slate-950/60 p-4"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <time
                            dateTime={matchDate.toISOString()}
                            className="text-sm font-semibold text-slate-100"
                          >
                            {dateLabel}
                          </time>
                          <span className="rounded-full bg-slate-900 px-2.5 py-1 text-[11px] text-slate-300">
                            {getCompetitionLabel(match)}
                          </span>
                        </div>
                        <p className="mt-2 text-xs text-slate-400">{localClock(matchDate)}</p>
                        <p className="mt-3 break-words text-sm leading-6 text-slate-100">
                          <span className={isHome ? "font-semibold text-emerald-300" : ""}>
                            {match.homeTeamName}
                          </span>
                          <span className="px-2 text-slate-500">vs</span>
                          <span className={!isHome ? "font-semibold text-emerald-300" : ""}>
                            {match.awayTeamName}
                          </span>
                        </p>
                        <p
                          className={`mt-3 border-t border-slate-800 pt-3 text-sm font-semibold ${match.status === "completed" ? "text-emerald-300" : "text-slate-300"}`}
                        >
                          {resultLabel}
                        </p>
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {displayMode === "leaderboard" && (
            <div>
              <h3 className="mb-2 text-sm font-semibold text-slate-200">
                Division {currentLeagueLevel} Standings ({TEAMS_PER_LEAGUE} Clubs)
              </h3>
              {liveStandings.length === 0 ? (
                <p className="rounded-lg border border-slate-800 bg-slate-950/60 p-4 text-xs text-slate-400">
                  There are no standings yet. Standings update overnight after each league match
                  day.
                </p>
              ) : (
                <>
                  <div className="hidden overflow-x-auto rounded-lg border border-slate-800 lg:block">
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
                  <div className="space-y-2 lg:hidden">
                    {liveStandings.map((row, index) => {
                      const rank = index + 1;
                      const pointsDiff = row.pointsFor - row.pointsAgainst;
                      const isMe = row.teamId === myTeamId;
                      return (
                        <article
                          key={row.teamId}
                          className={`rounded-lg border border-slate-800 p-3 text-xs ${isMe ? "bg-emerald-500/10 text-emerald-200" : "bg-slate-950/60 text-slate-200"}`}
                        >
                          <div className="flex items-center justify-between gap-3">
                            <div className="min-w-0">
                              <span className="mr-2 font-mono text-slate-400">#{rank}</span>
                              <span className="font-semibold">{row.teamName}</span>
                              {row.isBot && (
                                <span className="ml-1.5 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                                  BOT
                                </span>
                              )}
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
        </div>
      ) : viewArchives.length === 0 ? (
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
              {viewArchives.map((arch) => (
                <option key={arch.id} value={arch.id}>
                  {arch.seasonMonth} · Division {arch.leagueLevel}
                </option>
              ))}
            </select>
          </div>

          {selectedArchive && (
            <>
              <div className="hidden overflow-x-auto rounded-lg border border-slate-800 lg:block">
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
              <div className="space-y-2 lg:hidden">
                {selectedArchive.standings.map((row, index) => {
                  const pointsDiff = row.pointsFor - row.pointsAgainst;
                  return (
                    <article
                      key={row.teamId}
                      className="rounded-lg border border-slate-800 bg-slate-950/60 p-3 text-xs text-slate-200"
                    >
                      <div className="flex items-center justify-between gap-3">
                        <span className="min-w-0">
                          <span className="mr-2 font-mono text-slate-400">#{index + 1}</span>
                          <span className="font-semibold">{row.teamName}</span>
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
                            Won {row.won} · Drawn {row.drawn} · Lost {row.lost} · Point difference{" "}
                            {pointsDiff > 0 ? `+${pointsDiff}` : pointsDiff}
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
    </section>
  );
}
