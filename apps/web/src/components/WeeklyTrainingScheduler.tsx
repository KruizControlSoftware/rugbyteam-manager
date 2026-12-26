import { assertServiceResult } from "@/lib/manager-data";
import { useDashboardWrite } from "./DashboardRefresh";
import { useRecovery } from "@/components/RecoveryProvider";
import { useState } from "react";
import {
  DAYS_PER_TRAINING_WEEK,
  MAX_TRAINING_LANES_PER_DAY,
  PLAYER_ATTRIBUTE_RULES,
  TRAINING_ELIGIBILITY_LABELS,
  canFitInCell,
  findEntryOccupyingCell,
  getGmtDayInfo,
} from "@rugbyteam-manager/schemas";
import type {
  AttributePreviewBar,
  PlayerTrainingBenefit,
  TrainingOption,
  TrainingScheduleEntry,
  VirtualPlayer,
} from "@rugbyteam-manager/schemas";
import { loadAmplifyDataClient } from "@/lib/load-amplify-data-client";
import { TrainingDrillIcon } from "@/components/TrainingDrillIcon";
import { RatingValue, playerRatingStyle } from "@/components/ui/rating";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

interface WeeklyTrainingSchedulerProps {
  managerProfileId: string;
  currentWeek: number;
  displayWeek: number;
  players: ReadonlyArray<VirtualPlayer>;
  trainingOptions: ReadonlyArray<TrainingOption>;
  scheduleEntries: ReadonlyArray<TrainingScheduleEntry>;
  onRefresh: () => void;
}

const DAY_META: ReadonlyArray<{
  day: number;
  shortName: string;
  matchTag: string;
}> = [
  { day: 1, shortName: "Mon (D1)", matchTag: "League Match" },
  { day: 2, shortName: "Tue (D2)", matchTag: "League Match" },
  { day: 3, shortName: "Wed (D3)", matchTag: "League Match" },
  { day: 4, shortName: "Thu (D4)", matchTag: "League Match" },
  { day: 5, shortName: "Fri (D5)", matchTag: "League Match" },
];

type NumericAttrKey = Exclude<
  keyof PlayerTrainingBenefit,
  "managerAttunement" | "playerSynergy" | "energyCost" | "moraleBoost"
>;

const PREVIEW_ATTR_KEYS: ReadonlyArray<NumericAttrKey> = [
  "constitution",
  "strength",
  "speed",
  "agility",
  "stamina",
  "handling",
  "tackling",
  "rucking",
  "kicking",
  "vision",
  "composure",
  "discipline",
  "aggression",
];

function buildPlayerPreviewBars(
  player: VirtualPlayer,
  targetEntry: TrainingScheduleEntry,
  allEntries: ReadonlyArray<TrainingScheduleEntry>,
  optionMap: ReadonlyMap<string, TrainingOption>,
): Array<AttributePreviewBar & { key: NumericAttrKey }> {
  const targetOption = optionMap.get(targetEntry.trainingOptionId);
  if (!targetOption) {
    return [];
  }

  const priorUnapplied: Partial<Record<NumericAttrKey, number>> = {};

  for (const entry of allEntries) {
    if (entry.id === targetEntry.id) {
      continue;
    }
    if (entry.status === "completed") {
      continue;
    }
    if (entry.startDay >= targetEntry.startDay) {
      continue;
    }
    if (!entry.participantIds.includes(player.id)) {
      continue;
    }

    const opt = optionMap.get(entry.trainingOptionId);
    if (!opt) {
      continue;
    }

    for (const key of PREVIEW_ATTR_KEYS) {
      const delta = opt.playerBenefit[key];
      if (typeof delta === "number" && delta !== 0) {
        priorUnapplied[key] = (priorUnapplied[key] ?? 0) + delta;
      }
    }
  }

  return PREVIEW_ATTR_KEYS.map((key) => {
    const label = key === "aggression" ? "Aggression" : PLAYER_ATTRIBUTE_RULES[key].label;
    const max = key === "aggression" ? 100 : PLAYER_ATTRIBUTE_RULES[key].max;
    return {
      key,
      label,
      currentValue: player[key],
      priorUnappliedGain: priorUnapplied[key] ?? 0,
      thisExerciseDelta: targetOption.playerBenefit[key] ?? 0,
      max,
    };
  });
}

