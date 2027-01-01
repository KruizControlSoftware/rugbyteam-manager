import {
  MAX_TRAINING_LANES_PER_DAY,
  PLAYER_ATTRIBUTE_RULES,
  PRIORITY_ATTRIBUTE_KEYS,
  TRAINING_CATEGORIES,
  TrainingLevelSchema,
  coversTrainingDay,
  sharesTrainingDay,
  calculatePlayerQualityGain,
  tacticalPositions,
  trainingPosition,
  trainingGain,
  trainingEnergyCost,
  nextTrainingEntries,
  trainingCellKey,
  trainingLaneMask,
  trainingSlotsOverlap,
  resolveTrainingLanes,
  teamSkillGain,
  DECAYABLE_TEAM_SKILLS,
  canFitInCell,
  trainingDayWarning,
} from "@rugbyteam-manager/schemas";
import type {
  AttributePreviewBar,
  NextTrainingPlan,
  PriorityAttributeKey,
  TeamChemistryInput,
  TrainingOption,
  TrainingScheduleEntry,
  VirtualPlayer,
} from "@rugbyteam-manager/schemas";
import type { PlayerRatingKey } from "./roster";
import { orderedRoster, playerAttributePriority, rosterPositionLabel } from "./roster";

export const trainingDays = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"] as const;

export function trainingDayOfMonth(monday: string, dayIndex: number) {
  const date = new Date(monday);
  date.setUTCDate(date.getUTCDate() + dayIndex);
  const day = date.getUTCDate();
  const suffix = day >= 11 && day <= 13 ? "th" : (["th", "st", "nd", "rd"][day % 10] ?? "th");
  return day + suffix;
}

// Clip only the render fragments. The source booking retains the original
// duration, journal progress, player list and version used by mutations.
export function rollingTrainingGrid(
  current: ReadonlyArray<TrainingScheduleEntry>,
  upcoming: ReadonlyArray<TrainingScheduleEntry>,
  through: number,
  planOnly: boolean,
  overlayDay?: number,
) {
  if (planOnly) {
    return trainingGridEntries(upcoming, current, trainingDays.length);
  }
  // At midnight the previous column shows its actual next-week booking,
  // even when the current occurrence continues into later days.
  const next = trainingGridEntries(upcoming, current, through);
  const released = next.flatMap((e) => {
    if (e.startDay > through) {
      return [];
    }
    // The rolling view shows today's settled booking under its own per-lane
    // controls. Do not merge a repeat from a previous column across it.
    const limit =
      overlayDay === through &&
      current.some(
        (row) => row.id === e.id && trainingLaneMask(row, through) & trainingLaneMask(e, through),
      )
        ? through - 1
        : through;
    const durationDays = Math.min(e.durationDays, limit - e.startDay + 1);
    return durationDays > 0 ? [{ ...e, durationDays }] : [];
  });
  const live = trainingGridEntries(current, current, trainingDays.length).flatMap((e) => {
    const startDay = Math.max(e.startDay, through + 1);
    const durationDays = e.startDay + e.durationDays - startDay;
    return durationDays > 0 ? [{ ...e, startDay, durationDays }] : [];
  });
  return [...released, ...live];
}

export function trainingGridEntries(
  entries: ReadonlyArray<TrainingScheduleEntry>,
  current: ReadonlyArray<TrainingScheduleEntry>,
  revealedThrough: number,
) {
  const existing = new Set(current.map((entry) => entry.id));
  return entries.flatMap((entry) => {
    const shown = existing.has(entry.id)
      ? entry.durationDays
      : Math.max(1, revealedThrough - entry.startDay + 1);
    const length = Math.min(shown, entry.durationDays);
    if (!entry.laneMasks) {
      return length === entry.durationDays ? [entry] : [{ ...entry, durationDays: length }];
    }
    // Render rectangular runs, without duplicating the underlying booking.
    const fragments: Array<TrainingScheduleEntry> = [];
    for (let day = entry.startDay; day < entry.startDay + length; day++) {
      const mask = trainingLaneMask(entry, day);
      for (let lane = 0; lane < MAX_TRAINING_LANES_PER_DAY;) {
        if (!(mask & (1 << lane))) {
          lane++;
          continue;
        }
        const laneIndex = lane;
        while (mask & (1 << lane)) {
          lane++;
        }
        const trainingLanes = lane - laneIndex;
        const previous = fragments.find(
          (part) =>
            part.laneIndex === laneIndex &&
            part.trainingLanes === trainingLanes &&
            part.startDay + part.durationDays === day,
        );
        if (previous) {
          previous.durationDays++;
        } else {
          fragments.push({
            ...entry,
            laneMasks: undefined,
            startDay: day,
            durationDays: 1,
            laneIndex,
            trainingLanes,
          });
        }
      }
    }
    return fragments;
  });
}

