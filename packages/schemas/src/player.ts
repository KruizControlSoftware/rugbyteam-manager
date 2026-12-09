import { z } from "zod";

// --- 1. Attribute Categories & Metadata ---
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

// Trainable attributes that can receive initial Available Training Points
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
  pointCost: number | null; // null = cannot be bought with Available Training Points
}

export const INITIAL_TRAINING_POINTS_POOL = 5000;

export const PLAYER_ATTRIBUTE_RULES = {
  name: { label: "Name", category: "Static", min: 1, max: 30, initialValue: 0, pointCost: null },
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

// --- 2. Helper: Calculate Total Training Points Spent on Initial Creation ---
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

// --- 3. Full Virtual Player Schema (All 19 Fields) ---
const stat0To100 = z.number().int().min(0).max(100);

export const VirtualPlayerSchema = z.object({
  id: z.string().min(1),
  // 1. Static
  name: z
    .string()
    .trim()
    .min(1, "Player name is required")
    .max(30, "Player name cannot exceed 30 characters"),

  // 2–8. Core Physical
  age: z.number().int().min(15).max(36).default(15),
  constitution: stat0To100.default(60),
  height: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]).default(0),
  strength: stat0To100.default(40),
  speed: stat0To100.default(40),
  agility: stat0To100.default(40),
  stamina: stat0To100.default(50),

  // 9–12. Technical Skill
  handling: stat0To100.default(30),
  tackling: stat0To100.default(30),
  rucking: stat0To100.default(30),
  kicking: stat0To100.default(20),

  // 13–16. Mental Skill
  vision: stat0To100.default(20),
  composure: stat0To100.default(20),
  discipline: stat0To100.default(20),
  aggression: stat0To100.default(75),

  // 17–18. Dynamic Skill
  energy: stat0To100.default(100),
  morale: stat0To100.default(0),

  // 19. Skill Improve
  availableTrainingPoints: z.number().int().min(0).default(INITIAL_TRAINING_POINTS_POOL),
});

export type VirtualPlayer = z.infer<typeof VirtualPlayerSchema>;

// --- 4. Player Creation Schema (Enforces Point Budget & Base Minimums) ---
export const CreatePlayerInputSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, "Player name is required")
      .max(30, "Player name cannot exceed 30 characters"),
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
    const spent = calculateInitialPointsSpent(data);
    if (spent > INITIAL_TRAINING_POINTS_POOL) {
      ctx.addIssue({
        code: "custom",
        message: `Training points spent (${spent}) exceed available pool (${INITIAL_TRAINING_POINTS_POOL}).`,
        path: ["name"],
      });
    }
  });

export type CreatePlayerInput = z.infer<typeof CreatePlayerInputSchema>;
