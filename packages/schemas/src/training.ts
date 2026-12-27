import { z } from "zod";
import { PLAYER_STATUS_LABELS } from "./player.ts";

export const TrainingLevelSchema = z.enum(["Team", "Group", "Individual"]);
export type TrainingLevel = z.infer<typeof TrainingLevelSchema>;

export const TrainingEligibilitySchema = z.enum(["active", "all"]);
export type TrainingEligibility = z.infer<typeof TrainingEligibilitySchema>;
export const TRAINING_ELIGIBILITY_LABELS = {
  active: PLAYER_STATUS_LABELS.active,
  all: "all",
} as const satisfies Record<TrainingEligibility, string>;

const BenefitPointsSchema = z.number().int().min(1).max(10).optional();
const AggressionBenefitSchema = z
  .number()
  .int()
  .min(-5)
  .max(10)
  .refine((v) => v !== 0)
  .optional();

export const TeamTrainingBenefitSchema = z.object({
  scrumCohesion: BenefitPointsSchema,
  lineoutSynchronisation: BenefitPointsSchema,
  halfbackLink: BenefitPointsSchema,
  defensiveLineChemistry: BenefitPointsSchema,
  setPieceRoutines: BenefitPointsSchema,
  phasePlayStructure: BenefitPointsSchema,
});

export type TeamTrainingBenefit = z.infer<typeof TeamTrainingBenefitSchema>;

export const PlayerTrainingBenefitSchema = z.object({
  constitution: BenefitPointsSchema,
  strength: BenefitPointsSchema,
  speed: BenefitPointsSchema,
  agility: BenefitPointsSchema,
  stamina: BenefitPointsSchema,
  handling: BenefitPointsSchema,
  tackling: BenefitPointsSchema,
  rucking: BenefitPointsSchema,
  kicking: BenefitPointsSchema,
  vision: BenefitPointsSchema,
  composure: BenefitPointsSchema,
  discipline: BenefitPointsSchema,
  aggression: AggressionBenefitSchema,
  managerAttunement: z.literal(1).optional(),
  playerSynergy: z.literal(1).optional(),
  energyCost: z.number().int().min(1).max(100).optional(),
  moraleBoost: BenefitPointsSchema,
});

export type PlayerTrainingBenefit = z.infer<typeof PlayerTrainingBenefitSchema>;

export const TrainingOptionInputSchema = z
  .object({
    name: z.string().trim().min(1, "Name is required").max(30, "Max 30 characters"),
    description: z.string().trim().min(1, "Description is required"),
    level: TrainingLevelSchema.default("Team"),
    eligible: TrainingEligibilitySchema.default("active"),
    maxParticipants: z.number().int().min(1).max(35),
    durationDays: z.number().int().min(1).max(5),
    trainingLanes: z.number().int().min(1).max(3),
    teamBenefit: TeamTrainingBenefitSchema.default({}),
    playerBenefit: PlayerTrainingBenefitSchema.default({}),
  })
  .superRefine((data, ctx) => {
    const cap = data.eligible === "active" ? 25 : 35;
    if (data.maxParticipants > cap) {
      ctx.addIssue({
        code: "custom",
        path: ["maxParticipants"],
        message: `Max participants cannot exceed ${cap} when eligibility is "${TRAINING_ELIGIBILITY_LABELS[data.eligible]}".`,
      });
    }
  });

export type TrainingOptionInput = z.infer<typeof TrainingOptionInputSchema>;

export const TrainingOptionSchema = TrainingOptionInputSchema.and(
  z.object({
    id: z.string(),
    isActive: z.boolean().default(true),
  }),
);

export type TrainingOption = z.infer<typeof TrainingOptionSchema>;

