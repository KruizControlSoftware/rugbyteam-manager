import { z } from "zod";

// --- 1. Squad Status, Limits & Age-Based Point Pools ---
export const PlayerStatusSchema = z.enum(["active", "youth"]);
export type PlayerStatus = z.infer<typeof PlayerStatusSchema>;

export const MAX_ACTIVE_PLAYERS = 25;
export const MAX_YOUTH_PLAYERS = 10;
export const TOTAL_INITIAL_SQUAD_SIZE = MAX_ACTIVE_PLAYERS + MAX_YOUTH_PLAYERS; // 35

export const INITIAL_TRAINING_POINTS_POOL = 5000;

export const YOUTH_TRAINING_POINT_MULTIPLIERS: Record<15 | 16 | 17 | 18, number> = {
  15: 0.3,
  16: 0.5,
  17: 0.7,
  18: 0.9,
};

export function getInitialTrainingPointsPool(status: PlayerStatus, age: number): number {
  if (status === "active") {
    return INITIAL_TRAINING_POINTS_POOL;
  }
  const rounded = Math.round(age);
  const multiplier =
    rounded <= 15
      ? YOUTH_TRAINING_POINT_MULTIPLIERS[15]
      : rounded === 16
        ? YOUTH_TRAINING_POINT_MULTIPLIERS[16]
        : rounded === 17
          ? YOUTH_TRAINING_POINT_MULTIPLIERS[17]
          : YOUTH_TRAINING_POINT_MULTIPLIERS[18];

  return Math.round(INITIAL_TRAINING_POINTS_POOL * multiplier);
}

export function generateRandomPlayerAge(status: PlayerStatus): number {
  if (status === "active") {
    // 17 to 27 inclusive
    return Math.floor(Math.random() * (27 - 17 + 1)) + 17;
  }
  // 15 to 18 inclusive
  return Math.floor(Math.random() * (18 - 15 + 1)) + 15;
}

// --- 2. Attribute Categories & Metadata ---
export const AttributeCategorySchema = z.enum([
  "Static",
  "Core Physical",
  "Technical Skill",
  "Mental Skill",
  "Dynamic Skill",
  "Skill Improve",
]);

export type AttributeCategory = z.infer<typeof AttributeCategorySchema>;

export const HeightTier = {
  Short: 0,
  Medium: 1,
  Tall: 2,
  Huge: 3,
} as const;

export const HEIGHT_LABELS: Record<0 | 1 | 2 | 3, string> = {
  0: "Short",
  1: "Medium",
  2: "Tall",
  3: "Huge",
};

export const TrainableAttributeKeySchema = z.enum([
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
]);

export type TrainableAttributeKey = z.infer<typeof TrainableAttributeKeySchema>;

export interface AttributeRule {
  label: string;
  category: AttributeCategory;
  min: number;
  max: number;
  initialValue: number;
  pointCost: number | null;
}

