import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Info, LockKeyhole, Plus, X } from "lucide-react";
import {
  MAX_TRAINING_LANES_PER_DAY,
  findEntryOccupyingCell,
  finishedDisplacedDrill,
  getGmtDayInfo,
  getGmtWeekStartDate,
  activeTrainingRemovalLock,
  multiDayDrillLocked,
  nextTrainingEntries,
  nextTrainingWeekStart,
  readTrainingPlan,
  releasedTrainingDay,
  resolveTrainingLanes,
  trainingLaneMask,
  completedTrainingGain,
  hasPartialTraining,
} from "@rugbyteam-manager/schemas";
import type {
  TeamChemistryInput,
  TrainingOption,
  TrainingScheduleEntry,
  VirtualPlayer,
} from "@rugbyteam-manager/schemas";
import { assertServiceResult } from "@/lib/manager-data";
import { loadAmplifyDataClient } from "@/lib/load-amplify-data-client";
import {
  availableForTraining,
  buildPlayerPreviewBars,
  eligibleDrills,
  scheduledEnergy,
  trainingBooking,
  trainingDayOfMonth,
  trainingDays,
  rollingTrainingGrid,
  displacedDrillDay,
} from "@/lib/training-planner";
import { useDashboardSave } from "./DashboardRefresh";
import { useRecovery } from "./RecoveryProvider";
import { PlayerTooltip } from "./SquadPlayerAttributes";
import { PlayerName } from "./PlayerName";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "./ui/card";
import { FloatingNotice, PendingNotice } from "./ui/notice";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogFooter } from "./ui/dialog";
import { TextHint } from "./ui/tooltip";
import { DrillDrawer, DrillEffects } from "./TrainingDrills";
import { TrainingDrillIcon } from "./TrainingDrillIcon";
import type { TrainingCell } from "@/lib/training-planner";
import { TrainingPlayers } from "./TrainingPlayers";

const trainingTimes =
  "After 16:00 GMT, signing in processes today’s training if it’s still pending. Otherwise, the daily rollover processes it at midnight GMT before attribute losses and the other rollover steps.";

interface WeeklyTrainingSchedulerProps {
  managerProfileId: string;
  currentWeek: number;
  trainingRevision: string;
  nextTrainingPlan?: string;
  processedDate?: string | null;
  requestRefresh?: () => void;
  now?: Date;
  displayWeek: number;
  players: ReadonlyArray<VirtualPlayer>;
  teamSkills?: TeamChemistryInput;
  trainingOptions: ReadonlyArray<TrainingOption>;
  scheduleEntries: ReadonlyArray<TrainingScheduleEntry>;
  onRefresh: () => Promise<void> | void;
}

export function WeeklyTrainingScheduler(props: WeeklyTrainingSchedulerProps) {
  const [openedAt] = useState(() => new Date());
  const now = props.now ?? openedAt;
  // Hold the viewed week across midnight but retire any open editor, so
  // a pending choice cannot silently move to the next unlocked date.
  const [planning, setPlanning] = useState(false);
  return (
    <TrainingWeekGrid
      key={
        getGmtDayInfo(now).gmtDateStr +
        "-" +
        releasedTrainingDay(now, props.processedDate, props.scheduleEntries)
      }
      {...props}
      now={now}
      planning={planning}
      setPlanning={setPlanning}
    />
  );
}

function fitDrillIcons(calendar: HTMLDivElement) {
  // Measure the size-contained spaces, never the already constrained SVGs.
  // This lets the whole week grow again when the smallest slot disappears.
  const spaces = calendar.querySelectorAll<HTMLElement>(".training-slot-icon");
  function resize() {
    let smallest = Infinity;
    for (const space of spaces) {
      const icon = space.firstElementChild;
      if (!icon || getComputedStyle(icon).display === "none") {
        continue;
      }
      const { width, height } = space.getBoundingClientRect();
      if (width && height) {
        smallest = Math.min(smallest, width, height);
      }
    }
    calendar.style.setProperty(
      "--training-icon-size",
      Number.isFinite(smallest) ? smallest + "px" : "",
    );
  }
  const observer = new ResizeObserver(resize);
  spaces.forEach((space) => observer.observe(space));
  resize();
  return () => {
    observer.disconnect();
    calendar.style.removeProperty("--training-icon-size");
  };
}