export const DEFAULT_TRAINING_OPTIONS: ReadonlyArray<TrainingOptionInput> = [
  // 1. Tactical & Set-Piece Drills
  {
    name: "8-Pack Scrum Live Machine",
    description:
      "Full forward pack scrum engagement drills focusing on binding, hip height, and synchronized 8-man shove.",
    level: "Group",
    eligible: "active",
    maxParticipants: 8,
    durationDays: 2,
    trainingLanes: 2,
    teamBenefit: {
      scrumCohesion: 5,
      setPieceRoutines: 2,
    },
    playerBenefit: {
      strength: 2,
      constitution: 1,
      playerSynergy: 1,
      energyCost: 22,
    },
  },
  {
    name: "Lineout Pod Timing & Lifts",
    description:
      "Hookers, jumpers, and lifters rehearse coded calls, dummy jumps, and rapid ball delivery off the top.",
    level: "Group",
    eligible: "active",
    maxParticipants: 6,
    durationDays: 2,
    trainingLanes: 1,
    teamBenefit: {
      lineoutSynchronisation: 5,
      setPieceRoutines: 3,
    },
    playerBenefit: {
      handling: 1,
      composure: 1,
      playerSynergy: 1,
      energyCost: 16,
    },
  },
  {
    name: "9-10 Axis & Backline Shape",
    description:
      "Scrum-half and fly-half tempo drills coordinating flat-line screen passes and inside-ball triggers.",
    level: "Group",
    eligible: "active",
    maxParticipants: 7,
    durationDays: 2,
    trainingLanes: 1,
    teamBenefit: {
      halfbackLink: 5,
      phasePlayStructure: 3,
    },
    playerBenefit: {
      handling: 2,
      vision: 2,
      playerSynergy: 1,
      energyCost: 15,
    },
  },
  {
    name: "Blitz Drift Defensive Wall",
    description:
      "Full-squad defensive spacing, fold-around speed, and inside-out communication under wave attacks.",
    level: "Team",
    eligible: "active",
    maxParticipants: 25,
    durationDays: 3,
    trainingLanes: 2,
    teamBenefit: {
      defensiveLineChemistry: 6,
    },
    playerBenefit: {
      tackling: 2,
      agility: 1,
      discipline: 1,
      managerAttunement: 1,
      playerSynergy: 1,
      energyCost: 25,
    },
  },
  {
    name: "Multi-Phase Pod Attack",
    description:
      "1-3-3-1 forward pod structure linked with wide backline strike plays across 10+ phases.",
    level: "Team",
    eligible: "all",
    maxParticipants: 35,
    durationDays: 3,
    trainingLanes: 2,
    teamBenefit: {
      phasePlayStructure: 6,
      halfbackLink: 2,
    },
    playerBenefit: {
      rucking: 2,
      handling: 1,
      vision: 1,
      playerSynergy: 1,
      energyCost: 24,
    },
  },
  {
    name: "Breakdown Jackal & Clearout",
    description:
      "High-intensity contact pad work practicing low body height, latch-and-drive clearouts, and poach timing.",
    level: "Group",
    eligible: "all",
    maxParticipants: 12,
    durationDays: 1,
    trainingLanes: 1,
    teamBenefit: {},
    playerBenefit: {
      rucking: 3,
      tackling: 1,
      aggression: 1,
      playerSynergy: 1,
      energyCost: 20,
    },
  },
  {
    name: "Red-Zone Strike Plays",
    description:
      "Rehearsing tap-penalty moves, pick-and-go sequences, and cross-field kick plays inside the opposition 22.",
    level: "Team",
    eligible: "active",
    maxParticipants: 25,
    durationDays: 2,
    trainingLanes: 1,
    teamBenefit: {
      setPieceRoutines: 4,
      phasePlayStructure: 4,
    },
    playerBenefit: {
      handling: 2,
      composure: 1,
      playerSynergy: 1,
      energyCost: 18,
    },
  },
  {
    name: "Back-Three Counter Attack",
    description:
      "Fullback and wingers practice high-ball aerial takes, kick-chase exits, and broken-field counter-attacks.",
    level: "Group",
    eligible: "all",
    maxParticipants: 6,
    durationDays: 1,
    trainingLanes: 1,
    teamBenefit: {
      defensiveLineChemistry: 2,
    },
    playerBenefit: {
      speed: 2,
      agility: 2,
      kicking: 1,
      handling: 1,
      playerSynergy: 1,
      energyCost: 16,
    },
  },
  {
    name: "Dominant Chop-Tackle Contact",
    description:
      "Two-man tackle-bag and live shoulder-hit drills building dominant low-chop collision technique.",
    level: "Group",
    eligible: "all",
    maxParticipants: 14,
    durationDays: 2,
    trainingLanes: 1,
    teamBenefit: {
      defensiveLineChemistry: 2,
    },
    playerBenefit: {
      tackling: 3,
      aggression: 2,
      strength: 1,
      playerSynergy: 1,
      energyCost: 24,
    },
  },
  {
    name: "Tactical Territory Kick-Tennis",
    description:
      "Halfbacks and back-three coordinate spiral exits, 50:22 touch-finders, and contested up-and-under chases.",
    level: "Group",
    eligible: "active",
    maxParticipants: 8,
    durationDays: 2,
    trainingLanes: 1,
    teamBenefit: {
      halfbackLink: 2,
      phasePlayStructure: 2,
    },
    playerBenefit: {
      kicking: 3,
      vision: 2,
      composure: 1,
      playerSynergy: 1,
      energyCost: 14,
    },
  },
  {
    name: "Rolling Maul & Strongman Pit",
    description:
      "Maul body-height wrestling, sandbag carries, and neck-and-core isometric holds for tight-five power.",
    level: "Group",
    eligible: "all",
    maxParticipants: 10,
    durationDays: 2,
    trainingLanes: 1,
    teamBenefit: {
      scrumCohesion: 2,
      lineoutSynchronisation: 2,
    },
    playerBenefit: {
      strength: 3,
      rucking: 2,
      aggression: 2,
      constitution: 1,
      energyCost: 25,
    },
  },

  // 2. Physical Conditioning & Individual Skill Labs
  {
    name: "Bronco Shuttle Conditioning",
    description:
      "Timed 20m-40m-60m shuttle runs building late-game aerobic recovery and repeat-sprint capacity.",
    level: "Team",
    eligible: "all",
    maxParticipants: 35,
    durationDays: 2,
    trainingLanes: 1,
    teamBenefit: {},
    playerBenefit: {
      stamina: 3,
      speed: 1,
      constitution: 1,
      energyCost: 30,
    },
  },
  {
    name: "Olympic Power & Sled Push",
    description:
      "Explosive gym cleans, heavy prowler sled drives, and wrestling grip strength for contact dominance.",
    level: "Group",
    eligible: "all",
    maxParticipants: 15,
    durationDays: 2,
    trainingLanes: 1,
    teamBenefit: {},
    playerBenefit: {
      strength: 3,
      constitution: 2,
      aggression: 1,
      energyCost: 26,
    },
  },
  {
    name: "Footwork & Evasion Ladder",
    description:
      "Plyometric hurdles, late-step deceleration drills, and reactive mirror agility in tight channels.",
    level: "Group",
    eligible: "all",
    maxParticipants: 15,
    durationDays: 1,
    trainingLanes: 1,
    teamBenefit: {},
    playerBenefit: {
      agility: 3,
      speed: 2,
      energyCost: 15,
    },
  },
  {
    name: "Goal & Tactical Kicking Lab",
    description:
      "Dedicated tee place-kicking, spiral touch-finders, and contested box-kick hang-time repetitions.",
    level: "Individual",
    eligible: "all",
    maxParticipants: 1,
    durationDays: 1,
    trainingLanes: 1,
    teamBenefit: {},
    playerBenefit: {
      kicking: 4,
      composure: 2,
      managerAttunement: 1,
      energyCost: 10,
    },
  },
  {
    name: "1-on-1 Drift Tackle Tracking",
    description:
      "Open-channel defensive footwork, inside-shoulder tracking, and wrap-and-roll solo tackle completions.",
    level: "Individual",
    eligible: "all",
    maxParticipants: 1,
    durationDays: 1,
    trainingLanes: 1,
    teamBenefit: {},
    playerBenefit: {
      tackling: 4,
      agility: 2,
      discipline: 1,
      energyCost: 14,
    },
  },
  {
    name: "Heavy Hypertrophy & Core Bench",
    description:
      "Structured barbell squat, deadlift, and weighted pull-up hypertrophy block for raw physical power.",
    level: "Individual",
    eligible: "all",
    maxParticipants: 1,
    durationDays: 2,
    trainingLanes: 1,
    teamBenefit: {},
    playerBenefit: {
      strength: 4,
      constitution: 2,
      energyCost: 18,
    },
  },
  {
    name: "Cross-Field & Drop-Goal Clinic",
    description:
      "Fly-half and fullback drills targeting pinpoint cross-field skip kicks, restarts, and clutch drop-goals.",
    level: "Group",
    eligible: "active",
    maxParticipants: 5,
    durationDays: 1,
    trainingLanes: 1,
    teamBenefit: {
      setPieceRoutines: 2,
    },
    playerBenefit: {
      kicking: 3,
      composure: 2,
      vision: 1,
      energyCost: 10,
    },
  },

  // 3. Theoretical Education & Strategic Classroom
  {
    name: "1-on-1 Video & Tactical Review",
    description:
      "Individual match-tape analysis with the manager to sharpen decision-making, discipline, and trust.",
    level: "Individual",
    eligible: "all",
    maxParticipants: 1,
    durationDays: 1,
    trainingLanes: 1,
    teamBenefit: {},
    playerBenefit: {
      vision: 2,
      composure: 2,
      discipline: 2,
      aggression: -2,
      managerAttunement: 1,
      moraleBoost: 3,
      energyCost: 5,
    },
  },
  {
    name: "Referee Law & Breakdown Clinic",
    description:
      "Interactive classroom seminar reviewing offside lines, ruck entry angles, and tackle height compliance.",
    level: "Team",
    eligible: "all",
    maxParticipants: 35,
    durationDays: 1,
    trainingLanes: 1,
    teamBenefit: {
      defensiveLineChemistry: 2,
    },
    playerBenefit: {
      discipline: 4,
      composure: 2,
      aggression: -3,
      managerAttunement: 1,
      energyCost: 4,
    },
  },
  {
    name: "Opposition Tactical Dossier",
    description:
      "Whiteboard strategy briefing dissecting opponent lineout tendencies, kicking exit patterns, and defensive weak spots.",
    level: "Team",
    eligible: "active",
    maxParticipants: 25,
    durationDays: 1,
    trainingLanes: 1,
    teamBenefit: {
      phasePlayStructure: 3,
      defensiveLineChemistry: 3,
    },
    playerBenefit: {
      vision: 3,
      composure: 1,
      managerAttunement: 1,
      energyCost: 4,
    },
  },
  {
    name: "Leadership & Game Management",
    description:
      "Captains and playmakers workshop scoreboard pressure scenarios, penalty decisions, and clock management.",
    level: "Group",
    eligible: "active",
    maxParticipants: 8,
    durationDays: 1,
    trainingLanes: 1,
    teamBenefit: {
      halfbackLink: 2,
      phasePlayStructure: 2,
    },
    playerBenefit: {
      composure: 3,
      vision: 2,
      discipline: 1,
      aggression: -2,
      managerAttunement: 1,
      moraleBoost: 2,
      energyCost: 4,
    },
  },

  // 4. Friendly Matches & Tournaments
  {
    name: "In-House Probables vs Possibles",
    description:
      "Full-contact 80-minute internal trial match pitting starting XV contenders against the academy and reserves.",
    level: "Team",
    eligible: "all",
    maxParticipants: 35,
    durationDays: 1,
    trainingLanes: 3,
    teamBenefit: {
      phasePlayStructure: 4,
      defensiveLineChemistry: 4,
      halfbackLink: 2,
    },
    playerBenefit: {
      tackling: 2,
      handling: 2,
      rucking: 2,
      stamina: 2,
      playerSynergy: 1,
      energyCost: 40,
    },
  },
  {
    name: "Midweek Friendly Scrimmage",
    description:
      "Controlled live scrimmage against a regional club with rolling substitutions and set-piece resets.",
    level: "Team",
    eligible: "active",
    maxParticipants: 25,
    durationDays: 2,
    trainingLanes: 3,
    teamBenefit: {
      scrumCohesion: 3,
      lineoutSynchronisation: 3,
      phasePlayStructure: 3,
      defensiveLineChemistry: 3,
    },
    playerBenefit: {
      composure: 2,
      tackling: 1,
      handling: 1,
      playerSynergy: 1,
      moraleBoost: 2,
      energyCost: 45,
    },
  },
  {
    name: "Weekend 7s Invitational Cup",
    description:
      "High-tempo multi-day Rugby Sevens tournament emphasizing open-field pace, offloading, and endurance.",
    level: "Group",
    eligible: "all",
    maxParticipants: 14,
    durationDays: 3,
    trainingLanes: 3,
    teamBenefit: {
      halfbackLink: 3,
    },
    playerBenefit: {
      speed: 3,
      agility: 3,
      stamina: 3,
      handling: 2,
      playerSynergy: 1,
      moraleBoost: 4,
      energyCost: 55,
    },
  },

  // 5. Team Building, Social & Charity Events
  {
    name: "Wilderness Survival Camp",
    description:
      "Off-site military-style obstacle navigation and overnight camp forging deep trust and resilience.",
    level: "Team",
    eligible: "all",
    maxParticipants: 35,
    durationDays: 3,
    trainingLanes: 3,
    teamBenefit: {
      defensiveLineChemistry: 3,
    },
    playerBenefit: {
      constitution: 2,
      stamina: 2,
      composure: 2,
      managerAttunement: 1,
      playerSynergy: 1,
      moraleBoost: 6,
      energyCost: 28,
    },
  },
  {
    name: "Clubhouse BBQ & Quiz Night",
    description:
      "Relaxed evening social at the clubhouse with food, trivia teams, and jersey presentations.",
    level: "Team",
    eligible: "all",
    maxParticipants: 35,
    durationDays: 1,
    trainingLanes: 1,
    teamBenefit: {},
    playerBenefit: {
      aggression: -1,
      managerAttunement: 1,
      playerSynergy: 1,
      moraleBoost: 7,
      energyCost: 2,
    },
  },
  {
    name: "Youth Academy Mentoring Day",
    description:
      "Senior starters pair up with academy prospects to run community skills stations and share match experience.",
    level: "Team",
    eligible: "all",
    maxParticipants: 35,
    durationDays: 1,
    trainingLanes: 2,
    teamBenefit: {
      phasePlayStructure: 2,
    },
    playerBenefit: {
      handling: 1,
      discipline: 1,
      aggression: -2,
      managerAttunement: 1,
      playerSynergy: 1,
      moraleBoost: 5,
      energyCost: 8,
    },
  },
  {
    name: "Local School Charity Clinic",
    description:
      "Players host a tag-rugby festival and charity fundraiser for local youth sports clubs.",
    level: "Group",
    eligible: "all",
    maxParticipants: 15,
    durationDays: 1,
    trainingLanes: 1,
    teamBenefit: {},
    playerBenefit: {
      composure: 1,
      aggression: -2,
      managerAttunement: 1,
      playerSynergy: 1,
      moraleBoost: 8,
      energyCost: 6,
    },
  },

  // 6. Rest & Recovery
  {
    name: "Cryo Pool & Physio Recovery",
    description:
      "Structured ice-bath contrast therapy, soft-tissue massage, and mobility stretching to restore morale and freshness.",
    level: "Team",
    eligible: "all",
    maxParticipants: 35,
    durationDays: 1,
    trainingLanes: 1,
    teamBenefit: {},
    playerBenefit: {
      constitution: 1,
      aggression: -1,
      moraleBoost: 5,
      energyCost: 1,
    },
  },
];

