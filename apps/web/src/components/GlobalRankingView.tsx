import { CriticalNotice } from "@/components/ui/notice";
import { useDashboardClub, useDashboardRead, useDashboardRevision } from "./DashboardRefresh";
import {
  clubScope,
  assertServiceResult,
  rankingCache,
  readDailyCache,
  writeManagerCache,
} from "@/lib/manager-data";
import { useRecovery } from "@/components/RecoveryProvider";
import { useEffect, useMemo, useRef, useState } from "react";
import { z } from "zod";
import { loadAmplifyDataClient } from "@/lib/load-amplify-data-client";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

const rankingListSchema = z.array(
  z.object({ teamName: z.string(), ranking: z.number().int(), delta: z.number().int() }),
);
type SortKey = "teamName" | "ranking" | "delta";
const sortHints: Record<SortKey, string> = {
  teamName: "Sort teams alphabetically by name. Click again to reverse the order.",
  ranking: "Sort teams by their global rank. Click again to reverse the order.",
  delta:
    "Sort teams by how many places they’ve gained or lost in the global ranking. Click again to reverse the order.",
};

const PAGE_SIZE = 25;

const rankingPageSchema = z.object({ rows: rankingListSchema, pageCount: z.int().positive() });
const rankingPayload = z.union([rankingListSchema, rankingPageSchema]);

