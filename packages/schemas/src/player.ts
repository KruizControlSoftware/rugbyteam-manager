import { z } from "zod";

// --- 1. Squad Status, Limits & Age-Based Point Pools ---
export const PlayerStatusSchema = z.enum(["active", "youth"]);
export type PlayerStatus = z.infer<typeof PlayerStatusSchema>;
export const PLAYER_STATUS_LABELS = {
  active: "A-side",
  youth: "Youth",
} as const satisfies Record<PlayerStatus, string>;

export const MAX_ACTIVE_PLAYERS = 25;
export const MAX_YOUTH_PLAYERS = 10;
export const TOTAL_INITIAL_SQUAD_SIZE = MAX_ACTIVE_PLAYERS + MAX_YOUTH_PLAYERS; // 35
// Registration reserves the empty squad until the existing generation transaction clears it.
export const GENERATE_SQUAD_DRAFT = JSON.stringify({ kind: "generateInitialSquad" });

export const INITIAL_TRAINING_POINTS_POOL = 2500;
export const INITIAL_PLAYER_MORALE = 75;
const MIN_ACTIVE_AGE = 17;
const MAX_ACTIVE_CREATION_AGE = 27;
const MAX_PLAYER_AGE = 36;

// Two equally likely entries for each age from 21 to 24, one for every other A-side age.
const A_SIDE_AGE_ROLLS = Array.from(
  { length: MAX_ACTIVE_CREATION_AGE - MIN_ACTIVE_AGE + 1 },
  (_, index) => MIN_ACTIVE_AGE + index,
).flatMap((age) => (age >= 21 && age <= 24 ? [age, age] : [age]));

// Fixed allowances for ages 15 through 18, independent of the A-side base.
const YOUTH_INITIAL_TRAINING_POINTS = [2390, 2420, 2450, 2480] as const;

export function getInitialTrainingPointsPool(status: PlayerStatus, age: number): number {
  if (status === "active") {
    if (age > MAX_ACTIVE_CREATION_AGE) {
      return INITIAL_TRAINING_POINTS_POOL;
    }
    const percent = age < 18 ? 99 : 100 + age - 18;
    return Math.round((INITIAL_TRAINING_POINTS_POOL * percent) / 100);
  }
  const youthAge = Math.min(18, Math.max(15, Math.round(age)));
  return YOUTH_INITIAL_TRAINING_POINTS[youthAge - 15];
}