/**
 * ISO-8601 timestamp map tracking when each attribute/skill was last increased by training.
 * Used at week's end to detect neglected attributes/synergies and apply decay.
 */
export const LastTrainedTimestampMapSchema = z.record(z.string(), z.string());
export type LastTrainedTimestampMap = z.infer<typeof LastTrainedTimestampMapSchema>;
export const SynergyScoreMapSchema = z.record(z.string(), z.number().int().min(0).max(100));
export type SynergyScoreMap = z.infer<typeof SynergyScoreMapSchema>;

// Append / update in packages/schemas/src/training.ts

export const MAX_TRAINING_LANES_PER_DAY = 3;
export const DAYS_PER_TRAINING_WEEK = 5;

export function fitsTrainingWeek(startDay: number, durationDays: number) {
  return (
    Number.isInteger(startDay) &&
    Number.isInteger(durationDays) &&
    startDay >= 1 &&
    durationDays >= 1 &&
    startDay + durationDays - 1 <= DAYS_PER_TRAINING_WEEK
  );
}

// Built-in IDs are schedule references. Keep them stable when editing drill labels.
export const BUILTIN_TRAINING_OPTIONS: ReadonlyArray<TrainingOption> = DEFAULT_TRAINING_OPTIONS.map(
  (drill) => ({
    ...drill,
    id: "builtin-" + drill.name.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-"),
    isActive: true,
  }),
);
export function builtinDrill(id: string) {
  return BUILTIN_TRAINING_OPTIONS.find((drill) => drill.id === id);
}

