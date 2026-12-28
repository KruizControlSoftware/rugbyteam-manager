import { CriticalNotice, FloatingNotice } from "@/components/ui/notice";
import { assertServiceResult } from "@/lib/manager-data";
import { useDashboardRevision, useDashboardSave, useDashboardWrite } from "./DashboardRefresh";
import { useRecovery } from "@/components/RecoveryProvider";
import { BotAvatar, TeamName } from "./BotAvatar";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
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
import { OpponentRatingsSchema } from "@rugbyteam-manager/schemas";
import { OpponentName, PlayerTooltip } from "./SquadPlayerAttributes";
import { OpponentResults, ClaimedOpponentResults, opponentResultsSchema } from "./OpponentResults";

const teamsPayloadSchema = z.object({
  kind: z.literal("teams"),
  teams: z.array(z.object({ teamName: z.string(), ranking: z.number().int() })),
});
const previewPayloadSchema = z.object({
  kind: z.literal("preview"),
  previousResults: opponentResultsSchema.optional(),
  matchId: z.string().optional(),
  opponentTeamId: z.string().optional(),
  teamName: z.string(),
  division: z.number().int(),
  ranking: z.number().int().optional(),
  botControlled: z.boolean().optional(),
  lineup: z.array(
    z.object({
      name: z.string(),
      position: z.string(),
      lineupSlot: z.number().int(),
      ratings: OpponentRatingsSchema.optional(),
    }),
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
const recoveredChallengeSchema = claimPayloadSchema
  .required({ ranking: true, seed: true, status: true })
  .extend({ challengeDateGmt: z.string().min(1) });
const recoverySchema = z.union([z.object({ kind: z.literal("none") }), recoveredChallengeSchema]);
const challengeSchema = recoveredChallengeSchema.required({ matchId: true, opponentTeamId: true });
const friendlySchema = z.union([
  claimPayloadSchema.required({
    ranking: true,
    slot: true,
    seed: true,
    matchId: true,
    opponentTeamId: true,
    matchesRemaining: true,
    status: true,
  }),
  z.object({ kind: z.literal("limit"), matchesRemaining: z.literal(0) }),
  z.object({ kind: z.literal("stale"), expectedSlot: z.number().int().min(1).max(6) }),
]);
type TeamOption = z.infer<typeof teamsPayloadSchema>["teams"][number];
type TeamPreview = z.infer<typeof previewPayloadSchema>;
type SortMode = "name" | "ranking";
const PAGE_SIZE = 25;
const availabilitySchema = z.object({
  hasOtherHumans: z.boolean(),
  hasChallengeClaimToday: z.boolean(),
  hasChallengePlayedToday: z.boolean(),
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

export function OpponentLineupPlayer({ player }: { player: TeamPreview["lineup"][number] }) {
  const preview = player.ratings ? { name: player.name, ratings: player.ratings } : undefined;
  const classes =
    "grid w-full min-w-0 grid-cols-[2rem_minmax(0,1fr)_auto] items-center gap-2 rounded-md border border-slate-800 bg-slate-900 px-3 py-2 text-left text-sm";
  const content = (
    <>
      <span className="font-mono text-xs text-slate-500">
        {String(player.lineupSlot).padStart(2, "0")}
      </span>
      {preview ? (
        <OpponentName player={preview} compact />
      ) : (
        <span className="truncate">{player.name}</span>
      )}
      <span className="text-xs text-slate-400">{player.position}</span>
    </>
  );
  return preview ? (
    <PlayerTooltip player={preview}>
      <button
        type="button"
        className={`${classes} hover:border-slate-600 focus-visible:outline-sky-300`}
      >
        {content}
      </button>
    </PlayerTooltip>
  ) : (
    <div className={classes}>{content}</div>
  );
}

function parseResponse<T>(value: unknown, schema: z.ZodType<T>, message: string): T {
  let payload = value;
  if (typeof payload === "string") {
    try {
      payload = JSON.parse(payload);
    } catch (error) {
      throw new Error(message, { cause: error });
    }
  }
  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    throw new Error(message, { cause: parsed.error });
  }
  return parsed.data;
}

function challengePreview(claim: z.infer<typeof recoveredChallengeSchema>): OpponentPreview {
  return {
    kind: "preview",
    teamName: claim.teamName,
    division: claim.division,
    ranking: claim.ranking,
    botControlled: claim.botControlled,
    lineup: claim.lineup,
    challengeDateGmt: claim.challengeDateGmt,
    challengeSeed: claim.seed,
    challengeStatus: claim.status,
    matchId: claim.matchId,
    opponentTeamId: claim.opponentTeamId,
  };
}

export interface MatchOpponentFlowProps {
  managerProfileId: string;
  mode: OpponentMode;
  onCancel: () => void;
  onRefresh: () => void;
  onChallenge: (team: OpponentPreview) => void;
}

async function readPreview(managerProfileId: string, mode: OpponentMode, team: TeamOption) {
  const client = await loadAmplifyDataClient();
  const { data, errors } = await client.queries.getFriendlyMatchOptions({
    managerProfileId,
    mode,
    ranking: team.ranking,
    expectedTeamName: team.teamName,
  });
  assertServiceResult(errors, "Could not load team details.", !!data);
  const parsed = parseResponse(
    data,
    previewPayloadSchema,
    "The selected team details were invalid.",
  );
  return { ...parsed, ranking: team.ranking };
}

export function MatchOpponentFlow({
  managerProfileId,
  mode,
  onCancel,
  onRefresh,
  onChallenge,
}: MatchOpponentFlowProps) {
  const [teams, setTeams] = useState<Array<TeamOption>>([]);
  const [search, setSearch] = useState("");
  const [sortMode, setSortMode] = useState<SortMode>(mode === "challenge" ? "ranking" : "name");
  const [page, setPage] = useState(0);
  const [loadingTeams, setLoadingTeams] = useState(true);
  const [loadingRanking, setLoadingRanking] = useState<number | null>(null);
  const [preview, setPreview] = useState<OpponentPreview | null>(null);
  const { pending, busy, run } = useDashboardSave("match");
  const startingMatch = pending !== null;
  const [reopened] = useState(() => busy());
  const waiting = reopened && startingMatch;
  const revision = useDashboardRevision();
  const [openedAt] = useState(revision);
  useDashboardWrite(loadingRanking !== null);
  const currentPreview = useEffectEvent(() => preview);
  const recover = useRecovery();
  const [error, setError] = useState<string | null>(null);
  const isActiveRef = useRef(true);
  const [friendlyNextSlot, setFriendlyNextSlot] = useState<number | null>(null);

  useEffect(() => {
    isActiveRef.current = true;
    return () => {
      isActiveRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (waiting) {
      return;
    }
    let active = true;
    const resuming = revision !== openedAt || reopened;
    let checkClaim = mode === "challenge" && !resuming;
    const cachePrefix = `rugbyteam:${mode}-opponents:${managerProfileId}:`;
    async function loadTeams() {
      setLoadingTeams(true);
      setError(null);
      try {
        const selected = currentPreview();
        if (mode === "friendly" || resuming) {
          const client = await loadAmplifyDataClient();
          const { data, errors } = await client.queries.getMatchMenuAvailability({
            managerProfileId,
          });
          assertServiceResult(errors, "Could not check match availability.", !!data);
          const state = parseResponse(
            data,
            availabilitySchema,
            "Match availability response was invalid.",
          );
          if (!active) {
            return;
          }
          if (mode === "challenge") {
            if (state.hasChallengePlayedToday || state.hasChallengeClaimToday) {
              if (
                selected?.challengeStatus &&
                selected.challengeDateGmt === new Date().toISOString().slice(0, 10)
              ) {
                if (state.hasChallengePlayedToday) {
                  setPreview({ ...selected, challengeStatus: "played" });
                }
                return;
              }
              recover(new Error("Today's challenge was updated elsewhere."));
              return;
            }
          } else {
            if (!state.hasOtherHumans || state.friendlyMatchesRemaining === 0) {
              setTeams([]);
              setFriendlyNextSlot(null);
              setPreview(null);
              setError(
                !state.hasOtherHumans
                  ? "No friendly match is available for your team right now."
                  : "You have played all five friendly matches available this week.",
              );
              return;
            }
            setFriendlyNextSlot(6 - state.friendlyMatchesRemaining);
          }
        }
        // Recovering a claim can launch a match. Only do that on explicit entry.
        if (checkClaim) {
          const client = await loadAmplifyDataClient();
          if (!active) {
            return;
          }
          checkClaim = false;
          let listTeams = false;
          await run({
            key: "recover",
            policy: "reload",
            async write(current) {
              const { data, errors } = await client.mutations.claimDailyChallenge({
                managerProfileId,
                action: "recover",
              });
              assertServiceResult(errors, "Please reload to check today's challenge.", !!data);
              const recovered = parseResponse(
                data,
                recoverySchema,
                "Please reload to check today's challenge.",
              );
              if (!current()) {
                return;
              }
              if (recovered.kind === "claim") {
                if (active) {
                  setPreview(challengePreview(recovered));
                } else {
                  onRefresh();
                }
              } else {
                listTeams = true;
              }
            },
          });
          if (!active || !listTeams) {
            return;
          }
        }
        try {
          for (let index = localStorage.length - 1; index >= 0; index -= 1) {
            const key = localStorage.key(index);
            const previewPrefix = `rugbyteam:${mode}-preview:${managerProfileId}:`;
            if (key?.startsWith(cachePrefix) || key?.startsWith(previewPrefix)) {
              localStorage.removeItem(key);
            }
          }
        } catch {
          // Opponent availability is loaded fresh from the server on each open.
        }
        const client = await loadAmplifyDataClient();
        const { data, errors } = await client.queries.getFriendlyMatchOptions({
          managerProfileId,
          mode,
        });
        assertServiceResult(errors, "Could not load teams.", !!data);
        const parsed = parseResponse(
          data,
          teamsPayloadSchema,
          "The opponent list response was invalid.",
        );
        if (active) {
          setTeams(parsed.teams);
          if (selected && currentPreview() === selected) {
            if (
              selected.challengeStatus ||
              !parsed.teams.some(
                (team) => team.teamName === selected.teamName && team.ranking === selected.ranking,
              )
            ) {
              setPreview(null);
              return;
            }
            const updated = await readPreview(managerProfileId, mode, selected);
            if (active && currentPreview() === selected) {
              setPreview(updated);
            }
          }
        }
      } catch (error_) {
        if (active) {
          if (recover(error_, loadTeams)) {
            return;
          }
          setPreview(null);
          setTeams([]);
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
  }, [managerProfileId, mode, recover, revision, openedAt, reopened, waiting, run, onRefresh]);

  const visibleTeams = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    return teams
      .filter((team) => team.teamName.toLocaleLowerCase().includes(query))
      .sort((left, right) =>
        sortMode === "name"
          ? left.teamName.localeCompare(right.teamName)
          : (mode === "challenge" ? right.ranking - left.ranking : left.ranking - right.ranking) ||
            left.teamName.localeCompare(right.teamName),
      );
  }, [mode, search, sortMode, teams]);
  const pageCount = Math.max(1, Math.ceil(visibleTeams.length / PAGE_SIZE));
  if (page >= pageCount) {
    setPage(pageCount - 1);
  }
  const pageTeams = visibleTeams.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);

  async function selectTeam(team: TeamOption) {
    if (!isActiveRef.current) {
      return;
    }
    setLoadingRanking(team.ranking);
    setError(null);
    setPreview(null);
    try {
      const selected = await readPreview(managerProfileId, mode, team);
      if (isActiveRef.current) {
        setPreview(selected);
      }
    } catch (error_) {
      if (!isActiveRef.current || recover(error_, () => selectTeam(team))) {
        return;
      }
      setError(error_ instanceof Error ? error_.message : "Could not load team details.");
    } finally {
      setLoadingRanking(null);
    }
  }

  async function confirmOpponent() {
    if (!preview || busy()) {
      return;
    }
    setError(null);
    return run({
      key: "claim",
      policy: "reload",
      async write(current) {
        // Recheck opponent availability immediately before starting because an
        // opponent can enter a live match after the list was loaded.
        const client = await loadAmplifyDataClient();
        if (!current() || !isActiveRef.current) {
          return;
        }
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
        assertServiceResult(errors, "Please reload to verify the match.", !!data);
        if (!current()) {
          return;
        }
        if (!isActiveRef.current) {
          onRefresh();
          return;
        }
        if (mode === "challenge") {
          const parsed = parseResponse(
            data,
            challengeSchema,
            "Please reload to check the challenge.",
          );
          const opponent = challengePreview(parsed);
          if (parsed.ranking !== preview.ranking || parsed.teamName !== preview.teamName) {
            setPreview(opponent);
            setError(
              parsed.status === "played"
                ? `Today's challenge was already played against ${parsed.teamName}.`
                : `A challenge was already claimed today against ${parsed.teamName}. Review it and continue to play that same challenge.`,
            );
            return;
          }
          if (parsed.status === "played") {
            setPreview(opponent);
            setError("Today's challenge has already been played.");
            return;
          }
          onChallenge(opponent);
        } else {
          const parsed = parseResponse(
            data,
            friendlySchema,
            "Please reload to check the friendly match.",
          );
          if (parsed.kind === "limit") {
            setFriendlyNextSlot(6);
            setError("You have played all five friendly matches available this week.");
            return;
          }
          if (parsed.kind === "stale") {
            setFriendlyNextSlot(parsed.expectedSlot);
            throw new Error(
              "Your weekly friendly-match list changed. Please select the team again.",
            );
          }
          setFriendlyNextSlot(6 - parsed.matchesRemaining);
          if (parsed.ranking !== preview.ranking || parsed.teamName !== preview.teamName) {
            setPreview({ ...parsed, kind: "preview", ranking: parsed.ranking });
            setError(
              "The friendly-match retry returned a different opponent. Review it and try again.",
            );
            return;
          }
          if (parsed.status === "played") {
            setError(
              "This weekly friendly-match slot was already played. Select the next available slot.",
            );
            return;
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
      },
      failure(error) {
        setError(error instanceof Error ? error.message : "Could not verify this team.");
      },
    });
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
      <DialogContent className="flex h-[100dvh] max-h-[100dvh] w-screen max-w-none flex-col gap-0 overflow-hidden rounded-none border-slate-700 bg-slate-950 p-0 text-slate-100 sm:h-[min(90dvh,52rem)] sm:max-h-[90dvh] sm:w-[calc(100%-2rem)] sm:max-w-[58rem] sm:rounded-xl">
        {error && !preview && !teams.length && !loadingTeams ? (
          <CriticalNotice message={error} />
        ) : (
          error && <FloatingNotice message={error} onDismiss={() => setError(null)} />
        )}
        {preview ? (
          <>
            <DialogHeader className="shrink-0 border-b border-slate-800 p-4 pr-14 sm:p-6">
              <DialogTitle className="text-xl">
                <TeamName name={preview.teamName} bot={preview.botControlled} />
                {preview.botControlled && <BotAvatar />}
              </DialogTitle>
              <DialogDescription className="text-slate-400">
                Division {preview.division}
                {preview.botControlled && " · Bot-controlled while deletion is pending"}
                {preview.challengeStatus === "claimed" && " · Challenge in progress"}
                {preview.challengeStatus === "played" && " · Challenge completed today"}
              </DialogDescription>
            </DialogHeader>
            <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-section pb-4 sm:px-6 sm:pb-6">
              {preview.matchId ? (
                <ClaimedOpponentResults
                  key={preview.matchId}
                  managerProfileId={managerProfileId}
                  mode={mode}
                  matchId={preview.matchId}
                />
              ) : (
                <OpponentResults key={preview.ranking} results={preview.previousResults} />
              )}
              <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
                <h3 className="font-semibold">Team lineup</h3>
                {preview.lineup.length > 0 && (
                  <p className="text-xs text-slate-400">
                    {preview.lineup.filter((member) => member.lineupSlot <= 15).length} starters ·{" "}
                    {preview.lineup.filter((member) => member.lineupSlot > 15).length} replacements
                  </p>
                )}
              </div>
              {preview.lineup.length ? (
                <ol className="grid gap-1.5 sm:grid-cols-2">
                  {preview.lineup.map((player) => (
                    <li key={player.lineupSlot} className="min-w-0">
                      <OpponentLineupPlayer player={player} />
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="rounded border border-slate-800 p-4 text-sm text-slate-400">
                  The team lineup is not available.
                </p>
              )}
            </div>
            <DialogFooter className="shrink-0 border-t border-slate-800 p-4 sm:p-6">
              <Button
                aria-description="Close this team’s preview and return to the list of available opponents."
                variant="outline"
                disabled={startingMatch}
                onClick={() => setPreview(null)}
              >
                Cancel
              </Button>
              <Button
                aria-description={
                  preview.challengeStatus === "played"
                    ? "You’ve already completed your Challenge match for today."
                    : preview.challengeStatus === "claimed"
                      ? "Return to the Challenge match already in progress against this team."
                      : mode === "challenge"
                        ? "Start a Challenge match against this team. If you win, your clubs swap places in the global ranking."
                        : "Start a friendly match against this team. The result won’t affect your Championship standings or global ranking."
                }
                disabled={loadingTeams || startingMatch || preview.challengeStatus === "played"}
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
                  ? "Choose one of the five closest available teams ranked above you."
                  : "Choose a human-managed team to view its profile and lineup."}
              </DialogDescription>
            </DialogHeader>
            <div className="flex shrink-0 flex-col gap-3 px-4 pt-section pb-4 sm:flex-row sm:items-center sm:px-6 sm:pb-6">
              <Input
                aria-description="Enter all or part of a team’s name to filter the list of available opponents."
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
                  aria-description="Sort available opponents by team name or global rank."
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
            <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4 sm:px-6">
              {loadingTeams ? (
                <p className="py-10 text-center text-sm text-slate-400">Loading teams…</p>
              ) : pageTeams.length ? (
                <ul className="divide-y divide-slate-800 rounded-md border border-slate-800">
                  {pageTeams.map((team) => (
                    <li key={team.ranking}>
                      <button
                        aria-description="Preview this team’s lineup and previous results before deciding whether to play."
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
                  aria-description="Show the previous page of available opponents."
                  variant="outline"
                  disabled={page === 0}
                  onClick={() => setPage((value) => Math.max(0, value - 1))}
                >
                  Previous
                </Button>
                <Button
                  aria-description="Show the next page of available opponents."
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