function TrainingWeekGrid({
  planning,
  setPlanning,
  managerProfileId,
  currentWeek: liveWeek,
  nextTrainingPlan,
  processedDate,
  requestRefresh,
  now,
  trainingRevision,
  displayWeek,
  players,
  trainingOptions,
  teamSkills,
  scheduleEntries: currentEntries,
  onRefresh,
}: WeeklyTrainingSchedulerProps & {
  now: Date;
  planning: boolean;
  setPlanning: (active: boolean) => void;
}) {
  const { dayOfWeek: todayDayOfWeek, gmtDateStr } = getGmtDayInfo(now);
  const plan = readTrainingPlan(nextTrainingPlan);
  const monday = getGmtWeekStartDate(now);
  const nextMonday = nextTrainingWeekStart(now);
  const revealed = releasedTrainingDay(now, processedDate, currentEntries);
  const pending = todayDayOfWeek <= 5 && now.getUTCHours() >= 16 && revealed < todayDayOfWeek;
  const awaitingRollover = revealed < Math.min(todayDayOfWeek - 1, trainingDays.length);
  const dayHeaders = trainingDays.map((name, index) => {
    const nextWeek = planning || index < revealed;
    return {
      name,
      label: `${name} (${trainingDayOfMonth(nextWeek ? nextMonday : monday, index)})`,
      isToday: !nextWeek && index + 1 === todayDayOfWeek,
    };
  });
  const live = currentEntries.filter((entry) => !finishedDisplacedDrill(entry));
  const training = useDashboardSave("training");
  const busy = training.pending !== null;
  const preview = training.preview?.revision === trainingRevision ? training.preview : undefined;
  // A change to this week also changes the default bookings inherited next week.
  const projectedWeek = preview?.week === liveWeek ? preview.entries : currentEntries;
  const next = nextTrainingEntries(projectedWeek, plan);
  const isNext = (entry: TrainingScheduleEntry) => entry.weekNumber === liveWeek + 1;
  // Check once at the cutoff. Sign-in, match events and the dashboard's
  // activation/rollover reads provide subsequent updates without polling.
  useEffect(() => {
    if (!pending || !requestRefresh) {
      return;
    }
    function check() {
      if (document.visibilityState === "visible") {
        requestRefresh?.();
      }
    }
    const timer = window.setTimeout(check, 500 + Math.random() * 3000);
    return () => window.clearTimeout(timer);
  }, [pending, requestRefresh, gmtDateStr]);
  const changeLocked = (entry: TrainingScheduleEntry) =>
    isNext(entry) ? entry.startDay > revealed : entry.startDay <= todayDayOfWeek;
  const removalLocked = (entry: TrainingScheduleEntry) =>
    isNext(entry)
      ? changeLocked(entry)
      : activeTrainingRemovalLock(entry, todayDayOfWeek, revealed) !== null;
  const cellLocked = (day: number) => day > revealed && (planning || day <= todayDayOfWeek);
  const [removing, setRemoving] = useState<{
    entry: TrainingScheduleEntry;
    revision: string;
    loss: number;
  } | null>(null);
  const [selectedCell, setSelectedCell] = useState<TrainingCell | null>(null);
  const [adding, setAdding] = useState<{
    id: string;
    revision: string;
    updatedAt?: string;
    nextWeek: boolean;
  } | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const editingNext = adding?.nextWeek ?? (!!selectedCell && selectedCell.day <= revealed);
  const bookingWeek = { managerProfileId, weekNumber: liveWeek + (editingNext ? 1 : 0) };
  const repeatPlan = editingNext ? undefined : plan;
  const scheduleEntries = editingNext ? next : live;
  const calendar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (calendar.current) {
      return fitDrillIcons(calendar.current);
    }
  }, [currentEntries, nextTrainingPlan, planning, preview, revealed, trainingOptions]);
  const shownLive = preview?.week === liveWeek ? preview.entries : live;
  const shownNext = preview?.week === liveWeek + 1 ? preview.entries : next;
  const overlayDay = !planning && revealed === todayDayOfWeek ? todayDayOfWeek : undefined;
  const clearedLanes = (plan?.clearedLanes?.[todayDayOfWeek] ?? 0) | (preview?.clearedLanes ?? 0);
  const gridEntries = rollingTrainingGrid(shownLive, shownNext, revealed, planning, overlayDay);
  const protectedBookings = next.filter(
    (row) => !currentEntries.some((source) => source.id === row.id),
  );
  const overlays = Array.from({ length: MAX_TRAINING_LANES_PER_DAY }, (_, lane) => {
    if (
      !overlayDay ||
      clearedLanes & (1 << lane) ||
      findEntryOccupyingCell(gridEntries, overlayDay, lane)
    ) {
      return null;
    }
    return findEntryOccupyingCell(shownLive, overlayDay, lane);
  });
  // The chooser can open against the optimistic layout while writes remain serialised.
  const drawerEntries = editingNext
    ? preview?.week === liveWeek + 1
      ? shownNext
      : next
    : shownLive;
  if (
    removing &&
    (removing.revision !== trainingRevision ||
      !live.some(
        (entry) =>
          entry.id === removing.entry.id &&
          entry.updatedAt === removing.entry.updatedAt &&
          entry.daysCompleted === removing.entry.daysCompleted &&
          !removalLocked(entry),
      ))
  ) {
    setRemoving(null);
  }
  const recover = useRecovery();
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const optionMap = new Map(trainingOptions.map((o) => [o.id, o]));
  const playerMap = new Map(players.map((p) => [p.id, p]));

  const target = scheduleEntries.find((entry) => entry.id === adding?.id);
  const targetOption = target && optionMap.get(target.trainingOptionId);
  function close() {
    setSelectedCell(null);
    setAdding(null);
    setErrorMsg(null);
  }
  function restoreFocus(event: Event) {
    event.preventDefault();
    const target = trigger.current?.isConnected ? trigger.current : calendar.current;
    target?.focus({ preventScroll: true });
  }
  // Do not rebase a pending selection onto another manager tab's changed booking.
  if (
    adding &&
    !busy &&
    (adding.revision !== trainingRevision ||
      !target ||
      !targetOption ||
      adding.updatedAt !== target.updatedAt ||
      changeLocked(target))
  ) {
    setAdding(null);
    setErrorMsg(
      "This drill changed or became locked. Check the schedule before selecting players again.",
    );
  }
  if (
    selectedCell &&
    !busy &&
    (cellLocked(selectedCell.day) ||
      findEntryOccupyingCell(gridEntries, selectedCell.day, selectedCell.lane))
  ) {
    setSelectedCell(null);
    setErrorMsg("This slot is no longer available. Choose another slot.");
  }
  // Retries keep the original version and payload, including through a lost
  // acknowledgement. Once confirmed, only the read may need retrying.
  function save(
    currentWeek: number,
    entries: ReadonlyArray<TrainingScheduleEntry>,
    message: string,
    write: (client: Awaited<ReturnType<typeof loadAmplifyDataClient>>) => Promise<void>,
    clearMask = 0,
  ) {
    setErrorMsg(null);
    return training.run({
      key: "schedule",
      preview: {
        revision: trainingRevision,
        week: currentWeek,
        entries,
        message,
        clearedLanes: clearMask,
      },
      policy: "retry",
      async write(active) {
        const client = await loadAmplifyDataClient();
        if (active()) {
          await write(client);
        }
      },
      refresh: onRefresh,
      failure(error) {
        // A rejected booking can be corrected in the original slot if still available.
        if (selectedCell) {
          setSelectedCell(selectedCell);
        }
        setErrorMsg(
          error instanceof Error ? error.message : "Could not save your training changes.",
        );
      },
    });
  }

  function handleSelectDrillForCell(option: TrainingOption) {
    if (busy || !selectedCell || cellLocked(selectedCell.day)) {
      return;
    }
    const { booking, pending } = trainingBooking(bookingWeek, selectedCell, option);
    setSelectedCell(null);
    const retained = editingNext
      ? resolveTrainingLanes(next, [pending], trainingDays.length, true).entries
      : live;
    return save(
      booking.weekNumber,
      [...retained, pending],
      "Scheduling " + option.name + "…",
      async (client) => {
        const { errors, data } = await client.mutations.createTrainingScheduleForManager({
          ...booking,
          settledTrainingDate: editingNext ? processedDate : undefined,
          expectedRevision: trainingRevision,
          participantIds: JSON.stringify([]),
        });
        assertServiceResult(
          errors,
          "Please reload to verify the training schedule.",
          data === true,
        );
      },
      editingNext ? trainingLaneMask(pending, todayDayOfWeek) : 0,
    );
  }

  function changeEntry(entry: TrainingScheduleEntry, nextIds?: Array<string>) {
    if (nextIds ? changeLocked(entry) : removalLocked(entry)) {
      setErrorMsg("Today’s training slots are locked.");
      return;
    }
    const expectedUpdatedAt = entry.updatedAt;
    if (!expectedUpdatedAt) {
      recover(new Error("Please reload the training schedule."));
      return;
    }
    const target = {
      managerProfileId,
      trainingScheduleId: entry.id,
      settledTrainingDate: isNext(entry) ? processedDate : undefined,
      expectedRevision: trainingRevision,
      expectedUpdatedAt,
    };
    const source = isNext(entry) ? next : live;
    const entries = nextIds
      ? source.map((item) => (item.id === entry.id ? { ...item, participantIds: nextIds } : item))
      : source.filter((item) => item.id !== entry.id);
    const message = nextIds ? "Updating players…" : "Removing " + entry.exerciseName + "…";
    return save(
      entry.weekNumber,
      entries,
      message,
      async (client) => {
        if (nextIds) {
          const { data, errors } = await client.mutations.updateTrainingParticipants({
            ...target,
            participantIds: JSON.stringify(nextIds),
          });
          assertServiceResult(errors, "Please reload to verify the participants.", data === true);
          close();
          return;
        }
        const { data, errors } = await client.mutations.removeOwnedTrainingSchedule(target);
        assertServiceResult(
          errors,
          "Please reload to verify the training schedule.",
          data === true,
        );
      },
      nextIds
        ? 0
        : trainingLaneMask(shownLive.find((row) => row.id === entry.id) ?? entry, todayDayOfWeek),
    );
  }

  function removeButton(entry: TrainingScheduleEntry) {
    if (removalLocked(entry)) {
      return null;
    }
    const active = !isNext(entry) && hasPartialTraining(entry);
    return (
      <button
        type="button"
        disabled={busy}
        aria-label={"Remove " + entry.exerciseName}
        aria-description={
          isNext(entry)
            ? "Remove next week’s drill and its participants only."
            : "Remove this drill and its participants from the schedule. Completed training results are kept."
        }
        onClick={(event) => {
          trigger.current = event.currentTarget;
          if (active) {
            setRemoving({
              entry,
              revision: trainingRevision,
              loss: 100 - completedTrainingGain(100, entry.durationDays, entry.daysCompleted),
            });
          } else {
            void changeEntry(entry);
          }
        }}
        className="grid size-7 shrink-0 place-items-center rounded text-white hover:bg-rose-950 hover:text-rose-300"
      >
        <X aria-hidden className="size-4" />
      </button>
    );
  }

  const notice = preview ? (
    <PendingNotice message={preview.message} />
  ) : (
    errorMsg && <FloatingNotice message={errorMsg} onDismiss={() => setErrorMsg(null)} />
  );
  return (
    <Card className="min-w-0 gap-4 border-slate-800 py-4">
      <CardHeader className="px-3 sm:px-5">
        <CardTitle className="text-xl font-bold">
          <TextHint text={trainingTimes}>
            <span>
              Weekly Training Planner — {planning && "Next week · "}
              <span className="whitespace-nowrap">
                {planning ? nextMonday : "Week " + displayWeek}
              </span>
            </span>
          </TextHint>
          {"\u00a0"}
          <TextHint text={trainingTimes} immediate>
            <span
              tabIndex={0}
              role="img"
              aria-label="Training and recovery times"
              className="inline-flex size-6 items-center justify-center rounded align-middle text-yellow-300 focus-visible:outline-2 focus-visible:outline-yellow-300"
            >
              <Info aria-hidden className="size-4" />
            </span>
          </TextHint>
        </CardTitle>
        <CardDescription className="text-sm text-slate-400">
          {planning
            ? "Only released weekdays are editable in next week’s plan."
            : "Released days show next week’s dates. Today opens for next week after 16:00 GMT once training is confirmed."}
          {awaitingRollover
            ? " Earlier days stay locked until training is confirmed."
            : pending && " Training is pending until sign-in, match processing or midnight GMT."}
          {(planning || revealed > 0 || plan) && (
            <button
              type="button"
              className="ml-2 font-semibold text-sky-300 underline"
              disabled={busy}
              aria-description={
                planning
                  ? "Return to this week’s training schedule."
                  : "View next week’s training plan without changing this week’s drills."
              }
              onClick={() => setPlanning(!planning)}
            >
              {planning ? "Rolling week" : "Next week"}
            </button>
          )}
          {(pending || awaitingRollover) && requestRefresh && (
            <button
              type="button"
              className="ml-2 font-semibold text-sky-300 underline"
              disabled={busy}
              onClick={requestRefresh}
              aria-description="Check whether training has finished processing."
            >
              Check again
            </button>
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="min-w-0 px-2 sm:px-5">
        {!selectedCell && !adding && notice}
        <div
          ref={calendar}
          tabIndex={-1}
          className="training-calendar"
          role="region"
          aria-busy={!!preview}
          aria-label="Weekly training schedule"
        >
          <div className="training-week grid grid-cols-5 gap-px border border-slate-600 bg-slate-600">
            {dayHeaders.map(({ name, label, isToday }, index) => (
              <div key={name} className="training-day">
                <h3
                  className={`grid min-h-11 place-items-center text-sm font-semibold ${isToday ? "bg-amber-950 text-amber-200" : index % 2 ? "bg-slate-700 text-white" : "bg-slate-800 text-white"}`}
                  style={{ gridColumn: index + 1, gridRow: 1 }}
                >
                  {label}
                </h3>
                {Array.from({ length: MAX_TRAINING_LANES_PER_DAY }, (_, lane) => {
                  const day = index + 1;
                  const cell = findEntryOccupyingCell(gridEntries, day, lane);
                  const displayedEntries = cell && isNext(cell) ? shownNext : shownLive;
                  const entry = cell && displayedEntries.find((slot) => slot.id === cell.id);
                  const cellLabel = name + " · Lane " + (lane + 1);
                  if (!entry || !cell) {
                    const locked = cellLocked(day);
                    const released = day === overlayDay;
                    const overlay = released ? overlays[lane] : null;
                    const select = (
                      <button
                        key={cellLabel}
                        type="button"
                        disabled={locked}
                        aria-label={cellLabel + (locked ? " locked" : " select drill")}
                        aria-description={
                          day <= revealed
                            ? "Select a drill for next week only."
                            : locked
                              ? planning
                                ? "This slot is read-only in next week’s plan."
                                : "This day’s training slots are locked."
                              : "Select this day and training lane to see which drills you can schedule here."
                        }
                        onClick={(event) => {
                          trigger.current = event.currentTarget;
                          setErrorMsg(null);
                          setSelectedCell({ day, lane });
                        }}
                        data-release-target={released ? "" : undefined}
                        style={overlay ? undefined : { gridColumn: day, gridRow: lane + 2 }}
                        className={`flex min-h-20 min-w-0 flex-col items-center justify-center gap-2 text-xs enabled:hover:bg-sky-950 focus-visible:-outline-offset-2 focus-visible:outline-sky-300 ${locked ? "bg-[#231e1c] text-amber-300" : index % 2 ? "bg-slate-900 text-sky-300" : "bg-slate-950 text-sky-300"}`}
                      >
                        <span className="training-lane-number text-slate-400">Lane {lane + 1}</span>
                        {locked ? (
                          <LockKeyhole aria-hidden className="size-4" />
                        ) : (
                          <span className="flex items-center gap-1">
                            <Plus aria-hidden className="size-3" />
                            Select Drill
                          </span>
                        )}
                        {locked && "Locked"}
                      </button>
                    );
                    if (!overlay) {
                      return select;
                    }
                    const ongoing = overlay.daysCompleted < overlay.durationDays;
                    const removal = ongoing
                      ? overlay
                      : (shownNext.find((row) => row.id === overlay.id) ?? {
                          ...overlay,
                          weekNumber: liveWeek + 1,
                        });
                    const details =
                      !ongoing &&
                      overlays.indexOf(overlay) === lane &&
                      optionMap.get(overlay.trainingOptionId);
                    return (
                      <div
                        key={cellLabel}
                        className="training-released relative isolate grid min-h-20 min-w-0"
                        style={{ gridColumn: day, gridRow: lane + 2 }}
                        role="group"
                        aria-label={overlay.exerciseName + " · " + cellLabel + " completed"}
                      >
                        <div
                          aria-hidden
                          className="training-booking min-w-0 p-2.5"
                          data-fill={overlay.participantIds.length ? "partial" : "empty"}
                        >
                          {details && (
                            <>
                              <h4 className="font-name pr-6 text-sm wrap-anywhere text-white">
                                {overlay.exerciseName}
                              </h4>
                              <div className="training-details grid grid-cols-[auto_1fr]">
                                <DrillEffects option={details} awarded={overlay.appliedTeamGains} />
                                <div className="training-slot-icon">
                                  <TrainingDrillIcon
                                    name={details.name}
                                    level={details.level}
                                    className="size-full"
                                  />
                                </div>
                              </div>
                            </>
                          )}
                        </div>
                        {select}
                        <div className="absolute top-1 right-1">{removeButton(removal)}</div>
                      </div>
                    );
                  }
                  if (cell.laneIndex !== lane) {
                    return null;
                  }
                  const option = optionMap.get(entry.trainingOptionId);
                  const drillHint = option?.description
                    ? { "data-hint-area": "", "aria-description": option.description, tabIndex: 0 }
                    : undefined;
                  const locked = changeLocked(entry);
                  const lockIcon =
                    !isNext(entry) &&
                    (removalLocked(entry) || multiDayDrillLocked(entry, todayDayOfWeek)) ? (
                      <LockKeyhole
                        role="img"
                        aria-label={
                          removalLocked(entry)
                            ? "All days of this drill are locked"
                            : "Player changes are locked"
                        }
                        className="inline-block size-4 shrink-0 text-amber-200"
                      />
                    ) : null;
                  const count = entry.participantIds.length;
                  const fill =
                    count === 0
                      ? "empty"
                      : option && count >= option.maxParticipants
                        ? "full"
                        : "partial";
                  const total = entry.originalDurationDays ?? entry.durationDays;
                  const ordinal = displacedDrillDay(entry, gridEntries, day);
                  const mergedDay =
                    ordinal !== undefined ? ordinal + cell.durationDays - 1 : undefined;
                  const controls = (
                    <div className="ml-auto flex shrink-0 items-center gap-1">
                      {ordinal !== undefined &&
                        (cell.durationDays > 1 && day === cell.startDay ? (
                          <>
                            <span
                              className="training-merged-count text-3xs tabular-nums text-white"
                              aria-label={`Day ${mergedDay} of ${total}`}
                            >
                              {mergedDay}/{total}
                            </span>
                            <span
                              className="training-stacked-count text-3xs tabular-nums text-white"
                              aria-label={`Day ${ordinal} of ${total}`}
                            >
                              {ordinal}/{total}
                            </span>
                          </>
                        ) : (
                          <span
                            className="text-3xs tabular-nums text-white"
                            aria-label={`Day ${ordinal} of ${total}`}
                          >
                            {ordinal}/{total}
                          </span>
                        ))}
                      {lockIcon}
                      {removeButton(entry)}
                    </div>
                  );
                  const first = gridEntries.find(
                    (fragment) =>
                      fragment.id === entry.id && fragment.weekNumber === entry.weekNumber,
                  );
                  if (cell.startDay !== day || first !== cell) {
                    return (
                      <div
                        key={entry.id + "-" + lane}
                        role="group"
                        aria-label={entry.exerciseName + " · " + cellLabel}
                        {...drillHint}
                        style={{
                          gridColumn: day + " / span " + cell.durationDays,
                          gridRow: lane + 2 + " / span " + cell.trainingLanes,
                        }}
                        data-fill={fill}
                        className={`training-booking ${cell.startDay !== day ? "training-continuation" : ""} font-name min-w-0 p-3 text-sm font-semibold wrap-anywhere text-white`}
                      >
                        <div className="flex items-start gap-1">
                          <span>{entry.exerciseName}</span>
                          {controls}
                        </div>
                      </div>
                    );
                  }
                  const buttonHint = locked
                    ? isNext(entry)
                      ? "This drill is read-only in next week’s plan."
                      : "Players cannot be changed once this drill has started."
                    : option && count >= option.maxParticipants
                      ? "This drill is full."
                      : "Choose available players for this drill.";
                  return (
                    <section
                      key={entry.id}
                      aria-label={entry.exerciseName + " · " + cellLabel}
                      {...drillHint}
                      style={{
                        gridColumn: day + " / span " + cell.durationDays,
                        gridRow: lane + 2 + " / span " + cell.trainingLanes,
                      }}
                      data-fill={fill}
                      className="training-booking flex min-w-0 flex-col gap-2 p-2.5"
                    >
                      <div className="flex items-start justify-between gap-1">
                        <h4 className="font-name min-w-0 text-xs leading-tight font-semibold wrap-anywhere text-white sm:text-sm">
                          {entry.exerciseName}
                        </h4>
                        {controls}
                      </div>
                      <div
                        className="training-details grid flex-1"
                        style={{
                          gridTemplateColumns: `fit-content(calc(100% / ${cell.durationDays})) minmax(0, 1fr)`,
                        }}
                      >
                        {option && (
                          <>
                            <DrillEffects
                              option={option}
                              teamSkills={entry.status === "completed" ? undefined : teamSkills}
                              awarded={entry.appliedTeamGains}
                              showDescriptions
                            />
                            <div className="training-slot-icon">
                              <TrainingDrillIcon
                                name={option.name}
                                level={option.level}
                                className="size-full"
                              />
                            </div>
                          </>
                        )}
                        {count > 0 && (
                          <ul className="col-span-full mt-2 grid max-h-48 grid-cols-[repeat(auto-fit,minmax(min(100%,12rem),1fr))] gap-1 overflow-y-auto border-t border-white/25 pt-2">
                            {entry.participantIds.map((id) => {
                              const player = playerMap.get(id);
                              if (!player) {
                                return null;
                              }
                              return (
                                <PlayerTooltip
                                  key={id}
                                  player={player}
                                  hint={
                                    option && (
                                      <strong>
                                        Energy cost: {scheduledEnergy(option, player.age)}
                                      </strong>
                                    )
                                  }
                                  trainingBars={buildPlayerPreviewBars(
                                    player,
                                    entry,
                                    displayedEntries,
                                    optionMap,
                                  )}
                                >
                                  <li className="flex min-w-0 items-center justify-between gap-1 bg-slate-950 p-1 text-xs">
                                    <span tabIndex={0} className="font-list min-w-0">
                                      <PlayerName player={player} compact />
                                    </span>
                                    {!locked && (
                                      <button
                                        type="button"
                                        disabled={busy}
                                        aria-label={"Remove " + player.name + " from drill"}
                                        aria-description="Remove this player from the training drill."
                                        onClick={() =>
                                          void changeEntry(
                                            entry,
                                            entry.participantIds.filter((pid) => pid !== id),
                                          )
                                        }
                                        className="shrink-0 px-1 text-rose-300"
                                      >
                                        −
                                      </button>
                                    )}
                                  </li>
                                </PlayerTooltip>
                              );
                            })}
                          </ul>
                        )}
                      </div>
                      {option && (
                        <TextHint
                          functional
                          text={
                            <div className="text-left">
                              <span className="font-tooltip-description">{buttonHint}</span>
                              <div className="mt-4">Players must meet these requirements</div>
                              <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-2 gap-y-1">
                                <dt>Eligible</dt>
                                <dd>
                                  {isNext(entry)
                                    ? "Free on every day of this drill next week."
                                    : "Free on every day of this drill and any automatic repeat next week."}
                                </dd>
                                <dt>Type:</dt>
                                <dd>{option.eligible === "all" ? "All players" : "A-Side"}</dd>
                                <dt>Group:</dt>
                                <dd>{option.tacticalUnits?.join(", ") || "All"}</dd>
                              </dl>
                            </div>
                          }
                        >
                          <span
                            className="block"
                            tabIndex={locked || count >= option.maxParticipants ? 0 : undefined}
                          >
                            <button
                              type="button"
                              disabled={busy || locked || count >= option.maxParticipants}
                              aria-description={buttonHint}
                              data-own-hint=""
                              onClick={(event) => {
                                trigger.current = event.currentTarget;
                                setErrorMsg(null);
                                setAdding({
                                  id: entry.id,
                                  nextWeek: isNext(entry),
                                  revision: trainingRevision,
                                  updatedAt: entry.updatedAt,
                                });
                              }}
                              className="min-h-9 w-full rounded border border-emerald-200/50 bg-emerald-950/60 px-1 text-xs font-semibold text-emerald-100 enabled:hover:bg-emerald-950 disabled:border-white/20 disabled:text-slate-200"
                            >
                              {locked
                                ? "Locked"
                                : count >= option.maxParticipants
                                  ? "Full"
                                  : "+ Add Player"}{" "}
                              ({count}/{option.maxParticipants})
                            </button>
                          </span>
                        </TextHint>
                      )}
                    </section>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      </CardContent>
      <Dialog
        open={!!removing}
        onOpenChange={(open) => {
          if (!open) {
            setRemoving(null);
          }
        }}
      >
        {removing && (
          <DialogContent showCloseButton={false} onCloseAutoFocus={restoreFocus}>
            <DialogTitle>Please Confirm</DialogTitle>
            <DialogDescription className="text-slate-100">
              Removing now will cancel the benefits of the remaining days
              <br />
              <br />
              Overall reduction:{" "}
              <strong className={removing.loss >= 50 ? "text-red-400" : "text-amber-300"}>
                {removing.loss}%
              </strong>
              <br />
              <br />
              Do you want to continue?
            </DialogDescription>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                aria-description="Do not remove this training drill and keep the remaining training drill benefits."
                onClick={() => setRemoving(null)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={busy}
                aria-description="Remove this training drill and discard the remaining training drill benefits."
                onClick={() => {
                  setRemoving(null);
                  void changeEntry(removing.entry);
                }}
              >
                Confirm
              </Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
      <Dialog
        modal={!selectedCell}
        open={selectedCell !== null || adding !== null}
        onOpenChange={(open) => {
          if (!open && (!busy || selectedCell)) {
            close();
          }
        }}
      >
        {selectedCell && (
          <DrillDrawer
            cell={selectedCell}
            nextWeek={editingNext}
            today={todayDayOfWeek}
            options={eligibleDrills(
              trainingOptions,
              drawerEntries,
              players,
              selectedCell,
              todayDayOfWeek,
              editingNext,
              protectedBookings,
              repeatPlan && { ...bookingWeek, plan: repeatPlan },
            )}
            occupiedEntries={
              editingNext
                ? [
                    ...drawerEntries,
                    ...rollingTrainingGrid(shownLive, [], revealed, false),
                    ...overlays.flatMap((source, lane) =>
                      source
                        ? [
                            {
                              ...source,
                              startDay: todayDayOfWeek,
                              durationDays: 1,
                              laneIndex: lane,
                              trainingLanes: 1,
                              laneMasks: undefined,
                            },
                          ]
                        : [],
                    ),
                  ]
                : drawerEntries
            }
            teamSkills={teamSkills}
            busy={busy}
            close={close}
            schedule={(option) => void handleSelectDrillForCell(option)}
            warn={setErrorMsg}
            restoreFocus={restoreFocus}
            notice={notice}
          />
        )}
        {adding && target && targetOption && (
          <TrainingPlayers
            entry={target}
            nextWeek={editingNext}
            option={targetOption}
            optionMap={optionMap}
            entries={scheduleEntries}
            available={availableForTraining(
              players,
              scheduleEntries,
              target,
              targetOption,
              repeatPlan,
            )}
            players={players}
            busy={busy}
            cancel={close}
            submit={(ids) => void changeEntry(target, ids)}
            restoreFocus={restoreFocus}
            notice={notice}
          />
        )}
      </Dialog>
    </Card>
  );
}
