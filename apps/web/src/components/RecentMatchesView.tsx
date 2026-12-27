import { useDashboardClub, useDashboardRevision } from "./DashboardRefresh";
import { matchHistoryCache, readDailyCache, writeManagerCache } from "@/lib/manager-data";
import { useRecovery } from "@/components/RecoveryProvider";
import { BotAvatar, TeamName } from "./BotAvatar";
import { localDateTime } from "@/lib/local-time";
import { useDayStart } from "@/lib/use-day-start";
import { useEffect, useMemo, useState } from "react";
import { matchHistorySchema, loadMatchHistory, retainedMatches } from "@/lib/match-history";
import type { HistoryMatch } from "@/lib/match-history";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

function competitionLabel(match: HistoryMatch) {
  if (match.competitionType === "league") {
    return `League · Division ${match.division ?? "—"}`;
  }
  if (match.competitionType === "cup") {
    return `Cup · Division ${match.cupLevel ?? "—"}${match.cupRound ? ` · Round ${match.cupRound}` : ""}`;
  }
  return match.competitionType === "challenge" ? "Challenge" : "Friendly";
}

export function RecentMatchesView({
  managerProfileId,
  matchEventVersion = 0,
}: {
  managerProfileId: string;
  matchEventVersion?: number;
}) {
  const [matches, setMatches] = useState<Array<HistoryMatch>>([]);
  const revision = useDashboardRevision();
  const club = useDashboardClub();
  const day = useDayStart("GMT");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const recover = useRecovery();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const { prefix, key: cacheKey } = matchHistoryCache(club, new Date(day));
    async function load() {
      setLoading(true);
      setError(null);
      try {
        let nextMatches = readDailyCache(
          prefix,
          cacheKey,
          matchHistorySchema,
          revision > 0 || matchEventVersion > 0,
        );
        if (!nextMatches) {
          nextMatches = await loadMatchHistory(managerProfileId, () => active);
          if (!active) {
            return;
          }
          writeManagerCache(cacheKey, nextMatches);
        }
        if (active) {
          setMatches(nextMatches);
        }
      } catch (error_) {
        if (active) {
          if (recover(error_, load)) {
            return;
          }
          setError(error_ instanceof Error ? error_.message : "Could not load recent matches.");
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
  }, [club, managerProfileId, recover, revision, matchEventVersion, day]);

  const visibleMatches = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    return retainedMatches(matches, new Date(day)).filter(
      (match) =>
        !query ||
        [
          match.teamName,
          match.opponentTeamName,
          match.seasonMonth,
          match.competitionType,
          competitionLabel(match),
          `${match.teamScore}-${match.opponentScore}`,
          match.teamScore > match.opponentScore
            ? "win"
            : match.teamScore < match.opponentScore
              ? "loss"
              : "draw",
        ].some((value) => value.toLocaleLowerCase().includes(query)),
    );
  }, [matches, search, day]);

  return (
    <section className="space-y-section" aria-label="Recent match results">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="text-xl font-semibold">Recent matches</h2>
          <p className="text-sm text-slate-300">
            Completed matches from this month and the previous two calendar months.
          </p>
        </div>
        <Input
          aria-label="Search recent matches"
          className="w-full border-slate-600 bg-slate-950 text-slate-100 placeholder:text-slate-400 sm:max-w-xs"
          placeholder="Search teams, competition, score…"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      </div>
      {loading ? (
        <p className="py-8 text-center text-sm text-slate-300">Loading match history…</p>
      ) : error ? (
        <Card className="border-slate-700 bg-card-deep text-slate-100">
          <CardContent className="p-5 text-sm text-rose-300">{error}</CardContent>
        </Card>
      ) : visibleMatches.length ? (
        <div className="grid gap-3">
          {visibleMatches.map((match) => {
            return (
              <Card key={match.id} className="border-slate-700 bg-card-deep text-slate-100">
                <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0 px-4 pt-4">
                  <div className="min-w-0">
                    <CardTitle className="text-base">
                      {match.teamName} <span className="font-normal text-slate-300">vs</span>{" "}
                      <TeamName name={match.opponentTeamName} bot={match.opponentIsBot} />
                      {match.opponentIsBot && <BotAvatar />}
                    </CardTitle>
                    <p className="mt-1 text-xs text-slate-300">
                      {competitionLabel(match)} · {match.seasonMonth}
                    </p>
                  </div>
                  <p className="shrink-0 text-xl font-bold tabular-nums">
                    {match.teamScore}–{match.opponentScore}
                  </p>
                </CardHeader>
                <CardContent className="flex flex-wrap justify-between gap-2 px-4 pb-4 text-xs text-slate-300">
                  <span>{localDateTime(match.matchDateGmt, match.matchTimeGmt)}</span>
                  <span>
                    {match.teamScore > match.opponentScore
                      ? "Win"
                      : match.teamScore < match.opponentScore
                        ? "Loss"
                        : "Draw"}
                  </span>
                </CardContent>
              </Card>
            );
          })}
        </div>
      ) : (
        <p className="rounded-md border p-8 text-center text-sm text-slate-300">
          No completed matches found.
        </p>
      )}
    </section>
  );
}
