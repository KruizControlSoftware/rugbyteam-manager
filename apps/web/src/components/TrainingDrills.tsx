import type { ReactNode } from "react";
import { Plus } from "lucide-react";
import {
  canFitInCell,
  PLAYER_ATTRIBUTE_RULES,
  TEAM_SKILL_RULES,
  trainingDayWarning,
} from "@rugbyteam-manager/schemas";
import type {
  TeamChemistryInput,
  TrainingOption,
  TrainingScheduleEntry,
} from "@rugbyteam-manager/schemas";
import type { TrainingCell } from "@/lib/training-planner";
import { drillEffects, groupedDrills, trainingDays } from "@/lib/training-planner";
import { TrainingDrillIcon } from "./TrainingDrillIcon";
import { DialogContent, DialogTitle, DialogDescription } from "./ui/dialog";
import { Button } from "./ui/button";
import { TextHint, Tooltip, TooltipTrigger, TooltipContent } from "./ui/tooltip";

const levelLabels = { Team: "Team", Group: "Multiple", Individual: "Single" };

type EffectKey = keyof TrainingOption["teamBenefit"] | keyof TrainingOption["playerBenefit"];

const effectRules = new Map(
  Object.entries({
    ...TEAM_SKILL_RULES,
    ...PLAYER_ATTRIBUTE_RULES,
    energyCost: PLAYER_ATTRIBUTE_RULES.energy,
    moraleBoost: PLAYER_ATTRIBUTE_RULES.morale,
    playerSynergy: {
      description: "How well the players who train together work with one another.",
    },
  } satisfies Record<EffectKey, { description: string }>),
);

export function DrillEffects({
  option,
  teamSkills,
  awarded,
  showDescriptions = false,
  omitEnergy = false,
}: {
  option: TrainingOption;
  teamSkills?: TeamChemistryInput;
  awarded?: TrainingScheduleEntry["appliedTeamGains"];
  showDescriptions?: boolean;
  omitEnergy?: boolean;
}) {
  return (
    <dl className="grid w-fit max-w-full grid-cols-[minmax(0,max-content)_auto] gap-x-3 gap-y-0.5 text-xs leading-4 tabular-nums">
      {drillEffects(option, teamSkills, awarded)
        .filter(({ key }) => !omitEnergy || key !== "energyCost")
        .map(({ key, label, amount }) => (
          <div key={key} className={key === "energyCost" ? "contents font-bold" : "contents"}>
            <dt className="wrap-anywhere text-slate-100">
              {showDescriptions ? (
                <TextHint text={effectRules.get(key)?.description}>
                  <span tabIndex={0}>{label}</span>
                </TextHint>
              ) : (
                label
              )}
            </dt>
            <dd className={amount < 0 ? "text-rose-200" : "text-emerald-200"}>
              {amount > 0 ? "+" : ""}
              {amount}
            </dd>
          </div>
        ))}
    </dl>
  );
}