export const TrainingScheduleStatusSchema = z.enum(["scheduled", "in_progress", "completed"]);
export type TrainingScheduleStatus = z.infer<typeof TrainingScheduleStatusSchema>;

export const TrainingScheduleEntrySchema = z
  .object({
    id: z.string(),
    managerProfileId: z.string(),
    trainingOptionId: z.string(),
    exerciseName: z.string(),
    weekNumber: z.number().int().min(1),
    startDay: z.number().int().min(1).max(DAYS_PER_TRAINING_WEEK), // 1 = Mon .. 5 = Fri
    laneIndex: z
      .number()
      .int()
      .min(0)
      .max(MAX_TRAINING_LANES_PER_DAY - 1), // 0, 1, 2
    durationDays: z.number().int().min(1).max(5),
    trainingLanes: z.number().int().min(1).max(MAX_TRAINING_LANES_PER_DAY),
    participantIds: z.array(z.string()).max(35),
    updatedAt: z.string().optional(),
    daysCompleted: z.number().int().min(0).max(5).default(0),
    status: TrainingScheduleStatusSchema.default("scheduled"),
  })
  .refine((entry) => fitsTrainingWeek(entry.startDay, entry.durationDays), {
    message: "Training must start and finish between Monday and Friday.",
    path: ["durationDays"],
  })
  .refine((entry) => entry.laneIndex + entry.trainingLanes <= MAX_TRAINING_LANES_PER_DAY, {
    message: "This exercise needs more lanes than are available.",
    path: ["trainingLanes"],
  });