export const PLAYER_ATTRIBUTE_RULES = {
  name: { label: "Name", category: "Static", min: 1, max: 30, initialValue: 0, pointCost: null },
  status: { label: "Status", category: "Static", min: 0, max: 1, initialValue: 0, pointCost: null },
  age: {
    label: "Age",
    category: "Core Physical",
    min: 15,
    max: 36,
    initialValue: 15,
    pointCost: null,
  },
  constitution: {
    label: "Constitution",
    category: "Core Physical",
    min: 0,
    max: 100,
    initialValue: 60,
    pointCost: 10,
  },
  height: {
    label: "Height",
    category: "Core Physical",
    min: 0,
    max: 3,
    initialValue: 0,
    pointCost: 50,
  },
  strength: {
    label: "Strength",
    category: "Core Physical",
    min: 0,
    max: 100,
    initialValue: 40,
    pointCost: 5,
  },
  speed: {
    label: "Speed",
    category: "Core Physical",
    min: 0,
    max: 100,
    initialValue: 40,
    pointCost: 5,
  },
  agility: {
    label: "Agility",
    category: "Core Physical",
    min: 0,
    max: 100,
    initialValue: 40,
    pointCost: 5,
  },
  stamina: {
    label: "Stamina",
    category: "Core Physical",
    min: 0,
    max: 100,
    initialValue: 50,
    pointCost: 10,
  },
  handling: {
    label: "Handling",
    category: "Technical Skill",
    min: 0,
    max: 100,
    initialValue: 30,
    pointCost: 5,
  },
  tackling: {
    label: "Tackling",
    category: "Technical Skill",
    min: 0,
    max: 100,
    initialValue: 30,
    pointCost: 5,
  },
  rucking: {
    label: "Rucking",
    category: "Technical Skill",
    min: 0,
    max: 100,
    initialValue: 30,
    pointCost: 5,
  },
  kicking: {
    label: "Kicking",
    category: "Technical Skill",
    min: 0,
    max: 100,
    initialValue: 20,
    pointCost: 5,
  },
  vision: {
    label: "Vision",
    category: "Mental Skill",
    min: 0,
    max: 100,
    initialValue: 20,
    pointCost: 20,
  },
  composure: {
    label: "Composure",
    category: "Mental Skill",
    min: 0,
    max: 100,
    initialValue: 20,
    pointCost: 20,
  },
  discipline: {
    label: "Discipline",
    category: "Mental Skill",
    min: 0,
    max: 100,
    initialValue: 20,
    pointCost: 20,
  },
  aggression: {
    label: "Aggression",
    category: "Mental Skill",
    min: 0,
    max: 100,
    initialValue: 75,
    pointCost: null,
  },
  energy: {
    label: "Energy",
    category: "Dynamic Skill",
    min: 0,
    max: 100,
    initialValue: 100,
    pointCost: null,
  },
  morale: {
    label: "Morale",
    category: "Dynamic Skill",
    min: 0,
    max: 100,
    initialValue: 0,
    pointCost: null,
  },
  availableTrainingPoints: {
    label: "Available Training Points",
    category: "Skill Improve",
    min: 0,
    max: 1_000_000,
    initialValue: INITIAL_TRAINING_POINTS_POOL,
    pointCost: null,
  },
} as const satisfies Record<string, AttributeRule>;

export function calculateInitialPointsSpent(
  stats: Pick<VirtualPlayer, TrainableAttributeKey>,
): number {
  let totalSpent = 0;

  for (const key of TrainableAttributeKeySchema.options) {
    const rule = PLAYER_ATTRIBUTE_RULES[key];
    const delta = stats[key] - rule.initialValue;
    if (delta > 0 && rule.pointCost !== null) {
      totalSpent += delta * rule.pointCost;
    }
  }

  return totalSpent;
}

// Replace Position/Template definitions in packages/schemas/src/player.ts

export const PositionGroupSchema = z.enum([
  "Front Row",
  "Second Row",
  "Back Row",
  "Halfbacks",
  "Backs",
  "Fullback",
]);

export type PositionGroup = z.infer<typeof PositionGroupSchema>;

export const PlayerTemplateSchema = PositionGroupSchema;
export type PlayerTemplate = PositionGroup;

export const STARTING_POSITIONS = [
  {
    number: 1,
    code: "LHP",
    label: "Loosehead Prop",
    unit: "Front Row",
    xPercent: 30,
    yPercent: 14,
  },
  { number: 2, code: "HK", label: "Hooker", unit: "Front Row", xPercent: 50, yPercent: 14 },
  {
    number: 3,
    code: "THP",
    label: "Tighthead Prop",
    unit: "Front Row",
    xPercent: 70,
    yPercent: 14,
  },
  { number: 4, code: "LK4", label: "Lock (4)", unit: "Second Row", xPercent: 38, yPercent: 27 },
  { number: 5, code: "LK5", label: "Lock (5)", unit: "Second Row", xPercent: 62, yPercent: 27 },
  {
    number: 6,
    code: "BSF",
    label: "Blindside Flanker",
    unit: "Back Row",
    xPercent: 22,
    yPercent: 39,
  },
  { number: 8, code: "NO8", label: "Number 8", unit: "Back Row", xPercent: 50, yPercent: 42 },
  {
    number: 7,
    code: "OSF",
    label: "Openside Flanker",
    unit: "Back Row",
    xPercent: 78,
    yPercent: 39,
  },
  { number: 9, code: "SH", label: "Scrum-half", unit: "Halfbacks", xPercent: 42, yPercent: 54 },
  { number: 10, code: "FH", label: "Fly-half", unit: "Halfbacks", xPercent: 58, yPercent: 61 },
  { number: 12, code: "IC", label: "Inside Centre", unit: "Backs", xPercent: 42, yPercent: 71 },
  { number: 13, code: "OC", label: "Outside Centre", unit: "Backs", xPercent: 64, yPercent: 75 },
  { number: 11, code: "LW", label: "Left Winger", unit: "Backs", xPercent: 14, yPercent: 78 },
  { number: 14, code: "RW", label: "Right Winger", unit: "Backs", xPercent: 86, yPercent: 78 },
  { number: 15, code: "FB", label: "Fullback", unit: "Fullback", xPercent: 50, yPercent: 90 },
] as const;

