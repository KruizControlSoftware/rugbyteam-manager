import { useDashboardRevision } from "./DashboardRefresh";
import { assertServiceResult, readDailyCache, writeManagerCache } from "@/lib/manager-data";
import { useRecovery } from "@/components/RecoveryProvider";
import { BotAvatar, TeamName } from "./BotAvatar";
import { localDateTime } from "@/lib/local-time";
import { useEffect, useMemo, useState } from "react";
import { z } from "zod";
import { loadAmplifyDataClient } from "@/lib/load-amplify-data-client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

const matchHistorySchema = z.array(
  z.object({
    id: z.string(),
    seasonMonth: z.string(),
    competitionType: z.string(),
    division: z.number().optional(),
    cupLevel: z.number().optional(),
    cupRound: z.number().optional(),
    matchDateGmt: z.string(),
    matchTimeGmt: z.string(),
    teamName: z.string(),
    opponentTeamName: z.string(),
    teamScore: z.number().int(),
    opponentScore: z.number().int(),
    opponentIsBot: z.boolean(),
  }),
);
type HistoryMatch = z.infer<typeof matchHistorySchema>[number];

function parseHistory(value: unknown): Array<HistoryMatch> {
  let payload = value;
  if (typeof payload === "string") {
    try {
      payload = JSON.parse(payload);
    } catch {
      return [];
    }
  }
  const parsed = matchHistorySchema.safeParse(payload);
  return parsed.success ? parsed.data : [];
}

function competitionLabel(match: HistoryMatch) {
  if (match.competitionType === "league") {
    return `League · Division ${match.division ?? "—"}`;
  }
  if (match.competitionType === "cup") {
    return `Cup · Division ${match.cupLevel ?? "—"}${match.cupRound ? ` · Round ${match.cupRound}` : ""}`;
  }
  return match.competitionType === "challenge" ? "Challenge" : "Friendly";
}

export function RecentMatchesView({ managerProfileId }: { managerProfileId: string }) {
  const [matches, setMatches] = useState<Array<HistoryMatch>>([]);
  const revision = useDashboardRevision();
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const recover = useRecovery();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const gmtDate = new Date().toISOString().slice(0, 10);
    const cacheKey = `rugbyteam:match-history:${managerProfileId}:v3:${gmtDate}`;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        let nextMatches = readDailyCache(
          `rugbyteam:match-history:${managerProfileId}:`,
          cacheKey,
          matchHistorySchema,
          revision > 0,
        );
        if (!nextMatches) {
          const client = await loadAmplifyDataClient();
          const { data, errors } = await client.queries.getManagerMatchHistory({
            managerProfileId,
          });
          assertServiceResult(errors, "Could not load recent matches.", !!data);
          nextMatches = parseHistory(data);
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
  }, [managerProfileId, recover, revision]);

  const visibleMatches = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    return matches.filter(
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
  }, [matches, search]);

  return (
    <section className="space-y-section" aria-label="Recent match results">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="text-xl font-semibold">Recent matches</h2>
          <p className="text-sm text-slate-300">
            Completed matches from the current and previous seasons.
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
