import {
  trainingEnergyDue,
  settlementDays,
  trainingGain,
  trainingSynergy,
} from "./training-effects.ts";
import { matchDayPlayerIds } from "./match-lineup.js";
import { PLAYER_ATTRIBUTE_RULES } from "./player.js";
import type { VirtualPlayer } from "./player.js";
import {
  applyTeamTraining,
  readTrainingCredits,
  builtinDrill,
  applyPartialTraining,
  PlayerTrainingBenefitSchema,
  TeamTrainingBenefitSchema,
  getGmtDayInfo,
  DAYS_PER_TRAINING_WEEK,
  fitsTrainingWeek,
} from "./training.js";
import type {
  PlayerTrainingBenefit,
  TeamTrainingBenefit,
  TrainingOption,
  TrainingScheduleEntry,
} from "./training.js";

const PLAYER_ATTRIBUTES = [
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
] as const;
const BOUNDARY_CHECK_ATTRIBUTES = [
  "constitution",
  "height",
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
  "energy",
  "morale",
  "managerAttunement",
  "availableTrainingPoints",
] as const satisfies ReadonlyArray<keyof VirtualPlayer & keyof typeof PLAYER_ATTRIBUTE_RULES>;

type TrainedValues = Record<string, string>;
type TeamSkill =
  | "scrumCohesion"
  | "lineoutSynchronisation"
  | "halfbackLink"
  | "defensiveLineChemistry"
  | "setPieceRoutines"
  | "phasePlayStructure";
type TeamChemistryInput = Record<TeamSkill, number>;

const TEAM_SKILLS: ReadonlyArray<TeamSkill> = [
  "scrumCohesion",
  "lineoutSynchronisation",
  "halfbackLink",
  "defensiveLineChemistry",
  "setPieceRoutines",
  "phasePlayStructure",
];

export interface PlayerProjectionMetadata {
  playerId: string;
  lastTrainedAttributes: unknown;
  lastTrainedSynergies: unknown;
}

export interface DailyProjectionInput {
  players: ReadonlyArray<VirtualPlayer>;
  playerMetadata: ReadonlyArray<PlayerProjectionMetadata>;
  teamSkills: TeamChemistryInput;
  lastTrainedSkills: unknown;
  lastProcessedGmtDate?: string | null;
  currentWeek: number;
  scheduleEntries: ReadonlyArray<TrainingScheduleEntry>;
  pendingTrainingCredits?: string | null;
  trainingOptions: ReadonlyArray<TrainingOption>;
  todayMatches: ReadonlyArray<{
    status: "scheduled" | "live" | "completed";
  }>;
  now?: Date;
}

export interface DailyProjectionResult {
  players: Array<VirtualPlayer>;
  teamSkills: TeamChemistryInput;
  gmtDate: string;
  gmtTime: string;
  beforeCutoff: boolean;
  matchPlayed: boolean;
  isProjected: boolean;
  effectsNote: string;
  possibleBoundaryHits: Record<string, Array<string>>;
}

interface ProjectionEntry {
  entry: TrainingScheduleEntry;
  option: TrainingOption;
  targetCompleted: number;

  completesToday: boolean;
}

