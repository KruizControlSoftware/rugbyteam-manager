import { useEffect, useMemo, useRef, useState } from "react";
import { z } from "zod";
import { loadAmplifyDataClient } from "@/lib/load-amplify-data-client";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

const teamsPayloadSchema = z.object({
  kind: z.literal("teams"),
  teams: z.array(z.object({ teamName: z.string(), ranking: z.number().int() })),
});
const previewPayloadSchema = z.object({
  kind: z.literal("preview"),
  matchId: z.string().optional(),
  opponentTeamId: z.string().optional(),
  teamName: z.string(),
  division: z.number().int(),
  ranking: z.number().int().optional(),
  botControlled: z.boolean().optional(),
  lineup: z.array(
    z.object({ name: z.string(), position: z.string(), lineupSlot: z.number().int() }),
  ),
});
const claimPayloadSchema = previewPayloadSchema.extend({
  kind: z.literal("claim"),
  slot: z.number().int().min(1).max(5).optional(),
  ranking: z.number().int().optional(),
  challengeDateGmt: z.string().optional(),
  seed: z.number().int().optional(),
  alreadyClaimed: z.boolean(),
  status: z.enum(["claimed", "played"]).optional(),
  matchesRemaining: z.number().int().min(0).max(5).optional(),
});
const teamsResponseSchema = z.union([
  z.object({ kind: z.literal("none") }),
  z.object({ kind: z.literal("completed"), challengeDateGmt: z.string() }),
  z.object({ kind: z.literal("expired"), challengeDateGmt: z.string() }),
  teamsPayloadSchema,
  previewPayloadSchema,
  claimPayloadSchema,
  z.object({ kind: z.literal("limit"), matchesRemaining: z.literal(0) }),
  z.object({ kind: z.literal("stale"), expectedSlot: z.number().int().min(1).max(6) }),
]);
type TeamOption = z.infer<typeof teamsPayloadSchema>["teams"][number];
type TeamPreview = z.infer<typeof previewPayloadSchema>;
type SortMode = "name" | "ranking";
const PAGE_SIZE = 25;
const friendlyAvailabilitySchema = z.object({
  friendlyMatchesRemaining: z.number().int().min(0).max(5),
});

export type OpponentPreview = TeamPreview & {
  ranking: number;
  challengeDateGmt?: string;
  challengeSeed?: number;
  challengeStatus?: "claimed" | "played";
  friendlyMatchSlot?: number;
  friendlyMatchesRemaining?: number;
};
export type OpponentMode = "friendly" | "challenge";

function parseResponse(value: unknown) {
  let payload = value;
  if (typeof payload === "string") {
    try {
      payload = JSON.parse(payload);
    } catch {
      return null;
    }
  }
  const parsed = teamsResponseSchema.safeParse(payload);
  return parsed.success ? parsed.data : null;
}

export interface MatchOpponentFlowProps {
  managerProfileId: string;
  mode: OpponentMode;
  onCancel: () => void;
  onChallenge: (team: OpponentPreview) => void;
}

