import { CriticalNotice, FloatingNotice } from "@/components/ui/notice";
import { assertServiceResult } from "@/lib/manager-data";
import type { ClaimedOpponent } from "@/lib/fixture-kickoff";
import { friendlyOutcome, nextFriendlySlot, WEEKLY_FRIENDLIES } from "@/lib/friendly-slots";
import {
  useDashboardRead,
  useDashboardRevision,
  useDashboardSave,
  useDashboardWrite,
} from "./DashboardRefresh";
import { useRecovery } from "@/components/RecoveryProvider";
import { BotAvatar, TeamName } from "./BotAvatar";
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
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

const teamOptionSchema = z.object({
  teamName: z.string(),
  ranking: z.int().positive(),
  opponentRef: z.string().min(1),
});
const teamsPayloadSchema = z.object({
  kind: z.literal("teams"),
  teams: z.array(teamOptionSchema),
});
const friendlyPageSchema = teamsPayloadSchema
  .extend({
    teams: teamsPayloadSchema.shape.teams.max(25),
    page: z.int().nonnegative(),
    pageCount: z.int().positive(),
    friendlyMatchesRemaining: z.int().min(0).max(WEEKLY_FRIENDLIES),
    friendlySlotsInvalid: z.boolean().optional(),
  })
  .refine((value) => value.page < value.pageCount);