// Only a gap before this cell warrants a counter. A day still present in
// another lane counts, but the same booking inherited next week does not.
export function displacedDrillDay(
  entry: TrainingScheduleEntry,
  grid: ReadonlyArray<TrainingScheduleEntry>,
  day: number,
) {
  const total = entry.originalDurationDays ?? entry.durationDays;
  // Older shortened bookings only recorded their duration. For these,
  // count only leading days guaranteed by the end of the training week.
  const start = entry.originalStartDay ?? Math.min(entry.startDay, trainingDays.length - total + 1);
  for (let earlier = start; earlier < day; earlier++) {
    if (
      !grid.some(
        (part) =>
          part.id === entry.id &&
          part.weekNumber === entry.weekNumber &&
          coversTrainingDay(part, earlier),
      )
    ) {
      return day - start + 1;
    }
  }
  return undefined;
}

const categories = Object.entries(TRAINING_CATEGORIES);
const categoryByName = new Map(
  categories.flatMap(([label, drills]) => drills.map((drill) => [drill.name, label] as const)),
);

export function groupedDrills(options: ReadonlyArray<TrainingOption>) {
  const labels = [...categories.map(([label]) => label), "Custom drills"];
  return labels.flatMap((label) => {
    const members = options.filter(
      (option) => option.isActive && (categoryByName.get(option.name) ?? "Custom drills") === label,
    );
    const levels = TrainingLevelSchema.options.flatMap((level) => {
      const drills = members.filter((option) => option.level === level);
      return drills.length ? [{ level, drills }] : [];
    });
    return levels.length ? [{ label, levels }] : [];
  });
}

export function scheduledEnergy(option: TrainingOption, age = 22) {
  return trainingEnergyCost(age, option.playerBenefit.energyCost);
}

export function drillEffects(
  option: TrainingOption,
  teamSkills?: TeamChemistryInput,
  awarded?: TrainingScheduleEntry["appliedTeamGains"],
) {
  return [...Object.entries(option.teamBenefit), ...Object.entries(option.playerBenefit)].flatMap(
    ([key, value]) => {
      if (typeof value !== "number" || !value) {
        return [];
      }
      const skill = DECAYABLE_TEAM_SKILLS.find((name) => name === key);
      let amount = key === "energyCost" ? -value : value;
      if (skill && awarded) {
        amount = awarded[skill] ?? 0;
      } else if (skill && teamSkills) {
        amount = teamSkillGain(teamSkills[skill], value);
      }
      return [
        {
          key,
          label: key.charAt(0).toUpperCase() + key.slice(1).replaceAll(/[A-Z]/g, " $&"),
          amount,
        },
      ];
    },
  );
}

export interface TrainingCell {
  day: number;
  lane: number;
}

type TrainingWeek = Pick<TrainingScheduleEntry, "managerProfileId" | "weekNumber">;

export function trainingBooking(week: TrainingWeek, cell: TrainingCell, option: TrainingOption) {
  const booking = {
    managerProfileId: week.managerProfileId,
    weekNumber: week.weekNumber,
    trainingOptionId: option.id,
    exerciseName: option.name,
    startDay: cell.day,
    laneIndex: cell.lane,
    durationDays: option.durationDays,
    trainingLanes: option.trainingLanes,
  };
  const pending: TrainingScheduleEntry = {
    ...booking,
    id: "pending-" + option.id,
    daysCompleted: 0,
    status: "scheduled",
    participantIds: [],
  };
  return { booking, pending };
}

// Only the calendar renders this snapshot. Eligibility checks and save requests
// always use the server entries and their original concurrency tokens.
export interface TrainingPreview {
  clearedLanes?: number;
  revision: string;
  week: number;
  entries: ReadonlyArray<TrainingScheduleEntry>;
  message: string;
}

// Classify a player once, by the strongest benefit that still has room to grow.
export function drillPriority(
  player: VirtualPlayer,
  option: TrainingOption,
  projection?: TrainingProjection,
) {
  const prior = projection ? pendingTrainingGains(player, projection) : {};
  let highest = 0;
  for (const key of PRIORITY_ATTRIBUTE_KEYS) {
    const normal = trainingGain(
      player.age,
      key,
      player[key] + (prior[key] ?? 0),
      option.playerBenefit[key],
    ).change;
    if (normal > 0) {
      highest = Math.max(highest, playerAttributePriority(player, key) ?? 0);
    }
  }
  return highest;
}

interface TrainingProjection {
  entry: TrainingScheduleEntry;
  entries: ReadonlyArray<TrainingScheduleEntry>;
  optionMap: ReadonlyMap<string, TrainingOption>;
}