export type TrainingScheduleEntry = z.infer<typeof TrainingScheduleEntrySchema>;

export function sharesTrainingDay(
  first: Pick<TrainingScheduleEntry, "startDay" | "durationDays">,
  second: Pick<TrainingScheduleEntry, "startDay" | "durationDays">,
) {
  return (
    first.startDay < second.startDay + second.durationDays &&
    second.startDay < first.startDay + first.durationDays
  );
}

export interface GmtDayInfo {
  gmtDateStr: string;
  dayOfWeek: number;
}
/**
 * Returns today's GMT date as 'YYYY-MM-DD' and Monday-based day of week (1 = Mon .. 7 = Sun).
 */
export function getGmtDayInfo(now: Date = new Date()): GmtDayInfo {
  const gmtDateStr = now.toISOString().slice(0, 10);
  const utcDay = now.getUTCDay(); // 0 = Sun, 1 = Mon .. 6 = Sat
  const dayOfWeek = utcDay === 0 ? 7 : utcDay;
  return { gmtDateStr, dayOfWeek };
}

/** Returns the Monday UTC date for the week containing `now`. */
export function getGmtWeekStartDate(now: Date = new Date()): string {
  const monday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const daysSinceMonday = (monday.getUTCDay() + 6) % 7;
  monday.setUTCDate(monday.getUTCDate() - daysSinceMonday);
  return monday.toISOString().slice(0, 10);
}