export type StartingPositionNumber = (typeof STARTING_POSITIONS)[number]["number"];

export function applyPlayerTemplate<T extends Pick<VirtualPlayer, TrainableAttributeKey>>(
  currentStats: T,
  _template: PlayerTemplate,
  totalPool: number,
): T {
  const next = { ...currentStats };
  let remaining = totalPool - calculateInitialPointsSpent(next);

  // Both templates currently increase eligible fields toward their maximum while budget allows
  for (const key of TrainableAttributeKeySchema.options) {
    const rule = PLAYER_ATTRIBUTE_RULES[key];
    const cost = rule.pointCost;
    if (!cost || cost <= 0) {
      continue;
    }

    while (next[key] < rule.max && remaining >= cost) {
      if (key === "height") {
        if (next.height === 0) {
          next.height = 1;
        } else if (next.height === 1) {
          next.height = 2;
        } else if (next.height === 2) {
          next.height = 3;
        }
      } else {
        next[key] = next[key] + 1;
      }
      remaining -= cost;
    }
  }

  return next;
}

// --- 4. Full Virtual Player Schema (20 Fields) ---
const stat0To100 = z.number().int().min(0).max(100);

export const VirtualPlayerSchema = z.object({
  id: z.string().min(1),
  name: z
    .string()
    .trim()
    .min(1, "Player name is required")
    .max(30, "Player name cannot exceed 30 characters"),
  status: PlayerStatusSchema.default("active"),
  positionGroup: PositionGroupSchema.default("Front Row"),
  lineupSlot: z.number().int().min(1).max(25).nullable().default(null),
  age: z.number().int().min(15).max(36).default(15),
  constitution: stat0To100.default(60),
  height: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]).default(0),
  strength: stat0To100.default(40),
  speed: stat0To100.default(40),
  agility: stat0To100.default(40),
  stamina: stat0To100.default(50),
  handling: stat0To100.default(30),
  tackling: stat0To100.default(30),
  rucking: stat0To100.default(30),
  kicking: stat0To100.default(20),
  vision: stat0To100.default(20),
  composure: stat0To100.default(20),
  discipline: stat0To100.default(20),
  aggression: stat0To100.default(75),
  energy: stat0To100.default(100),
  morale: stat0To100.default(0),
  availableTrainingPoints: z.number().int().min(0).default(INITIAL_TRAINING_POINTS_POOL),
});

export type VirtualPlayer = z.infer<typeof VirtualPlayerSchema>;

// --- 5. Player Creation Schema (Validates Status, Age Range & Scaled Pool) ---
export const CreatePlayerInputSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, "Player name is required")
      .max(30, "Player name cannot exceed 30 characters"),
    status: PlayerStatusSchema,
    positionGroup: PositionGroupSchema,
    age: z.number().int().min(15).max(27),
    constitution: z.number().int().min(60).max(100),
    height: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]),
    strength: z.number().int().min(40).max(100),
    speed: z.number().int().min(40).max(100),
    agility: z.number().int().min(40).max(100),
    stamina: z.number().int().min(50).max(100),
    handling: z.number().int().min(30).max(100),
    tackling: z.number().int().min(30).max(100),
    rucking: z.number().int().min(30).max(100),
    kicking: z.number().int().min(20).max(100),
    vision: z.number().int().min(20).max(100),
    composure: z.number().int().min(20).max(100),
    discipline: z.number().int().min(20).max(100),
  })
  .superRefine((data, ctx) => {
    if (data.status === "active" && (data.age < 17 || data.age > 27)) {
      ctx.addIssue({
        code: "custom",
        message: "Active players must be between 17 and 27 years old at creation.",
        path: ["age"],
      });
    }
    if (data.status === "youth" && (data.age < 15 || data.age > 18)) {
      ctx.addIssue({
        code: "custom",
        message: "Youth academy players must be between 15 and 18 years old at creation.",
        path: ["age"],
      });
    }

    const pool = getInitialTrainingPointsPool(data.status, data.age);
    const spent = calculateInitialPointsSpent(data);
    if (spent > pool) {
      ctx.addIssue({
        code: "custom",
        message: `Training points spent (${spent}) exceed available pool (${pool}) for age ${data.age} (${data.status}).`,
        path: ["name"],
      });
    }
  });

export type CreatePlayerInput = z.infer<typeof CreatePlayerInputSchema>;