const gainKeys = [...PRIORITY_ATTRIBUTE_KEYS, "constitution", "moraleBoost"] as const;

// A drill can affect a player without changing their rounded Quality.
// Use the same capped values for the tooltip, the gain and Select all.
function projectedTraining(player: VirtualPlayer, projection: TrainingProjection) {
  const { entry, optionMap } = projection;
  const benefit = optionMap.get(entry.trainingOptionId)?.playerBenefit;
  const prior = pendingTrainingGains(player, projection);
  const before = { ...player };
  const after = { ...player };
  const affected = new Set<PlayerRatingKey>();
  for (const key of gainKeys) {
    const attribute = key === "moraleBoost" ? "morale" : key;
    const max = PLAYER_ATTRIBUTE_RULES[attribute].max;
    before[attribute] = Math.min(max, player[attribute] + (prior[key] ?? 0));
    const delta =
      key === "moraleBoost"
        ? (benefit?.moraleBoost ?? 0)
        : trainingGain(player.age, key, before[attribute], benefit?.[key]).precise;
    after[attribute] = Math.min(max, before[attribute] + delta);
    if (after[attribute] > before[attribute]) {
      affected.add(attribute);
    }
  }
  // This is a scheduled cost, independent of the player's energy today.
  if (benefit?.energyCost) {
    affected.add("energy");
  }
  return { player, affected, gain: calculatePlayerQualityGain(before, after) };
}

export function filterTrainingPlayers(
  available: ReadonlyArray<VirtualPlayer>,
  option: TrainingOption,
  projection: TrainingProjection,
  filters: {
    usefulness: string;
    selected: ReadonlyArray<string>;
    positions: ReadonlyArray<string>;
    search: string;
  },
) {
  const { usefulness, selected, positions, search } = filters;
  const matching = available.filter((p) => {
    if (usefulness === "all") {
      return true;
    }
    if (usefulness === "selected") {
      return selected.includes(p.id);
    }
    const priority = drillPriority(p, option, projection);
    return usefulness === "any" ? priority > 0 : priority === Number(usefulness);
  });
  const query = search.trim().toLowerCase();
  // Keep checked positions reachable even after their last player is unticked.
  const choices = [...new Set([...matching.map(rosterPositionLabel), ...positions])];
  const visible = matching.filter(
    (p) =>
      (!positions.length || positions.includes(rosterPositionLabel(p))) &&
      p.name.toLowerCase().includes(query),
  );
  return { choices, visible };
}

export function trainingSelection(
  visible: ReadonlyArray<VirtualPlayer>,
  selected: ReadonlyArray<string>,
  capacity: number,
  projection: TrainingProjection,
) {
  // Score each visible row once. Select all sorts a copy, keeping the display
  // order as the tie-breaker and preserving any hidden selections.
  const rows = visible.map((player) => projectedTraining(player, projection));
  const space = capacity - selected.length;
  const candidates = space > 0 ? rows.filter(({ player }) => !selected.includes(player.id)) : [];
  if (!candidates.length) {
    return { rows, bulk: { clear: selected.length > 0, disabled: !selected.length, ids: [] } };
  }
  const additions = candidates.sort((a, b) => b.gain - a.gain).slice(0, space);
  const ids = [...selected, ...additions.map(({ player }) => player.id)];
  return { rows, bulk: { clear: false, disabled: false, ids } };
}

function eligibleFor(option: TrainingOption) {
  const units = option.tacticalUnits ?? ["All"];
  const positions = units.includes("All") ? null : tacticalPositions(units);
  return (player: VirtualPlayer) => {
    const position = trainingPosition(player);
    return (
      (option.eligible === "all" || player.status === "active") &&
      (!positions || position === null || positions.has(position))
    );
  };
}

export function eligibleDrills(
  options: ReadonlyArray<TrainingOption>,
  entries: ReadonlyArray<TrainingScheduleEntry>,
  players: ReadonlyArray<VirtualPlayer>,
  { day, lane }: TrainingCell,
  today: number,
  nextWeek = false,
  protectedBookings: ReadonlyArray<TrainingScheduleEntry> = [],
  repeat?: TrainingWeek & { plan: NextTrainingPlan },
) {
  // Lane width can decide whether a repeat relocates or disappears.
  const availableBySize = new Map<string, ReadonlyArray<VirtualPlayer>>();
  return options.filter((option) => {
    const { durationDays, trainingLanes } = option;
    if (
      !option.isActive ||
      trainingDayWarning(day, durationDays, nextWeek ? 0 : today) ||
      (durationDays > 1 &&
        !canFitInCell(protectedBookings, day, lane, durationDays, trainingLanes)) ||
      !canFitInCell(nextWeek ? [] : entries, day, lane, durationDays, trainingLanes)
    ) {
      return false;
    }
    const key = durationDays + "-" + trainingLanes;
    let available = availableBySize.get(key);
    if (!available) {
      if (nextWeek) {
        const reservation = {
          startDay: day,
          laneIndex: lane,
          durationDays,
          trainingLanes,
          exerciseName: option.name,
          id: option.id,
        };
        const retained = resolveTrainingLanes(entries, [reservation], day + durationDays - 1, true);
        available = freePlayers(players, retained.entries, reservation);
      } else if (repeat) {
        const { pending } = trainingBooking(repeat, { day, lane }, option);
        available = freeForBooking(players, entries, pending, repeat.plan);
      } else {
        available = freePlayers(players, entries, { startDay: day, durationDays });
      }
      availableBySize.set(key, available);
    }
    return available.some(eligibleFor(option));
  });
}

