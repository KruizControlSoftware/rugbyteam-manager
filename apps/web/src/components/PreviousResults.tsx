import { FloatingNotice } from "@/components/ui/notice";
import { useEffect, useMemo, useState } from "react";
import { useDashboardClub, useDashboardRead, useDashboardRevision } from "./DashboardRefresh";
import { useRecovery } from "./RecoveryProvider";
import { DashboardResults } from "./DashboardResults";
import type { ResultsState } from "./DashboardResults";
import type { SeasonMatchItem } from "./SeasonScheduleView";
import { matchHistoryCache, readDailyCache, writeManagerCache } from "@/lib/manager-data";
import {
  archivedResult,
  loadMatchHistory,
  matchHistorySchema,
  playedResults,
} from "@/lib/match-history";
import type { HistoryMatch } from "@/lib/match-history";

// The current month always uses the same full-time fixtures as Schedule.
// Only fetch the two prior months through the owner-checked history query.
export function PreviousResults({
  myTeamId,
  myAvatarUrl,
  seasonMonth,
  matches,
  resultsState = "ready",
}: {
  resultsState?: ResultsState;
  myTeamId: string;
  myAvatarUrl?: string;
  seasonMonth: string;
  matches: ReadonlyArray<SeasonMatchItem>;
}) {
  const { id, createdAt } = useDashboardClub();
  const revision = useDashboardRevision();
  const beginRead = useDashboardRead();
  const recover = useRecovery();
  const [history, setHistory] = useState<Array<HistoryMatch>>();
  const [error, setError] = useState(false);
  const [selected, select] = useState(seasonMonth);
  useEffect(() => {
    let active = true;
    async function load(retrying = false) {
      const relevant = beginRead(() => active, retrying);
      if (!relevant()) {
        return;
      }
      const { key, prefix } = matchHistoryCache({ id, createdAt }, new Date());
      try {
        const cached = readDailyCache(prefix, key, matchHistorySchema, revision > 0);
        const rows = cached ?? (await loadMatchHistory(myTeamId, relevant, seasonMonth + "-01"));
        if (!relevant()) {
          return;
        }
        if (!cached) {
          writeManagerCache(key, rows);
        }
        setHistory(rows);
        setError(false);
      } catch (error_) {
        if (relevant() && !recover(error_, () => load(true))) {
          setError(true);
        }
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [id, createdAt, revision, myTeamId, recover, seasonMonth, beginRead]);
  const current = useMemo(
    () => playedResults(matches, myTeamId, seasonMonth),
    [matches, myTeamId, seasonMonth],
  );
  const months = useMemo(() => {
    const earlier = [
      ...new Set((history ?? []).map((row) => row.seasonMonth).filter((m) => m < seasonMonth)),
    ]
      .sort()
      .reverse()
      .slice(0, 2);
    return current.length || !earlier.length ? [seasonMonth, ...earlier] : earlier;
  }, [history, seasonMonth, current.length]);
  const { month, rows } = useMemo(() => {
    const month = months.includes(selected) ? selected : months[0];
    if (month === seasonMonth) {
      return { month, rows: current };
    }
    const archived = (history ?? [])
      .filter((row) => row.seasonMonth === month)
      .map((row) => archivedResult(row, myTeamId));
    return { month, rows: playedResults(archived, myTeamId, month) };
  }, [months, selected, seasonMonth, current, history, myTeamId]);
  return (
    <section className="mx-auto max-w-[44rem]">
      <h2 className="font-heading mb-3 text-xl font-bold">Previous Results</h2>
      {error && <FloatingNotice message="Previous seasons could not be refreshed." />}
      <DashboardResults
        matches={rows}
        resultsState={
          resultsState === "ready" && !current.length && !history
            ? error
              ? "stale"
              : "loading"
            : resultsState
        }
        myTeamId={myTeamId}
        myAvatarUrl={myAvatarUrl}
        seasonPicker={
          <select
            aria-description="Choose a season to see your club’s match results for that season."
            aria-label="Results season"
            value={month}
            onChange={(e) => select(e.target.value)}
            className="h-10 max-w-[46%] rounded-md border border-slate-600 bg-slate-950 px-2 text-sm text-slate-100"
          >
            {months.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        }
      />
    </section>
  );
}
