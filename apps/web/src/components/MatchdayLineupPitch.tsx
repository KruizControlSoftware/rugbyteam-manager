import { assertServiceResult } from "@/lib/manager-data";
import { lineupToPublish } from "@/lib/lineup-publication";
import { useDashboardDraft } from "@/lib/use-dashboard-draft";
import { useLineupSave } from "./DashboardRefresh";
import { useRecoveryPending } from "./RecoveryProvider";
import { LineupDifferences, OfflineDraftReview } from "./OfflineDraftReview";
import {
  autoAssignAction,
  autoAssignLineup,
  rosterPositionOrder,
  rosterPositions,
  sameLineup,
} from "@/lib/roster";
import { useCallback, useMemo, useRef, useState } from "react";
import { PlayerTooltip } from "./SquadPlayerAttributes";
import { PlayerName } from "./PlayerName";
import { DisabledHint, FloatingNotice } from "./ui/notice";
import { TextHint } from "./ui/tooltip";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import { OnboardingLogout } from "./OnboardingLogout";
import { List, Map as MapIcon } from "lucide-react";
import {
  HEIGHT_LABELS,
  isPlayerSuitableForPosition,
  STARTING_POSITIONS,
} from "@rugbyteam-manager/schemas";
import { DraftLineupSchema } from "@rugbyteam-manager/schemas/dashboard-drafts";
import type { VirtualPlayer } from "@rugbyteam-manager/schemas";
import type { DraftLineup } from "@rugbyteam-manager/schemas/dashboard-drafts";
import { loadAmplifyDataClient } from "@/lib/load-amplify-data-client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

const positionsByNumber = rosterPositions("ALL");
const positionHint =
  "This dropdown lets you choose a player for this position, thereby removing any player currently in that position, or select “Unassigned” to clear this position.";
const autoAssignHint =
  "This button automatically selects the most suitable starting XV for your lineup, without acually saving it. You will still need to use the save button to make these changes to your lineup definite.";
const alreadyAssigned = "This lineup already matches Auto-Assign.";

interface MatchdayLineupPitchProps {
  managerProfileId: string;
  players: ReadonlyArray<VirtualPlayer>;
  lineupRevision: number;
  lineupDraft?: string | null;
  onSaved?: () => Promise<void>;
  finishOnboarding?: (draft: string) => Promise<void>;
}