// Current-week participant edits also update an automatic repeat. A saved
// override (even one with the same ID) or a deletion breaks that link.
function freeForBooking(
  players: ReadonlyArray<VirtualPlayer>,
  entries: ReadonlyArray<TrainingScheduleEntry>,
  target: TrainingScheduleEntry,
  plan?: NextTrainingPlan,
) {
  const free = freePlayers(players, entries, target);
  if (!free.length || !plan || Object.hasOwn(plan.changes, trainingCellKey(target))) {
    return free;
  }
  // Resolve the full week just as the save does, including days still hidden
  // in the rolling calendar. A displaced repeat may move or disappear.
  const others = entries.filter((entry) => entry.id !== target.id);
  const next = nextTrainingEntries([...others, target], plan);
  const repeat = next.find((entry) => entry.id === target.id);
  if (!repeat) {
    return free;
  }
  if (next.some((entry) => entry !== repeat && trainingSlotsOverlap(repeat, entry))) {
    return [];
  }
  return freePlayers(free, next, repeat);
}

function freePlayers(
  players: ReadonlyArray<VirtualPlayer>,
  entries: ReadonlyArray<TrainingScheduleEntry>,
  target: Pick<TrainingScheduleEntry, "startDay" | "durationDays">,
) {
  const busy = new Set(
    entries
      .filter((other) => sharesTrainingDay(target, other))
      .flatMap((other) => other.participantIds),
  );
  return players.filter((player) => !busy.has(player.id));
}

export function availableForTraining(
  players: ReadonlyArray<VirtualPlayer>,
  entries: ReadonlyArray<TrainingScheduleEntry>,
  target: TrainingScheduleEntry,
  option: TrainingOption,
  repeatPlan?: NextTrainingPlan,
) {
  return orderedRoster(
    freeForBooking(players, entries, target, repeatPlan).filter(eligibleFor(option)),
  );
}

function pendingTrainingGains(
  player: VirtualPlayer,
  { entry: targetEntry, entries: allEntries, optionMap }: TrainingProjection,
) {
  const priorUnapplied: Partial<Record<(typeof gainKeys)[number], number>> = {};

  for (const entry of [...allEntries].sort((a, b) => a.startDay - b.startDay)) {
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

    for (const key of gainKeys) {
      const delta = opt.playerBenefit[key];
      if (typeof delta === "number" && delta !== 0) {
        const prior = priorUnapplied[key] ?? 0;
        priorUnapplied[key] =
          prior +
          (key === "moraleBoost"
            ? Math.min(100 - player.morale - prior, delta)
            : trainingGain(player.age, key, player[key] + prior, delta).change);
      }
    }
  }

  return priorUnapplied;
}

export function buildPlayerPreviewBars(
  player: VirtualPlayer,
  targetEntry: TrainingScheduleEntry,
  allEntries: ReadonlyArray<TrainingScheduleEntry>,
  optionMap: ReadonlyMap<string, TrainingOption>,
): Array<AttributePreviewBar & { key: PriorityAttributeKey }> {
  const targetOption = optionMap.get(targetEntry.trainingOptionId);
  if (!targetOption) {
    return [];
  }

  const priorUnapplied = pendingTrainingGains(player, {
    entry: targetEntry,
    entries: allEntries,
    optionMap,
  });
  return PRIORITY_ATTRIBUTE_KEYS.map((key) => {
    const { label, max } = PLAYER_ATTRIBUTE_RULES[key];
    return {
      key,
      label,
      currentValue: player[key],
      priorUnappliedGain: priorUnapplied[key] ?? 0,
      thisExerciseDelta: trainingGain(
        player.age,
        key,
        player[key] + (priorUnapplied[key] ?? 0),
        targetOption.playerBenefit[key],
      ).change,
      max,
    };
  });
}