/**
 * Checks if a cell (day, lane) is already occupied by any scheduled entry.
 */
export function findEntryOccupyingCell(
  entries: ReadonlyArray<TrainingScheduleEntry>,
  day: number,
  lane: number,
): TrainingScheduleEntry | null {
  for (const entry of entries) {
    const endDay = entry.startDay + entry.durationDays - 1;
    const endLane = entry.laneIndex + entry.trainingLanes - 1;
    if (day >= entry.startDay && day <= endDay && lane >= entry.laneIndex && lane <= endLane) {
      return entry;
    }
  }
  return null;
}

/**
 * Checks whether an exercise requiring (durationDays x trainingLanes) fits starting at (startDay, laneIndex).
 */
export function canFitInCell(
  entries: ReadonlyArray<TrainingScheduleEntry>,
  startDay: number,
  laneIndex: number,
  durationDays: number,
  trainingLanes: number,
): boolean {
  const endDay = startDay + durationDays - 1;
  const endLane = laneIndex + trainingLanes - 1;

  if (!fitsTrainingWeek(startDay, durationDays)) {
    return false;
  }
  if (endLane >= MAX_TRAINING_LANES_PER_DAY) {
    return false;
  }

  for (let d = startDay; d <= endDay; d += 1) {
    for (let l = laneIndex; l <= endLane; l += 1) {
      if (findEntryOccupyingCell(entries, d, l) !== null) {
        return false;
      }
    }
  }
  return true;
}