export function MatchdayLineupPitch({
  managerProfileId,
  players,
  lineupRevision,
  lineupDraft,
  onSaved,
  finishOnboarding,
}: MatchdayLineupPitchProps) {
  const activePlayers = useMemo(
    () =>
      players
        .filter((p) => p.status === "active")
        .sort((a, b) => rosterPositionOrder(a) - rosterPositionOrder(b)),
    [players],
  );

  const savedLineup = useMemo(() => {
    const slots: Record<number, string | null> = {};
    for (const pos of STARTING_POSITIONS) {
      slots[pos.number] = null;
    }
    for (const player of activePlayers) {
      if (player.lineupSlot && player.lineupSlot >= 1 && player.lineupSlot <= 15) {
        slots[player.lineupSlot] = player.id;
      }
    }
    const assigned = new Set(Object.values(slots));
    const bench = activePlayers
      .filter((player) => !assigned.has(player.id))
      .map((player) => player.id);
    return { starters: slots, replacementIds: bench };
  }, [activePlayers]);
  const { publication, isSaving } = useLineupSave();
  const [statusMessage, setStatusMessage] = useState<{
    message: string;
    success?: boolean;
    auto?: boolean;
  } | null>(null);
  const clearFeedback = useCallback(() => {
    setStatusMessage(null);
  }, []);
  const draft = useDashboardDraft(
    managerProfileId,
    "lineup",
    JSON.stringify(savedLineup),
    lineupDraft ?? null,
    { base: String(lineupRevision), publishing: publication.busy, onReplace: clearFeedback },
  );
  // Normalise old private drafts as well as manual moves. Ties retain creation order.
  const sortedLineup = useCallback(
    (value: DraftLineup) => {
      const bench = new Set(value.replacementIds);
      return {
        starters: value.starters,
        replacementIds: activePlayers.filter((p) => bench.has(p.id)).map((p) => p.id),
      };
    },
    [activePlayers],
  );
  const lineup = useMemo(
    () => sortedLineup(DraftLineupSchema.parse(JSON.parse(draft.value))),
    [draft.value, sortedLineup],
  );
  const { starters, replacementIds } = lineup;
  const selection = useRef<{ slot: number; start: DraftLineup; applied: string } | null>(null);
  function setLineup(next: DraftLineup, choice?: { slot: number; start: DraftLineup }) {
    if (publication.busy()) {
      return;
    }
    const applied = JSON.stringify(sortedLineup(next));
    selection.current = choice ? { ...choice, applied } : null;
    draft.set(applied);
    clearFeedback();
  }

  const [showList, setShowList] = useState(false);
  const [draggedPlayerId, setDraggedPlayerId] = useState<string | null>(null);
  const [dragOverSlot, setDragOverSlot] = useState<number | null>(null);

  const playerById = useMemo(() => {
    const map = new Map<string, VirtualPlayer>();
    for (const p of activePlayers) {
      map.set(p.id, p);
    }
    return map;
  }, [activePlayers]);

  // Preview the draft role without changing the saved slots used for publication.
  const draftPlayers = useMemo(() => {
    const roles = new Map(positionsByNumber.map(({ number }) => [starters[number], number]));
    return new Map(
      activePlayers.map((player) => [
        player.id,
        { ...player, lineupSlot: roles.get(player.id) ?? null },
      ]),
    );
  }, [activePlayers, starters]);

  const draggedPlayer = draggedPlayerId ? playerById.get(draggedPlayerId) : undefined;

  function changeStarter(slot: number, playerId: string | null, input: "pitch" | "list") {
    if (playerId !== null && !playerById.has(playerId)) {
      return;
    }
    // Type-ahead can emit a change for each keystroke. Replace the previous
    // choice instead of swapping every player passed while typing or arrowing.
    const previous = selection.current;
    const start =
      input === "list" && previous?.slot === slot && previous.applied === draft.value
        ? previous.start
        : lineup;
    const choice = input === "list" ? { slot, start } : undefined;
    const displaced = start.starters[slot];
    if (displaced === playerId) {
      setLineup(start, choice);
      return;
    }
    const source =
      playerId === null
        ? undefined
        : Object.entries(start.starters).find(([, id]) => id === playerId)?.[0];
    const slots = { ...start.starters, [slot]: playerId };
    const bench = start.replacementIds.filter((id) => id !== playerId);
    if (source !== undefined) {
      slots[Number(source)] = input === "list" ? displaced : null;
    }
    if (displaced && (input === "pitch" || source === undefined)) {
      bench.push(displaced);
    }
    setLineup({ starters: slots, replacementIds: bench }, choice);
  }

  function handleDropOnPitchSlot(targetSlot: number) {
    if (!draggedPlayerId) {
      return;
    }
    setDragOverSlot(null);
    changeStarter(targetSlot, draggedPlayerId, "pitch");
    setDraggedPlayerId(null);
  }

  function handleDropOnBench() {
    if (!draggedPlayerId || !playerById.has(draggedPlayerId)) {
      return;
    }
    const slots = { ...starters };
    const source = Object.entries(slots).find(([, id]) => id === draggedPlayerId)?.[0];
    if (source !== undefined) {
      slots[Number(source)] = null;
      setLineup({ starters: slots, replacementIds: [...replacementIds, draggedPlayerId] });
    }
    setDraggedPlayerId(null);
  }

  const proposed = useMemo(() => sortedLineup(autoAssignLineup(players)), [players, sortedLineup]);
  const action = autoAssignAction(lineup, savedLineup, proposed);
  const recoveryPending = useRecoveryPending();
  const autoAssignBlocked = isSaving || Boolean(draft.review) || recoveryPending;
  const autoAssignDisabled = autoAssignBlocked || action === "unchanged";
  const [confirmation, setConfirmation] = useState<{
    value: string;
    revision: number;
    stored: typeof lineupDraft;
    proposed: DraftLineup;
  } | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const focusingCancelOnOpen = useRef(false);

  // A refresh or a recovery dialog invalidates consent to replace the earlier draft.
  if (
    confirmation &&
    (autoAssignBlocked ||
      confirmation.revision !== lineupRevision ||
      confirmation.stored !== lineupDraft ||
      confirmation.value !== draft.value ||
      !sameLineup(confirmation.proposed, proposed))
  ) {
    setConfirmation(null);
  }

  function requestAutoAssign(open: boolean) {
    if (!open) {
      setConfirmation(null);
      return;
    }
    if (autoAssignBlocked || publication.busy()) {
      return;
    }
    if (action === "confirm") {
      setConfirmation({
        value: draft.value,
        revision: lineupRevision,
        stored: lineupDraft,
        proposed,
      });
      return;
    }
    if (action === "unchanged") {
      setStatusMessage({ message: alreadyAssigned, auto: true });
      return;
    }
    applyAutoAssign();
  }

  function applyAutoAssign() {
    if (autoAssignBlocked || publication.busy() || (action === "confirm" && !confirmation)) {
      return;
    }
    setConfirmation(null);
    setLineup(proposed);
    const bench = proposed.replacementIds.length;
    const complete = activePlayers.length >= STARTING_POSITIONS.length;
    setStatusMessage({
      auto: true,
      success: complete,
      message: complete
        ? `Auto-filled 15 starters and ${bench} replacement${bench === 1 ? "" : "s"}.`
        : "Not enough A-side players to fill all 15 positions.",
    });
  }

  const changes = useMemo(() => lineupToPublish(lineup, playerById), [lineup, playerById]);
  const canPublish = changes !== null && !isSaving && !draft.review;

  function handleSaveLineup() {
    if (!canPublish || publication.busy()) {
      return;
    }
    clearFeedback();
    const assignments = JSON.stringify(changes);
    return publication.publish({
      flush: () => draft.flush(draft.value),
      async submit(expectedDraft) {
        if (finishOnboarding) {
          if (!expectedDraft) {
            throw new Error("Please reload to verify the lineup draft.");
          }
          await finishOnboarding(expectedDraft);
          return;
        }
        const client = await loadAmplifyDataClient();
        const { data, errors } = await client.mutations.saveManagerLineup({
          managerProfileId,
          expectedRevision: lineupRevision,
          expectedDraft,
          assignments,
        });
        assertServiceResult(errors, "Please reload to verify the saved lineup.", data === true);
      },
      finish(expectedDraft) {
        draft.finish({ draft: expectedDraft, value: draft.value });
        setStatusMessage({ message: "Lineup saved!", success: true });
      },
      refresh: onSaved,
      failure(error) {
        setStatusMessage({
          message: error instanceof Error ? error.message : "Failed to save lineup.",
        });
      },
    });
  }

  const assignedStarterCount = Object.values(starters).filter(Boolean).length;

  return (
    <Card className="min-w-0 border-slate-800">
      {draft.review && (
        <OfflineDraftReview title="Matchday Lineup" review={draft.review} resolve={draft.resolve}>
          <LineupDifferences review={draft.review} players={playerById} />
        </OfflineDraftReview>
      )}
      <CardHeader className="flex flex-col gap-4 border-b border-slate-800 md:flex-row md:items-center md:justify-between">
        <div>
          <CardTitle className="text-xl font-bold">Matchday Lineup</CardTitle>
          <CardDescription className="text-slate-400">
            <span className="hidden lg:inline">
              Drag players onto the pitch or use the position list.{" "}
            </span>
            <span className="lg:hidden">Choose a player for each position. </span>
          </CardDescription>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2">
          {draft.ignored && <FloatingNotice message="Squad changed. Outdated draft skipped." />}
          <span role="status" className="text-xs text-slate-300">
            {draft.pending ? "Saving draft…" : draft.dirty ? "Draft saved" : ""}
          </span>
          {draft.dirty && (
            <TextHint text="This button will undo the changes to your lineup and restores it to your previous lineup.">
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="min-h-11"
                disabled={isSaving}
                onClick={() => {
                  draft.discard();
                  clearFeedback();
                }}
              >
                Discard Draft
              </Button>
            </TextHint>
          )}
          <div className="flex min-w-0 items-center justify-end gap-2">
            <TextHint
              text={
                showList
                  ? "This button switches from position-list to pitch-view, without changing the lineup."
                  : "This button switches from pitch-view to position-list, without changing the lineup."
              }
            >
              <Button
                type="button"
                variant="outline"
                disabled={isSaving}
                className="hidden min-h-11 min-w-44 border-blue-500 bg-blue-950 text-blue-100 focus-visible:ring-sky-300 lg:inline-flex"
                aria-controls="lineup-pitch lineup-positions"
                onClick={() => setShowList((current) => !current)}
              >
                {showList ? <MapIcon aria-hidden="true" /> : <List aria-hidden="true" />}
                {showList ? "Show pitch" : "Show position list"}
              </Button>
            </TextHint>
            <TextHint
              text={
                finishOnboarding
                  ? "Save your starting XV lineup and finish the onboarding process. After a short while, during which the system sets up your team and schedule, you will arrive in the Dashboard. Please don't close your window until all preparations have finished."
                  : "This button saves the new lineup for your future matches."
              }
            >
              <Button
                type="button"
                size="sm"
                disabled={!canPublish}
                onClick={() => {
                  void handleSaveLineup();
                }}
                className="min-h-11 h-auto whitespace-normal bg-emerald-700 text-white enabled:hover:bg-emerald-600 disabled:pointer-events-auto"
              >
                {isSaving
                  ? "Saving Lineup..."
                  : finishOnboarding
                    ? "Save Lineout & Finish Onboarding"
                    : "Save Lineup"}
              </Button>
            </TextHint>
          </div>
          {finishOnboarding && !isSaving && (
            <OnboardingLogout
              beforeLogout={async () => {
                await draft.flush();
              }}
            />
          )}
        </div>
      </CardHeader>

      <CardContent inert={isSaving} className="px-3 sm:px-6">
        {statusMessage && !statusMessage.auto && (
          <FloatingNotice
            message={statusMessage.message}
            success={statusMessage.success}
            onDismiss={clearFeedback}
          />
        )}

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_clamp(15rem,22vw,18rem)]">
          <section aria-label="Starting positions" className="min-w-0 space-y-2">
            <div
              id="lineup-pitch"
              className={`relative hidden h-[clamp(34rem,65dvh,42rem)] w-full overflow-hidden rounded-xl border-2 border-emerald-700/70 bg-emerald-950 shadow-inner [--card-opacity:95%] ${showList ? "" : "lg:block"}`}
            >
              <svg
                viewBox="0 0 680 1000"
                preserveAspectRatio="none"
                className="pointer-events-none absolute inset-0 h-full w-full opacity-35"
                aria-hidden="true"
              >
                <rect x="0" y="0" width="680" height="1000" fill="#064e3b" />
                <rect x="0" y="100" width="680" height="100" fill="#065f46" />
                <rect x="0" y="300" width="680" height="100" fill="#065f46" />
                <rect x="0" y="500" width="680" height="100" fill="#065f46" />
                <rect x="0" y="700" width="680" height="100" fill="#065f46" />
                <rect x="0" y="900" width="680" height="100" fill="#065f46" />
                <rect
                  x="24"
                  y="20"
                  width="632"
                  height="960"
                  fill="none"
                  stroke="rgba(255,255,255,0.65)"
                  strokeWidth="3"
                />
                <line
                  x1="24"
                  y1="80"
                  x2="656"
                  y2="80"
                  stroke="rgba(255,255,255,0.85)"
                  strokeWidth="3"
                />
                <line
                  x1="24"
                  y1="920"
                  x2="656"
                  y2="920"
                  stroke="rgba(255,255,255,0.85)"
                  strokeWidth="3"
                />
                <line
                  x1="24"
                  y1="265"
                  x2="656"
                  y2="265"
                  stroke="rgba(255,255,255,0.65)"
                  strokeWidth="2.5"
                />
                <line
                  x1="24"
                  y1="735"
                  x2="656"
                  y2="735"
                  stroke="rgba(255,255,255,0.65)"
                  strokeWidth="2.5"
                />
                <line
                  x1="24"
                  y1="416"
                  x2="656"
                  y2="416"
                  stroke="rgba(255,255,255,0.5)"
                  strokeWidth="2"
                  strokeDasharray="12 10"
                />
                <line
                  x1="24"
                  y1="584"
                  x2="656"
                  y2="584"
                  stroke="rgba(255,255,255,0.5)"
                  strokeWidth="2"
                  strokeDasharray="12 10"
                />
                <line
                  x1="24"
                  y1="500"
                  x2="656"
                  y2="500"
                  stroke="rgba(255,255,255,0.85)"
                  strokeWidth="3"
                />
                <line x1="312" y1="80" x2="368" y2="80" stroke="#fbbf24" strokeWidth="6" />
                <line x1="312" y1="920" x2="368" y2="920" stroke="#fbbf24" strokeWidth="6" />
              </svg>

              {/* 15 Equal-Sized Position Containers */}
              {positionsByNumber.map((pos) => {
                const assignedId = starters[pos.number] ?? null;
                const assignedPlayer = assignedId ? draftPlayers.get(assignedId) : undefined;
                const isOver = dragOverSlot === pos.number;
                const isSuitable =
                  draggedPlayer !== undefined &&
                  isPlayerSuitableForPosition(draggedPlayer, pos.number);

                let borderClass = "border-dashed border-white/50 bg-slate-950/70";
                if (isOver && isSuitable) {
                  borderClass =
                    "scale-105 border-emerald-400 bg-emerald-950/95 ring-2 ring-emerald-400";
                } else if (isOver && !isSuitable) {
                  borderClass = "scale-105 border-rose-500 bg-rose-950/90 ring-2 ring-rose-500";
                } else if (isSuitable) {
                  borderClass = "border-emerald-400/75 bg-card ring-1 ring-emerald-400/40";
                } else if (assignedPlayer) {
                  borderClass = "border-slate-700 bg-card hover:border-sky-400";
                }

                return (
                  <PlayerTooltip
                    hint={
                      assignedPlayer
                        ? "Drag this player to another position on the pitch or back to the replacements. If the new position is occupied, the player there returns to the replacements."
                        : undefined
                    }
                    player={assignedPlayer}
                    key={pos.number}
                  >
                    <div
                      style={{
                        left: `${pos.xPercent}%`,
                        top: `${pos.yPercent}%`,
                      }}
                      onDragOver={(e) => {
                        e.preventDefault();
                        setDragOverSlot(pos.number);
                      }}
                      onDragLeave={() => setDragOverSlot(null)}
                      onDrop={(e) => {
                        e.preventDefault();
                        handleDropOnPitchSlot(pos.number);
                      }}
                      className={`absolute flex h-14 w-[23%] -translate-x-1/2 -translate-y-1/2 flex-col justify-between rounded-lg border p-1.5 text-left shadow-md transition-colors ${borderClass}`}
                    >
                      <div className="flex items-center justify-between gap-1 text-[10px] leading-none">
                        <span className="font-bold text-sky-400">
                          #{pos.number} {pos.code}
                        </span>

                        {assignedPlayer ? (
                          <button
                            aria-description="Remove this player from the starting XV and return him to the replacements. The position will be left empty."
                            type="button"
                            aria-label={`Remove ${assignedPlayer.name} from ${pos.label}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              changeStarter(pos.number, null, "pitch");
                            }}
                            className="-mr-1 -mt-1 flex size-7 items-center justify-center rounded bg-slate-800 text-base font-bold text-slate-300 hover:bg-red-600 focus-visible:outline-2 focus-visible:outline-sky-300"
                          >
                            ×
                          </button>
                        ) : (
                          <span className="truncate text-slate-400">{pos.unit}</span>
                        )}
                      </div>

                      {assignedPlayer ? (
                        <div
                          draggable
                          onDragStart={() => setDraggedPlayerId(assignedPlayer.id)}
                          onDragEnd={() => {
                            setDraggedPlayerId(null);
                            setDragOverSlot(null);
                          }}
                          className="cursor-grab truncate text-xs font-semibold text-slate-100 active:cursor-grabbing"
                        >
                          <PlayerName player={assignedPlayer} compact />
                        </div>
                      ) : (
                        <div className="truncate text-[10px] italic text-slate-400">
                          {pos.label}
                        </div>
                      )}
                    </div>
                  </PlayerTooltip>
                );
              })}
            </div>
            <div id="lineup-positions" className={showList ? "space-y-2" : "space-y-2 lg:hidden"}>
              {positionsByNumber.map((position) => {
                const assigned = draftPlayers.get(starters[position.number] ?? "");
                return (
                  <PlayerTooltip
                    key={position.number}
                    player={assigned}
                    hint={assigned ? undefined : positionHint}
                  >
                    <div className="flex min-w-0 items-center gap-2 rounded-lg border border-slate-800 bg-card-deep p-2">
                      <span className="w-16 shrink-0 text-xs font-semibold text-sky-300 sm:w-40 sm:text-sm">
                        #{position.number} <span className="sm:hidden">{position.code}</span>
                        <span className="hidden sm:inline">{position.label}</span>
                      </span>
                      <Select
                        value={assigned ? "player-" + assigned.id : "unassigned"}
                        onValueChange={(value) =>
                          changeStarter(
                            position.number,
                            value === "unassigned" ? null : value.slice("player-".length),
                            "list",
                          )
                        }
                      >
                        <SelectTrigger
                          aria-label={`Player for ${position.label}`}
                          aria-description={assigned ? undefined : positionHint}
                          onBlur={() => {
                            selection.current = null;
                          }}
                          onPointerDownCapture={() => {
                            selection.current = null;
                          }}
                          className="min-h-11 w-0 min-w-0 flex-1 border-slate-600 bg-slate-900 px-2 text-base text-slate-100 *:data-[slot=select-value]:min-w-0"
                        >
                          <SelectValue>
                            {assigned ? <PlayerName player={assigned} compact /> : "Unassigned"}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent
                          position="popper"
                          className="z-[115] max-w-[calc(100vw-1rem)] border-slate-600 bg-slate-950 text-slate-100"
                        >
                          <SelectItem value="unassigned">Unassigned</SelectItem>
                          {Array.from(draftPlayers.values(), (player) => (
                            <SelectItem
                              key={player.id}
                              value={"player-" + player.id}
                              textValue={player.name}
                              className="wrap-anywhere focus:bg-blue-900 focus:text-white"
                            >
                              <PlayerName player={player} />
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </PlayerTooltip>
                );
              })}
            </div>
          </section>
          <section
            aria-labelledby="lineup-bench-title"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              handleDropOnBench();
            }}
            className="min-w-0 space-y-2 lg:rounded-xl lg:border lg:border-slate-800 lg:bg-card-deep lg:p-2"
          >
            <h3 id="lineup-bench-title" className="text-sm font-bold text-slate-100">
              Replacements &amp; Unpositioned ({replacementIds.length})
            </h3>
            <Dialog open={confirmation !== null} onOpenChange={requestAutoAssign}>
              <div className="relative">
                {statusMessage?.auto && (
                  <FloatingNotice
                    above
                    message={statusMessage.message}
                    success={statusMessage.success}
                    onDismiss={clearFeedback}
                  />
                )}
                <DisabledHint
                  message={
                    action === "unchanged" && !statusMessage?.auto ? alreadyAssigned : undefined
                  }
                >
                  <TextHint text={autoAssignDisabled ? undefined : autoAssignHint}>
                    <DialogTrigger asChild>
                      <Button
                        type="button"
                        disabled={autoAssignDisabled}
                        aria-haspopup={action === "confirm" ? "dialog" : undefined}
                        className="min-h-11 w-full bg-blue-600 text-white hover:bg-blue-700"
                      >
                        Auto-Assign 1–25
                      </Button>
                    </DialogTrigger>
                  </TextHint>
                </DisabledHint>
              </div>
              <DialogContent
                showCloseButton={false}
                className="max-h-[90dvh] overflow-y-auto border-slate-700 bg-slate-900 p-5 text-slate-100 sm:max-w-md"
                onOpenAutoFocus={(event) => {
                  event.preventDefault();
                  focusingCancelOnOpen.current = true;
                  cancelRef.current?.focus({ preventScroll: true });
                  focusingCancelOnOpen.current = false;
                }}
              >
                <DialogHeader className="text-left">
                  <DialogTitle>Please Confirm</DialogTitle>
                  <DialogDescription className="leading-relaxed text-slate-300">
                    Auto-Assign will replace your draft. You’ll lose your current edits.
                    {!finishOnboarding && (
                      <span className="mt-3 block">Your published lineup will stay unchanged.</span>
                    )}
                  </DialogDescription>
                </DialogHeader>
                <DialogFooter className="flex-col sm:flex-row">
                  <TextHint text="Use this button to close this dialog and keep your current lineout, including any manual edits.">
                    <DialogClose asChild>
                      <Button
                        ref={cancelRef}
                        type="button"
                        onFocus={(event) => {
                          // Keep the dialog readable on open. Tab and hover still show the hint.
                          if (focusingCancelOnOpen.current) {
                            event.preventDefault();
                          }
                        }}
                        className="min-h-11 bg-blue-600 text-white hover:bg-blue-600"
                      >
                        Cancel
                      </Button>
                    </DialogClose>
                  </TextHint>
                  <TextHint text="Use this button to confirm that you want to replace the lineup. These changes are not permanent until saved afterwards.">
                    <Button
                      type="button"
                      className="min-h-11 bg-red-700 text-white hover:bg-red-700"
                      disabled={!confirmation}
                      onClick={applyAutoAssign}
                    >
                      Replace Draft
                    </Button>
                  </TextHint>
                </DialogFooter>
              </DialogContent>
            </Dialog>
            <div className="space-y-1.5 lg:max-h-[calc(clamp(34rem,65dvh,42rem)-6.5rem)] lg:overflow-y-auto lg:pr-1">
              {replacementIds.map((playerId, index) => {
                const player = draftPlayers.get(playerId);
                if (!player) {
                  return null;
                }
                return (
                  <PlayerTooltip
                    hintClassName="hidden lg:block"
                    hint={
                      showList
                        ? undefined
                        : "Drag this player onto the pitch to fill a position. If the position is occupied, the current player returns to the replacements."
                    }
                    key={player.id}
                    player={player}
                  >
                    <div className="flex min-w-0 items-center rounded-lg border border-slate-800 bg-card p-2 hover:border-slate-600">
                      <div
                        draggable={!showList}
                        onDragStart={() => setDraggedPlayerId(player.id)}
                        onDragEnd={() => {
                          setDraggedPlayerId(null);
                        }}
                        className={`min-w-0 flex-1 ${showList ? "" : "lg:cursor-grab lg:active:cursor-grabbing"}`}
                      >
                        <div className="flex items-baseline gap-2">
                          <span className="shrink-0 text-xs font-bold text-amber-300">
                            {assignedStarterCount === 15 ? "#" + (16 + index) : "—"}
                          </span>
                          <span className="min-w-0 text-sm font-semibold text-slate-100 [overflow-wrap:anywhere]">
                            <PlayerName player={player} />
                          </span>
                        </div>
                        <div className="mt-0.5 hidden text-xs text-slate-400 lg:block">
                          {player.positionGroup} • Age {player.age} • {HEIGHT_LABELS[player.height]}
                        </div>
                      </div>
                    </div>
                  </PlayerTooltip>
                );
              })}
              {replacementIds.length === 0 && (
                <div className="rounded-lg border border-dashed border-slate-800 p-6 text-center text-xs text-slate-400">
                  All A-side players are on the pitch.
                </div>
              )}
            </div>
          </section>
        </div>
      </CardContent>
    </Card>
  );
}
