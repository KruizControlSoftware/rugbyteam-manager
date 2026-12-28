import { useEffect, useState } from "react";
import { z } from "zod";
import { matchHistorySchema } from "@/lib/match-history";
import { localClock, matchInstant } from "@/lib/local-time";
import { loadAmplifyDataClient } from "@/lib/load-amplify-data-client";
import { assertServiceResult } from "@/lib/manager-data";
import { TeamName } from "./BotAvatar";
import { useDashboardRead, useDashboardRevision } from "./DashboardRefresh";
import { MatchTypeIcon } from "./MatchIcons";
import { useRecovery } from "./RecoveryProvider";
import type { OpponentMode } from "./MatchOpponentFlow";

export const opponentResultsSchema = z.array(
  matchHistorySchema.element
    .pick({
      competitionType: true,
      cupRound: true,
      matchDateGmt: true,
      isHome: true,
      teamName: true,
      opponentTeamName: true,
      teamScore: true,
      opponentScore: true,
      opponentIsBot: true,
    })
    .extend({ matchTimeGmt: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/) }),
);
type Results = z.infer<typeof opponentResultsSchema>;
const initialCount = 5;

function ResultRow({ result }: { result: Results[number] }) {
  const { teamName, opponentTeamName, opponentIsBot, teamScore, opponentScore, isHome } = result;
  const kickoff = matchInstant(result.matchDateGmt, result.matchTimeGmt);
  const team = <span className="font-semibold text-sky-100">{teamName}</span>;
  const other = <TeamName name={opponentTeamName} bot={opponentIsBot} />;
  return (
    <li className="grid items-center gap-x-3 border-t border-slate-700 py-1 text-xs first:border-t-0 @2xl:grid-cols-[12rem_1fr_3rem] @2xl:text-sm">
      <div className="flex items-center gap-1">
        <MatchTypeIcon match={result} />
        <time dateTime={kickoff.toISOString()} className="text-slate-300 tabular-nums">
          {kickoff.toLocaleDateString(undefined, {
            day: "2-digit",
            month: "short",
            year: "numeric",
          })}{" "}
          {localClock(kickoff)}
        </time>
      </div>
      <div className="col-span-2 row-start-2 grid grid-cols-[1fr_auto_1fr] items-center gap-2 pb-1 text-slate-200 @2xl:col-span-1 @2xl:col-start-2 @2xl:row-start-1 @2xl:pb-0">
        <span className="min-w-0 text-right wrap-anywhere">
          <span className="sr-only">Home </span>
          {isHome ? team : other}
        </span>
        <strong className="rounded bg-slate-800 px-2 py-1 text-white tabular-nums">
          {isHome ? teamScore : opponentScore}–{isHome ? opponentScore : teamScore}
        </strong>
        <span className="min-w-0 wrap-anywhere">
          <span className="sr-only">Away </span>
          {isHome ? other : team}
        </span>
      </div>
      <span className="col-start-2 row-start-1 text-right font-semibold @2xl:col-start-3">
        {teamScore > opponentScore ? (
          <span className="text-emerald-300">Win</span>
        ) : teamScore < opponentScore ? (
          <span className="text-rose-300">Loss</span>
        ) : (
          <span className="text-sky-200">Draw</span>
        )}
      </span>
    </li>
  );
}

export function OpponentResults({
  results,
  loading = false,
}: {
  results?: Results;
  loading?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <section className="@container mb-5" aria-label="Previous results">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">Previous results</h3>
        {results && results.length > initialCount && (
          <button
            type="button"
            className="min-h-8 rounded px-2 text-sm text-sky-200 hover:bg-slate-800"
            aria-expanded={expanded}
            aria-description={
              expanded
                ? "Show only the five most recent results."
                : "Show all completed matches for this team from this season and the previous two seasons."
            }
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? "Show latest 5" : "Show all (" + results.length + ")"}
          </button>
        )}
      </div>
      {results?.length ? (
        <ol className="rounded-lg border border-slate-700 bg-slate-900/80 px-2">
          {results.slice(0, expanded ? results.length : initialCount).map((result, index) => (
            <ResultRow
              key={result.matchDateGmt + result.matchTimeGmt + "-" + index}
              result={result}
            />
          ))}
        </ol>
      ) : (
        <p role="status" className="text-sm text-slate-400">
          {loading
            ? "Checking results…"
            : results
              ? "No completed matches this season or in the previous two seasons."
              : "Previous results are unavailable."}
        </p>
      )}
    </section>
  );
}

// A saved claim may now belong to a different ranking. Read its results by
// the verified fixture without repeating a claim, even when the tab resumes.
export function ClaimedOpponentResults({
  managerProfileId,
  mode,
  matchId,
}: {
  managerProfileId: string;
  mode: OpponentMode;
  matchId: string;
}) {
  const revision = useDashboardRevision();
  const beginRead = useDashboardRead();
  const recover = useRecovery();
  const [snapshot, setSnapshot] = useState<{ revision: number; results?: Results }>();
  useEffect(() => {
    let active = true;
    async function read(retrying = false) {
      const current = beginRead(() => active, retrying);
      if (!current()) {
        return;
      }
      try {
        const client = await loadAmplifyDataClient();
        if (!current()) {
          return;
        }
        const { data, errors } = await client.queries.getFriendlyMatchOptions({
          managerProfileId,
          mode,
          claimedMatchId: matchId,
        });
        assertServiceResult(errors, "Could not load previous results.", !!data);
        const payload = z
          .object({ kind: z.literal("results"), previousResults: opponentResultsSchema })
          .parse(typeof data === "string" ? JSON.parse(data) : data);
        if (current()) {
          setSnapshot({ revision, results: payload.previousResults });
        }
      } catch (error) {
        if (current() && !recover(error, () => read(true))) {
          setSnapshot({ revision });
        }
      }
    }
    void read();
    return () => {
      active = false;
    };
  }, [managerProfileId, mode, matchId, revision, beginRead, recover]);
  const loading = snapshot?.revision !== revision;
  return <OpponentResults results={loading ? undefined : snapshot?.results} loading={loading} />;
}