const previewPayloadSchema = teamOptionSchema.extend({
  kind: z.literal("preview"),
  previousResults: opponentResultsSchema.optional(),
  matchId: z.string().optional(),
  opponentTeamId: z.string().optional(),
  division: z.number().int(),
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
const friendlyLimitSchema = z.object({ kind: z.literal("limit"), matchesRemaining: z.literal(0) });
const friendlyPreviewSchema = z.discriminatedUnion("kind", [
  previewPayloadSchema,
  friendlyLimitSchema,
]);
const claimPayloadSchema = previewPayloadSchema.extend({
  kind: z.literal("claim"),
  liveStartedAtIso: z.string().optional(),
  slot: z.int().min(1).max(WEEKLY_FRIENDLIES).optional(),
  challengeDateGmt: z.string().optional(),
  seed: z.number().int().optional(),
  alreadyClaimed: z.boolean(),
  status: z.enum(["claimed", "played"]).optional(),
  matchesRemaining: z.int().min(0).max(WEEKLY_FRIENDLIES).optional(),
});
const recoveredChallengeSchema = claimPayloadSchema
  .required({ seed: true, status: true })
  .extend({ challengeDateGmt: z.string().min(1) });
const recoverySchema = z.union([z.object({ kind: z.literal("none") }), recoveredChallengeSchema]);
const challengeSchema = recoveredChallengeSchema.required({ matchId: true, opponentTeamId: true });
const friendlySchema = z.union([
  claimPayloadSchema.required({
    slot: true,
    seed: true,
    matchId: true,
    opponentTeamId: true,
    matchesRemaining: true,
    status: true,
  }),
  friendlyLimitSchema,
  z.object({ kind: z.literal("stale"), expectedSlot: z.int().min(1).max(WEEKLY_FRIENDLIES) }),
]);
type TeamOption = z.infer<typeof teamOptionSchema>;
type TeamPreview = z.infer<typeof previewPayloadSchema>;
type SortMode = "name" | "ranking";

const availabilitySchema = z.object({
  hasOtherHumans: z.boolean(),
  hasChallengeClaimToday: z.boolean(),
  hasChallengePlayedToday: z.boolean(),
  friendlyMatchesRemaining: z.int().min(0).max(WEEKLY_FRIENDLIES),
});

export type OpponentPreview = TeamPreview & {
  challengeDateGmt?: string;
  challengeStatus?: "claimed" | "played";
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
        className={`${classes} font-sans hover:border-slate-600 focus-visible:outline-sky-300`}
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
    opponentRef: claim.opponentRef,
    division: claim.division,
    ranking: claim.ranking,
    botControlled: claim.botControlled,
    lineup: claim.lineup,
    challengeDateGmt: claim.challengeDateGmt,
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
  onFriendlyRemaining: (remaining: number) => void;
  onChallenge: (claim: ClaimedOpponent) => void;
}

function selection(team: TeamOption) {
  return {
    ranking: team.ranking,
    expectedTeamName: team.teamName,
    expectedOpponentRef: team.opponentRef,
  };
}

function sameSelection(a: TeamOption, b: TeamOption) {
  return a.opponentRef === b.opponentRef && a.ranking === b.ranking && a.teamName === b.teamName;
}

function checkSelection(expected: TeamOption, actual: TeamOption) {
  if (!sameSelection(expected, actual)) {
    throw new Error(
      "The team ranking changed. Please reload the opponent list and review your selection.",
    );
  }
}

export async function readPreview(managerProfileId: string, mode: OpponentMode, team: TeamOption) {
  const client = await loadAmplifyDataClient();
  const { data, errors } = await client.queries.getFriendlyMatchOptions({
    managerProfileId,
    mode,
    ...selection(team),
  });
  assertServiceResult(errors, "Could not load team details.", !!data);
  const parsed = parseResponse(
    data,
    mode === "friendly" ? friendlyPreviewSchema : previewPayloadSchema,
    "Please reload to verify the selected opponent.",
  );
  if (parsed.kind === "limit") {
    return null;
  }
  checkSelection(team, parsed);
  return parsed;
}

export function MatchOpponentFlow({
  managerProfileId,
  mode,
  onCancel,
  onRefresh,
  onFriendlyRemaining,
  onChallenge,
}: MatchOpponentFlowProps) {
  const [teams, setTeams] = useState<Array<TeamOption>>([]);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState<{ search: string; page: number; sortBy: SortMode }>({
    search: "",
    page: 0,
    sortBy: mode === "challenge" ? "ranking" : "name",
  });
  const sortMode = query.sortBy;
  const friendlyQuery = mode === "friendly" ? query : null;
  const filter = search.trim().toLowerCase();
  const searching = friendlyQuery !== null && filter !== query.search;
  const [{ page, pageCount }, setPagination] = useState({ page: 0, pageCount: 1 });
  const directoryVisit = useRef<{ managerProfileId: string; revision: number } | null>(null);
  const beginRead = useDashboardRead();
  useEffect(() => {
    if (!searching) {
      return;
    }
    const timer = window.setTimeout(() => {
      setQuery((previous) => ({ ...previous, search: filter, page: 0 }));
    }, 300);
    return () => window.clearTimeout(timer);
  }, [filter, searching]);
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
  const [friendlyRemaining, setFriendlyRemaining] = useState<number | null>(null);
  const friendlyNextSlot = nextFriendlySlot(friendlyRemaining);
  const exhausted = mode === "friendly" && friendlyRemaining === 0;
  const closeExhaustedPreview = useCallback(() => {
    setPreview(null);
    setTeams([]);
    setPagination({ page: 0, pageCount: 1 });
    setFriendlyRemaining(0);
    onFriendlyRemaining(0);
  }, [onFriendlyRemaining]);
  const showPreview = useCallback(
    (team: TeamPreview | null) => {
      if (team) {
        setPreview(team);
      } else {
        closeExhaustedPreview();
      }
    },
    [closeExhaustedPreview],
  );

  useEffect(() => {
    isActiveRef.current = true;
    return () => {
      isActiveRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (waiting || searching) {
      return;
    }
    let active = true;
    const resuming = revision !== openedAt || reopened;
    let checkClaim = mode === "challenge" && !resuming;
    const cachePrefix = `rugbyteam:${mode}-opponents:${managerProfileId}:`;
    async function loadTeams(retrying = false) {
      const current = beginRead(() => active, retrying);
      if (!current()) {
        return;
      }
      const reuseDirectory =
        !retrying &&
        directoryVisit.current?.managerProfileId === managerProfileId &&
        directoryVisit.current.revision === revision;
      setLoadingTeams(true);
      setError(null);
      try {
        const selected = currentPreview();
        if (mode === "challenge" && resuming) {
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
          if (!current()) {
            return;
          }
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
          if (!current() || !listTeams) {
            return;
          }
        }
        if (!reuseDirectory) {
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
        }
        const client = await loadAmplifyDataClient();
        if (!current()) {
          return;
        }
        const { data, errors } = await client.queries.getFriendlyMatchOptions({
          managerProfileId,
          mode,
          ...(friendlyQuery && { ...friendlyQuery, reuseDirectory }),
        });
        assertServiceResult(errors, "Could not load teams.", !!data);
        if (!current()) {
          return;
        }
        const invalid = "Please reload to verify the opponent list.";
        const parsed = friendlyQuery ? parseResponse(data, friendlyPageSchema, invalid) : null;
        const options = parsed?.teams ?? parseResponse(data, teamsPayloadSchema, invalid).teams;
        if (parsed) {
          directoryVisit.current = { managerProfileId, revision };
          if (parsed.friendlySlotsInvalid) {
            setFriendlyRemaining(null);
            setTeams([]);
            setPreview(null);
            setPagination({ page: 0, pageCount: 1 });
            setError(
              "Your weekly Friendly match records are inconsistent. Please contact support.",
            );
            return;
          }
          if (parsed.friendlyMatchesRemaining === 0) {
            closeExhaustedPreview();
            return;
          }
          setFriendlyRemaining(parsed.friendlyMatchesRemaining);
          setPagination({ page: parsed.page, pageCount: parsed.pageCount });
        }
        setTeams(options);
        if (selected && currentPreview() === selected) {
          if (selected.challengeStatus) {
            setPreview(null);
            return;
          }
          // A Friendly may still be eligible on another page. Only the
          // complete Challenge list can rule a club out by absence.
          const listed = options.find(
            (team) =>
              team.ranking === selected.ranking || team.opponentRef === selected.opponentRef,
          );
          if (listed ? !sameSelection(listed, selected) : mode === "challenge") {
            setPreview(null);
            setError(
              "The available opponents have changed. Select a team to review its lineup again.",
            );
            return;
          }
          const updated = await readPreview(managerProfileId, mode, selected);
          if (current() && currentPreview() === selected) {
            showPreview(updated);
          }
        }
      } catch (error_) {
        if (current()) {
          if (recover(error_, () => loadTeams(true))) {
            return;
          }
          setPreview(null);
          setTeams([]);
          setPagination({ page: 0, pageCount: 1 });
          setError(error_ instanceof Error ? error_.message : "Could not load teams.");
        }
      } finally {
        if (current()) {
          setLoadingTeams(false);
        }
      }
    }
    void loadTeams();
    return () => {
      active = false;
    };
  }, [
    managerProfileId,
    mode,
    recover,
    revision,
    openedAt,
    reopened,
    waiting,
    run,
    onRefresh,
    closeExhaustedPreview,
    showPreview,
    beginRead,
    friendlyQuery,
    searching,
  ]);

  const pageTeams = useMemo(() => {
    if (mode === "friendly") {
      return teams;
    }
    // A Challenge is limited to five clubs. Filtering stays local and must
    // never run the claim recovery mutation again.
    return teams
      .filter((team) => team.teamName.toLowerCase().includes(filter))
      .sort((left, right) =>
        sortMode === "name"
          ? left.teamName.localeCompare(right.teamName)
          : right.ranking - left.ranking || left.teamName.localeCompare(right.teamName),
      );
  }, [mode, filter, sortMode, teams]);
  const loadingPage = loadingTeams || searching;
  const pagingDisabled = loadingPage || loadingRanking !== null || startingMatch;
  const canConfirm =
    !pagingDisabled &&
    preview?.challengeStatus !== "played" &&
    (mode === "challenge" || friendlyNextSlot !== null);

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
        showPreview(selected);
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
    if (!preview || !canConfirm || busy()) {
      return;
    }
    setError(null);
    return run({
      key: "claim",
      confirmation: mode === "challenge" ? "Confirming Challenge" : "Starting friendly match",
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
                ...selection(preview),
              })
            : await client.mutations.claimFriendlyMatch({
                managerProfileId,
                action: "claim",
                slot: friendlyNextSlot!,
                ...selection(preview),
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
          checkSelection(preview, parsed);
          if (parsed.status === "played") {
            setPreview(challengePreview(parsed));
            setError("Today's challenge has already been played.");
            return;
          }
          onChallenge(parsed);
        } else {
          const parsed = parseResponse(
            data,
            friendlySchema,
            "Please reload to check the friendly match.",
          );
          if (parsed.kind === "stale") {
            throw new Error(
              "Your weekly friendly-match list changed. Please select the team again.",
            );
          }
          if (parsed.kind === "claim") {
            checkSelection(preview, parsed);
          }
          const outcome = friendlyOutcome(parsed);
          if (outcome === "exhausted") {
            closeExhaustedPreview();
            return;
          }
          onFriendlyRemaining(parsed.matchesRemaining);
          if (outcome === "watch" && parsed.kind === "claim") {
            onChallenge(parsed);
            return;
          }
          setPreview(null);
          setFriendlyRemaining(parsed.matchesRemaining);
          setError("This Friendly was already played. Choose an opponent for your next match.");
        }
      },
      failure(error) {
        setError(error instanceof Error ? error.message : "Could not verify this team.");
      },
    });
  }

  function onOpenChange(open: boolean) {
    if (!open) {
      isActiveRef.current = false;
      onCancel();
    }
  }

  if (exhausted && !error) {
    return (
      <Dialog open onOpenChange={onOpenChange}>
        <DialogContent className="border-slate-700 bg-slate-950 text-slate-100">
          <DialogHeader className="pr-6">
            <DialogTitle>Friendly Match</DialogTitle>
            <DialogDescription role="status" className="text-slate-300">
              All five Friendly slots have been used or reserved. Your allowance resets on Monday at
              00:00 GMT.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter showCloseButton />
        </DialogContent>
      </Dialog>
    );
  }
  return (
    <Dialog open onOpenChange={onOpenChange}>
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
                <OpponentResults key={preview.opponentRef} results={preview.previousResults} />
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
                disabled={!canConfirm}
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
                  : "Choose a team to preview its lineup and previous results."}
              </DialogDescription>
            </DialogHeader>
            <div className="flex shrink-0 flex-col gap-3 px-4 pt-section pb-4 sm:flex-row sm:items-center sm:px-6 sm:pb-6">
              <Input
                aria-description="Enter all or part of a team’s name to filter the list of available opponents."
                aria-label="Search team names"
                placeholder="Search team names"
                disabled={loadingRanking !== null || startingMatch}
                maxLength={64}
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value);
                }}
              />
              <label className="flex shrink-0 items-center gap-2 text-sm text-slate-300">
                Sort by
                <select
                  aria-description="Sort available opponents by team name or global rank."
                  aria-label="Sort teams by"
                  className="h-10 rounded-md border border-slate-700 bg-slate-900 px-3"
                  disabled={loadingRanking !== null || startingMatch}
                  value={sortMode}
                  onChange={(event) => {
                    const value = event.target.value;
                    if (value === "name" || value === "ranking") {
                      setQuery((previous) => ({ ...previous, sortBy: value, page: 0 }));
                    }
                  }}
                >
                  <option value="name">Team name</option>
                  <option value="ranking">Ranking</option>
                </select>
              </label>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4 sm:px-6">
              {loadingPage ? (
                <p className="py-10 text-center text-sm text-slate-400">Loading teams…</p>
              ) : pageTeams.length ? (
                <ul className="divide-y divide-slate-800 rounded-md border border-slate-800">
                  {pageTeams.map((team) => (
                    <li key={team.opponentRef}>
                      <button
                        aria-description="Preview this team’s lineup and previous results before deciding whether to play."
                        type="button"
                        className="flex min-h-12 w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-slate-900 disabled:opacity-50"
                        disabled={loadingRanking !== null}
                        onClick={() => void selectTeam(team)}
                      >
                        <span className="font-list truncate font-medium">{team.teamName}</span>
                        {loadingRanking === team.ranking ? (
                          <span className="font-sans text-xs text-slate-400">Loading…</span>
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
                  {filter ? "No teams match this search." : "No opponents are available right now."}
                </p>
              )}
            </div>
            <DialogFooter className="shrink-0 items-center justify-between border-t border-slate-800 p-4 sm:p-6">
              <span className="text-xs text-slate-400" aria-live="polite">
                Page {page + 1} of {pageCount}
              </span>
              <div className="flex gap-2">
                <Button
                  aria-description="Show the previous page of available opponents."
                  variant="outline"
                  disabled={pagingDisabled || page === 0}
                  onClick={() => setQuery({ ...query, page: page - 1 })}
                >
                  Previous
                </Button>
                <Button
                  aria-description="Show the next page of available opponents."
                  variant="outline"
                  disabled={pagingDisabled || page + 1 >= pageCount}
                  onClick={() => setQuery({ ...query, page: page + 1 })}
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