export function generateRandomPlayerAge(status: PlayerStatus): number {
  if (status === "active") {
    return A_SIDE_AGE_ROLLS[Math.floor(Math.random() * A_SIDE_AGE_ROLLS.length)];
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
  description: string;
  min: number;
  max: number;
  initialValue: number;
  pointCost: number | null;
}

export const PLAYER_ATTRIBUTE_RULES = {
  name: {
    label: "Name",
    category: "Static",
    description: "The player's full name",
    min: 1,
    max: 30,
    initialValue: 0,
    pointCost: null,
  },
  status: {
    label: "Status",
    category: "Static",
    description: "A-side or youth player",
    min: 0,
    max: 1,
    initialValue: 0,
    pointCost: null,
  },
  age: {
    label: "Age",
    category: "Core Physical",
    description:
      "Ranges from 15 to 36. A 36 yr old player retires at the end of the season. A-side players can join at ages 17 to 27. A youth player is discarded at the end of the season if he turns 20.",
    min: 15,
    max: 36,
    initialValue: 15,
    pointCost: null,
  },
  constitution: {
    label: "Constitution",
    category: "Core Physical",
    description:
      "Overall physical durability, body mass resilience, and resistance to contact injuries and fatigue.",
    min: 0,
    max: 100,
    initialValue: 60,
    pointCost: 10,
  },
  height: {
    label: "Height",
    category: "Core Physical",
    description:
      "Physical stature (Short, Medium, Tall, Huge). Boosts line-out jumping reach and aerial contest dominance.",
    min: 0,
    max: 3,
    initialValue: 0,
    pointCost: 50,
  },
  strength: {
    label: "Strength",
    category: "Core Physical",
    description:
      "Raw upper- and lower-body power for scrum engagement, maul drives, contact leg-drive, and dominant tackles.",
    min: 0,
    max: 100,
    initialValue: 40,
    pointCost: 5,
  },
  speed: {
    label: "Speed",
    category: "Core Physical",
    description:
      "Top-end sprint velocity in open space for line breaks, finishing tries, and chasing down attackers.",
    min: 0,
    max: 100,
    initialValue: 40,
    pointCost: 5,
  },
  agility: {
    label: "Agility",
    category: "Core Physical",
    description:
      "Lateral footwork, sidestepping, acceleration off the mark, and rapid defensive recovery.",
    min: 0,
    max: 100,
    initialValue: 40,
    pointCost: 5,
  },
  stamina: {
    label: "Stamina",
    category: "Core Physical",
    description:
      "Aerobic endurance governing how slowly match energy depletes across 80 minutes of play.",
    min: 0,
    max: 100,
    initialValue: 50,
    pointCost: 10,
  },
  handling: {
    label: "Handling",
    category: "Technical Skill",
    description:
      "Catching under pressure, crisp pass accuracy, offloads in contact, and minimizing knock-ons.",
    min: 0,
    max: 100,
    initialValue: 30,
    pointCost: 5,
  },
  tackling: {
    label: "Tackling",
    category: "Technical Skill",
    description:
      "Defensive tackle completion rate, chop-tackle timing, and ability to bring ball-carriers down behind the gainline.",
    min: 0,
    max: 100,
    initialValue: 30,
    pointCost: 5,
  },
  rucking: {
    label: "Rucking",
    category: "Technical Skill",
    description:
      "Breakdown clear-out efficiency, body height over the ball, and jackal turnover threat.",
    min: 0,
    max: 100,
    initialValue: 30,
    pointCost: 5,
  },
  kicking: {
    label: "Kicking",
    category: "Technical Skill",
    description:
      "Distance, accuracy, and hang-time for tactical clearance kicks, box kicks, conversions, and penalty goals.",
    min: 0,
    max: 100,
    initialValue: 20,
    pointCost: 5,
  },
  vision: {
    label: "Vision",
    category: "Mental Skill",
    description:
      "Spatial awareness to spot defensive overlaps, open channels, and optimal kicking or passing options.",
    min: 0,
    max: 100,
    initialValue: 20,
    pointCost: 20,
  },
  composure: {
    label: "Composure",
    category: "Mental Skill",
    description:
      "Decision-making poise under heavy defensive rush, red-zone pressure, and high-stakes kicks.",
    min: 0,
    max: 100,
    initialValue: 20,
    pointCost: 20,
  },
  discipline: {
    label: "Discipline",
    category: "Mental Skill",
    description:
      "Rule adherence at the breakdown, offside line, and tackle height to avoid conceding penalties and cards.",
    min: 0,
    max: 100,
    initialValue: 20,
    pointCost: 20,
  },
  aggression: {
    label: "Aggression",
    category: "Mental Skill",
    description:
      "Physical intensity and confrontational drive in collisions; increases impact but raises penalty risk if discipline is low.",
    min: 0,
    max: 100,
    initialValue: 75,
    pointCost: null,
  },
  energy: {
    label: "Energy",
    category: "Dynamic Skill",
    description:
      "Current match and training readiness (0–100%). Low energy reduces effective physical and technical output.",
    min: 0,
    max: 100,
    initialValue: 100,
    pointCost: null,
  },
  morale: {
    label: "Morale",
    category: "Dynamic Skill",
    description:
      "Current confidence and mental state (0–100), shaped by match results, selection, and club atmosphere.",
    min: 0,
    max: 100,
    initialValue: INITIAL_PLAYER_MORALE,
    pointCost: null,
  },
  managerAttunement: {
    label: "Loyalty",
    category: "Dynamic Skill",
    description: "The manager's relationship with the player, measured from 0 to 100.",
    min: 0,
    max: 100,
    initialValue: 50,
    pointCost: null,
  },
  availableTrainingPoints: {
    label: "Available Training Points",
    category: "Skill Improve",
    description: "Points available during player creation for improving the initial player skills",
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
    xPercent: 22,
    yPercent: 8,
  },
  { number: 2, code: "HK", label: "Hooker", unit: "Front Row", xPercent: 50, yPercent: 8 },
  {
    number: 3,
    code: "THP",
    label: "Tighthead Prop",
    unit: "Front Row",
    xPercent: 78,
    yPercent: 8,
  },
  { number: 4, code: "LK4", label: "Lock (4)", unit: "Second Row", xPercent: 36, yPercent: 20 },
  { number: 5, code: "LK5", label: "Lock (5)", unit: "Second Row", xPercent: 64, yPercent: 20 },
  {
    number: 6,
    code: "BSF",
    label: "Blindside Flanker",
    unit: "Back Row",
    xPercent: 22,
    yPercent: 32,
  },
  { number: 8, code: "NO8", label: "Number 8", unit: "Back Row", xPercent: 50, yPercent: 34 },
  {
    number: 7,
    code: "OSF",
    label: "Openside Flanker",
    unit: "Back Row",
    xPercent: 78,
    yPercent: 32,
  },
  { number: 9, code: "SH", label: "Scrum-half", unit: "Halfbacks", xPercent: 36, yPercent: 52 },
  { number: 10, code: "FH", label: "Fly-half", unit: "Halfbacks", xPercent: 64, yPercent: 54 },
  { number: 12, code: "IC", label: "Inside Centre", unit: "Backs", xPercent: 37.75, yPercent: 71 },
  { number: 13, code: "OC", label: "Outside Centre", unit: "Backs", xPercent: 62.25, yPercent: 72 },
  { number: 11, code: "LW", label: "Left Winger", unit: "Backs", xPercent: 13.25, yPercent: 74 },
  { number: 14, code: "RW", label: "Right Winger", unit: "Backs", xPercent: 86.75, yPercent: 74 },
  { number: 15, code: "FB", label: "Fullback", unit: "Fullback", xPercent: 50, yPercent: 92 },
] as const;

export type StartingPositionNumber = (typeof STARTING_POSITIONS)[number]["number"];

export type AttributePriority = 0 | 1 | 2 | 3; // 0 = '-', 1 = '★', 2 = '★★', 3 = '★★★'

export type PriorityAttributeKey =
  | "strength"
  | "speed"
  | "agility"
  | "stamina"
  | "handling"
  | "tackling"
  | "rucking"
  | "kicking"
  | "vision"
  | "composure"
  | "discipline";

export const PRIORITY_ATTRIBUTE_KEYS: ReadonlyArray<PriorityAttributeKey> = [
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
];

export const POSITION_ATTRIBUTE_PRIORITIES: Record<
  StartingPositionNumber,
  Record<PriorityAttributeKey, AttributePriority>
> = {
  // 1. Loosehead Prop
  1: {
    strength: 3,
    speed: 0,
    agility: 0,
    stamina: 2,
    handling: 1,
    tackling: 3,
    rucking: 3,
    kicking: 0,
    vision: 0,
    composure: 2,
    discipline: 3,
  },
  // 2. Hooker
  2: {
    strength: 3,
    speed: 0,
    agility: 1,
    stamina: 2,
    handling: 2,
    tackling: 3,
    rucking: 3,
    kicking: 0,
    vision: 1,
    composure: 2,
    discipline: 2,
  },
  // 3. Tighthead Prop
  3: {
    strength: 3,
    speed: 0,
    agility: 0,
    stamina: 2,
    handling: 1,
    tackling: 3,
    rucking: 3,
    kicking: 0,
    vision: 0,
    composure: 2,
    discipline: 3,
  },
  // 4. Lock (4)
  4: {
    strength: 3,
    speed: 1,
    agility: 0,
    stamina: 3,
    handling: 1,
    tackling: 3,
    rucking: 3,
    kicking: 0,
    vision: 2,
    composure: 2,
    discipline: 2,
  },
  // 5. Lock (5)
  5: {
    strength: 3,
    speed: 1,
    agility: 0,
    stamina: 3,
    handling: 1,
    tackling: 3,
    rucking: 3,
    kicking: 0,
    vision: 2,
    composure: 2,
    discipline: 2,
  },
  // 6. Blindside Flanker
  6: {
    strength: 3,
    speed: 1,
    agility: 1,
    stamina: 3,
    handling: 1,
    tackling: 3,
    rucking: 3,
    kicking: 0,
    vision: 1,
    composure: 2,
    discipline: 2,
  },
  // 7. Openside Flanker
  7: {
    strength: 2,
    speed: 2,
    agility: 2,
    stamina: 3,
    handling: 2,
    tackling: 3,
    rucking: 3,
    kicking: 0,
    vision: 3,
    composure: 2,
    discipline: 2,
  },
  // 8. Number 8
  8: {
    strength: 3,
    speed: 2,
    agility: 1,
    stamina: 3,
    handling: 2,
    tackling: 3,
    rucking: 3,
    kicking: 0,
    vision: 2,
    composure: 2,
    discipline: 2,
  },
  // 9. Scrum-half
  9: {
    strength: 0,
    speed: 2,
    agility: 3,
    stamina: 3,
    handling: 3,
    tackling: 1,
    rucking: 2,
    kicking: 3,
    vision: 3,
    composure: 3,
    discipline: 2,
  },
  // 10. Fly-half
  10: {
    strength: 0,
    speed: 2,
    agility: 2,
    stamina: 2,
    handling: 3,
    tackling: 2,
    rucking: 0,
    kicking: 3,
    vision: 3,
    composure: 3,
    discipline: 2,
  },
  // 11. Left Winger
  11: {
    strength: 1,
    speed: 3,
    agility: 3,
    stamina: 2,
    handling: 2,
    tackling: 2,
    rucking: 1,
    kicking: 0,
    vision: 2,
    composure: 2,
    discipline: 1,
  },
  // 12. Inside Centre
  12: {
    strength: 3,
    speed: 2,
    agility: 1,
    stamina: 3,
    handling: 2,
    tackling: 3,
    rucking: 2,
    kicking: 1,
    vision: 2,
    composure: 2,
    discipline: 2,
  },
  // 13. Outside Centre
  13: {
    strength: 2,
    speed: 3,
    agility: 2,
    stamina: 3,
    handling: 3,
    tackling: 3,
    rucking: 1,
    kicking: 0,
    vision: 2,
    composure: 2,
    discipline: 2,
  },
  // 14. Right Winger
  14: {
    strength: 1,
    speed: 3,
    agility: 3,
    stamina: 2,
    handling: 2,
    tackling: 2,
    rucking: 1,
    kicking: 0,
    vision: 2,
    composure: 2,
    discipline: 1,
  },
  // 15. Fullback
  15: {
    strength: 1,
    speed: 3,
    agility: 3,
    stamina: 3,
    handling: 3,
    tackling: 2,
    rucking: 0,
    kicking: 2,
    vision: 3,
    composure: 3,
    discipline: 2,
  },
};

/**
 * Evaluates whether a player meets the attribute threshold ratios for a specific position:
 * - Reference 100% = highest attribute value among attributes with priority 3 (★★★)
 * - Priority 3 (★★★) must be >= 80% of maxPrimary
 * - Priority 2 (★★)  must be >= 55% of maxPrimary
 * - Priority 1 (★)   must be >= 25% of maxPrimary
 */
export function isPlayerSuitableForPosition(
  playerStats: Record<PriorityAttributeKey, number>,
  positionNumber: StartingPositionNumber,
): boolean {
  const priorities = POSITION_ATTRIBUTE_PRIORITIES[positionNumber];

  let maxPrimary = 0;
  for (const key of PRIORITY_ATTRIBUTE_KEYS) {
    if (priorities[key] === 3 && playerStats[key] > maxPrimary) {
      maxPrimary = playerStats[key];
    }
  }

  if (maxPrimary <= 0) {
    return false;
  }

  for (const key of PRIORITY_ATTRIBUTE_KEYS) {
    const priority = priorities[key];
    if (priority === 0) {
      continue;
    }

    const value = playerStats[key];
    if (priority === 3 && value < maxPrimary * 0.8) {
      return false;
    }
    if (priority === 2 && value < maxPrimary * 0.55) {
      return false;
    }
    if (priority === 1 && value < maxPrimary * 0.25) {
      return false;
    }
  }

  return true;
}

export const AttunementLevelSchema = z
  .number()
  .int()
  .min(0)
  .max(100)
  .describe("Attunement or teammate synergy score from 0 to 100.");

export function normalizeAttunementScore(value: unknown, fallback = 50): number {
  if (
    value === null ||
    value === undefined ||
    typeof value === "boolean" ||
    (typeof value === "string" && value.trim() === "")
  ) {
    return fallback;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(0, Math.min(100, Math.round(parsed))) : fallback;
}

export type AttunementLevel = z.infer<typeof AttunementLevelSchema>;

const standardRatings = [
  { through: 30, label: "Poor", band: 0 },
  { through: 59, label: "Lacking", band: 1 },
  { through: 74, label: "Good", band: 2 },
  { through: 100, label: "Excellent", band: 3 },
] as const;

const aggressionRatings = [
  { through: 25, label: "Passive", band: 0 },
  { through: 50, label: "Uninspired", band: 1 },
  { through: 80, label: "Good", band: 2 },
  { through: 100, label: "Hot-headed", band: 3 },
] as const;

/** Display bands for 0–100 ratings. Keep the underlying value for sorting and gameplay. */
export function getRating(value: number, attribute?: string) {
  const scale = attribute === "aggression" ? aggressionRatings : standardRatings;
  return scale.find((rating) => value <= rating.through) ?? scale[3];
}

export function getAttunementLabel(value: number): string {
  return getRating(value).label;
}

export const PlayerSynergyMapSchema = z
  .record(z.string(), AttunementLevelSchema)
  .describe("Each teammate's synergy score, from 0 to 100.");
export type PlayerSynergyMap = z.infer<typeof PlayerSynergyMapSchema>;

export function normalizePlayerSynergyMap(value: unknown): PlayerSynergyMap {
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
    Object.entries(candidate).flatMap(([id, score]) => {
      if (
        score === null ||
        score === undefined ||
        typeof score === "boolean" ||
        (typeof score === "string" && score.trim() === "")
      ) {
        return [];
      }
      const parsed = Number(score);
      return Number.isFinite(parsed) ? [[id, Math.max(0, Math.min(100, Math.round(parsed)))]] : [];
    }),
  );
}

export const INITIAL_PLAYER_SYNERGY = 50;

/** Initialize each teammate relationship once the full squad is known. */
export function buildInitialPlayerSynergies(
  playerId: string,
  allSquadPlayerIds: ReadonlyArray<string>,
): PlayerSynergyMap {
  const synergies: PlayerSynergyMap = {};
  for (const otherId of allSquadPlayerIds) {
    if (otherId !== playerId) {
      synergies[otherId] = INITIAL_PLAYER_SYNERGY;
    }
  }
  return synergies;
}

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

/**
 * Allocates available training points proportionally using the position's priority matrix
 * so that ★★★ attributes stay balanced near the top, ★★ stay above ~65%, and ★ stay above ~35%.
 */
export function applyPositionPriorityTemplate<T extends Pick<VirtualPlayer, TrainableAttributeKey>>(
  baseStats: T,
  positionNumber: StartingPositionNumber,
  totalPool: number,
): T {
  const next = { ...baseStats };
  const priorities = POSITION_ATTRIBUTE_PRIORITIES[positionNumber];

  const targetRatios: Record<AttributePriority, number> = {
    3: 1.0,
    2: 0.68,
    1: 0.38,
    0: 0,
  };

  // Optional constitution & height boosts for front/second/back row forwards
  if (positionNumber <= 8) {
    const targetHeight = positionNumber === 4 || positionNumber === 5 ? 2 : 1;
    while (next.height < targetHeight && calculateInitialPointsSpent(next) + 50 <= totalPool) {
      if (next.height === 0) {
        next.height = 1;
      } else if (next.height === 1) {
        next.height = 2;
      } else if (next.height === 2) {
        next.height = 3;
      }
    }
  }

  let upgraded = true;
  while (upgraded) {
    upgraded = false;

    // Find current max primary stat
    let currentMaxPrimary = 0;
    for (const key of PRIORITY_ATTRIBUTE_KEYS) {
      if (priorities[key] === 3 && next[key] > currentMaxPrimary) {
        currentMaxPrimary = next[key];
      }
    }

    // Pick the priority attribute furthest behind its target ratio
    let bestKey: PriorityAttributeKey | null = null;
    let largestDeficit = -Infinity;

    for (const key of PRIORITY_ATTRIBUTE_KEYS) {
      const priority = priorities[key];
      if (priority === 0) {
        continue;
      }

      const rule = PLAYER_ATTRIBUTE_RULES[key];
      const cost = rule.pointCost ?? 0;
      if (next[key] >= rule.max) {
        continue;
      }
      if (calculateInitialPointsSpent(next) + cost > totalPool) {
        continue;
      }

      const desired = Math.max(rule.initialValue, (currentMaxPrimary + 1) * targetRatios[priority]);
      const deficit = desired - next[key];

      if (deficit > largestDeficit) {
        largestDeficit = deficit;
        bestKey = key;
      }
    }

    if (bestKey) {
      next[bestKey] = next[bestKey] + 1;
      upgraded = true;
    }
  }

  return next;
}

export function getBaseStats(): Pick<VirtualPlayer, TrainableAttributeKey> {
  return {
    constitution: PLAYER_ATTRIBUTE_RULES.constitution.initialValue,
    height: 0,
    strength: PLAYER_ATTRIBUTE_RULES.strength.initialValue,
    speed: PLAYER_ATTRIBUTE_RULES.speed.initialValue,
    agility: PLAYER_ATTRIBUTE_RULES.agility.initialValue,
    stamina: PLAYER_ATTRIBUTE_RULES.stamina.initialValue,
    handling: PLAYER_ATTRIBUTE_RULES.handling.initialValue,
    tackling: PLAYER_ATTRIBUTE_RULES.tackling.initialValue,
    rucking: PLAYER_ATTRIBUTE_RULES.rucking.initialValue,
    kicking: PLAYER_ATTRIBUTE_RULES.kicking.initialValue,
    vision: PLAYER_ATTRIBUTE_RULES.vision.initialValue,
    composure: PLAYER_ATTRIBUTE_RULES.composure.initialValue,
    discipline: PLAYER_ATTRIBUTE_RULES.discipline.initialValue,
  };
}

export function newPlayerTemplateBudget(totalPool: number) {
  return Math.floor(totalPool * 0.9);
}

export function buildTemplateStats(
  position: StartingPositionNumber,
  status: PlayerStatus,
  age: number,
) {
  const pool = getInitialTrainingPointsPool(status, age);
  return applyPositionPriorityTemplate(getBaseStats(), position, newPlayerTemplateBudget(pool));
}

// --- 4. Full Virtual Player Schema (20 Fields) ---
const stat0To100 = z.number().int().min(0).max(100);

export const VirtualPlayerSchema = z
  .object({
    id: z.string().min(1),
    name: z
      .string()
      .trim()
      .min(1, "Player name is required")
      .max(30, "Player name cannot exceed 30 characters"),
    status: PlayerStatusSchema.default("active"),
    positionGroup: PositionGroupSchema.default("Front Row"),
    templatePosition: z.number().int().min(1).max(15).nullish(),
    templateApplied: z.boolean().nullish(),
    lineupSlot: z.number().int().min(1).max(25).nullable().default(null),
    age: z.number().int().min(15).max(MAX_PLAYER_AGE).default(15),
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
    morale: stat0To100.default(INITIAL_PLAYER_MORALE),
    managerAttunement: AttunementLevelSchema.default(50),
    playerSynergies: PlayerSynergyMapSchema.default({}),
    availableTrainingPoints: z.number().int().min(0).optional(),
  })
  .transform((player) => ({
    ...player,
    availableTrainingPoints:
      player.availableTrainingPoints ?? getInitialTrainingPointsPool(player.status, player.age),
  }));

export type VirtualPlayer = z.infer<typeof VirtualPlayerSchema>;

export type PlayerQualityInput = Pick<
  VirtualPlayer,
  PriorityAttributeKey | "templatePosition" | "templateApplied"
> & { lineupSlot?: number | null };

// The current field role takes precedence, including for custom players.
// Off the pitch, revert to the original template or equal weights for custom players.
const qualityWeights = [0, 1, 3, 6] as const;
function qualityTotals(
  player: PlayerQualityInput,
  lineupSlot: PlayerQualityInput["lineupSlot"],
  before?: PlayerQualityInput,
) {
  const position = player.templateApplied === false ? null : player.templatePosition;
  const template =
    STARTING_POSITIONS.find((item) => item.number === lineupSlot) ??
    STARTING_POSITIONS.find((item) => item.number === position);
  const priorities = template && POSITION_ATTRIBUTE_PRIORITIES[template.number];
  let total = 0;
  let weights = 0;
  for (const key of PRIORITY_ATTRIBUTE_KEYS) {
    const weight = qualityWeights[priorities?.[key] ?? 1];
    total += (player[key] - (before?.[key] ?? 0)) * weight;
    weights += weight;
  }
  return { total, weights };
}

export function calculatePlayerQuality(
  source: PlayerQualityInput | { attributes: PlayerQualityInput; lineupSlot: number | null },
  lineupSlot = source.lineupSlot,
): number {
  const player = "attributes" in source ? source.attributes : source;
  const { total, weights } = qualityTotals(player, lineupSlot);
  return weights ? Math.round(total / weights) : 0;
}

// Weight the actual attribute changes, then round only once to hundredths.
export function calculatePlayerQualityGain(before: PlayerQualityInput, after: PlayerQualityInput) {
  const { total, weights } = qualityTotals(after, before.lineupSlot, before);
  // Two percentage modifiers can yield four fractional digits. Convert
  // to ten-thousandths before rounding ties (e.g. 0.145) to 0.15.
  const scaled = Math.round(total * 10_000);
  return weights ? Math.round(scaled / (weights * 100)) / 100 : 0;
}

// --- 5. Player Creation Schema (Validates Status, Age Range & Scaled Pool) ---
export const CreatePlayerInputSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(3, {
        error: (issue) =>
          issue.input === "" ? "Player name is required" : "Use at least 3 characters",
      })
      .max(30, "Player name cannot exceed 30 characters"),
    status: PlayerStatusSchema,
    positionGroup: PositionGroupSchema,
    templatePosition: z.number().int().min(1).max(15).nullish(),
    templateApplied: z.boolean().nullish(),
    age: z.number().int().min(15).max(MAX_ACTIVE_CREATION_AGE),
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
    if (
      data.templatePosition !== undefined &&
      data.templatePosition !== null &&
      !STARTING_POSITIONS.some(
        (position) =>
          position.number === data.templatePosition && position.unit === data.positionGroup,
      )
    ) {
      ctx.addIssue({
        code: "custom",
        message: "The template must match the player's position group.",
        path: ["templatePosition"],
      });
    }
    if (data.status === "active" && data.age < MIN_ACTIVE_AGE) {
      ctx.addIssue({
        code: "custom",
        message: "A-side players must be between 17 and 27 years old at creation.",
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

// A submitted legacy squad may have had some or all of its balances cleared.
// Reconstruct the original pool from the same immutable creation costs.
export function initialPlayerBalance(raw: unknown) {
  const player = CreatePlayerInputSchema.parse(raw);
  return (
    getInitialTrainingPointsPool(player.status, player.age) - calculateInitialPointsSpent(player)
  );
}