export function DrillDrawer({
  cell,
  nextWeek,
  today,
  options,
  teamSkills,
  occupiedEntries,
  busy,
  close,
  schedule,
  warn,
  restoreFocus,
  notice,
}: {
  cell: TrainingCell;
  nextWeek?: boolean;
  today: number;
  options: ReadonlyArray<TrainingOption>;
  teamSkills?: TeamChemistryInput;
  occupiedEntries: ReadonlyArray<TrainingScheduleEntry>;
  busy: boolean;
  notice: ReactNode;
  restoreFocus: (event: Event) => void;
  close: () => void;
  schedule: (option: TrainingOption) => void;
  warn: (message: string) => void;
}) {
  const groups = groupedDrills(options);
  return (
    <DialogContent
      onCloseAutoFocus={restoreFocus}
      showCloseButton={false}
      overlayClassName="bg-black/25"
      className="training-drawer top-0 right-0 left-auto flex h-dvh w-full max-w-full translate-x-0 translate-y-0 flex-col gap-0 rounded-none border-0 border-l border-slate-700 bg-transparent p-0 text-slate-100 duration-300 data-[state=open]:slide-in-from-right data-[state=open]:zoom-in-100 motion-reduce:animate-none sm:max-w-md"
    >
      <div className="training-drawer-header @container flex shrink-0 flex-wrap items-center gap-x-1 px-4 pt-3">
        <p className="text-[clamp(0.875rem,6.5cqi_-_0.3rem,1.25rem)] font-bold leading-9 tracking-tight whitespace-nowrap text-green-300">
          {nextWeek && "Next week · "}
          {trainingDays[cell.day - 1]} • Lane {cell.lane + 1}
        </p>
        <Button
          className="ml-auto"
          type="button"
          variant="outline"
          aria-description="Close the drill chooser without changing your training schedule."
          onClick={close}
        >
          Close
        </Button>
      </div>
      <div className="training-drill-list min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-6">
        <DialogTitle className="text-xl font-bold">Training Drills</DialogTitle>
        <DialogDescription className="mt-1 mb-3 text-sm leading-5 text-slate-200">
          {groups.length
            ? "Use one of the training drill buttons shown below to place that drill in the currently selected lane and day."
            : "No eligible drills are available for this slot. Try another day or lane."}
        </DialogDescription>
        {groups.map(({ label, levels }) => (
          <section key={label} className="-mx-4 grid grid-cols-1 border-t border-sky-100/40">
            {/* The subject spans all levels. Each capacity sticks only for its own drills. */}
            <TextHint functional text={label}>
              <h3 className="training-subject sticky top-0 z-20 col-start-1 row-start-1 mr-24 ml-4 self-start truncate py-2 text-sm font-semibold text-sky-200">
                {label}
              </h3>
            </TextHint>
            <div className="col-start-1 row-start-1">
              {levels.map(({ level, drills }) => (
                <div key={level} className="grid grid-cols-1 gap-1.5 px-4">
                  <h4 className="training-capacity sticky top-0 z-10 -mx-4 px-4 py-2 text-right text-sm font-medium text-slate-200">
                    <em>{levelLabels[level]}</em>
                  </h4>
                  {drills.map((option) => {
                    const { durationDays, trainingLanes } = option;
                    const occupied =
                      durationDays > 1 &&
                      !canFitInCell(
                        occupiedEntries,
                        cell.day,
                        cell.lane,
                        durationDays,
                        trainingLanes,
                      );
                    return (
                      <Tooltip key={option.id}>
                        <TooltipTrigger asChild>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              const issue = trainingDayWarning(
                                cell.day,
                                durationDays,
                                nextWeek ? 0 : today,
                              );
                              if (issue) {
                                warn(issue);
                              } else {
                                schedule(option);
                              }
                            }}
                            className="training-drill-button flex min-h-11 last:mb-2 min-w-0 items-center gap-2 rounded-lg border border-sky-300/50 bg-slate-900 px-2 py-1 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-200"
                          >
                            <TrainingDrillIcon
                              name={option.name}
                              level={option.level}
                              className="size-7 shrink-0 font-sans"
                            />
                            <span className="min-w-0 flex-1 font-sans text-xs wrap-anywhere">
                              <span
                                className={`font-button block text-sm leading-[1.125rem] font-semibold ${occupied ? "text-amber-300" : "text-white"}`}
                              >
                                {option.name}
                              </span>
                              <span className="block text-slate-200">
                                {durationDays} {durationDays === 1 ? "day" : "days"} ·{" "}
                                {trainingLanes} {trainingLanes === 1 ? "lane" : "lanes"} · Max{" "}
                                {option.maxParticipants} ·{" "}
                                {option.eligible === "all" ? "A-side + Youth" : "A-side"}
                                {option.tacticalUnits &&
                                  !option.tacticalUnits.includes("All") &&
                                  " · " + option.tacticalUnits.join(", ")}
                              </span>
                            </span>
                            <span className="grid size-5 shrink-0 place-items-center rounded-full border border-sky-100/60 bg-sky-300/20 text-white">
                              <Plus className="size-4" aria-hidden />
                            </span>
                          </button>
                        </TooltipTrigger>
                        <TooltipContent
                          collisionPadding={8}
                          side="left"
                          className="z-[115] max-w-[min(21rem,calc(100vw-1rem))] space-y-2 bg-slate-950 text-xs text-slate-100"
                        >
                          <p className="font-bold text-sky-300">
                            {option.name} (<em>{levelLabels[option.level]}</em>)
                          </p>
                          <p className="font-tooltip-description">{option.description}</p>
                          <DrillEffects option={option} teamSkills={teamSkills} />
                          <p className="font-tooltip-description text-slate-300">
                            Schedule this drill to start in the selected time slot and training
                            lane. You can add players afterwards.
                          </p>
                        </TooltipContent>
                      </Tooltip>
                    );
                  })}
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>
      {notice}
    </DialogContent>
  );
}
