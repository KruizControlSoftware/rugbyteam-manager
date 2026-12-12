import { useMemo, useState } from "react";
import {
  HEIGHT_LABELS,
  isPlayerSuitableForPosition,
  STARTING_POSITIONS,
} from "@rugbyteam-manager/schemas";
import type { VirtualPlayer } from "@rugbyteam-manager/schemas";
import { client } from "@/lib/amplify";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

interface MatchdayLineupPitchProps {
  players: ReadonlyArray<VirtualPlayer>;
  onSaved?: () => void;
}

export function MatchdayLineupPitch({ players, onSaved }: MatchdayLineupPitchProps) {
  const activePlayers = useMemo(() => players.filter((p) => p.status === "active"), [players]);

  const [starters, setStarters] = useState<Record<number, string | null>>(() => {
    const map: Record<number, string | null> = {};
    for (const pos of STARTING_POSITIONS) {
      map[pos.number] = null;
    }
    for (const p of activePlayers) {
      if (p.lineupSlot && p.lineupSlot >= 1 && p.lineupSlot <= 15) {
        map[p.lineupSlot] = p.id;
      }
    }
    return map;
  });

  const [replacementIds, setReplacementIds] = useState<Array<string>>(() => {
    const assignedStarterIds = new Set(
      Object.values(starters).filter((id): id is string => id !== null),
    );
    const remaining = activePlayers.filter((p) => !assignedStarterIds.has(p.id));
    return remaining.sort((a, b) => (a.lineupSlot ?? 99) - (b.lineupSlot ?? 99)).map((p) => p.id);
  });

  const [draggedPlayerId, setDraggedPlayerId] = useState<string | null>(null);
  const [dragOverSlot, setDragOverSlot] = useState<number | null>(null);
  const [dragOverBenchIndex, setDragOverBenchIndex] = useState<number | null>(null);
  const [isSaving, setIsSaving] = useState(false);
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

    setStarters((prev) => ({
      ...prev,
      [slotNumber]: null,
    }));

    setReplacementIds((prev) => {
      const withoutRemoved = prev.filter((id) => id !== removedId);
      return [...withoutRemoved, removedId];
    });
  }

  function handleDropOnPitchSlot(targetSlot: number) {
    if (!draggedPlayerId) {
      return;
    }
    setDragOverSlot(null);

    const displacedPlayerId = starters[targetSlot] ?? null;
    if (displacedPlayerId === draggedPlayerId) {
      setDraggedPlayerId(null);
      return;
    }

    let sourcePitchSlot: number | null = null;
    for (const [slotStr, pid] of Object.entries(starters)) {
      if (pid === draggedPlayerId) {
        sourcePitchSlot = Number(slotStr);
        break;
      }
    }

    setStarters((prev) => {
      const next = { ...prev };
      next[targetSlot] = draggedPlayerId;
      if (sourcePitchSlot !== null) {
        next[sourcePitchSlot] = null;
      }
      return next;
    });

    setReplacementIds((prev) => {
      const withoutDragged = prev.filter((id) => id !== draggedPlayerId);
      if (displacedPlayerId) {
        const withoutDisplaced = withoutDragged.filter((id) => id !== displacedPlayerId);
        return [...withoutDisplaced, displacedPlayerId];
      }
      return withoutDragged;
    });

    setDraggedPlayerId(null);
  }

  function handleDropOnBench(targetIndex?: number) {
    if (!draggedPlayerId) {
      return;
    }
    setDragOverBenchIndex(null);

    let sourcePitchSlot: number | null = null;
    for (const [slotStr, pid] of Object.entries(starters)) {
      if (pid === draggedPlayerId) {
        sourcePitchSlot = Number(slotStr);
        break;
      }
    }

    if (sourcePitchSlot !== null) {
      setStarters((prev) => ({
        ...prev,
        [sourcePitchSlot]: null,
      }));
    }

    setReplacementIds((prev) => {
      const filtered = prev.filter((id) => id !== draggedPlayerId);
      if (typeof targetIndex === "number" && targetIndex >= 0 && targetIndex <= filtered.length) {
        const copy = [...filtered];
        copy.splice(targetIndex, 0, draggedPlayerId);
        return copy;
      }
      return [...filtered, draggedPlayerId];
    });

    setDraggedPlayerId(null);
  }

  function handleAutoFillLineup() {
    const orderedIds = activePlayers.map((p) => p.id);
    const nextStarters: Record<number, string | null> = {};
    STARTING_POSITIONS.forEach((pos, idx) => {
      nextStarters[pos.number] = orderedIds[idx] ?? null;
    });
    setStarters(nextStarters);
    setReplacementIds(orderedIds.slice(15));
    setStatusMessage("Auto-filled Starting XV and 10 Replacements.");
  }

  async function handleSaveLineup() {
    setIsSaving(true);
    setStatusMessage(null);

    try {
      const updates: Array<{ id: string; lineupSlot: number }> = [];

      for (const [slotStr, pid] of Object.entries(starters)) {
        if (pid) {
          updates.push({ id: pid, lineupSlot: Number(slotStr) });
        }
      }

      replacementIds.forEach((pid, index) => {
        updates.push({ id: pid, lineupSlot: 16 + index });
      });

      await Promise.all(
        updates.map((u) =>
          client.models.Player.update({
            id: u.id,
            lineupSlot: u.lineupSlot,
          }),
        ),
      );

      setStatusMessage("Matchday lineup & replacement order saved!");
      onSaved?.();
    } catch (error) {
      setStatusMessage(error instanceof Error ? error.message : "Failed to save lineup.");
    } finally {
      setIsSaving(false);
    }
  }

  const assignedStarterCount = Object.values(starters).filter(Boolean).length;

  return (
    <Card className="border-slate-800 bg-slate-900 text-slate-100">
      <CardHeader className="flex flex-col gap-4 border-b border-slate-800 pb-4 md:flex-row md:items-center md:justify-between">
        <div>
          <CardTitle className="text-xl font-bold">
            Matchday Lineup ({assignedStarterCount}/15 Starters • {replacementIds.length}{" "}
            Unpositioned / Replacements)
          </CardTitle>
          <CardDescription className="text-slate-400">
            Drag players onto pitch positions (matching position groups highlight in green). Drag
            replacements to reorder #16–#25.
          </CardDescription>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" size="sm" onClick={handleAutoFillLineup}>
            Auto-Assign 1–25
          </Button>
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

      <CardContent className="pt-6">
        {statusMessage && (
          <div className="mb-4 rounded-md border border-sky-500/40 bg-sky-950/50 p-3 text-xs text-sky-300">
            {statusMessage}
          </div>
        )}

        <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
          {/* Graphical Rugby Pitch */}
          <div className="relative mx-auto aspect-[68/100] w-full max-w-[660px] overflow-hidden rounded-xl border-2 border-emerald-700/70 bg-emerald-950 shadow-inner">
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
                borderClass = "border-emerald-400/75 bg-slate-900/90 ring-1 ring-emerald-400/40";
              } else if (assignedPlayer) {
                borderClass = "border-slate-700 bg-slate-900/95 hover:border-sky-400";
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
          {/* Right Column: Unpositioned / Reorderable Replacements (#16 - #25) */}
          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              handleDropOnBench();
            }}
            className="flex flex-col rounded-xl border border-slate-800 bg-slate-950/60 p-4"
          >
            <div className="mb-3">
              <h3 className="text-sm font-bold text-slate-100">
                Replacements &amp; Unpositioned ({replacementIds.length})
              </h3>
              <p className="text-xs text-slate-400">
                Drag onto the pitch to start, or drag up/down to set bench order (#16–#25).
              </p>
            </div>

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
                        : "border-slate-800 bg-slate-900 hover:border-slate-600"
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">
                          #{16 + idx}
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
                  All active players are assigned to the Starting XV.
                </div>
              )}
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