export function WeeklyTrainingScheduler({
  managerProfileId,
  currentWeek,
  displayWeek,
  players,
  trainingOptions,
  scheduleEntries,
  onRefresh,
}: WeeklyTrainingSchedulerProps) {
  const { dayOfWeek: todayDayOfWeek } = getGmtDayInfo();

  const [selectedCell, setSelectedCell] = useState<{
    day: number;
    lane: number;
  } | null>(null);
  const [addingPlayerToEntryId, setAddingPlayerToEntryId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const recover = useRecovery();
  useDashboardWrite(busyId !== null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const optionMap = new Map(trainingOptions.map((o) => [o.id, o]));
  const playerMap = new Map(players.map((p) => [p.id, p]));

  const fittingOptionsForSelectedCell = selectedCell
    ? trainingOptions.filter((opt) =>
        canFitInCell(
          scheduleEntries,
          selectedCell.day,
          selectedCell.lane,
          opt.durationDays,
          opt.trainingLanes,
        ),
      )
    : [];
  async function handleSelectDrillForCell(option: TrainingOption) {
    if (!selectedCell) {
      return;
    }
    if (selectedCell.day === todayDayOfWeek) {
      return;
    }

    setBusyId(option.id);
    setErrorMsg(null);
    try {
      const client = await loadAmplifyDataClient();
      const { errors, data } = await client.mutations.createTrainingScheduleForManager({
        managerProfileId,
        trainingOptionId: option.id,
        exerciseName: option.name,
        weekNumber: currentWeek,
        startDay: selectedCell.day,
        laneIndex: selectedCell.lane,
        durationDays: option.durationDays,
        trainingLanes: option.trainingLanes,
        participantIds: JSON.stringify([]),
      });

      assertServiceResult(errors, "Could not place drill.", data === true);

      setSelectedCell(null);
      onRefresh();
    } catch (error) {
      if (recover(error)) {
        return;
      }
      setErrorMsg(error instanceof Error ? error.message : "Failed to assign exercise.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleRemoveDrill(entry: TrainingScheduleEntry) {
    if (entry.startDay === todayDayOfWeek) {
      return;
    }

    setBusyId(entry.id);
    setErrorMsg(null);
    try {
      const client = await loadAmplifyDataClient();
      const { data, errors } = await client.mutations.removeOwnedTrainingSchedule({
        managerProfileId,
        trainingScheduleId: entry.id,
      });
      assertServiceResult(errors, "Could not delete drill.", data === true);

      setSelectedCell({ day: entry.startDay, lane: entry.laneIndex });
      setAddingPlayerToEntryId(null);
      onRefresh();
    } catch (error) {
      if (recover(error)) {
        return;
      }
      setErrorMsg(error instanceof Error ? error.message : "Failed to remove exercise.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleAddPlayerToEntry(entry: TrainingScheduleEntry, playerId: string) {
    if (entry.startDay === todayDayOfWeek) {
      return;
    }
    if (entry.participantIds.includes(playerId)) {
      return;
    }

    setBusyId(entry.id);
    setErrorMsg(null);
    try {
      const client = await loadAmplifyDataClient();
      const nextIds = [...entry.participantIds, playerId];
      const { errors, data } = await client.mutations.updateTrainingParticipants({
        managerProfileId,
        trainingScheduleId: entry.id,
        participantIds: JSON.stringify(nextIds),
      });
      assertServiceResult(errors, "Could not add player.", data === true);
      onRefresh();
    } catch (error) {
      if (recover(error)) {
        return;
      }
      setErrorMsg(error instanceof Error ? error.message : "Failed to add player.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleRemovePlayerFromEntry(entry: TrainingScheduleEntry, playerId: string) {
    if (entry.startDay === todayDayOfWeek) {
      return;
    }

    setBusyId(entry.id);
    setErrorMsg(null);
    try {
      const client = await loadAmplifyDataClient();
      const nextIds = entry.participantIds.filter((id) => id !== playerId);
      const { errors, data } = await client.mutations.updateTrainingParticipants({
        managerProfileId,
        trainingScheduleId: entry.id,
        participantIds: JSON.stringify(nextIds),
      });
      assertServiceResult(errors, "Could not remove player.", data === true);
      onRefresh();
    } catch (error) {
      if (recover(error)) {
        return;
      }
      setErrorMsg(error instanceof Error ? error.message : "Failed to remove player.");
    } finally {
      setBusyId(null);
    }
  }

  function getAvailablePlayersForEntry(
    entry: TrainingScheduleEntry,
    option: TrainingOption,
  ): Array<VirtualPlayer> {
    const endDay = entry.startDay + entry.durationDays - 1;
    const busyPlayerIds = new Set<string>();

    for (const other of scheduleEntries) {
      const otherEnd = other.startDay + other.durationDays - 1;
      const overlapsDay = entry.startDay <= otherEnd && endDay >= other.startDay;
      if (overlapsDay) {
        for (const pid of other.participantIds) {
          busyPlayerIds.add(pid);
        }
      }
    }

    return players.filter((p) => {
      if (option.eligible === "active" && p.status !== "active") {
        return false;
      }
      return !busyPlayerIds.has(p.id);
    });
  }
  return (
    <Card className="border-slate-800">
      <CardHeader className="border-b border-slate-800">
        <CardTitle className="text-xl font-bold">
          Weekly Training Planner — Week {displayWeek}
        </CardTitle>
        <CardDescription className="text-slate-400">
          Select any empty slot (up to {MAX_TRAINING_LANES_PER_DAY} lanes/day,{" "}
          {DAYS_PER_TRAINING_WEEK} days/week) to assign an exercise. Today&apos;s slots are locked.
          Training runs Monday to Friday.
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-5">
        {errorMsg && (
          <div className="rounded-md border border-red-500/40 bg-red-950/50 p-3 text-xs text-red-300">
            {errorMsg}
          </div>
        )}

        {/* Filtered Drill Picker when an Empty Container is Selected */}
        {selectedCell && (
          <div className="rounded-xl border border-sky-500/50 bg-card-deep p-4">
            <div className="mb-3 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-sky-300">
                  Select Exercise for Day {selectedCell.day} — Lane {selectedCell.lane + 1}
                </h3>
                <p className="text-xs text-slate-400">
                  Showing only exercises that fit the remaining free containers from this slot.
                  Hover over any option for full stats.
                </p>
              </div>
              <Button type="button" size="sm" variant="ghost" onClick={() => setSelectedCell(null)}>
                Close
              </Button>
            </div>

            {fittingOptionsForSelectedCell.length === 0 ? (
              <p className="text-xs text-slate-400">
                No training options fit into the remaining space from Day {selectedCell.day}, Lane{" "}
                {selectedCell.lane + 1}.
              </p>
            ) : (
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {fittingOptionsForSelectedCell.map((opt) => (
                  <Tooltip key={opt.id}>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        disabled={busyId === opt.id}
                        onClick={() => {
                          void handleSelectDrillForCell(opt);
                        }}
                        className="flex items-center gap-3 rounded-lg border border-slate-800 bg-card p-2.5 text-left transition hover:border-sky-500 hover:bg-card-raised"
                      >
                        <TrainingDrillIcon
                          name={opt.name}
                          level={opt.level}
                          className="h-9 w-9 shrink-0"
                        />
                        <div className="min-w-0">
                          <div className="truncate text-xs font-bold text-slate-100">
                            {opt.name}
                          </div>
                          <div className="text-[11px] text-slate-400">
                            {opt.durationDays}d • {opt.trainingLanes} lane(s) • Max{" "}
                            {opt.maxParticipants} ({TRAINING_ELIGIBILITY_LABELS[opt.eligible]})
                          </div>
                        </div>
                      </button>
                    </TooltipTrigger>
                    <TooltipContent className="max-w-sm space-y-2 border-slate-700 bg-slate-950 p-3 text-xs text-slate-200">
                      <div className="font-bold text-sky-300">
                        {opt.name} ({opt.level})
                      </div>
                      <p className="text-slate-300">{opt.description}</p>
                      <div className="text-[11px] text-slate-400">
                        Duration: {opt.durationDays} day(s) • Lanes: {opt.trainingLanes} • Eligible:{" "}
                        {TRAINING_ELIGIBILITY_LABELS[opt.eligible]} (max {opt.maxParticipants})
                      </div>
                      <div className="flex flex-wrap gap-1 pt-1">
                        {Object.entries(opt.teamBenefit).map(([k, v]) =>
                          typeof v === "number" && v > 0 ? (
                            <span
                              key={k}
                              className="rounded bg-emerald-950 px-1.5 py-0.5 text-[10px] text-emerald-300"
                            >
                              Team {k}: +{v}
                            </span>
                          ) : null,
                        )}
                        {Object.entries(opt.playerBenefit).map(([k, v]) =>
                          typeof v === "number" && v !== 0 ? (
                            <span
                              key={k}
                              className={`rounded px-1.5 py-0.5 text-[10px] ${
                                k === "energyCost"
                                  ? "bg-rose-950 text-rose-300"
                                  : "bg-amber-950 text-amber-300"
                              }`}
                            >
                              {k === "energyCost"
                                ? `Energy: -${v}`
                                : `${k}: ${v > 0 ? `+${v}` : v}`}
                            </span>
                          ) : null,
                        )}
                      </div>
                    </TooltipContent>
                  </Tooltip>
                ))}
              </div>
            )}
          </div>
        )}

        {/* 5-Day x 3-Lane Visual Grid */}
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
          {DAY_META.map(({ day, shortName, matchTag }) => {
            const isTodayLocked = day === todayDayOfWeek;

            return (
              <div
                key={day}
                className={`flex flex-col rounded-xl border p-2.5 ${
                  isTodayLocked
                    ? "border-amber-500/50 bg-amber-950/10"
                    : "border-slate-800 bg-card-deep"
                }`}
              >
                <div className="mb-2 border-b border-slate-800 pb-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-100">{shortName}</span>
                    {isTodayLocked && (
                      <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[9px] font-bold uppercase text-amber-300">
                        Locked Today
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 text-[10px] font-medium text-sky-400">⚽ {matchTag}</div>
                </div>

                <div className="space-y-2.5">
                  {[0, 1, 2].map((lane) => {
                    const occupant = findEntryOccupyingCell(scheduleEntries, day, lane);
                    const isSelected = selectedCell?.day === day && selectedCell?.lane === lane;

                    // Empty Slot Container
                    if (!occupant) {
                      return (
                        <button
                          key={lane}
                          type="button"
                          disabled={isTodayLocked}
                          onClick={() => {
                            setAddingPlayerToEntryId(null);
                            setSelectedCell({ day, lane });
                          }}
                          className={`flex min-h-[76px] w-full flex-col items-center justify-center rounded-lg border border-dashed p-2 text-center text-[11px] transition ${
                            isTodayLocked
                              ? "cursor-not-allowed border-slate-800 bg-slate-950/30 text-slate-600"
                              : isSelected
                                ? "border-sky-400 bg-sky-950/40 font-semibold text-sky-200 ring-1 ring-sky-400"
                                : "border-slate-700/80 bg-slate-900/40 text-slate-400 hover:border-sky-500/60 hover:text-slate-200"
                          }`}
                        >
                          <span>Lane {lane + 1}</span>
                          <span className="text-[10px] opacity-80">
                            {isTodayLocked
                              ? "Locked"
                              : isSelected
                                ? "Selected — Pick Drill Above"
                                : "+ Select Slot"}
                          </span>
                        </button>
                      );
                    }

                    // Continuation Container for Multi-Day / Multi-Lane Exercise
                    const isOriginCell = occupant.startDay === day && occupant.laneIndex === lane;
                    const option = optionMap.get(occupant.trainingOptionId);

                    if (!isOriginCell) {
                      return (
                        <div
                          key={lane}
                          className="rounded-lg border border-sky-800/40 bg-sky-950/20 p-2 text-[10px] text-sky-300/80"
                        >
                          <div className="truncate font-semibold">↳ {occupant.exerciseName}</div>
                          <div className="text-[9px] text-slate-400">
                            Day {day - occupant.startDay + 1}/{occupant.durationDays}
                            <span className="hidden sm:inline"> • Lane {lane + 1}</span>
                          </div>
                        </div>
                      );
                    }

                    // Origin Container
                    const canAddMorePlayers =
                      !isTodayLocked &&
                      option !== undefined &&
                      occupant.participantIds.length < option.maxParticipants;

                    const availablePlayers =
                      option && addingPlayerToEntryId === occupant.id
                        ? getAvailablePlayersForEntry(occupant, option)
                        : [];

                    return (
                      <div
                        key={lane}
                        className="rounded-lg border border-slate-700 bg-card p-2 text-[11px]"
                      >
                        {/* Top Row: SVG Icon + Hover Info + Delete Icon */}
                        <div className="flex items-start justify-between gap-1.5">
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <button
                                type="button"
                                className="flex min-w-0 items-center gap-1.5 text-left"
                              >
                                <TrainingDrillIcon
                                  name={occupant.exerciseName}
                                  level={option?.level ?? "Team"}
                                  className="hidden h-8 w-8 shrink-0 sm:block"
                                />
                                <div className="min-w-0">
                                  <div className="line-clamp-2 font-bold leading-tight text-slate-100">
                                    {occupant.exerciseName}
                                  </div>
                                  <div className="text-[9px] text-slate-400">
                                    {occupant.durationDays} day
                                    {occupant.durationDays === 1 ? "" : "s"} · {occupant.status}
                                  </div>
                                </div>
                              </button>
                            </TooltipTrigger>

                            {option && (
                              <TooltipContent className="max-w-xs space-y-1.5 border-slate-700 bg-slate-950 p-3 text-xs text-slate-200">
                                <div className="font-bold text-sky-300">{option.name}</div>
                                <p className="text-[11px] text-slate-400">
                                  {occupant.trainingLanes} training lane
                                  {occupant.trainingLanes === 1 ? "" : "s"} ·{" "}
                                  {occupant.participantIds.length}/{option.maxParticipants}{" "}
                                  participants
                                </p>
                                <p className="text-[11px] text-slate-300">{option.description}</p>
                                <div className="flex flex-wrap gap-1 pt-1">
                                  {Object.entries(option.teamBenefit).map(([k, v]) =>
                                    typeof v === "number" && v > 0 ? (
                                      <span
                                        key={k}
                                        className="rounded bg-emerald-950 px-1.5 py-0.5 text-[10px] text-emerald-300"
                                      >
                                        {k}: +{v}
                                      </span>
                                    ) : null,
                                  )}
                                  {Object.entries(option.playerBenefit).map(([k, v]) =>
                                    typeof v === "number" && v !== 0 ? (
                                      <span
                                        key={k}
                                        className="rounded bg-amber-950 px-1.5 py-0.5 text-[10px] text-amber-300"
                                      >
                                        {k === "energyCost"
                                          ? `Energy: -${v}`
                                          : `${k}: ${v > 0 ? `+${v}` : v}`}
                                      </span>
                                    ) : null,
                                  )}
                                </div>
                              </TooltipContent>
                            )}
                          </Tooltip>

                          {!isTodayLocked && (
                            <button
                              type="button"
                              title="Remove exercise"
                              onClick={() => {
                                void handleRemoveDrill(occupant);
                              }}
                              className="rounded p-0.5 text-slate-400 hover:bg-rose-950 hover:text-rose-400"
                            >
                              ✕
                            </button>
                          )}
                        </div>

                        {/* '+' Button to Add Participants */}
                        {canAddMorePlayers && (
                          <div className="mt-2">
                            <button
                              type="button"
                              onClick={() =>
                                setAddingPlayerToEntryId(
                                  addingPlayerToEntryId === occupant.id ? null : occupant.id,
                                )
                              }
                              className="flex w-full items-center justify-center rounded border border-dashed border-emerald-500/40 bg-emerald-950/30 py-0.5 text-[11px] font-bold text-emerald-300 hover:bg-emerald-950/60"
                            >
                              + Add Player ({occupant.participantIds.length}/
                              {option.maxParticipants})
                            </button>

                            {addingPlayerToEntryId === occupant.id && (
                              <div className="mt-1.5 max-h-32 overflow-y-auto rounded border border-slate-700 bg-card-deep p-1">
                                {availablePlayers.length === 0 ? (
                                  <div className="p-1 text-[10px] text-slate-500">
                                    No eligible free players left.
                                  </div>
                                ) : (
                                  availablePlayers.map((p) => (
                                    <button
                                      key={p.id}
                                      type="button"
                                      onClick={() => {
                                        void handleAddPlayerToEntry(occupant, p.id);
                                      }}
                                      className="block w-full truncate rounded px-1.5 py-0.5 text-left text-[10px] text-slate-200 hover:bg-sky-900/60"
                                    >
                                      + {p.name} ({p.positionGroup})
                                    </button>
                                  ))
                                )}
                              </div>
                            )}
                          </div>
                        )}
                        {/* Current ratings and the two separate projected training gains. */}
                        {occupant.participantIds.length > 0 && (
                          <ul className="mt-2 space-y-1 border-t border-slate-800 pt-1.5">
                            {occupant.participantIds.map((pid) => {
                              const player = playerMap.get(pid);
                              if (!player) {
                                return null;
                              }

                              const bars = buildPlayerPreviewBars(
                                player,
                                occupant,
                                scheduleEntries,
                                optionMap,
                              );

                              return (
                                <li
                                  key={pid}
                                  className="flex items-center justify-between gap-1 rounded bg-slate-950/70 px-1.5 py-0.5"
                                >
                                  <Tooltip>
                                    <TooltipTrigger asChild>
                                      <button
                                        type="button"
                                        className="truncate text-left text-[10px] text-slate-200 underline decoration-slate-700 decoration-dotted"
                                      >
                                        {player.name}
                                      </button>
                                    </TooltipTrigger>

                                    <TooltipContent className="w-64 space-y-1.5 border-slate-700 bg-slate-950 p-3 text-xs text-slate-200">
                                      <div className="font-bold text-slate-100">
                                        {player.name} — Attribute Preview
                                      </div>
                                      <div className="space-y-1">
                                        {bars.map((b) => {
                                          const currentPct = Math.min(
                                            100,
                                            (b.currentValue / b.max) * 100,
                                          );
                                          const bluePct = Math.min(
                                            100 - currentPct,
                                            (Math.max(0, b.priorUnappliedGain) / b.max) * 100,
                                          );
                                          const yellowPct = Math.min(
                                            100 - currentPct - bluePct,
                                            (Math.max(0, b.thisExerciseDelta) / b.max) * 100,
                                          );

                                          return (
                                            <div key={b.key}>
                                              <div className="flex justify-between text-[10px]">
                                                <span>{b.label}</span>
                                                <span className="tabular-nums">
                                                  <RatingValue
                                                    inTooltip
                                                    player={player}
                                                    value={b.currentValue}
                                                    attribute={b.key}
                                                  />
                                                  {b.priorUnappliedGain > 0 && (
                                                    <span className="text-sky-400">
                                                      +{b.priorUnappliedGain}
                                                    </span>
                                                  )}
                                                  {b.thisExerciseDelta !== 0 && (
                                                    <span className="text-amber-400">
                                                      {b.thisExerciseDelta > 0
                                                        ? `+${b.thisExerciseDelta}`
                                                        : b.thisExerciseDelta}
                                                    </span>
                                                  )}
                                                </span>
                                              </div>
                                              <div className="flex h-1.5 w-full overflow-hidden rounded bg-slate-800">
                                                <div
                                                  style={{
                                                    width: `${currentPct}%`,
                                                  }}
                                                  className={`bg-current ${playerRatingStyle(player, b.key, b.currentValue)}`}
                                                />
                                                <div
                                                  style={{
                                                    width: `${bluePct}%`,
                                                  }}
                                                  className="bg-sky-400"
                                                />
                                                <div
                                                  style={{
                                                    width: `${yellowPct}%`,
                                                  }}
                                                  className="bg-amber-400"
                                                />
                                              </div>
                                            </div>
                                          );
                                        })}
                                      </div>
                                    </TooltipContent>
                                  </Tooltip>

                                  {!isTodayLocked && (
                                    <button
                                      type="button"
                                      title="Remove player"
                                      onClick={() => {
                                        void handleRemovePlayerFromEntry(occupant, pid);
                                      }}
                                      className="shrink-0 px-1 text-[11px] font-bold text-rose-400 hover:text-rose-300"
                                    >
                                      −
                                    </button>
                                  )}
                                </li>
                              );
                            })}
                          </ul>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}
