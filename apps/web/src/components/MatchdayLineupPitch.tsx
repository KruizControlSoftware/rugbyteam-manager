import { assertServiceResult } from "@/lib/manager-data";
import { lineupToPublish } from "@/lib/lineup-publication";
import { useDashboardDraft } from "@/lib/use-dashboard-draft";
import { useLineupSave } from "./DashboardRefresh";
import { useRecoveryPending } from "./RecoveryProvider";
import { LineupDifferences, OfflineDraftReview } from "./OfflineDraftReview";
import {
  autoAssignAction,
  autoAssignLineup,
  orderedRoster,
  rosterPositions,
  sameLineup,
} from "@/lib/roster";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, List, Map as MapIcon } from "lucide-react";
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
const benchMoves = [
  { direction: -1, label: "up", Icon: ArrowUp },
  { direction: 1, label: "down", Icon: ArrowDown },
] as const;

interface MatchdayLineupPitchProps {
  managerProfileId: string;
  players: ReadonlyArray<VirtualPlayer>;
  lineupRevision: number;
  lineupDraft?: string | null;
  onSaved?: () => Promise<void>;
}

export function MatchdayLineupPitch({
  managerProfileId,
  players,
  lineupRevision,
  lineupDraft,
  onSaved,
}: MatchdayLineupPitchProps) {
  const activePlayers = useMemo(
    () => orderedRoster(players).filter((p) => p.status === "active"),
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
      .sort((a, b) => (a.lineupSlot ?? 99) - (b.lineupSlot ?? 99))
      .map((player) => player.id);
    return { starters: slots, replacementIds: bench };
  }, [activePlayers]);
  const { publication, isSaving } = useLineupSave();
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [moveAnnouncement, setMoveAnnouncement] = useState("");
  const clearFeedback = useCallback(() => {
    setStatusMessage(null);
    setMoveAnnouncement("");
  }, []);
  const draft = useDashboardDraft(
    managerProfileId,
    "lineup",
    JSON.stringify(savedLineup),
    lineupDraft ?? null,
    { base: String(lineupRevision), publishing: publication.busy, onReplace: clearFeedback },
  );
  const lineup = useMemo(() => DraftLineupSchema.parse(JSON.parse(draft.value)), [draft.value]);
  const { starters, replacementIds } = lineup;
  const selection = useRef<{ slot: number; start: DraftLineup; applied: string } | null>(null);
  function setLineup(next: DraftLineup, choice?: { slot: number; start: DraftLineup }) {
    if (publication.busy()) {
      return;
    }
    const applied = JSON.stringify(next);
    selection.current = choice ? { ...choice, applied } : null;
    draft.set(applied);
    clearFeedback();
  }

  const [showList, setShowList] = useState(false);
  const [draggedPlayerId, setDraggedPlayerId] = useState<string | null>(null);
  const [dragOverSlot, setDragOverSlot] = useState<number | null>(null);
  const [dragOverBenchIndex, setDragOverBenchIndex] = useState<number | null>(null);

  const playerById = useMemo(() => {
    const map = new Map<string, VirtualPlayer>();
    for (const p of activePlayers) {
      map.set(p.id, p);
    }
    return map;
  }, [activePlayers]);

  const draggedPlayer = draggedPlayerId ? playerById.get(draggedPlayerId) : undefined;

  function changeStarter(slot: number, playerId: string | null, input: "pitch" | "list") {
    if (playerId !== null && !playerById.has(playerId)) {
      return;
    }
    // Native selects can emit a change for each keystroke. Replace the previous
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

  const movedButton = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    // A reordered row can lose focus. At either end, only the reverse move is available.
    const button = movedButton.current;
    movedButton.current = null;
    if (button?.disabled) {
      button.parentElement?.querySelector<HTMLButtonElement>("button:enabled")?.focus();
    } else {
      button?.focus();
    }
  }, [replacementIds]);

  function moveReplacement(index: number, direction: -1 | 1, button: HTMLButtonElement) {
    const target = index + direction;
    if (publication.busy() || target < 0 || target >= replacementIds.length) {
      return;
    }
    const player = playerById.get(replacementIds[index]);
    if (!player) {
      return;
    }
    movedButton.current = button;
    const bench = [...replacementIds];
    [bench[index], bench[target]] = [bench[target], bench[index]];
    setLineup({ starters, replacementIds: bench });
    setMoveAnnouncement(
      `${player.name} moved to position ${target + 1} of ${bench.length} on the bench.`,
    );
  }

  function handleDropOnPitchSlot(targetSlot: number) {
    if (!draggedPlayerId) {
      return;
    }
    setDragOverSlot(null);
    changeStarter(targetSlot, draggedPlayerId, "pitch");
    setDraggedPlayerId(null);
  }

  function handleDropOnBench(targetIndex?: number) {
    if (!draggedPlayerId || !playerById.has(draggedPlayerId)) {
      return;
    }
    setDragOverBenchIndex(null);
    const slots = { ...starters };
    const source = Object.entries(slots).find(([, id]) => id === draggedPlayerId)?.[0];
    if (source !== undefined) {
      slots[Number(source)] = null;
    }
    const bench = replacementIds.filter((id) => id !== draggedPlayerId);
    bench.splice(targetIndex ?? bench.length, 0, draggedPlayerId);
    setLineup({ starters: slots, replacementIds: bench });
    setDraggedPlayerId(null);
  }

  const proposed = useMemo(() => autoAssignLineup(players), [players]);
  const action = autoAssignAction(lineup, savedLineup, proposed);
  const recoveryPending = useRecoveryPending();
  const autoAssignBlocked = isSaving || Boolean(draft.review) || recoveryPending;
  const [confirmation, setConfirmation] = useState<{
    value: string;
    revision: number;
    stored: typeof lineupDraft;
    proposed: DraftLineup;
  } | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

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
      setStatusMessage("This lineup already matches Auto-Assign.");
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
    setStatusMessage(
      activePlayers.length < STARTING_POSITIONS.length
        ? "Not enough A-side players to fill the Starting XV."
        : `Auto-filled Starting XV and ${bench} replacement${bench === 1 ? "" : "s"}.`,
    );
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
        setStatusMessage("Matchday lineup & replacement order saved!");
      },
      refresh: onSaved,
      failure(error) {
        setStatusMessage(error instanceof Error ? error.message : "Failed to save lineup.");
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
          <CardTitle className="text-xl font-bold">
            Matchday Lineup ({assignedStarterCount}/15 Starters • {replacementIds.length}{" "}
            Unpositioned / Replacements)
          </CardTitle>
          <CardDescription className="text-slate-400">
            <span className="hidden lg:inline">
              Drag players onto the pitch or use the position list.{" "}
            </span>
            <span className="lg:hidden">Choose a player for each position. </span>
            Use the arrows to reorder replacements.
          </CardDescription>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2">
          <span role="status" className="text-xs text-slate-300">
            {draft.ignored
              ? "Squad changed. Outdated draft skipped."
              : draft.pending
                ? "Saving draft…"
                : draft.dirty
                  ? "Draft saved"
                  : ""}
          </span>
          {draft.dirty && (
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
          )}
          <Button
            type="button"
            size="sm"
            disabled={!canPublish}
            onClick={() => {
              void handleSaveLineup();
            }}
            className="min-h-11 bg-emerald-700 text-white hover:bg-emerald-600"
          >
            {isSaving ? "Saving Lineup..." : "Save Matchday Lineup"}
          </Button>
        </div>
      </CardHeader>

      <CardContent inert={isSaving} className="px-3 sm:px-6">
        {statusMessage && (
          <div
            role="status"
            className="mb-4 rounded-md border border-sky-500/40 bg-sky-950/50 p-3 text-xs text-sky-300"
          >
            {statusMessage}
          </div>
        )}

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_36%]">
          <section aria-labelledby="lineup-starters-title" className="min-w-0 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h3 id="lineup-starters-title" className="text-sm font-bold text-slate-100">
                Starting XV
              </h3>
              <Button
                type="button"
                variant="outline"
                className="hidden min-h-11 min-w-44 border-blue-500 bg-blue-950 text-blue-100 focus-visible:ring-sky-300 lg:inline-flex"
                aria-controls="lineup-pitch lineup-positions"
                onClick={() => setShowList((current) => !current)}
              >
                {showList ? <MapIcon aria-hidden="true" /> : <List aria-hidden="true" />}
                {showList ? "Show pitch" : "Show position list"}
              </Button>
            </div>
            <div
              id="lineup-pitch"
              className={`relative mx-auto hidden aspect-[68/100] w-full max-w-[660px] overflow-hidden rounded-xl border-2 border-emerald-700/70 bg-emerald-950 shadow-inner ${showList ? "" : "lg:block"}`}
            >
              <svg
                viewBox="0 0 680 1000"
                className="pointer-events-none absolute inset-0 h-full w-full"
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
                const assignedPlayer = assignedId ? playerById.get(assignedId) : undefined;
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
                  <div
                    key={pos.number}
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
                    className={`absolute flex h-14 w-[19%] max-w-[124px] -translate-x-1/2 -translate-y-1/2 flex-col justify-between rounded-lg border p-1.5 text-left shadow-md transition-all ${borderClass}`}
                  >
                    <div className="flex items-center justify-between gap-1 text-[10px] leading-none">
                      <span className="font-bold text-sky-400">
                        #{pos.number} {pos.code}
                      </span>

                      {assignedPlayer ? (
                        <button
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
                        title={`${assignedPlayer.name} • ${assignedPlayer.positionGroup}`}
                      >
                        {assignedPlayer.name}
                      </div>
                    ) : (
                      <div className="truncate text-[10px] italic text-slate-400">{pos.label}</div>
                    )}
                  </div>
                );
              })}
            </div>
            <div id="lineup-positions" className={showList ? "space-y-2" : "space-y-2 lg:hidden"}>
              {positionsByNumber.map((position) => (
                <label
                  key={position.number}
                  className="flex min-w-0 items-center gap-2 rounded-lg border border-slate-800 bg-card-deep p-2"
                >
                  <span className="w-16 shrink-0 text-xs font-semibold text-sky-300 sm:w-40 sm:text-sm">
                    #{position.number} <span className="sm:hidden">{position.code}</span>
                    <span className="hidden sm:inline">{position.label}</span>
                  </span>
                  <select
                    aria-label={`Player for ${position.label}`}
                    value={starters[position.number] ?? ""}
                    onBlur={() => {
                      selection.current = null;
                    }}
                    onPointerDown={() => {
                      selection.current = null;
                    }}
                    onChange={(event) =>
                      changeStarter(position.number, event.target.value || null, "list")
                    }
                    className="min-h-11 w-0 min-w-0 flex-1 rounded-md border border-slate-600 bg-slate-900 px-2 py-2 text-base text-slate-100 focus-visible:outline-2 focus-visible:outline-sky-300"
                  >
                    <option value="">Unassigned</option>
                    {activePlayers.map((player) => (
                      <option key={player.id} value={player.id}>
                        {player.name}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
          </section>
          <section
            aria-labelledby="lineup-bench-title"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              handleDropOnBench();
            }}
            className="min-w-0 space-y-2 lg:rounded-xl lg:border lg:border-slate-800 lg:bg-card-deep lg:p-3"
          >
            <h3 id="lineup-bench-title" className="text-sm font-bold text-slate-100">
              Replacements &amp; Unpositioned ({replacementIds.length})
            </h3>
            <Dialog open={confirmation !== null} onOpenChange={requestAutoAssign}>
              <DialogTrigger asChild>
                <Button
                  type="button"
                  disabled={autoAssignBlocked}
                  aria-haspopup={action === "confirm" ? "dialog" : undefined}
                  className="min-h-11 w-full bg-blue-600 text-white hover:bg-blue-700"
                >
                  Auto-Assign 1–25
                </Button>
              </DialogTrigger>
              <DialogContent
                showCloseButton={false}
                className="max-h-[90dvh] overflow-y-auto border-slate-700 bg-slate-900 p-5 text-slate-100 sm:max-w-md"
                onOpenAutoFocus={(event) => {
                  event.preventDefault();
                  cancelRef.current?.focus({ preventScroll: true });
                }}
              >
                <DialogHeader className="text-left">
                  <DialogTitle>Please Confirm</DialogTitle>
                  <DialogDescription className="leading-relaxed text-slate-300">
                    Auto-Assign will replace your draft, including the Starting XV and replacement
                    order. You’ll lose your current edits.
                    <span className="mt-3 block">Your published lineup will stay unchanged.</span>
                  </DialogDescription>
                </DialogHeader>
                <DialogFooter className="flex-col sm:flex-row">
                  <DialogClose asChild>
                    <Button
                      ref={cancelRef}
                      type="button"
                      className="min-h-11 bg-blue-600 text-white hover:bg-blue-600"
                    >
                      Cancel
                    </Button>
                  </DialogClose>
                  <Button
                    type="button"
                    className="min-h-11 bg-red-700 text-white hover:bg-red-700"
                    disabled={!confirmation}
                    onClick={applyAutoAssign}
                  >
                    Replace Draft
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
            <span className="sr-only" role="status">
              {moveAnnouncement}
            </span>
            <div className="space-y-2 lg:max-h-[48rem] lg:overflow-y-auto lg:pr-1">
              {replacementIds.map((playerId, index) => {
                const player = playerById.get(playerId);
                if (!player) {
                  return null;
                }
                return (
                  <div
                    key={player.id}
                    onDragOver={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setDragOverBenchIndex(index);
                    }}
                    onDragLeave={() => setDragOverBenchIndex(null)}
                    onDrop={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      handleDropOnBench(index);
                    }}
                    className={`flex min-w-0 items-center gap-2 rounded-lg border p-2 ${
                      dragOverBenchIndex === index
                        ? "border-amber-400 bg-amber-950/40"
                        : "border-slate-800 bg-card hover:border-slate-600"
                    }`}
                  >
                    <div
                      draggable={!showList}
                      onDragStart={() => setDraggedPlayerId(player.id)}
                      onDragEnd={() => {
                        setDraggedPlayerId(null);
                        setDragOverBenchIndex(null);
                      }}
                      className={`min-w-0 flex-1 ${showList ? "" : "lg:cursor-grab lg:active:cursor-grabbing"}`}
                    >
                      <div className="flex items-baseline gap-2">
                        <span className="shrink-0 text-xs font-bold text-amber-300">
                          {assignedStarterCount === 15 ? "#" + (16 + index) : "—"}
                        </span>
                        <span className="min-w-0 text-sm font-semibold text-slate-100 [overflow-wrap:anywhere]">
                          {player.name}
                        </span>
                      </div>
                      <div className="mt-0.5 hidden text-xs text-slate-400 lg:block">
                        {player.positionGroup} • Age {player.age} • {HEIGHT_LABELS[player.height]}
                      </div>
                    </div>
                    <div className="flex gap-1">
                      {benchMoves.map(({ direction, label, Icon }) => (
                        <Button
                          key={label}
                          type="button"
                          size="icon-lg"
                          variant="outline"
                          className="size-11 border-blue-500 bg-blue-950 text-blue-100 focus-visible:ring-sky-300"
                          disabled={
                            index + direction < 0 || index + direction >= replacementIds.length
                          }
                          aria-label={`Move ${player.name} ${label}`}
                          onClick={(event) =>
                            moveReplacement(index, direction, event.currentTarget)
                          }
                        >
                          <Icon aria-hidden="true" />
                        </Button>
                      ))}
                    </div>
                  </div>
                );
              })}
              {replacementIds.length === 0 && (
                <div className="rounded-lg border border-dashed border-slate-800 p-6 text-center text-xs text-slate-400">
                  All A-side players are assigned to the Starting XV.
                </div>
              )}
            </div>
          </section>
        </div>
      </CardContent>
    </Card>
  );
}
