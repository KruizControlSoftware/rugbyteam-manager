import { useDashboardRevision } from "./DashboardRefresh";
import { assertServiceResult, readDailyCache, writeManagerCache } from "@/lib/manager-data";
import { useRecovery } from "@/components/RecoveryProvider";
import { useEffect, useMemo, useState } from "react";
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
type RankingRow = z.infer<typeof rankingListSchema>[number];
type SortKey = "teamName" | "ranking" | "delta";
const PAGE_SIZE = 25;

function parseRankingPayload(value: unknown): Array<RankingRow> {
  let payload = value;
  if (typeof payload === "string") {
    try {
      payload = JSON.parse(payload);
    } catch {
      return [];
    }
  }
  const parsed = rankingListSchema.safeParse(payload);
  return parsed.success ? parsed.data : [];
}

export function GlobalRankingView() {
  const [rows, setRows] = useState<Array<RankingRow>>([]);
  const revision = useDashboardRevision();
  const [search, setSearch] = useState("");
  const [sortKey, setSortKey] = useState<SortKey>("ranking");
  const [sortAscending, setSortAscending] = useState(true);
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(true);
  const recover = useRecovery();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const gmtDate = new Date().toISOString().slice(0, 10);
    const cacheKey = `rugbyteam:global-ranking:${gmtDate}`;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        let nextRows = readDailyCache(
          "rugbyteam:global-ranking:",
          cacheKey,
          rankingListSchema,
          revision > 0,
        );
        if (!nextRows) {
          const client = await loadAmplifyDataClient();
          const { data, errors } = await client.queries.getOrderedGlobalRanking();
          assertServiceResult(errors, "Could not load team rankings.", !!data);
          nextRows = parseRankingPayload(data);
          if (!active) {
            return;
          }
          writeManagerCache(cacheKey, nextRows);
        }
        if (active) {
          setRows(nextRows);
        }
      } catch (error_) {
        if (active) {
          if (recover(error_, load)) {
            return;
          }
          setError(error_ instanceof Error ? error_.message : "Could not load team rankings.");
        }
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [recover, revision]);

  const filteredRows = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    const filtered = rows.filter(
      (row) =>
        !query ||
        row.teamName.toLocaleLowerCase().includes(query) ||
        String(row.ranking).includes(query) ||
        String(row.delta).includes(query),
    );
    const direction = sortAscending ? 1 : -1;
    return filtered.sort((left, right) => {
      const compared =
        sortKey === "teamName"
          ? left.teamName.localeCompare(right.teamName)
          : left[sortKey] - right[sortKey];
      return compared * direction || left.ranking - right.ranking;
    });
  }, [rows, search, sortAscending, sortKey]);

  // Keep the global top three visible above the 25-row pageable section.
  const podium = rows.filter((row) => row.ranking <= 3).sort((a, b) => a.ranking - b.ranking);
  const pageRows = filteredRows.filter((row) => row.ranking > 3);
  const pageCount = Math.max(1, Math.ceil(pageRows.length / (PAGE_SIZE - podium.length)));
  if (page >= pageCount) {
    setPage(pageCount - 1);
  }
  const visibleRows = pageRows.slice(
    page * (PAGE_SIZE - podium.length),
    (page + 1) * (PAGE_SIZE - podium.length),
  );

  function chooseSort(key: SortKey) {
    if (sortKey === key) {
      setSortAscending((current) => !current);
    } else {
      setSortKey(key);
      setSortAscending(key === "teamName");
    }
    setPage(0);
  }

  return (
    <section className="space-y-section" aria-label="Global team ranking">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="text-xl font-semibold">Global ranking</h2>
          <p className="text-sm text-slate-300">Search teams or sort by any column.</p>
        </div>
        <Input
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
        <div className="grid gap-3 sm:grid-cols-3" aria-label="Top three teams">
          {podium.map((row) => (
            <Card
              key={row.ranking}
              className={
                row.ranking === 1
                  ? "border-amber-400 bg-card-deep text-slate-100"
                  : "border-slate-700 bg-card-deep text-slate-100"
              }
            >
              <CardContent className="flex min-h-24 items-center justify-between gap-3 p-4">
                <div className="min-w-0">
                  <p className="text-xs font-semibold uppercase tracking-wide text-slate-300">
                    #{row.ranking}
                  </p>
                  <p className="truncate text-lg font-bold">{row.teamName}</p>
                </div>
                <p
                  className={`shrink-0 text-xl font-bold tabular-nums ${row.delta > 0 ? "text-green-400" : row.delta < 0 ? "text-red-400" : "text-slate-300"}`}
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
      ) : error ? (
        <Card className="border-slate-700 bg-card-deep text-slate-100">
          <CardContent className="p-5 text-sm text-rose-300">{error}</CardContent>
        </Card>
      ) : (
        <>
          <div className="min-w-0 rounded-md border">
            <Table>
              <TableHeader>
                <TableRow>
                  {(["teamName", "ranking", "delta"] as const).map((key) => (
                    <TableHead key={key} className="text-blue-100">
                      <button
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
              <TableBody>
                {visibleRows.length ? (
                  visibleRows.map((row) => (
                    <TableRow key={`${row.ranking}:${row.teamName}`}>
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
                variant="outline"
                disabled={page === 0}
                onClick={() => setPage((value) => Math.max(0, value - 1))}
              >
                Previous
              </Button>
              <Button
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