export function useGlobalRanking(completedId?: string) {
  const challenge = completedId?.startsWith("challenge-") ? completedId : undefined;
  const refreshedChallenge = useRef<string | undefined>(undefined);
  const [results, setResults] = useState<z.infer<typeof rankingPayload>>([]);
  const revision = useDashboardRevision();
  const beginRead = useDashboardRead();
  const scope = clubScope(useDashboardClub());
  const [search, setSearch] = useState("");
  const [sortKey, setSortKey] = useState<SortKey>("ranking");
  const [sortAscending, setSortAscending] = useState(true);
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(true);
  const recover = useRecovery();
  const [error, setError] = useState<string | null>(null);
  // Fetch names across the whole ranking only for explicit full-list operations.
  // Never query again on every keystroke or while paging a local search.
  const full = sortKey === "teamName" || search.trim() !== "";
  const requestedPage = full ? undefined : page;
  const byDelta = !full && sortKey === "delta";
  const descending = !full && !sortAscending;

  useEffect(() => {
    let active = true;
    const { prefix, key } = rankingCache(scope, new Date());
    const first = requestedPage === 0 && !byDelta && !descending;
    async function load(retrying = false) {
      const relevant = beginRead(() => active, retrying);
      if (!relevant()) {
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const changed = challenge !== undefined && challenge !== refreshedChallenge.current;
        const cached = readDailyCache(prefix, key, rankingPayload, revision > 0 || changed);
        let result = Array.isArray(cached) || first ? cached : undefined;
        if (!result) {
          const client = await loadAmplifyDataClient();
          if (!relevant()) {
            return;
          }
          const { data, errors } = await client.queries.getOrderedGlobalRanking(
            requestedPage === undefined ? {} : { page: requestedPage, byDelta, descending },
          );
          assertServiceResult(
            errors,
            "Could not load team rankings.",
            data !== undefined && data !== null,
          );
          if (!relevant()) {
            return;
          }
          result = rankingPayload.parse(typeof data === "string" ? JSON.parse(data) : data);
          if (!Array.isArray(result) && result.pageCount === 1) {
            result = result.rows;
          }
          if (Array.isArray(result) || first) {
            writeManagerCache(key, result);
          }
        }
        if (relevant()) {
          refreshedChallenge.current = challenge;
          setResults(result);
          if (
            !Array.isArray(result) &&
            requestedPage !== undefined &&
            requestedPage >= result.pageCount
          ) {
            setPage(result.pageCount - 1);
          }
        }
      } catch (error_) {
        if (relevant() && !recover(error_, () => load(true))) {
          setError(error_ instanceof Error ? error_.message : "Could not load team rankings.");
        }
      } finally {
        if (relevant()) {
          setLoading(false);
        }
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [scope, recover, revision, requestedPage, byDelta, descending, challenge, beginRead]);

  const { podium, pageRows } = useMemo(() => {
    const rows = Array.isArray(results) ? results : results.rows;
    // Every server page includes the leaders. Decide before filtering so a
    // search with one match doesn't hide the podium for a larger ranking.
    const podium =
      rows.length > 1
        ? rows.filter((row) => row.ranking <= 3).sort((a, b) => a.ranking - b.ranking)
        : [];
    const query = search.trim().toLocaleLowerCase();
    const filtered = rows.filter(
      (row) =>
        !query ||
        row.teamName.toLocaleLowerCase().includes(query) ||
        String(row.ranking).includes(query) ||
        String(row.delta).includes(query),
    );
    const direction = sortAscending ? 1 : -1;
    const pageRows = filtered
      .filter((row) => !podium.length || row.ranking > 3)
      .sort((left, right) => {
        const compared =
          sortKey === "teamName"
            ? left.teamName.localeCompare(right.teamName)
            : left[sortKey] - right[sortKey];
        return compared * direction || left.ranking - right.ranking;
      });
    return { podium, pageRows };
  }, [results, search, sortAscending, sortKey]);

  // The featured teams count toward the page size even during a search.
  const pageCount = Array.isArray(results)
    ? Math.max(1, Math.ceil(pageRows.length / (PAGE_SIZE - podium.length)))
    : results.pageCount;
  if (Array.isArray(results) && page >= pageCount) {
    setPage(pageCount - 1);
  }
  const visibleRows = Array.isArray(results)
    ? pageRows.slice(page * (PAGE_SIZE - podium.length), (page + 1) * (PAGE_SIZE - podium.length))
    : pageRows;
  const allTeamsFeatured = podium.length > 0 && !search.trim() && pageRows.length === 0;

  function chooseSort(key: SortKey) {
    if (sortKey === key) {
      setSortAscending((current) => !current);
    } else {
      setSortKey(key);
      setSortAscending(key === "teamName");
    }
    setPage(0);
  }

  // Only registered manager clubs enter the global ranking. Its first page
  // includes the leaders, even when search or pagination hides a table row.
  const multipleTeams = Array.isArray(results)
    ? results.length > 1
    : results.pageCount > 1 || results.rows.length > 1;
  return {
    multipleTeams,
    error,
    search,
    setSearch,
    setPage,
    podium,
    loading,
    allTeamsFeatured,
    visibleRows,
    chooseSort,
    sortKey,
    sortAscending,
    pageCount,
    page,
  };
}

export function GlobalRankingView({ ranking }: { ranking: ReturnType<typeof useGlobalRanking> }) {
  const {
    error,
    search,
    setSearch,
    setPage,
    podium,
    loading,
    allTeamsFeatured,
    visibleRows,
    chooseSort,
    sortKey,
    sortAscending,
    pageCount,
    page,
  } = ranking;
  return (
    <section className="space-y-section" aria-label="Global team ranking">
      {error && <CriticalNotice message={error} />}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="font-heading text-xl font-semibold">Global ranking</h2>
          <p className="text-sm text-slate-300">Search teams or sort by any column.</p>
        </div>
        <Input
          aria-description="Search by team name, global rank or change in rank. The top three teams stay visible."
          aria-label="Search team rankings"
          className="w-full border-slate-600 bg-slate-950 text-slate-100 placeholder:text-slate-400 sm:max-w-xs"
          placeholder="Search team, ranking, or delta"
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            setPage(0);
          }}
        />
      </div>

      {podium.length > 0 && (
        <div
          className={`font-list grid grid-cols-1 gap-1.5 ${podium.length === 2 ? "sm:grid-cols-2" : "sm:grid-cols-3"}`}
          aria-label="Top three teams"
        >
          {podium.map((row) => (
            <Card
              key={row.ranking}
              className={`bg-card-deep py-0 text-slate-100 ${row.ranking === 1 ? "border-amber-400" : "border-slate-700 max-sm:even:bg-card-raised"}`}
            >
              <CardContent className="flex items-center gap-2 px-3 py-1 text-sm leading-tight">
                <p className="shrink-0 font-semibold text-slate-300">#{row.ranking}</p>
                <p className="min-w-0 flex-1 font-bold wrap-anywhere">{row.teamName}</p>
                <p
                  className={`shrink-0 font-bold tabular-nums ${row.delta > 0 ? "text-green-400" : row.delta < 0 ? "text-red-400" : "text-slate-300"}`}
                >
                  {row.delta > 0 ? `+${row.delta}` : row.delta}
                </p>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {loading ? (
        <p className="py-8 text-center text-sm text-slate-300">Loading rankings…</p>
      ) : error || allTeamsFeatured ? null : (
        <>
          <div className="min-w-0">
            <Table>
              <TableHeader className="[&_tr]:border-0">
                <TableRow>
                  {(["teamName", "ranking", "delta"] as const).map((key) => (
                    <TableHead key={key} className="text-blue-100">
                      <button
                        aria-description={sortHints[key]}
                        type="button"
                        className="font-semibold hover:underline"
                        onClick={() => chooseSort(key)}
                      >
                        {key === "teamName" ? "Team name" : key === "ranking" ? "Ranking" : "Delta"}
                        {sortKey === key ? (sortAscending ? " ↑" : " ↓") : ""}
                      </button>
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody className={visibleRows.length ? "font-list striped-rows" : undefined}>
                {visibleRows.length ? (
                  visibleRows.map((row) => (
                    <TableRow className="border-0" key={`${row.ranking}:${row.teamName}`}>
                      <TableCell className="font-medium">
                        <span className="block max-w-[calc(50cqi-1rem)] wrap-anywhere whitespace-normal">
                          {row.teamName}
                        </span>
                      </TableCell>
                      <TableCell className="tabular-nums">{row.ranking}</TableCell>
                      <TableCell
                        className={`font-semibold tabular-nums ${row.delta > 0 ? "text-green-400" : row.delta < 0 ? "text-red-400" : "text-slate-300"}`}
                      >
                        {row.delta > 0 ? `+${row.delta}` : row.delta}
                      </TableCell>
                    </TableRow>
                  ))
                ) : (
                  <TableRow>
                    <TableCell className="h-20 text-center text-slate-300" colSpan={3}>
                      No teams match this search.
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>
          <div className="flex items-center justify-between gap-3">
            <p className="text-sm text-slate-300">
              Page {page + 1} of {pageCount} · up to {PAGE_SIZE} teams per page
            </p>
            <div className="flex gap-2">
              <Button
                aria-description="Show the previous page of teams in the global ranking."
                variant="outline"
                disabled={page === 0}
                onClick={() => setPage((value) => Math.max(0, value - 1))}
              >
                Previous
              </Button>
              <Button
                aria-description="Show the next page of teams in the global ranking."
                variant="outline"
                disabled={page + 1 >= pageCount}
                onClick={() => setPage((value) => Math.min(pageCount - 1, value + 1))}
              >
                Next
              </Button>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