export function MatchOpponentFlow({
  managerProfileId,
  mode,
  onCancel,
  onChallenge,
}: MatchOpponentFlowProps) {
  const [teams, setTeams] = useState<Array<TeamOption>>([]);
  const [search, setSearch] = useState("");
  const [sortMode, setSortMode] = useState<SortMode>("name");
  const [page, setPage] = useState(0);
  const [loadingTeams, setLoadingTeams] = useState(true);
  const [loadingRanking, setLoadingRanking] = useState<number | null>(null);
  const [preview, setPreview] = useState<OpponentPreview | null>(null);
  const [startingMatch, setStartingMatch] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const startInProgressRef = useRef(false);
  const isActiveRef = useRef(true);
  const [friendlyNextSlot, setFriendlyNextSlot] = useState<number | null>(null);

  useEffect(() => {
    isActiveRef.current = true;
    return () => {
      isActiveRef.current = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    const gmtDate = new Date().toISOString().slice(0, 10);
    const cachePrefix = `rugbyteam:${mode}-opponents:${managerProfileId}:`;
    const cacheKey = `${cachePrefix}${gmtDate}`;
    async function loadTeams() {
      setLoadingTeams(true);
      setError(null);
      try {
        if (mode === "friendly") {
          const client = await loadAmplifyDataClient();
          const { data, errors } = await client.queries.getMatchMenuAvailability({
            managerProfileId,
          });
          if (errors?.length || !data) {
            throw new Error(errors?.[0]?.message ?? "Could not check the friendly-match limit.");
          }
          let availabilityValue: unknown = data;
          if (typeof availabilityValue === "string") {
            try {
              availabilityValue = JSON.parse(availabilityValue) as unknown;
            } catch {
              throw new Error("Friendly-match availability response was invalid.");
            }
          }
          const availability = friendlyAvailabilitySchema.safeParse(availabilityValue);
          if (!availability.success) {
            throw new Error("Friendly-match availability response was invalid.");
          }
          const nextSlot = 6 - availability.data.friendlyMatchesRemaining;
          if (active) {
            setFriendlyNextSlot(nextSlot);
          }
          if (availability.data.friendlyMatchesRemaining === 0) {
            if (active) {
              setError("You have played all five friendly matches available this week.");
            }
            return;
          }
        }
        if (mode === "challenge") {
          const client = await loadAmplifyDataClient();
          const { data, errors } = await client.mutations.claimDailyChallenge({
            managerProfileId,
            action: "recover",
          });
          if (errors?.length || !data) {
            throw new Error(errors?.[0]?.message ?? "Could not check today's challenge.");
          }
          const recovered = parseResponse(data);
          if (recovered?.kind === "claim") {
            if (
              typeof recovered.ranking !== "number" ||
              !recovered.challengeDateGmt ||
              typeof recovered.seed !== "number" ||
              !recovered.status
            ) {
              throw new Error("Today's challenge claim response was invalid.");
            }
            if (active) {
              setPreview({
                kind: "preview",
                teamName: recovered.teamName,
                division: recovered.division,
                ranking: recovered.ranking,
                botControlled: recovered.botControlled,
                lineup: recovered.lineup,
                challengeDateGmt: recovered.challengeDateGmt,
                challengeSeed: recovered.seed,
                challengeStatus: recovered.status,
              });
            }
            return;
          }
          if (!recovered || recovered.kind !== "none") {
            throw new Error("Today's challenge claim response was invalid.");
          }
        }
        try {
          for (let index = localStorage.length - 1; index >= 0; index -= 1) {
            const key = localStorage.key(index);
            const isOldListCache = key?.startsWith(cachePrefix) && key !== cacheKey;
            const previewPrefix = `rugbyteam:${mode}-preview:${managerProfileId}:`;
            const isOldPreviewCache =
              key?.startsWith(previewPrefix) && !key.includes(`:${gmtDate}:`);
            if (key !== null && (isOldListCache || isOldPreviewCache)) {
              localStorage.removeItem(key);
            }
          }
          const cached = localStorage.getItem(cacheKey);
          if (cached) {
            const parsed = parseResponse(cached);
            if (parsed?.kind === "teams") {
              if (active) {
                setTeams(parsed.teams);
              }
              return;
            }
            localStorage.removeItem(cacheKey);
          }
        } catch {
          // Use the live result if browser storage is unavailable.
        }
        const client = await loadAmplifyDataClient();
        const { data, errors } = await client.queries.getFriendlyMatchOptions({
          managerProfileId,
          mode,
        });
        if (errors?.length || !data) {
          throw new Error(errors?.[0]?.message ?? "Could not load teams.");
        }
        const parsed = parseResponse(data);
        if (!parsed || parsed.kind !== "teams") {
          throw new Error("The opponent list response was invalid.");
        }
        if (active) {
          setTeams(parsed.teams);
        }
        try {
          localStorage.setItem(cacheKey, JSON.stringify(parsed));
        } catch {
          // The view remains usable without local caching.
        }
      } catch (error_) {
        if (active) {
          setError(error_ instanceof Error ? error_.message : "Could not load teams.");
        }
      } finally {
        if (active) {
          setLoadingTeams(false);
        }
      }
    }
    void loadTeams();
    return () => {
      active = false;
    };
  }, [managerProfileId, mode]);

  const visibleTeams = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    return teams
      .filter((team) => team.teamName.toLocaleLowerCase().includes(query))
      .sort((left, right) =>
        sortMode === "name"
          ? left.teamName.localeCompare(right.teamName)
          : left.ranking - right.ranking || left.teamName.localeCompare(right.teamName),
      );
  }, [search, sortMode, teams]);
  const pageCount = Math.max(1, Math.ceil(visibleTeams.length / PAGE_SIZE));
  const pageTeams = visibleTeams.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);

  async function selectTeam(team: TeamOption) {
    setLoadingRanking(team.ranking);
    setError(null);
    const gmtDate = new Date().toISOString().slice(0, 10);
    const cacheKey = `rugbyteam:${mode}-preview:${managerProfileId}:${gmtDate}:${team.ranking}:${encodeURIComponent(team.teamName)}`;
    try {
      try {
        const cached = localStorage.getItem(cacheKey);
        if (cached) {
          const parsed = parseResponse(cached);
          if (
            parsed?.kind === "preview" &&
            parsed.ranking === team.ranking &&
            parsed.teamName === team.teamName
          ) {
            setPreview({ ...parsed, ranking: team.ranking });
            return;
          }
          localStorage.removeItem(cacheKey);
        }
      } catch {
        // Continue with the server lookup when browser storage is unavailable.
      }
      const client = await loadAmplifyDataClient();
      const { data, errors } = await client.queries.getFriendlyMatchOptions({
        managerProfileId,
        mode,
        ranking: team.ranking,
        expectedTeamName: team.teamName,
      });
      if (errors?.length || !data) {
        throw new Error(errors?.[0]?.message ?? "Could not load team details.");
      }
      const parsed = parseResponse(data);
      if (!parsed || parsed.kind !== "preview") {
        throw new Error("The selected team details were invalid.");
      }
      setPreview({ ...parsed, ranking: team.ranking });
      try {
        localStorage.setItem(cacheKey, JSON.stringify({ ...parsed, ranking: team.ranking }));
      } catch {
        // The preview remains usable without local caching.
      }
    } catch (error_) {
      setError(error_ instanceof Error ? error_.message : "Could not load team details.");
    } finally {
      setLoadingRanking(null);
    }
  }

  async function confirmOpponent() {
    if (!preview || startInProgressRef.current) {
      return;
    }
    startInProgressRef.current = true;
    setStartingMatch(true);
    setError(null);
    try {
      // Recheck the ranking and profile immediately before starting. The daily
      // preview cache is only a display optimization and may be stale.
      const client = await loadAmplifyDataClient();
      const { data, errors } =
        mode === "challenge"
          ? await client.mutations.claimDailyChallenge({
              managerProfileId,
              action: "claim",
              ranking: preview.ranking,
              expectedTeamName: preview.teamName,
            })
          : await client.mutations.claimFriendlyMatch({
              managerProfileId,
              action: "claim",
              slot: friendlyNextSlot ?? 1,
              ranking: preview.ranking,
              expectedTeamName: preview.teamName,
            });
      if (errors?.length || !data) {
        throw new Error(errors?.[0]?.message ?? "Could not verify this team. Please try again.");
      }
      if (!isActiveRef.current) {
        return;
      }
      const parsed = parseResponse(data);
      if (!parsed) {
        throw new Error("The selected team details were invalid. Please try again.");
      }
      if (mode === "challenge") {
        if (
          parsed.kind !== "claim" ||
          typeof parsed.ranking !== "number" ||
          !parsed.challengeDateGmt ||
          typeof parsed.seed !== "number" ||
          typeof parsed.matchId !== "string" ||
          typeof parsed.opponentTeamId !== "string" ||
          !parsed.status
        ) {
          throw new Error("The daily challenge claim response was invalid. Please try again.");
        }
        if (parsed.ranking !== preview.ranking || parsed.teamName !== preview.teamName) {
          setPreview({
            kind: "preview",
            teamName: parsed.teamName,
            division: parsed.division,
            ranking: parsed.ranking,
            botControlled: parsed.botControlled,
            lineup: parsed.lineup,
            challengeDateGmt: parsed.challengeDateGmt,
            challengeSeed: parsed.seed,
            challengeStatus: parsed.status,
            matchId: parsed.matchId,
            opponentTeamId: parsed.opponentTeamId,
          });
          setError(
            parsed.status === "played"
              ? `Today's challenge was already played against ${parsed.teamName}.`
              : `A challenge was already claimed today against ${parsed.teamName}. Review it and continue to play that same challenge.`,
          );
          return;
        }
        if (parsed.status === "played") {
          setPreview({
            kind: "preview",
            teamName: parsed.teamName,
            division: parsed.division,
            ranking: parsed.ranking,
            botControlled: parsed.botControlled,
            lineup: parsed.lineup,
            challengeDateGmt: parsed.challengeDateGmt,
            challengeSeed: parsed.seed,
            challengeStatus: parsed.status,
            matchId: parsed.matchId,
            opponentTeamId: parsed.opponentTeamId,
          });
          setError("Today's challenge has already been played.");
          return;
        }
        onChallenge({
          kind: "preview",
          teamName: parsed.teamName,
          division: parsed.division,
          ranking: parsed.ranking,
          botControlled: parsed.botControlled,
          lineup: parsed.lineup,
          challengeDateGmt: parsed.challengeDateGmt,
          challengeSeed: parsed.seed,
          challengeStatus: parsed.status,
          matchId: parsed.matchId,
          opponentTeamId: parsed.opponentTeamId,
        });
      } else {
        if (parsed.kind === "limit") {
          setFriendlyNextSlot(6);
          throw new Error("You have played all five friendly matches available this week.");
        }
        if (parsed.kind === "stale") {
          setFriendlyNextSlot(parsed.expectedSlot);
          throw new Error("Your weekly friendly-match list changed. Please select the team again.");
        }
        if (
          parsed.kind !== "claim" ||
          typeof parsed.ranking !== "number" ||
          typeof parsed.slot !== "number" ||
          typeof parsed.seed !== "number" ||
          typeof parsed.matchId !== "string" ||
          typeof parsed.opponentTeamId !== "string" ||
          typeof parsed.matchesRemaining !== "number" ||
          !parsed.status
        ) {
          throw new Error("The selected team details were invalid. Please try again.");
        }
        setFriendlyNextSlot(6 - parsed.matchesRemaining);
        if (parsed.ranking !== preview.ranking || parsed.teamName !== preview.teamName) {
          setPreview({ ...parsed, kind: "preview", ranking: parsed.ranking });
          throw new Error(
            "The friendly-match retry returned a different opponent. Review it and try again.",
          );
        }
        if (parsed.status === "played") {
          throw new Error(
            "This weekly friendly-match slot was already played. Select the next available slot.",
          );
        }
        onChallenge({
          ...parsed,
          kind: "preview",
          ranking: preview.ranking,
          challengeSeed: parsed.seed,
          friendlyMatchSlot: parsed.slot,
          friendlyMatchesRemaining: parsed.matchesRemaining,
          matchId: parsed.matchId,
          opponentTeamId: parsed.opponentTeamId,
        });
      }
    } catch (error_) {
      if (isActiveRef.current) {
        setError(error_ instanceof Error ? error_.message : "Could not verify this team.");
      }
    } finally {
      startInProgressRef.current = false;
      if (isActiveRef.current) {
        setStartingMatch(false);
      }
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          isActiveRef.current = false;
          onCancel();
        }
      }}
    >
      <DialogContent className="flex h-[100dvh] max-h-[100dvh] w-screen max-w-none flex-col gap-0 overflow-hidden rounded-none border-slate-700 bg-slate-950 p-0 text-slate-100 sm:h-[min(90dvh,52rem)] sm:max-h-[90dvh] sm:w-[min(100%-2rem,58rem)] sm:rounded-xl">
        {preview ? (
          <>
            <DialogHeader className="shrink-0 border-b border-slate-800 p-4 pr-14 sm:p-6">
              <DialogTitle className="text-xl">{preview.teamName}</DialogTitle>
              <DialogDescription className="text-slate-400">
                Division {preview.division}
                {preview.botControlled && " · Bot-controlled while deletion is pending"}
                {preview.challengeStatus === "claimed" && " · Challenge in progress"}
                {preview.challengeStatus === "played" && " · Challenge completed today"}
              </DialogDescription>
            </DialogHeader>
            <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
              <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
                <h3 className="font-semibold">Team lineup</h3>
                <p className="text-xs text-slate-400">15 starters · 10 replacements</p>
              </div>
              {preview.lineup.length ? (
                <ol className="grid gap-1.5 sm:grid-cols-2">
                  {preview.lineup.map((player) => (
                    <li
                      key={player.lineupSlot}
                      className="grid grid-cols-[2rem_minmax(0,1fr)_auto] items-center gap-2 rounded-md border border-slate-800 bg-slate-900 px-3 py-2 text-sm"
                    >
                      <span className="font-mono text-xs text-slate-500">
                        {String(player.lineupSlot).padStart(2, "0")}
                      </span>
                      <span className="truncate font-medium">{player.name}</span>
                      <span className="text-xs text-slate-400">{player.position}</span>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="rounded border border-slate-800 p-4 text-sm text-slate-400">
                  The team lineup is not available.
                </p>
              )}
            </div>
            {error && (
              <p role="alert" className="px-4 pb-2 text-sm text-red-400 sm:px-6">
                {error}
              </p>
            )}
            <DialogFooter className="shrink-0 border-t border-slate-800 p-4 sm:p-6">
              <Button variant="outline" onClick={() => setPreview(null)}>
                Cancel
              </Button>
              <Button
                disabled={startingMatch || preview.challengeStatus === "played"}
                onClick={() => void confirmOpponent()}
              >
                {startingMatch
                  ? "Verifying…"
                  : preview.challengeStatus === "claimed"
                    ? "Resume Challenge"
                    : preview.challengeStatus === "played"
                      ? "Already Played"
                      : "Challenge"}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader className="shrink-0 border-b border-slate-800 p-4 pr-14 sm:p-6">
              <DialogTitle className="text-xl">
                {mode === "challenge" ? "Challenge Match" : "Friendly Match"}
              </DialogTitle>
              <DialogDescription className="text-slate-400">
                {mode === "challenge"
                  ? "Choose one of the first five higher-ranked human teams."
                  : "Choose a human-managed team to view its profile and lineup."}
              </DialogDescription>
            </DialogHeader>
            <div className="flex shrink-0 flex-col gap-3 p-4 sm:flex-row sm:items-center sm:p-6">
              <Input
                aria-label="Search team names"
                placeholder="Search team names"
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value);
                  setPage(0);
                }}
              />
              <label className="flex shrink-0 items-center gap-2 text-sm text-slate-300">
                Sort by
                <select
                  aria-label="Sort teams by"
                  className="h-10 rounded-md border border-slate-700 bg-slate-900 px-3"
                  value={sortMode}
                  onChange={(event) => {
                    const value = event.target.value;
                    if (value === "name" || value === "ranking") {
                      setSortMode(value);
                    }
                    setPage(0);
                  }}
                >
                  <option value="name">Team name</option>
                  <option value="ranking">Ranking</option>
                </select>
              </label>
            </div>
            {error && (
              <p role="alert" className="px-4 pb-2 text-sm text-red-400 sm:px-6">
                {error}
              </p>
            )}
            <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4 sm:px-6">
              {loadingTeams ? (
                <p className="py-10 text-center text-sm text-slate-400">Loading teams…</p>
              ) : pageTeams.length ? (
                <ul className="divide-y divide-slate-800 rounded-md border border-slate-800">
                  {pageTeams.map((team) => (
                    <li key={team.ranking}>
                      <button
                        type="button"
                        className="flex min-h-12 w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-slate-900 disabled:opacity-50"
                        disabled={loadingRanking !== null}
                        onClick={() => void selectTeam(team)}
                      >
                        <span className="truncate font-medium">{team.teamName}</span>
                        {loadingRanking === team.ranking ? (
                          <span className="text-xs text-slate-400">Loading…</span>
                        ) : (
                          <span aria-hidden="true" className="text-slate-500">
                            ›
                          </span>
                        )}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="rounded-md border border-slate-800 p-8 text-center text-sm text-slate-400">
                  No teams match this search.
                </p>
              )}
            </div>
            <DialogFooter className="shrink-0 items-center justify-between border-t border-slate-800 p-4 sm:p-6">
              <span className="text-xs text-slate-400">
                Page {page + 1} of {pageCount}
              </span>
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
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