export interface AttributePreviewBar {
  key: string;
  label: string;
  currentValue: number; // Current rating, coloured by attribute and value
  priorUnappliedGain: number; // Blue bar (from earlier unprocessed days in the week)
  thisExerciseDelta: number; // Yellow bar (from hovered exercise)
  max: number;
}

export const NEGLECT_THRESHOLD_DAYS = 5;
export const DAILY_NEGLECT_PENALTY = 1;

export const DECAYABLE_TEAM_SKILLS = [
  "scrumCohesion",
  "lineoutSynchronisation",
  "halfbackLink",
  "defensiveLineChemistry",
  "setPieceRoutines",
  "phasePlayStructure",
] as const;

export const DECAYABLE_PLAYER_ATTRIBUTES = [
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
] as const;

const MS_PER_DAY = 86_400_000;

export function getDaysSinceTimestamp(
  lastTrainedIso: string | undefined,
  now: Date = new Date(),
): number {
  if (!lastTrainedIso) {
    return NEGLECT_THRESHOLD_DAYS + 1;
  }
  const lastMs = Date.parse(lastTrainedIso);
  if (Number.isNaN(lastMs)) {
    return NEGLECT_THRESHOLD_DAYS + 1;
  }
  return (now.getTime() - lastMs) / MS_PER_DAY;
}

export interface TeamDecayResult {
  updatedSkills: Record<(typeof DECAYABLE_TEAM_SKILLS)[number], number>;
  decayedKeys: Array<(typeof DECAYABLE_TEAM_SKILLS)[number]>;
}

export function evaluateTeamSkillDecay(
  currentSkills: Record<(typeof DECAYABLE_TEAM_SKILLS)[number], number>,
  lastTrainedSkills: Record<string, string>,
  now: Date = new Date(),
): TeamDecayResult {
  const updatedSkills = { ...currentSkills };
  const decayedKeys: Array<(typeof DECAYABLE_TEAM_SKILLS)[number]> = [];

  for (const key of DECAYABLE_TEAM_SKILLS) {
    const current = updatedSkills[key];
    if (current <= 0) {
      continue;
    }

    const daysNeglected = getDaysSinceTimestamp(lastTrainedSkills[key], now);
    if (daysNeglected > NEGLECT_THRESHOLD_DAYS) {
      updatedSkills[key] = Math.max(0, current - DAILY_NEGLECT_PENALTY);
      decayedKeys.push(key);
    }
  }

  return { updatedSkills, decayedKeys };
}

export interface PlayerDecayResult {
  updatedAttributes: Record<(typeof DECAYABLE_PLAYER_ATTRIBUTES)[number], number>;
  updatedSynergies: Record<string, number>;
  hasChanges: boolean;
}

export function evaluatePlayerNeglectDecay(
  currentAttributes: Record<(typeof DECAYABLE_PLAYER_ATTRIBUTES)[number], number>,
  lastTrainedAttributes: Record<string, string>,
  currentSynergies: Record<string, number>,
  lastTrainedSynergies: Record<string, string>,
  now: Date = new Date(),
): PlayerDecayResult {
  const updatedAttributes = { ...currentAttributes };
  const updatedSynergies = Object.fromEntries(
    Object.entries(currentSynergies).map(([id, value]) => [id, Math.max(0, Math.min(100, value))]),
  );
  let hasChanges = Object.entries(currentSynergies).some(
    ([id, value]) => updatedSynergies[id] !== value,
  );

  for (const attr of DECAYABLE_PLAYER_ATTRIBUTES) {
    const current = updatedAttributes[attr];
    if (current <= 0) {
      continue;
    }

    const daysNeglected = getDaysSinceTimestamp(lastTrainedAttributes[attr], now);
    if (daysNeglected > NEGLECT_THRESHOLD_DAYS) {
      updatedAttributes[attr] = Math.max(0, current - DAILY_NEGLECT_PENALTY);
      hasChanges = true;
    }
  }

  for (const [teammateId, synergyVal] of Object.entries(updatedSynergies)) {
    if (synergyVal <= 0) {
      continue;
    }

    const daysNeglected = getDaysSinceTimestamp(lastTrainedSynergies[teammateId], now);
    if (daysNeglected > NEGLECT_THRESHOLD_DAYS) {
      updatedSynergies[teammateId] = Math.max(0, synergyVal - DAILY_NEGLECT_PENALTY);
      hasChanges = true;
    }
  }

  return { updatedAttributes, updatedSynergies, hasChanges };
}
