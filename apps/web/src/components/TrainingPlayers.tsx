import type { KeyboardEvent, ReactNode } from "react";
import { useRef, useState } from "react";
import {
  calculatePlayerQuality,
  tacticalUnitNames,
  tacticalPositions,
  trainingPosition,
} from "@rugbyteam-manager/schemas";
import type {
  TrainingOption,
  TrainingScheduleEntry,
  VirtualPlayer,
} from "@rugbyteam-manager/schemas";
import { scheduledEnergy, filterTrainingPlayers, trainingSelection } from "@/lib/training-planner";
import {
  qualityStars,
  rosterColors,
  rosterGroup,
  rosterPositionCode,
  rosterPositionLabel,
  starterIds,
} from "@/lib/roster";
import { DrillEffects } from "./TrainingDrills";
import { PlayerAge } from "./PlayerAge";
import { PlayerQuality } from "./PlayerName";
import { PlayerTooltip } from "./SquadPlayerAttributes";
import { Button } from "./ui/button";
import { DialogContent, DialogDescription, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { TextHint } from "./ui/tooltip";
import { FilterSelect } from "./ui/select";

function playerUnits(player: VirtualPlayer) {
  const position = trainingPosition(player);
  return position === null
    ? "All tactical units (unpositioned custom player)"
    : tacticalUnitNames
        .filter((unit) => unit !== "All" && tacticalPositions([unit]).has(position))
        .join(", ");
}

const usefulnessOptions = [
  { value: "all", label: "All players", hint: "Do not filter on usefulness." },
  {
    value: "3",
    label: "Crucial only",
    hint: "Show only players who have at least one crucial attribute increased by this drill.",
  },
  {
    value: "2",
    label: "Important only",
    hint: "Show only players who have at least one important attribute increased by this drill, but no crucial attributes.",
  },
  {
    value: "1",
    label: "Niche only",
    hint: "Show only players who have at least one niche attribute increased by this drill, but no crucial or important attributes.",
  },
  {
    value: "any",
    label: "Hide with none",
    hint: "Hide the players who do not benefit from this drill.",
  },
  {
    value: "selected",
    label: "Selected only",
    hint: "Show only the players that have already been selected.",
  },
];
const qualityHint =
  "Gives an indication about the quality of the player's crucial (weight: 6), important (weight: 3), and niche (weight: 1) attributes for the field position concerned'.";
const gainHint =
  "increase in quality that completing this training drill would cause, using the modifiers for crucial, important and niche attributes";

// Tab advances between players. Arrow keys visit the existing tooltip triggers
// without adding four extra stops to the Tab sequence for every player.
function browsePlayerDetails(event: KeyboardEvent<HTMLLabelElement>) {
  if (
    (event.key !== "ArrowLeft" && event.key !== "ArrowRight") ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey
  ) {
    return;
  }
  const targets = Array.from(
    event.currentTarget.querySelectorAll<HTMLElement>(
      "input:enabled, [data-player-preview-exclude]",
    ),
  );
  const current = targets.findIndex((target) => target.matches(":focus"));
  if (current < 0) {
    return;
  }
  event.preventDefault();
  const step = event.key === "ArrowRight" ? 1 : -1;
  targets[(current + step + targets.length) % targets.length].focus();
}

const filterStyle =
  "h-10 min-w-0 w-full rounded-md border border-slate-600 bg-slate-900 px-2 py-2 text-xs text-slate-100 sm:text-sm";

// offsetWidth ignores the dialog's opening scale. Allow for fractional glyph widths.
const widest = (elements: ReadonlyArray<HTMLElement>) =>
  Math.max(...elements.map((element) => element.offsetWidth)) + 1;

interface Props {
  nextWeek?: boolean;
  entry: TrainingScheduleEntry;
  option: TrainingOption;
  optionMap: ReadonlyMap<string, TrainingOption>;
  entries: ReadonlyArray<TrainingScheduleEntry>;
  available: ReadonlyArray<VirtualPlayer>;
  players: ReadonlyArray<VirtualPlayer>;
  busy: boolean;
  notice: ReactNode;
  restoreFocus: (event: Event) => void;
  cancel: () => void;
  submit: (ids: Array<string>) => void;
}

export function TrainingPlayers({
  nextWeek,
  entry,
  option,
  optionMap,
  entries,
  available,
  players,
  busy,
  cancel,
  submit,
  restoreFocus,
  notice,
}: Props) {
  const searchInput = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState<Array<string>>([]);
  const [search, setSearch] = useState("");
  const [usefulness, setUsefulness] = useState("all");
  const [positions, setPositions] = useState<Array<string>>([]);
  const starters = starterIds(players);
  const projection = { entry, entries, optionMap };
  const { choices, visible } = filterTrainingPlayers(available, option, projection, {
    usefulness,
    selected,
    positions,
    search,
  });
  const capacity = option.maxParticipants - entry.participantIds.length;
  // Measure full text even while codes are visible. Use one position width for
  // the list so the columns stay aligned as the filter or font size changes.
  function fitPositions(container: HTMLDivElement | null) {
    if (!container || !visible.length) {
      return;
    }
    const cells = Array.from(container.querySelectorAll<HTMLElement>(".training-identity"));
    const names = Array.from(container.querySelectorAll<HTMLElement>(".training-name"));
    const positions = Array.from(container.querySelectorAll<HTMLElement>(".training-position"));
    const codes = Array.from(container.querySelectorAll<HTMLElement>(".training-code"));
    const update = () => {
      const gap = Number.parseFloat(getComputedStyle(cells[0]).columnGap);
      const positionWidth = widest(positions);
      const ageWidth = cells[0].querySelector<HTMLElement>(".training-age")?.offsetWidth ?? 0;
      const compact =
        names.some((name) => name.getClientRects().length > 1) ||
        widest(names) + gap * 2 + ageWidth + positionWidth > cells[0].clientWidth;
      const codeWidth = widest(codes);
      container.style.setProperty("--position-width", (compact ? codeWidth : positionWidth) + "px");
      container.toggleAttribute("data-short-positions", compact);
    };
    update();
    const observer = new ResizeObserver(update);
    for (const element of [cells[0], ...positions, ...codes]) {
      observer.observe(element);
    }
    return () => observer.disconnect();
  }

  // Keep selections across filters, but never submit an unavailable player.
  const selectedIds = selected.filter((id) => available.some((p) => p.id === id));
  if (selectedIds.length !== selected.length) {
    setSelected(selectedIds);
  }
  const valid = selectedIds.length > 0 && selectedIds.length <= capacity;
  const { rows, bulk } = trainingSelection(visible, selectedIds, capacity, projection);
  return (
    <DialogContent
      ref={dialog}
      onOpenAutoFocus={(event) => {
        // Avoid opening the soft keyboard over the list on touch screens.
        event.preventDefault();
        const target = window.matchMedia("(pointer: coarse)").matches ? dialog : searchInput;
        target.current?.focus({ preventScroll: true });
      }}
      onCloseAutoFocus={restoreFocus}
      showCloseButton={false}
      className="training-players flex max-h-[92dvh] max-w-[min(42rem,95vw)] flex-col gap-3 border-slate-700 bg-slate-900 p-[min(1.25rem,3dvh,2.5vw)] text-slate-100 sm:max-w-[min(42rem,95vw)]"
    >
      <div className="training-player-body flex min-h-0 flex-col gap-3 overflow-y-auto overscroll-contain wrap-anywhere">
        <div>
          <div className="flex flex-wrap items-center justify-between gap-1">
            <DialogTitle className="leading-tight">
              {nextWeek ? "Add players for next week" : "Add players"}
            </DialogTitle>
            <span
              className="ml-auto text-right text-xs tabular-nums text-slate-300"
              role="status"
              aria-atomic="true"
            >
              {selectedIds.length}/{visible.length} visible/{available.length} eligible
            </span>
          </div>
          <TextHint
            functional
            text={
              <div className="text-left">
                <span className="font-tooltip-description mb-2 block">{option.description}</span>
                <DrillEffects option={option} omitEnergy />
              </div>
            }
          >
            <DialogDescription tabIndex={0} className="mt-1 text-slate-300">
              {option.name} · {capacity} {capacity === 1 ? "place" : "places"} available ·{" "}
              <span className="whitespace-nowrap">
                {entry.durationDays} {entry.durationDays === 1 ? "day" : "days"}
              </span>{" "}
              ·{" "}
              <strong className="font-bold text-rose-200">
                Base energy cost:&nbsp;{scheduledEnergy(option)}
              </strong>
              {option.tacticalUnits &&
                !option.tacticalUnits.includes("All") &&
                " · " + option.tacticalUnits.join(", ")}
            </DialogDescription>
          </TextHint>
        </div>
        <div
          inert={busy}
          className="training-player-filters grid grid-cols-2 gap-2 @min-[30rem]/training-players:grid-cols-3"
        >
          <Input
            ref={searchInput}
            type="search"
            aria-label="Search players"
            aria-description="Search available players by name."
            placeholder="Search"
            className="col-span-2 h-10 @min-[30rem]/training-players:col-span-1"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <FilterSelect
            label="Usefulness"
            className={filterStyle}
            options={usefulnessOptions}
            value={usefulness}
            onValueChange={setUsefulness}
          />
          <FilterSelect
            multiple
            label="Position"
            hint="Show players who specialise in any of the chosen positions. Choose All Positions to clear this filter."
            allLabel="All Positions"
            className={filterStyle}
            options={choices}
            value={positions}
            onValueChange={setPositions}
          />
        </div>
        <div
          ref={fitPositions}
          className="training-player-list min-h-24 overflow-y-auto overscroll-contain rounded-md border border-slate-700 bg-slate-950"
        >
          {visible.length === 0 && (
            <p className="p-3 text-sm text-slate-300">
              {!available.length
                ? "No eligible free players left."
                : usefulness === "selected" && !selectedIds.length
                  ? "No players selected. Choose All players to see the list."
                  : "No players match these filters."}
            </p>
          )}
          {rows.map(({ player: p, gain, affected }) => {
            const checked = selectedIds.includes(p.id);
            const disabled = busy || (!checked && selectedIds.length >= capacity);
            const quality = calculatePlayerQuality(p);
            const position = rosterPositionLabel(p);
            const increase = gain.toFixed(2);
            return (
              <PlayerTooltip
                key={p.id}
                player={p}
                drillEffects={affected}
                hint={
                  <>
                    <span className="font-tooltip-description">
                      {disabled && !busy
                        ? "Deselect another player to free a place."
                        : checked
                          ? "Untick to deselect this player."
                          : "Tick to select this player for the drill."}
                      {" Use the left and right arrow keys for player details."}
                    </span>{" "}
                    <strong>Energy cost: {scheduledEnergy(option, p.age)}</strong>
                  </>
                }
              >
                <label
                  onKeyDown={browsePlayerDetails}
                  className="font-list training-player grid min-h-11 grid-cols-[1rem_minmax(0,1fr)_clamp(2.8125rem,14vw,4.75em)_max-content] items-center gap-1.5 border-b border-slate-800 px-2 py-1 text-xs wrap-anywhere last:border-b-0 has-checked:ring-2 has-checked:ring-sky-300 has-checked:ring-inset has-disabled:cursor-not-allowed sm:gap-3 sm:px-3 sm:text-sm"
                >
                  <input
                    type="checkbox"
                    className="size-4 accent-sky-500"
                    aria-label={p.name}
                    data-own-hint=""
                    aria-description={`Age ${p.age}, ${position}. Quality ${qualityStars(quality)} of 5 stars. Projected Quality gain ${increase}. Use the left and right arrow keys for player details.`}
                    checked={checked}
                    disabled={disabled}
                    onChange={(e) =>
                      setSelected(
                        e.target.checked
                          ? [...selectedIds, p.id]
                          : selectedIds.filter((id) => id !== p.id),
                      )
                    }
                  />
                  <span className="training-identity">
                    <span
                      className={`min-w-0 font-semibold ${rosterColors[rosterGroup(p, starters)]}`}
                    >
                      <span className="training-name">{p.name}</span>
                    </span>
                    <PlayerAge
                      age={p.age}
                      tabIndex={disabled && !busy ? 0 : -1}
                      className="training-age text-center whitespace-nowrap tabular-nums text-slate-200"
                    />
                    <TextHint text={playerUnits(p)}>
                      <span
                        data-player-preview-exclude=""
                        tabIndex={-1}
                        aria-label={position}
                        className="relative overflow-hidden whitespace-nowrap text-white"
                      >
                        <span className="training-position">{position}</span>
                        <span className="training-code" aria-hidden>
                          {rosterPositionCode(p) ?? "Custom"}
                        </span>
                      </span>
                    </TextHint>
                  </span>
                  <TextHint text={qualityHint}>
                    <span
                      data-player-preview-exclude=""
                      tabIndex={-1}
                      className="training-rating inline-flex w-fit"
                    >
                      <PlayerQuality value={quality} alwaysVisible />
                    </span>
                  </TextHint>
                  <TextHint text={gainHint}>
                    <span
                      data-player-preview-exclude=""
                      tabIndex={-1}
                      className="whitespace-nowrap text-right font-semibold tabular-nums text-sky-200"
                    >
                      ∆Q: {increase}
                    </span>
                  </TextHint>
                </label>
              </PlayerTooltip>
            );
          })}
        </div>
      </div>
      <div className="training-player-actions grid shrink-0 grid-cols-[minmax(0,1fr)_max-content_minmax(max-content,1fr)] items-center gap-1 bg-slate-900 sm:gap-2">
        <Button
          type="button"
          variant="outline"
          className="col-start-2 max-sm:px-2 max-sm:text-xs"
          aria-description={
            bulk.clear
              ? "Clear all selections, including players hidden by filters."
              : "Fill the remaining places with visible players, starting with the largest projected Quality gains."
          }
          disabled={busy || bulk.disabled}
          onClick={() => setSelected(bulk.ids)}
        >
          {bulk.clear ? "Select none" : "Select all"}
        </Button>
        <div className="flex justify-self-end gap-1 sm:gap-2">
          <Button
            type="button"
            variant="outline"
            className="max-sm:px-2 max-sm:text-xs"
            aria-description="Close without adding players."
            disabled={busy}
            onClick={cancel}
          >
            Cancel
          </Button>
          <Button
            type="button"
            className="bg-sky-700 text-white hover:bg-sky-600 max-sm:px-2 max-sm:text-xs"
            aria-description="Add all selected players to this drill, including those hidden by filters."
            disabled={busy || !valid}
            onClick={() => submit([...entry.participantIds, ...selectedIds])}
          >
            {busy ? "Adding…" : "Select"}
          </Button>
        </div>
      </div>
      {notice}
    </DialogContent>
  );
}
