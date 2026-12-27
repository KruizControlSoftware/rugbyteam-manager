import { assertServiceResult } from "@/lib/manager-data";
import { useDashboardDraft } from "@/lib/use-dashboard-draft";
import { useDashboardWrite } from "./DashboardRefresh";
import { LineupDifferences, OfflineDraftReview } from "./OfflineDraftReview";
import { useRecovery } from "@/components/RecoveryProvider";
import { autoAssignLineup, orderedRoster } from "@/lib/roster";
import { useMemo, useRef, useState } from "react";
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
  const draft = useDashboardDraft(
    managerProfileId,
    "lineup",
    JSON.stringify(savedLineup),
    lineupDraft ?? null,
    String(lineupRevision),
  );
  const { starters, replacementIds } = useMemo(
    () => DraftLineupSchema.parse(JSON.parse(draft.value)),
    [draft.value],
  );
  function setLineup(lineup: DraftLineup) {
    draft.set(JSON.stringify(lineup));
    setStatusMessage(null);
  }

  const [draggedPlayerId, setDraggedPlayerId] = useState<string | null>(null);
  const [dragOverSlot, setDragOverSlot] = useState<number | null>(null);
  const [dragOverBenchIndex, setDragOverBenchIndex] = useState<number | null>(null);
  const recover = useRecovery();
  const saving = useRef(false);
  const [isSaving, setIsSaving] = useState(false);
  useDashboardWrite(isSaving);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const playerById = useMemo(() => {
    const map = new Map<string, VirtualPlayer>();
    for (const p of activePlayers) {
      map.set(p.id, p);
    }
    return map;
  }, [activePlayers]);

  const draggedPlayer = draggedPlayerId ? playerById.get(draggedPlayerId) : undefined;

  function handleRemoveFromPitchSlot(slotNumber: number) {
    const removedId = starters[slotNumber];
    if (!removedId) {
      return;
    }

    setLineup({
      starters: { ...starters, [slotNumber]: null },
      replacementIds: [...replacementIds, removedId],
    });
  }

  // Store every move in one snapshot, including the displaced player and bench.
  function handleAssignPlayerToSlot(slotNumber: number, playerId: string, swap = true) {
    const source = Object.entries(starters).find(([, id]) => id === playerId)?.[0];
    const displaced = starters[slotNumber] ?? null;
    if (displaced === playerId || !playerById.has(playerId)) {
      return;
    }
    const slots = { ...starters, [slotNumber]: playerId };
    const bench = replacementIds.filter((id) => id !== playerId);
    if (source !== undefined) {
      slots[Number(source)] = swap ? displaced : null;
    }
    if (displaced && (!swap || source === undefined)) {
      bench.push(displaced);
    }
    setLineup({ starters: slots, replacementIds: bench });
  }

  function moveReplacement(index: number, direction: -1 | 1) {
    const target = index + direction;
    if (target < 0 || target >= replacementIds.length) {
      return;
    }
    const bench = [...replacementIds];
    [bench[index], bench[target]] = [bench[target], bench[index]];
    setLineup({ starters, replacementIds: bench });
  }

  function handleDropOnPitchSlot(targetSlot: number) {
    if (!draggedPlayerId) {
      return;
    }
    setDragOverSlot(null);
    handleAssignPlayerToSlot(targetSlot, draggedPlayerId, false);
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

  function handleAutoFillLineup() {
    const lineup = autoAssignLineup(players);
    setLineup(lineup);
    const bench = lineup.replacementIds.length;
    setStatusMessage(
      activePlayers.length < STARTING_POSITIONS.length
        ? "Not enough A-side players to fill the Starting XV."
        : `Auto-filled Starting XV and ${bench} replacement${bench === 1 ? "" : "s"}.`,
    );
  }

  async function handleSaveLineup() {
    if (saving.current || draft.review) {
      return;
    }
    saving.current = true;
    setIsSaving(true);
    setStatusMessage(null);

    try {
      const expectedDraft = await draft.flush();
      const client = await loadAmplifyDataClient();
      const updates: Array<{ playerId: string; lineupSlot: number }> = [];

      for (const [slotStr, pid] of Object.entries(starters)) {
        if (pid) {
          updates.push({ playerId: pid, lineupSlot: Number(slotStr) });
        }
      }

      replacementIds.forEach((pid, index) => {
        updates.push({ playerId: pid, lineupSlot: 16 + index });
      });

      const { data, errors } = await client.mutations.saveManagerLineup({
        managerProfileId,
        expectedRevision: lineupRevision,
        expectedDraft,
        assignments: JSON.stringify(
          updates.map((update) => ({
            ...update,
            previousSlot: playerById.get(update.playerId)?.lineupSlot ?? null,
          })),
        ),
      });
      assertServiceResult(errors, "Please reload to verify the saved lineup.", data === true);

      draft.finish();
      setStatusMessage("Matchday lineup & replacement order saved!");
      await onSaved?.();
    } catch (error) {
      if (recover(error, handleSaveLineup)) {
        return;
      }
      setStatusMessage(error instanceof Error ? error.message : "Failed to save lineup.");
    } finally {
      saving.current = false;
      setIsSaving(false);
    }
  }

  const assignedStarterCount = Object.values(starters).filter(Boolean).length;

  const autoAssign = (
    <Button
      type="button"
      disabled={isSaving}
      className="mb-2 bg-blue-600 text-white hover:bg-blue-700"
      onClick={handleAutoFillLineup}
    >
      Auto-Assign 1–25
    </Button>
  );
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
            On larger screens, drag players onto pitch positions. On smaller screens, assign the
            Starting XV from the position list. Reorder replacements with the arrow controls.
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
              disabled={isSaving}
              onClick={() => {
                draft.discard();
                setStatusMessage(null);
              }}
            >
              Discard Draft
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            disabled={isSaving || assignedStarterCount < 15}
            onClick={() => {
              void handleSaveLineup();
            }}
            className="bg-emerald-600 text-white hover:bg-emerald-500"
          >
            {isSaving ? "Saving Lineup..." : "Save Matchday Lineup"}
          </Button>
        </div>
      </CardHeader>

      <CardContent inert={isSaving} className="px-3 sm:px-6">
        {statusMessage && (
          <div className="mb-4 rounded-md border border-sky-500/40 bg-sky-950/50 p-3 text-xs text-sky-300">
            {statusMessage}
          </div>
        )}

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
          {/* Graphical Rugby Pitch */}
          <div className="relative mx-auto hidden aspect-[68/100] w-full max-w-[660px] overflow-hidden rounded-xl border-2 border-emerald-700/70 bg-emerald-950 shadow-inner lg:block">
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
            {STARTING_POSITIONS.map((pos) => {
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
                  className={`absolute flex h-[56px] w-[124px] -translate-x-1/2 -translate-y-1/2 flex-col justify-between rounded-lg border p-1.5 text-left shadow-md transition-all ${borderClass}`}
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
                          handleRemoveFromPitchSlot(pos.number);
                        }}
                        className="flex h-4 w-4 items-center justify-center rounded bg-slate-800 text-[11px] font-bold text-slate-300 hover:bg-red-600 hover:text-white"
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
          <div className="min-w-0 space-y-5 lg:hidden">
            <section aria-labelledby="mobile-starters-title" className="space-y-2">
              <h3 id="mobile-starters-title" className="text-sm font-bold text-slate-100">
                Starting XV
              </h3>
              {STARTING_POSITIONS.map((position) => (
                <label
                  key={position.number}
                  className="flex min-w-0 items-center gap-3 rounded-lg border border-slate-800 bg-card-deep p-3"
                >
                  <span className="w-20 shrink-0 text-xs font-semibold text-sky-300">
                    #{position.number} {position.code}
                  </span>
                  <select
                    aria-label={`Player for ${position.label}`}
                    value={starters[position.number] ?? ""}
                    onChange={(event) => {
                      if (event.target.value) {
                        handleAssignPlayerToSlot(position.number, event.target.value);
                      } else {
                        handleRemoveFromPitchSlot(position.number);
                      }
                    }}
                    className="w-0 min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-900 px-2 py-2 text-sm text-slate-100"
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
            </section>
            <section aria-labelledby="mobile-replacements-title" className="space-y-2">
              <h3 id="mobile-replacements-title" className="text-sm font-bold text-slate-100">
                Replacements and unpositioned players
              </h3>
              {autoAssign}
              {replacementIds.map((playerId, index) => {
                const player = playerById.get(playerId);
                if (!player) {
                  return null;
                }
                return (
                  <div
                    key={playerId}
                    className="flex min-w-0 items-center gap-2 rounded-lg border border-slate-800 bg-card-deep p-3"
                  >
                    <span className="w-8 shrink-0 text-xs font-bold text-amber-300">
                      {assignedStarterCount === 15 ? "#" + (16 + index) : "—"}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-sm text-slate-100">
                      {player.name}
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="px-2"
                      disabled={index === 0}
                      aria-label={`Move ${player.name} up`}
                      onClick={() => moveReplacement(index, -1)}
                    >
                      ↑
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="px-2"
                      disabled={index === replacementIds.length - 1}
                      aria-label={`Move ${player.name} down`}
                      onClick={() => moveReplacement(index, 1)}
                    >
                      ↓
                    </Button>
                  </div>
                );
              })}
            </section>
          </div>
          {/* Right Column: Unpositioned / Reorderable Replacements (#16 - #25) */}
          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              handleDropOnBench();
            }}
            className="hidden flex-col rounded-xl border border-slate-800 bg-card-deep p-4 lg:flex"
          >
            <div className="mb-3">
              <h3 className="text-sm font-bold text-slate-100">
                Replacements &amp; Unpositioned ({replacementIds.length})
              </h3>
              <p className="text-xs text-slate-400">
                Drag onto the pitch to start, or drag up/down to set bench order (#16–#25).
              </p>
            </div>

            {autoAssign}
            <div className="max-h-[620px] space-y-2 overflow-y-auto pr-1">
              {replacementIds.map((pid, idx) => {
                const player = playerById.get(pid);
                if (!player) {
                  return null;
                }
                const isOverRow = dragOverBenchIndex === idx;

                return (
                  <div
                    key={player.id}
                    draggable
                    onDragStart={() => setDraggedPlayerId(player.id)}
                    onDragOver={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setDragOverBenchIndex(idx);
                    }}
                    onDragLeave={() => setDragOverBenchIndex(null)}
                    onDrop={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      handleDropOnBench(idx);
                    }}
                    onDragEnd={() => {
                      setDraggedPlayerId(null);
                      setDragOverBenchIndex(null);
                    }}
                    className={`flex h-[56px] cursor-grab items-center justify-between rounded-lg border px-3 transition-all active:cursor-grabbing ${
                      isOverRow
                        ? "border-amber-400 bg-amber-950/40"
                        : "border-slate-800 bg-card hover:border-slate-600"
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">
                          {assignedStarterCount === 15 ? "#" + (16 + idx) : "—"}
                        </span>
                        <span className="truncate text-xs font-semibold text-slate-100">
                          {player.name}
                        </span>
                      </div>
                      <div className="mt-0.5 text-[10px] text-slate-400">
                        {player.positionGroup} • Age {player.age} • {HEIGHT_LABELS[player.height]}
                      </div>
                    </div>

                    <span className="text-xs text-slate-500">⋮⋮</span>
                  </div>
                );
              })}

              {replacementIds.length === 0 && (
                <div className="rounded-lg border border-dashed border-slate-800 p-6 text-center text-xs text-slate-400">
                  All A-side players are assigned to the Starting XV.
                </div>
              )}
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
