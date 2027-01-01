import { FloatingNotice } from "@/components/ui/notice";
import { useState } from "react";
import { Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { competitions, CompetitionIcon } from "./MatchIcons";
import { DashboardMatchResult } from "./DashboardMatchResult";
import type { SeasonMatchItem } from "./SeasonScheduleView";

const columns = ["Date", "Type", "Home", "Score", "Away"] as const;
export type ResultsState = "loading" | "ready" | "stale";
type Column = (typeof columns)[number];
type Sort = { column: Column; descending: boolean };

const sortHints: Partial<Record<Column, string>> = {
  Date: "Sort matches by date and kick-off time. Click again to reverse the order.",
  Home: "Sort matches alphabetically by the home team’s name. Click again to reverse the order.",
  Score:
    "Sort matches by the home team’s score, then by the away team’s score. Click again to reverse the order.",
  Away: "Sort matches alphabetically by the away team’s name. Click again to reverse the order.",
};

function compareDate(a: SeasonMatchItem, b: SeasonMatchItem) {
  return (
    a.matchDateGmt.localeCompare(b.matchDateGmt) || a.matchTimeGmt.localeCompare(b.matchTimeGmt)
  );
}

export function visibleResults(matches: ReadonlyArray<SeasonMatchItem>, query: string, sort: Sort) {
  const search = query.trim().toLocaleLowerCase();
  const byName = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });
  function compare(a: SeasonMatchItem, b: SeasonMatchItem) {
    switch (sort.column) {
      case "Date":
        return compareDate(a, b);
      case "Type":
        return byName.compare(
          competitions[a.competitionType].label,
          competitions[b.competitionType].label,
        );
      case "Home":
        return byName.compare(a.homeTeamName, b.homeTeamName);
      case "Away":
        return byName.compare(a.awayTeamName, b.awayTeamName);
      case "Score":
        return (a.homeScore ?? 0) - (b.homeScore ?? 0) || (a.awayScore ?? 0) - (b.awayScore ?? 0);
    }
  }
  return matches
    .filter(
      (m) =>
        !search ||
        m.homeTeamName.toLocaleLowerCase().includes(search) ||
        m.awayTeamName.toLocaleLowerCase().includes(search),
    )
    .sort((a, b) => (sort.descending ? -1 : 1) * compare(a, b) || compareDate(b, a));
}

export function DashboardResults({
  matches,
  myTeamId,
  myAvatarUrl,
  seasonPicker,
  resultsState = "ready",
}: {
  resultsState?: ResultsState;
  matches: ReadonlyArray<SeasonMatchItem>;
  myTeamId: string;
  myAvatarUrl?: string;
  seasonPicker?: React.ReactNode;
}) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<Sort>({ column: "Date", descending: true });
  const [legend, setLegend] = useState(false);
  const results = visibleResults(matches, query, sort);
  return (
    <section aria-label="Played matches" className="@container mx-auto w-full max-w-[44rem]">
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="relative min-w-0 flex-1 max-w-xs">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute top-2.5 left-3 size-4 text-slate-400"
          />
          <Input
            aria-description="Enter all or part of a home or away team’s name to filter the results."
            type="search"
            aria-label="Search team names"
            placeholder="Search team names"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="border-slate-600 pl-9 text-slate-100"
          />
        </div>
        {seasonPicker}
      </div>
      {resultsState === "stale" && matches.length > 0 && (
        <FloatingNotice message="Showing confirmed results. The latest scores could not be verified." />
      )}
      <table
        className="w-full table-fixed whitespace-nowrap text-[clamp(0.625rem,4cqi,0.75rem)] @sm:text-sm"
        aria-label="Played matches"
      >
        <colgroup>
          <col className="w-[28%] @xs:w-[5.5rem] @sm:w-40" />
          <col className="w-[13%] @xs:w-11 @sm:w-14" />
          <col />
          <col className="w-[23%] @xs:w-[4.75rem] @sm:w-[5.75rem]" />
          <col />
        </colgroup>
        <thead>
          <tr>
            {columns.map((column) => {
              const active = column === sort.column;
              const button = (
                <button
                  aria-description={sortHints[column]}
                  type="button"
                  onClick={(event) => {
                    if (column === "Type") {
                      event.preventDefault();
                      setLegend(true);
                    }
                    setSort({ column, descending: active ? !sort.descending : column === "Date" });
                  }}
                  className={`relative flex h-10 w-full cursor-pointer items-center rounded-sm focus-visible:outline-2 focus-visible:outline-sky-300 ${column === "Date" ? "justify-start" : "justify-center"} ${active ? "text-sky-300" : "text-slate-300 hover:text-white"}`}
                >
                  {column}
                  {active && (
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 10 5"
                      className={`absolute bottom-0.5 h-1.5 w-2.5 fill-current ${sort.descending ? "" : "rotate-180"}`}
                    >
                      <path d="M0 0h10L5 5z" />
                    </svg>
                  )}
                </button>
              );
              return (
                <th
                  key={column}
                  scope="col"
                  aria-sort={active ? (sort.descending ? "descending" : "ascending") : undefined}
                >
                  {column === "Type" ? (
                    <Tooltip open={legend} onOpenChange={setLegend} disableHoverableContent>
                      <TooltipTrigger asChild>{button}</TooltipTrigger>
                      <TooltipContent
                        side="right"
                        sideOffset={4}
                        className="pointer-events-none grid grid-cols-[auto_1fr] items-center gap-x-2 gap-y-1 bg-slate-950 p-3 text-white"
                      >
                        {(["league", "cup", "challenge", "friendly"] as const).map((type) => (
                          <span className="contents" key={type}>
                            <CompetitionIcon type={type} />
                            <span>{competitions[type].label}</span>
                          </span>
                        ))}
                      </TooltipContent>
                    </Tooltip>
                  ) : (
                    button
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody className={results.length ? "font-list striped-rows" : undefined}>
          {results.map((match) => (
            <DashboardMatchResult
              key={match.id}
              match={match}
              myTeamId={myTeamId}
              myAvatarUrl={myAvatarUrl}
            />
          ))}
          {!results.length && (
            <tr>
              <td
                colSpan={5}
                className="border-t border-slate-700 py-4 text-center whitespace-normal"
                role="status"
              >
                {!matches.length && resultsState !== "ready"
                  ? resultsState === "stale"
                    ? "Results could not be verified."
                    : "Checking results…"
                  : query.trim()
                    ? "No matches found for this team."
                    : "There are no match results yet."}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </section>
  );
}