function parseStringMap(value: unknown): TrainedValues {
  let candidate: unknown = value;
  if (typeof candidate === "string") {
    try {
      candidate = JSON.parse(candidate) as unknown;
    } catch {
      return {};
    }
  }
  if (typeof candidate !== "object" || candidate === null || Array.isArray(candidate)) {
    return {};
  }
  return Object.fromEntries(
    Object.entries(candidate).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
}

function playerBenefit(value: unknown): PlayerTrainingBenefit {
  const parsed = PlayerTrainingBenefitSchema.safeParse(value);
  return parsed.success ? parsed.data : {};
}

function teamBenefit(value: unknown): TeamTrainingBenefit {
  const parsed = TeamTrainingBenefitSchema.safeParse(value);
  return parsed.success ? parsed.data : {};
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function number(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function isToday(timestamp: string | undefined, date: string): boolean {
  return typeof timestamp === "string" && timestamp.slice(0, 10) === date;
}

function managerAttunementAfter(
  value: VirtualPlayer["managerAttunement"],
  delta: number,
): VirtualPlayer["managerAttunement"] {
  return clamp(value + delta, 0, 100);
}

function synergyLevel(value: number): number {
  return clamp(value, 0, 100);
}

function buildTodaysEntries(
  week: number,
  day: number,
  entries: ReadonlyArray<TrainingScheduleEntry>,
  options: ReadonlyArray<TrainingOption>,
): Array<ProjectionEntry> {
  const optionMap = new Map(options.map((option) => [option.id, option]));
  const dueEntries: Array<ProjectionEntry> = [];
  for (const entry of entries) {
    if (entry.weekNumber !== week || entry.status === "completed") {
      continue;
    }
    const option = optionMap.get(entry.trainingOptionId);
    if (!option) {
      continue;
    }
    const endDay = entry.startDay + entry.durationDays - 1;
    const dueDay = Math.min(day, endDay);
    if (dueDay < entry.startDay) {
      continue;
    }
    const targetCompleted = dueDay - entry.startDay + 1;
    const newlyDueDays = Math.max(0, targetCompleted - entry.daysCompleted);
    if (newlyDueDays > 0) {
      dueEntries.push({
        entry,
        option,
        targetCompleted,

        completesToday: targetCompleted >= entry.durationDays,
      });
    }
  }
  return dueEntries.sort(
    (a, b) => a.entry.startDay - b.entry.startDay || a.entry.laneIndex - b.entry.laneIndex,
  );
}

function applyTraining(
  players: Map<string, VirtualPlayer>,
  metadata: Map<string, PlayerProjectionMetadata>,
  teamSkills: TeamChemistryInput,
  skillTimestamps: TrainedValues,
  dueEntries: ReadonlyArray<ProjectionEntry>,
  timestamp: string,
): Map<string, number> {
  const trainedDays = new Map<string, number>();
  for (const { entry, option, targetCompleted, completesToday } of dueEntries) {
    const benefit = playerBenefit(option.playerBenefit);
    const synergyGain = trainingSynergy(
      benefit,
      entry.participantIds.map((id) => players.get(id)?.age ?? 0),
    );
    for (const id of entry.participantIds) {
      const player = players.get(id);
      if (!player) {
        continue;
      }
      trainedDays.set(id, (trainedDays.get(id) ?? 0) + targetCompleted - entry.daysCompleted);
      if (typeof benefit.energyCost === "number") {
        player.energy = clamp(
          player.energy -
            trainingEnergyDue(
              player.age,
              benefit.energyCost,
              entry.durationDays,
              entry.daysCompleted,
              targetCompleted,
            ),
          0,
          100,
        );
      }
      if (!completesToday) {
        continue;
      }
      for (const key of PLAYER_ATTRIBUTES) {
        const delta = number(benefit[key]);
        if (delta === 0) {
          continue;
        }
        const max = key === "aggression" ? 100 : PLAYER_ATTRIBUTE_RULES[key].max;
        player[key] = clamp(
          player[key] + trainingGain(player.age, key, player[key], delta).change,
          0,
          max,
        );
        if (delta > 0) {
          const meta = metadata.get(id);
          if (meta) {
            const lastTrained = parseStringMap(meta.lastTrainedAttributes);
            lastTrained[key] = timestamp;
            meta.lastTrainedAttributes = lastTrained;
          }
        }
      }
      if (typeof benefit.moraleBoost === "number") {
        player.morale = clamp(player.morale + benefit.moraleBoost, 0, 100);
      }
      if (benefit.managerAttunement === 1) {
        player.managerAttunement = managerAttunementAfter(player.managerAttunement, 1);
      }
      if (synergyGain) {
        for (const teammateId of entry.participantIds) {
          if (teammateId === id || !players.has(teammateId)) {
            continue;
          }
          const current = player.playerSynergies[teammateId] ?? 0;
          player.playerSynergies[teammateId] = synergyLevel(current + synergyGain);
          const meta = metadata.get(id);
          if (meta) {
            const timestamps = parseStringMap(meta.lastTrainedSynergies);
            timestamps[teammateId] = timestamp;
            meta.lastTrainedSynergies = timestamps;
          }
        }
      }
    }
    if (completesToday) {
      applyTeamTraining(
        teamSkills,
        skillTimestamps,
        teamBenefit(option.teamBenefit),
        entry.participantIds.some((id) => players.has(id)),
        timestamp,
      );
    }
  }
  return trainedDays;
}

function reverseTodaysTraining(
  players: Map<string, VirtualPlayer>,
  metadata: Map<string, PlayerProjectionMetadata>,
  teamSkills: TeamChemistryInput,
  skillTimestamps: TrainedValues,
  entries: ReadonlyArray<TrainingScheduleEntry>,
  options: ReadonlyArray<TrainingOption>,
  week: number,
  day: number,
  date: string,
  matchPlayers: ReadonlySet<string>,
): Set<string> {
  const optionMap = new Map(options.map((option) => [option.id, option]));
  const trainedToday = new Set<string>();
  for (const entry of entries) {
    const endDay = entry.startDay + entry.durationDays - 1;
    const targetCompleted = Math.min(day, endDay) - entry.startDay + 1;
    if (entry.weekNumber !== week || targetCompleted <= 0) {
      continue;
    }
    const activeToday = day >= entry.startDay && day <= endDay;
    const progressedToday = activeToday && entry.daysCompleted >= targetCompleted;
    const finishesToday = endDay === day && entry.status === "completed";
    if (!progressedToday && !finishesToday) {
      continue;
    }
    const option = optionMap.get(entry.trainingOptionId);
    if (!option) {
      continue;
    }
    const benefit = playerBenefit(option.playerBenefit);
    const synergyGain = trainingSynergy(
      benefit,
      entry.participantIds.map((id) => players.get(id)?.age ?? 0),
    );
    for (const id of entry.participantIds) {
      const player = players.get(id);
      if (!player) {
        continue;
      }
      trainedToday.add(id);
      if (typeof benefit.energyCost === "number") {
        player.energy = clamp(
          player.energy +
            trainingEnergyDue(
              player.age,
              benefit.energyCost,
              entry.durationDays,
              targetCompleted - 1,
              targetCompleted,
            ),
          0,
          100,
        );
      }
      if (!finishesToday) {
        continue;
      }
      const meta = metadata.get(id);
      const trainedAttributes = parseStringMap(meta?.lastTrainedAttributes);
      for (const key of PLAYER_ATTRIBUTES) {
        const delta = number(benefit[key]);
        if (delta === 0) {
          continue;
        }
        if (delta < 0 || isToday(trainedAttributes[key], date)) {
          // Search the bounded range of possible starting values because
          // crossing a rating threshold changes the size of the gain.
          const current = player[key];
          for (
            let start = Math.max(0, current - 23);
            start <= Math.min(100, current + 5);
            start++
          ) {
            if (start + trainingGain(player.age, key, start, delta).change === current) {
              player[key] = start;
              break;
            }
          }
        }
      }
      if (typeof benefit.moraleBoost === "number") {
        player.morale = clamp(player.morale - benefit.moraleBoost, 0, 100);
      }
      if (benefit.managerAttunement === 1) {
        player.managerAttunement = managerAttunementAfter(player.managerAttunement, -1);
      }
      if (synergyGain) {
        const timestamps = parseStringMap(meta?.lastTrainedSynergies);
        for (const teammateId of entry.participantIds) {
          if (teammateId !== id && isToday(timestamps[teammateId], date)) {
            const current = player.playerSynergies[teammateId] ?? 0;
            player.playerSynergies[teammateId] = synergyLevel(current - synergyGain);
          }
        }
      }
    }
    if (finishesToday) {
      // Legacy bookings predate rating modifiers and awarded the base gain.
      const benefits = entry.appliedTeamGains ?? teamBenefit(option.teamBenefit);
      for (const key of TEAM_SKILLS) {
        const gain = number(benefits[key]);
        if (gain > 0 && isToday(skillTimestamps[key], date)) {
          teamSkills[key] = clamp(teamSkills[key] - gain, 0, 100);
        }
      }
    }
  }

  for (const [id, player] of players) {
    if (matchPlayers.has(player.id)) {
      continue;
    }
    if (trainedToday.has(id)) {
      // The persisted settlement omitted rest recovery for players who trained today.
      player.energy = clamp(player.energy + 6, 0, 100);
    }
  }
  return trainedToday;
}

/** Calculates display-only values from dashboard data. This function never persists changes. */
// Both the weekly planner and the dashboard use the same cutoff, even if an
// early match has already completed today's ordinary settlement.
export function projectPartialTraining(
  players: Map<string, VirtualPlayer>,
  raw: string | null | undefined,
  options: ReadonlyArray<TrainingOption>,
  now: Date,
  skills?: TeamChemistryInput,
) {
  const date = getGmtDayInfo(now).gmtDateStr;
  let applied = false;
  for (const credit of readTrainingCredits(raw)) {
    if (credit.dueFrom > date || (credit.dueFrom === date && now.getUTCHours() < 16)) {
      continue;
    }
    const option =
      options.find((o) => o.id === credit.entry.trainingOptionId) ??
      builtinDrill(credit.entry.trainingOptionId);
    if (!option) {
      continue;
    }
    const attendees = new Map<
      string,
      {
        age: number;
        base: VirtualPlayer;
        attrs: Record<string, string>;
        synergies: Record<string, number>;
        synergyTimestamps: Record<string, string>;
      }
    >();
    for (const id of credit.entry.participantIds) {
      const current = players.get(id);
      if (!current) {
        continue;
      }
      const player = { ...current, playerSynergies: { ...current.playerSynergies } };
      attendees.set(id, {
        age: player.age,
        base: player,
        attrs: {},
        synergies: player.playerSynergies,
        synergyTimestamps: {},
      });
      players.set(id, player);
    }
    if (
      applyPartialTraining(
        credit,
        playerBenefit(option.playerBenefit),
        teamBenefit(option.teamBenefit),
        attendees,
        date,
        skills,
      )
    ) {
      applied = true;
    }
  }
  return applied;
}

export function projectDailyDisplay(input: DailyProjectionInput): DailyProjectionResult {
  const now = input.now ?? new Date();
  const { gmtDateStr, dayOfWeek } = getGmtDayInfo(now);
  const beforeCutoff = now.getUTCHours() < 16;
  const matchPlayed = input.todayMatches.some((match) => match.status === "completed");
  const matchPlayers = matchDayPlayerIds(input.players, input.todayMatches.length > 0);
  const persistedToday = input.lastProcessedGmtDate === gmtDateStr;
  const players = new Map(
    input.players.map((player) => [
      player.id,
      { ...player, playerSynergies: { ...player.playerSynergies } } satisfies VirtualPlayer,
    ]),
  );
  const metadata = new Map(input.playerMetadata.map((item) => [item.playerId, { ...item }]));
  const teamSkills: TeamChemistryInput = { ...input.teamSkills };
  const skillTimestamps = parseStringMap(input.lastTrainedSkills);
  const trainingEntries =
    dayOfWeek > DAYS_PER_TRAINING_WEEK
      ? []
      : input.scheduleEntries.filter((entry) =>
          fitsTrainingWeek(entry.startDay, entry.durationDays),
        );
  const dueEntries = buildTodaysEntries(
    input.currentWeek,
    dayOfWeek,
    trainingEntries,
    input.trainingOptions,
  );

  if (beforeCutoff && persistedToday) {
    reverseTodaysTraining(
      players,
      metadata,
      teamSkills,
      skillTimestamps,
      trainingEntries,
      input.trainingOptions,
      input.currentWeek,
      dayOfWeek,
      gmtDateStr,
      matchPlayers,
    );
  } else if (!beforeCutoff && !persistedToday) {
    const days = settlementDays(input.lastProcessedGmtDate, gmtDateStr);
    const timestamp = now.toISOString();
    for (const player of players.values()) {
      player.energy = clamp(player.energy + 12 * days, 0, 100);
    }
    const trainedDays = applyTraining(
      players,
      metadata,
      teamSkills,
      skillTimestamps,
      dueEntries,
      timestamp,
    );
    for (const player of players.values()) {
      if (!matchPlayers.has(player.id)) {
        const rest = Math.max(0, days - (trainedDays.get(player.id) ?? 0));
        player.energy = clamp(player.energy + 6 * rest, 0, 100);
      }
    }
  } else if (!persistedToday) {
    // Before 16:00 only the previous-night recovery/rest is shown; today's training waits.
    for (const player of players.values()) {
      player.energy = clamp(player.energy + 12, 0, 100);
      if (!matchPlayers.has(player.id)) {
        player.energy = clamp(player.energy + 6, 0, 100);
      }
    }
  }

  // A match may have settled the rest of the day before 16:00. In that case
  // the midnight transaction will persist the partial gains before decay.
  const projectedCredit = projectPartialTraining(
    players,
    input.pendingTrainingCredits,
    input.trainingOptions,
    now,
    teamSkills,
  );

  const effectsNote =
    "Match and injury effects are placeholders and currently have no numeric attribute changes.";
  const possibleBoundaryHits: Record<string, Array<string>> = {};
  // Only reversing an already settled effect can lose information at a saved limit.
  // Forward projections (including normal rest and exact drops to zero) are known.
  if (persistedToday && beforeCutoff) {
    for (const persisted of input.players) {
      const projected = players.get(persisted.id);
      if (!projected) {
        continue;
      }
      const hits: Array<string> = [];
      for (const key of BOUNDARY_CHECK_ATTRIBUTES) {
        const rule = PLAYER_ATTRIBUTE_RULES[key];
        const previous = persisted[key];
        if (projected[key] !== previous && (previous === rule.min || previous === rule.max)) {
          hits.push(rule.label);
        }
      }
      if (
        Object.entries(persisted.playerSynergies).some(
          ([id, value]) =>
            (value === 0 || value === 100) && projected.playerSynergies[id] !== value,
        )
      ) {
        hits.push("Teammate synergy");
      }
      if (hits.length) {
        possibleBoundaryHits[projected.id] = hits;
      }
    }
  }
  return {
    players: [...players.values()],
    teamSkills,
    gmtDate: gmtDateStr,
    gmtTime: `${String(now.getUTCHours()).padStart(2, "0")}:${String(now.getUTCMinutes()).padStart(2, "0")}`,
    beforeCutoff,
    matchPlayed,
    isProjected: !persistedToday || beforeCutoff || projectedCredit,
    effectsNote,
    possibleBoundaryHits,
  };
}
