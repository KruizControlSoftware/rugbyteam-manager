import {
  trainingLosses,
  trainingPenalty,
  lossAtDeadlines,
  teamSkillGain,
  completedTrainingGain,
  trainingGain,
} from "./training-effects.ts";
import { TacticalUnitsSchema } from "./tactical-units.ts";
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
    // Keep the original 31-character built-in name and its stable booking ID.
    name: z
      .string()
      .trim()
      .min(1, "Name is required")
      .refine(
        (name) => name.length <= 30 || name === "In-House Probables vs Possibles",
        "Max 30 characters",
      ),
    description: z.string().trim().min(1, "Description is required"),
    level: TrainingLevelSchema.default("Team"),
    eligible: TrainingEligibilitySchema.default("active"),
    tacticalUnits: TacticalUnitsSchema.optional(),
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

const tacticalDrills: ReadonlyArray<TrainingOptionInput> = [
  {
    name: "8-Pack Scrum Live Machine",
    description:
      "Full forward pack scrum engagement drills focusing on binding, hip height, and synchronized 8-man shove.",
    level: "Group",
    eligible: "active",
    tacticalUnits: ["Forwards"],
    maxParticipants: 16,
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
    tacticalUnits: ["Forwards"],
    maxParticipants: 16,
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
    tacticalUnits: ["Half-back pairing"],
    maxParticipants: 6,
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
    tacticalUnits: ["All"],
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
    tacticalUnits: ["All"],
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
    tacticalUnits: ["Forwards"],
    maxParticipants: 35,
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
    tacticalUnits: ["All"],
    maxParticipants: 15,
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
    tacticalUnits: ["Back three"],
    maxParticipants: 12,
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
    tacticalUnits: ["All"],
    maxParticipants: 35,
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
    tacticalUnits: ["Half-back pairing", "Back three"],
    maxParticipants: 10,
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
    tacticalUnits: ["Forwards"],
    maxParticipants: 24,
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
];

const physicalDrills: ReadonlyArray<TrainingOptionInput> = [
  {
    name: "Bronco Shuttle Conditioning",
    description:
      "Timed 20m-40m-60m shuttle runs building late-game aerobic recovery and repeat-sprint capacity.",
    level: "Team",
    eligible: "all",
    tacticalUnits: ["All"],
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
    tacticalUnits: ["Forwards"],
    maxParticipants: 35,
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
    tacticalUnits: ["All"],
    maxParticipants: 18,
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
    level: "Group",
    eligible: "all",
    tacticalUnits: ["Half-back pairing", "Back three"],
    maxParticipants: 6,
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
    level: "Group",
    eligible: "all",
    tacticalUnits: ["All"],
    maxParticipants: 16,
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
    level: "Group",
    eligible: "all",
    tacticalUnits: ["All"],
    maxParticipants: 24,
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
    tacticalUnits: ["Half-back pairing", "Back three"],
    maxParticipants: 15,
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
];

const classroomDrills: ReadonlyArray<TrainingOptionInput> = [
  {
    name: "1-on-1 Video & Tactical Review",
    description:
      "Individual match-tape analysis with the manager to sharpen decision-making, discipline, and trust.",
    level: "Group",
    eligible: "all",
    tacticalUnits: ["Half-back pairing"],
    maxParticipants: 6,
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
    tacticalUnits: ["All"],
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
    tacticalUnits: ["All"],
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
    tacticalUnits: ["Half-back pairing"],
    maxParticipants: 6,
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
];

const matchesDrills: ReadonlyArray<TrainingOptionInput> = [
  {
    name: "In-House Probables vs Possibles",
    description:
      "Full-contact 80-minute internal trial match pitting starting XV contenders against the academy and reserves.",
    level: "Team",
    eligible: "all",
    tacticalUnits: ["All"],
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
    tacticalUnits: ["All"],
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
    tacticalUnits: ["All"],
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
];

const socialDrills: ReadonlyArray<TrainingOptionInput> = [
  {
    name: "Wilderness Survival Camp",
    description:
      "Off-site military-style obstacle navigation and overnight camp forging deep trust and resilience.",
    level: "Team",
    eligible: "all",
    tacticalUnits: ["All"],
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
    tacticalUnits: ["All"],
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
    tacticalUnits: ["All"],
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
    tacticalUnits: ["All"],
    maxParticipants: 23,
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
];

const recoveryDrills: ReadonlyArray<TrainingOptionInput> = [
  {
    name: "Cryo Pool & Physio Recovery",
    description:
      "Structured ice-bath contrast therapy, soft-tissue massage, and mobility stretching to restore morale and freshness.",
    level: "Team",
    eligible: "all",
    tacticalUnits: ["All"],
    maxParticipants: 10,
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

export const TRAINING_CATEGORIES = {
  "Tactical & Set-Piece Drills": tacticalDrills,
  "Physical Conditioning & Individual Skill Labs": physicalDrills,
  "Theoretical Education & Strategic Classroom": classroomDrills,
  "Friendly Matches & Tournaments": matchesDrills,
  "Team Building, Social & Charity Events": socialDrills,
  "Rest & Recovery": recoveryDrills,
};
export const DEFAULT_TRAINING_OPTIONS: ReadonlyArray<TrainingOptionInput> =
  Object.values(TRAINING_CATEGORIES).flat();

/**
 * ISO-8601 timestamp map tracking when each attribute/skill was last increased by training.
 * Daily settlement checks UTC dates for the 7- and 14-day deadlines.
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

// A booking occupies every day through its last day, including the locked GMT day.
export function trainingDayWarning(startDay: number, durationDays: number, today: number) {
  if (
    !fitsTrainingWeek(startDay, durationDays) ||
    coversTrainingDay({ startDay, durationDays }, today)
  ) {
    const days =
      durationDays === 1 ? "1 editable day is" : `${durationDays} consecutive, editable days are`;
    return `Not enough days to place this drill. Please try again when ${days} available (today's drills cannot change).`;
  }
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

// Seeded catalog copies have their own IDs. Apply the reviewed capacity to
// untouched copies of the old defaults without rewriting managers’ bookings.
const previousLimits = new Map<string, number>([
  ["8-Pack Scrum Live Machine", 8],
  ["Lineout Pod Timing & Lifts", 6],
  ["9-10 Axis & Backline Shape", 7],
  ["Breakdown Jackal & Clearout", 12],
  ["Red-Zone Strike Plays", 25],
  ["Back-Three Counter Attack", 6],
  ["Dominant Chop-Tackle Contact", 14],
  ["Tactical Territory Kick-Tennis", 8],
  ["Rolling Maul & Strongman Pit", 10],
  ["Olympic Power & Sled Push", 15],
  ["Footwork & Evasion Ladder", 15],
  ["Goal & Tactical Kicking Lab", 1],
  ["1-on-1 Drift Tackle Tracking", 1],
  ["Heavy Hypertrophy & Core Bench", 1],
  ["Cross-Field & Drop-Goal Clinic", 5],
  ["1-on-1 Video & Tactical Review", 1],
  ["Leadership & Game Management", 8],
  ["Local School Charity Clinic", 15],
  ["Cryo Pool & Physio Recovery", 35],
]);

export function reviewedSeed(input: {
  name: string;
  description: string | undefined;
  eligible: string | undefined;
  level: string | undefined;
  durationDays: number;
  trainingLanes: number;
  maxParticipants: number;
  createdAt: unknown;
  updatedAt: unknown;
}) {
  const previous = previousLimits.get(input.name);
  if (
    !input.createdAt ||
    input.createdAt !== input.updatedAt ||
    previous !== input.maxParticipants
  ) {
    return;
  }
  return BUILTIN_TRAINING_OPTIONS.find(
    (option) =>
      option.name === input.name &&
      option.description === input.description &&
      option.eligible === input.eligible &&
      input.level === (previous === 1 ? "Individual" : option.level) &&
      option.durationDays === input.durationDays &&
      option.trainingLanes === input.trainingLanes,
  );
}

export const TrainingScheduleStatusSchema = z.enum(["scheduled", "in_progress", "completed"]);
export type TrainingScheduleStatus = z.infer<typeof TrainingScheduleStatusSchema>;

// Save actual, capped gains. A current value of 100 cannot tell the client
// which value preceded a completed drill.
export const AppliedTeamGainsSchema = z.partialRecord(
  TeamTrainingBenefitSchema.keyof(),
  z.number().int().min(0).max(15),
);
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
    // The catalog duration is only used to verify an edited drill. A lane
    // change is never grounds for partial credit.
    laneMasks: z
      .string()
      .regex(/^[1-7][0-7]{0,4}$/)
      .optional(),
    // A shortened booking can lose days at either end. Preserve the origin
    // for the planner without changing the days used for settlement.
    originalStartDay: z.number().int().min(1).max(DAYS_PER_TRAINING_WEEK).optional(),
    originalDurationDays: z.number().int().min(2).max(5).optional(),
    trainingLanes: z.number().int().min(1).max(MAX_TRAINING_LANES_PER_DAY),
    participantIds: z.array(z.string()).max(35),
    updatedAt: z.string().optional(),
    appliedTeamGains: AppliedTeamGainsSchema.optional(),
    daysCompleted: z.number().int().min(0).max(5).default(0),
    status: TrainingScheduleStatusSchema.default("scheduled"),
  })
  .refine(
    (entry) =>
      entry.originalDurationDays === undefined || entry.originalDurationDays > entry.durationDays,
    {
      message: "A shortened drill must retain fewer days than its original duration.",
      path: ["originalDurationDays"],
    },
  )
  .refine(
    ({ originalStartDay, originalDurationDays, startDay, durationDays }) =>
      originalStartDay === undefined ||
      (originalDurationDays !== undefined &&
        fitsTrainingWeek(originalStartDay, originalDurationDays) &&
        originalStartDay <= startDay &&
        startDay + durationDays <= originalStartDay + originalDurationDays),
    { message: "Retained days must fall within the original booking.", path: ["originalStartDay"] },
  )
  .refine((entry) => fitsTrainingWeek(entry.startDay, entry.durationDays), {
    message: "Training must start and finish between Monday and Friday.",
    path: ["durationDays"],
  })
  .refine(
    (entry) => {
      if (!entry.laneMasks) {
        return entry.laneIndex + entry.trainingLanes <= MAX_TRAINING_LANES_PER_DAY;
      }
      return (
        entry.laneMasks.length === entry.durationDays &&
        firstLane(Number(entry.laneMasks[0])) === entry.laneIndex &&
        entry.laneMasks.split("").every((mask) => laneCount(Number(mask)) <= entry.trainingLanes)
      );
    },
    {
      message: "This exercise needs more lanes than are available.",
      path: ["trainingLanes"],
    },
  );

export type TrainingScheduleEntry = z.infer<typeof TrainingScheduleEntrySchema>;

// A stopped booking no longer occupies a slot. Keep its verified progress
// only until the next eligible daily transaction consumes it.
export function hasPartialTraining(entry: TrainingScheduleEntry) {
  const duration = entry.durationDays;
  return (
    entry.status !== "completed" &&
    duration >= 2 &&
    entry.daysCompleted > 0 &&
    entry.daysCompleted < duration &&
    entry.participantIds.length > 0
  );
}
const TrainingCreditSchema = z.object({
  dueFrom: z.iso.date(),
  entry: TrainingScheduleEntrySchema.refine(hasPartialTraining),
});
export type TrainingCredit = z.infer<typeof TrainingCreditSchema>;
export function readTrainingCredits(raw?: string | null): Array<TrainingCredit> {
  return raw ? z.array(TrainingCreditSchema).parse(JSON.parse(raw)) : [];
}

// Only explicit next-week differences belong here. The settlement and
// projection paths continue to consume the untouched current-week records.
export const NextTrainingPlanSchema = z.object({
  weekStart: z.iso.date(),
  expandingIds: z.array(z.string()).optional(),
  // Dismissing an overlay never changes a settled result. Masks are for
  // this rolling view only and expire together with the plan at rollover.
  clearedLanes: z.record(z.string().regex(/^[1-5]$/), z.int().min(0).max(7)).optional(),
  lastDisplacements: z
    .array(
      z.object({
        revision: z.string(),
        source: z.string(),
        name: z.string(),
        day: z.int().min(1).max(5),
        endDay: z.int().min(1).max(5).optional(),
        mask: z.int().min(0).max(7),
        by: z.string(),
      }),
    )
    .optional(),
  changes: z.record(z.string().regex(/^[1-5]-[0-2]$/), TrainingScheduleEntrySchema.nullable()),
});
export type NextTrainingPlan = z.infer<typeof NextTrainingPlanSchema>;

export function readTrainingPlan(raw?: string | null): NextTrainingPlan | undefined {
  return raw ? NextTrainingPlanSchema.parse(JSON.parse(raw)) : undefined;
}

export function trainingCellKey(slot: Pick<TrainingScheduleEntry, "startDay" | "laneIndex">) {
  return slot.startDay + "-" + slot.laneIndex;
}

export function nextTrainingWeekStart(now: Date) {
  return getGmtWeekStartDate(new Date(now.getTime() + 7 * 86_400_000));
}

// A club's first weekly rollover may not have a previous checkpoint.
// The weekly transaction creates new rows, so older rows still belong to
// the previous week even when there is no settlement history yet.
export function trainingWeekOutdated(
  now: Date,
  weekStart: string | null | undefined,
  processed: string | null | undefined,
  entries: ReadonlyArray<Pick<TrainingScheduleEntry, "updatedAt">> = [],
) {
  const monday = getGmtWeekStartDate(now);
  if (weekStart) {
    return weekStart !== monday;
  }
  return (
    Boolean(processed && processed < monday) ||
    entries.some((row) => row.updatedAt && row.updatedAt < monday)
  );
}

export function coversTrainingDay(
  slot: Pick<TrainingScheduleEntry, "startDay" | "durationDays">,
  day: number,
) {
  return slot.startDay <= day && day < slot.startDay + slot.durationDays;
}

// The whole current occurrence is locked, even when only one day of a
// multi-day drill remains after displacement. A single-day drill can still
// be cancelled before settlement. Next week's plan has its own edit gate.
export function multiDayDrillLocked(
  slot: Pick<TrainingScheduleEntry, "startDay" | "durationDays" | "originalDurationDays">,
  today: number,
) {
  return (slot.originalDurationDays ?? slot.durationDays) > 1 && coversTrainingDay(slot, today);
}

// A past booking is still needed by settlement. Once released, only its
// next-week copy can be removed. An ongoing drill can stop after today's run.
export function activeTrainingRemovalLock(
  slot: Pick<TrainingScheduleEntry, "startDay" | "durationDays" | "originalDurationDays">,
  today: number,
  releasedThrough: number,
) {
  const end = slot.startDay + slot.durationDays - 1;
  if (end < today || end <= releasedThrough) {
    return "past";
  }
  return multiDayDrillLocked(slot, today) && releasedThrough < today ? "active" : null;
}

// Today's date alone is insufficient. Every lane must have durable progress.
// Earlier confirmed columns can already accept next-week reservations.
export function releasedTrainingDay(
  now: Date,
  processed: string | null | undefined,
  entries: ReadonlyArray<TrainingScheduleEntry>,
) {
  const { dayOfWeek, gmtDateStr } = getGmtDayInfo(now);
  if (!processed || processed < getGmtWeekStartDate(now) || processed > gmtDateStr) {
    return 0;
  }
  let through = Math.min(
    dayOfWeek - (canPlanAfterTraining(now, processed, entries) ? 0 : 1),
    getGmtDayInfo(new Date(processed)).dayOfWeek,
    DAYS_PER_TRAINING_WEEK,
  );
  for (const slot of entries) {
    if (slot.daysCompleted < slot.durationDays) {
      through = Math.min(through, slot.startDay + slot.daysCompleted - 1);
    }
  }
  return through;
}

export function canPlanAfterTraining(
  now: Date,
  processed?: string | null,
  entries: ReadonlyArray<TrainingScheduleEntry> = [],
) {
  const { gmtDateStr, dayOfWeek } = getGmtDayInfo(now);
  return (
    dayOfWeek <= DAYS_PER_TRAINING_WEEK &&
    now.getUTCHours() >= 16 &&
    processed === gmtDateStr &&
    entries.every(
      (slot) =>
        !coversTrainingDay(slot, dayOfWeek) || slot.daysCompleted >= dayOfWeek - slot.startDay + 1,
    )
  );
}

// The slot key survives replacement and removal of the source drill. Unedited
// slots inherit the final version of this week's booking at Monday rollover.
export function nextTrainingEntries(
  current: ReadonlyArray<TrainingScheduleEntry>,
  plan?: NextTrainingPlan,
): Array<TrainingScheduleEntry> {
  return nextTrainingLayout(current, plan, DAYS_PER_TRAINING_WEEK).entries;
}

// One digit per day, with bits 1, 2 and 4 for the three lanes. A normal
// rectangle needs no extra storage. Split lanes still represent one booking.
const allLanes = (1 << MAX_TRAINING_LANES_PER_DAY) - 1;
function combineLanes(left: number, right: number) {
  return left | right;
}
function laneCount(mask: number) {
  return (mask & 1) + ((mask >> 1) & 1) + ((mask >> 2) & 1);
}
function firstLane(mask: number) {
  return Math.log2(mask & -mask);
}

type LaneReservation = Pick<
  TrainingScheduleEntry,
  "startDay" | "durationDays" | "laneIndex" | "trainingLanes" | "laneMasks" | "exerciseName" | "id"
>;
export function trainingLaneMask(slot: LaneReservation, day: number) {
  if (!coversTrainingDay(slot, day)) {
    return 0;
  }
  return slot.laneMasks
    ? Number(slot.laneMasks[day - slot.startDay])
    : ((1 << slot.trainingLanes) - 1) << slot.laneIndex;
}

export function trainingSlotsOverlap(first: TrainingScheduleEntry, second: TrainingScheduleEntry) {
  for (let day = first.startDay; day < first.startDay + first.durationDays; day++) {
    if (trainingLaneMask(first, day) & trainingLaneMask(second, day)) {
      return true;
    }
  }
  return false;
}

export interface TrainingDisplacement {
  source: TrainingScheduleEntry;
  by: LaneReservation;
  day: number;
  remaining: TrainingScheduleEntry | null;
}

// A repeat moves once, from the first clash through its final day. Check
// even days still hidden in the rolling view and beyond the incoming drill.
function placeInFreeLanes(
  source: TrainingScheduleEntry,
  day: number,
  freeToday: number,
  reservations: ReadonlyArray<LaneReservation>,
) {
  let free = freeToday;
  for (let later = day + 1; later < source.startDay + source.durationDays; later++) {
    for (const other of reservations) {
      if (other !== source) {
        free &= ~trainingLaneMask(other, later);
      }
    }
  }
  if (laneCount(free) < source.trainingLanes) {
    return null;
  }
  // Prefer contiguous lanes, then accept the two outside lanes together.
  let mask = free;
  for (let lane = 0; lane <= MAX_TRAINING_LANES_PER_DAY - source.trainingLanes; lane++) {
    const block = ((1 << source.trainingLanes) - 1) << lane;
    if ((free & block) === block) {
      mask = block;
      break;
    }
  }
  const masks = Array.from({ length: source.durationDays }, (_, i) =>
    source.startDay + i >= day ? mask : trainingLaneMask(source, source.startDay + i),
  );
  return { ...source, laneIndex: firstLane(masks[0]), laneMasks: masks.join("") };
}

export function resolveTrainingLanes(
  bookings: ReadonlyArray<TrainingScheduleEntry>,
  expansions: ReadonlyArray<LaneReservation>,
  through: number,
  includeStart = false,
) {
  const displacements: Array<TrainingDisplacement> = [];
  let entries = [...bookings];
  for (let day = includeStart ? 1 : 2; day <= Math.min(through, DAYS_PER_TRAINING_WEEK); day++) {
    const growing = expansions.filter(
      (slot) => (includeStart || slot.startDay < day) && coversTrainingDay(slot, day),
    );
    if (!growing.length) {
      continue;
    }
    const reserved = growing.reduce(
      (mask, slot) => combineLanes(mask, trainingLaneMask(slot, day)),
      0,
    );
    // A replacement may need several lanes. Protect unaffected bookings,
    // and release the old lanes of all affected bookings before relocating.
    const affected = entries
      .filter(
        (slot) => !expansions.includes(slot) && (trainingLaneMask(slot, day) & reserved) !== 0,
      )
      .sort((a, b) => firstLane(trainingLaneMask(a, day)) - firstLane(trainingLaneMask(b, day)));
    let occupied = entries.reduce(
      (mask, slot) =>
        affected.includes(slot) ? mask : combineLanes(mask, trainingLaneMask(slot, day)),
      reserved,
    );
    for (const source of affected) {
      const lanes = trainingLaneMask(source, day);
      const by = growing.find((slot) => (trainingLaneMask(slot, day) & lanes) !== 0)!;
      const remaining = placeInFreeLanes(source, day, allLanes & ~occupied, [
        ...entries,
        ...expansions,
      ]);
      displacements.push({ source, by, day, remaining });
      if (remaining) {
        occupied = combineLanes(occupied, trainingLaneMask(remaining, day));
      }
      entries = entries.flatMap((slot) =>
        slot !== source ? [slot] : remaining ? [remaining] : [],
      );
    }
  }
  return { entries, displacements };
}

// A displaced multi-day occurrence runs out its remaining days once. Keep
// its settlement history available for retries and pre-cutoff projections.
function displacedMultiDay(slot: TrainingScheduleEntry) {
  return (
    !!slot.originalDurationDays ||
    (slot.durationDays > 1 &&
      !!slot.laneMasks &&
      slot.laneMasks.split("").some((mask) => laneCount(Number(mask)) < slot.trainingLanes))
  );
}

export function finishedDisplacedDrill(slot: TrainingScheduleEntry) {
  return (
    displacedMultiDay(slot) &&
    slot.status === "completed" &&
    slot.daysCompleted >= slot.durationDays
  );
}

export function nextTrainingLayout(
  current: ReadonlyArray<TrainingScheduleEntry>,
  plan: NextTrainingPlan | undefined,
  through: number,
) {
  const changes = plan?.changes ?? {};
  const inherited = current.flatMap((slot) =>
    displacedMultiDay(slot) || Object.hasOwn(changes, trainingCellKey(slot))
      ? []
      : [
          {
            ...slot,
            weekNumber: slot.weekNumber + 1,
            status: "scheduled" as const,
            daysCompleted: 0,
            appliedTeamGains: undefined,
          },
        ],
  );
  const entries = [...inherited, ...Object.values(changes).filter((slot) => slot !== null)];
  const expansions = entries.filter((slot) => plan?.expandingIds?.includes(slot.id));
  return resolveTrainingLanes(entries, expansions, through);
}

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
    if (trainingLaneMask(entry, day) & (1 << lane)) {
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

interface PartialParticipant {
  age: number;
  base: Record<
    (typeof DECAYABLE_PLAYER_ATTRIBUTES)[number] | "aggression" | "morale" | "managerAttunement",
    number
  >;
  attrs: Record<string, string>;
  synergies: Record<string, number>;
  synergyTimestamps: Record<string, string>;
}

// Apply a stopped booking once, whether projecting it, settling it normally
// or catching it up before midnight decay. Energy was paid on each active day.
export function applyPartialTraining(
  credit: TrainingCredit,
  benefit: PlayerTrainingBenefit,
  teamBenefit: TeamTrainingBenefit,
  players: ReadonlyMap<string, PartialParticipant>,
  date: string,
  skills?: TeamDecayResult["updatedSkills"],
  trainedSkills: Record<string, string> = {},
) {
  const { daysCompleted, durationDays, participantIds } = credit.entry;
  const ids = [...new Set(participantIds)].filter((id) => players.has(id));
  if (!ids.length) {
    return false;
  }
  const share = (amount: number) => completedTrainingGain(amount, durationDays, daysCompleted);
  const timestamp = date + "T16:00:00.000Z";
  const mentor = ids.some((id) => (players.get(id)?.age ?? 0) >= 29);
  const synergy = share(benefit.playerSynergy ?? 0) + share(mentor ? 1 : 0);
  for (const id of ids) {
    const player = players.get(id);
    if (!player) {
      continue;
    }
    const { base: values, age, attrs, synergies, synergyTimestamps } = player;
    for (const key of [...DECAYABLE_PLAYER_ATTRIBUTES, "aggression"] as const) {
      if (!benefit[key]) {
        continue;
      }
      const gain = share(trainingGain(age, key, values[key], benefit[key]).change);
      values[key] += gain;
      if (gain > 0) {
        attrs[key] = timestamp;
      }
    }
    values.morale += share(Math.min(100 - values.morale, benefit.moraleBoost ?? 0));
    values.managerAttunement = Math.min(
      100,
      values.managerAttunement + share(benefit.managerAttunement ?? 0),
    );
    if (synergy) {
      for (const mate of ids) {
        if (mate === id) {
          continue;
        }
        synergies[mate] = Math.min(100, (synergies[mate] ?? 0) + synergy);
        synergyTimestamps[mate] = timestamp;
      }
    }
  }
  if (skills) {
    for (const key of DECAYABLE_TEAM_SKILLS) {
      const base = teamBenefit[key];
      if (!base) {
        continue;
      }
      const gain = share(teamSkillGain(skills[key], base));
      if (gain > 0) {
        skills[key] += gain;
        trainedSkills[key] = timestamp;
      }
    }
  }
  return true;
}

// Called once per completed booking, outside the participant loop. Even at
// the cap, actual participation resets the clock for a trained skill.
export function applyTeamTraining(
  skills: TeamDecayResult["updatedSkills"],
  trained: Record<string, string>,
  benefits: TeamTrainingBenefit,
  attended: boolean,
  timestamp: string,
) {
  const gains: TeamTrainingBenefit = {};
  if (attended) {
    for (const key of DECAYABLE_TEAM_SKILLS) {
      const base = benefits[key];
      if (base) {
        const gain = teamSkillGain(skills[key], base);
        skills[key] += gain;
        trained[key] = timestamp;
        gains[key] = gain;
      }
    }
  }
  return gains;
}

export interface TeamDecayResult {
  updatedSkills: Record<(typeof DECAYABLE_TEAM_SKILLS)[number], number>;
  decayedKeys: Array<(typeof DECAYABLE_TEAM_SKILLS)[number]>;
}

export function evaluateTeamSkillDecay(
  currentSkills: Record<(typeof DECAYABLE_TEAM_SKILLS)[number], number>,
  lastTrainedSkills: Record<string, string>,
  now: Date = new Date(),
  days = 1,
): TeamDecayResult {
  const updatedSkills = { ...currentSkills };
  const decayedKeys: Array<(typeof DECAYABLE_TEAM_SKILLS)[number]> = [];

  for (const key of DECAYABLE_TEAM_SKILLS) {
    const current = updatedSkills[key];
    if (current <= 0) {
      continue;
    }

    const loss = lossAtDeadlines(lastTrainedSkills[key], now, days, 1, 2, 4);
    if (loss > 0) {
      updatedSkills[key] = Math.max(0, current - loss);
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
  now: Date,
  age: number,
  position: number | null,
  days = 1,
): PlayerDecayResult {
  const losses = trainingLosses(age, position);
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

    if (attr === "constitution") {
      continue;
    }
    const loss = trainingPenalty(losses, attr, lastTrainedAttributes[attr], now, days);
    if (loss > 0) {
      updatedAttributes[attr] = Math.max(0, current - loss);
      hasChanges = true;
    }
  }

  for (const [teammateId, synergyVal] of Object.entries(updatedSynergies)) {
    if (synergyVal <= 0) {
      continue;
    }

    const loss = trainingPenalty(losses, "synergy", lastTrainedSynergies[teammateId], now, days);
    if (loss > 0) {
      updatedSynergies[teammateId] = Math.max(0, synergyVal - loss);
      hasChanges = true;
    }
  }

  return { updatedAttributes, updatedSynergies, hasChanges };
}
