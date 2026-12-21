import { describe, expect, test } from "vite-plus/test";
import {
  CreatePlayerInputSchema,
  HEIGHT_LABELS,
  HeightTier,
  INITIAL_TRAINING_POINTS_POOL,
  PLAYER_ATTRIBUTE_RULES,
  VirtualPlayerSchema,
  calculateInitialPointsSpent,
} from "../src/index.ts";

const BASE_CREATE_INPUT = {
  name: "Baseline Player",
  status: "active" as const,
  positionGroup: "Front Row" as const,
  age: 20,
  constitution: 60,
  height: 0 as const,
  strength: 40,
  speed: 40,
  agility: 40,
  stamina: 50,
  handling: 30,
  tackling: 30,
  rucking: 30,
  kicking: 20,
  vision: 20,
  composure: 20,
  discipline: 20,
};

describe("Virtual Rugby Player Schema", () => {
  test("applies exact initial defaults across player fields", () => {
    const player = VirtualPlayerSchema.parse({
      id: "player-001",
      name: "Pieter van Dijk",
      status: "active",
      positionGroup: "Front Row",
      lineupSlot: null,
    });

    expect(player).toEqual({
      id: "player-001",
      name: "Pieter van Dijk",
      status: "active",
      positionGroup: "Front Row",
      lineupSlot: null,
      // Core Physical (2–8)
      age: 15,
      constitution: 60,
      height: 0,
      strength: 40,
      speed: 40,
      agility: 40,
      stamina: 50,
      // Technical Skill (9–12)
      handling: 30,
      tackling: 30,
      rucking: 30,
      kicking: 20,
      // Mental Skill (13–16)
      vision: 20,
      composure: 20,
      discipline: 20,
      aggression: 75,
      // Dynamic Skill (17–18)
      energy: 100,
      morale: 0,
      managerAttunement: 50,
      playerSynergies: {},
      // Skill Improve (19)
      availableTrainingPoints: 5000,
    });
  });

  test("maps all 4 Height tiers (0-3) and rejects out-of-range values", () => {
    expect(HeightTier.Short).toBe(0);
    expect(HeightTier.Medium).toBe(1);
    expect(HeightTier.Tall).toBe(2);
    expect(HeightTier.Huge).toBe(3);

    expect(HEIGHT_LABELS[0]).toBe("Short");
    expect(HEIGHT_LABELS[1]).toBe("Medium");
    expect(HEIGHT_LABELS[2]).toBe("Tall");
    expect(HEIGHT_LABELS[3]).toBe("Huge");

    for (const tier of [0, 1, 2, 3] as const) {
      expect(VirtualPlayerSchema.safeParse({ id: "p1", name: "Lock", height: tier }).success).toBe(
        true,
      );
    }

    expect(VirtualPlayerSchema.safeParse({ id: "p1", name: "Lock", height: 4 }).success).toBe(
      false,
    );
    expect(VirtualPlayerSchema.safeParse({ id: "p1", name: "Lock", height: -1 }).success).toBe(
      false,
    );
  });

  test("enforces player name length (1-30 chars) and age bounds (15-36)", () => {
    expect(VirtualPlayerSchema.safeParse({ id: "p1", name: "" }).success).toBe(false);
    expect(VirtualPlayerSchema.safeParse({ id: "p1", name: "A".repeat(31) }).success).toBe(false);
    expect(VirtualPlayerSchema.safeParse({ id: "p1", name: "A".repeat(30) }).success).toBe(true);

    expect(VirtualPlayerSchema.safeParse({ id: "p1", name: "Young", age: 14 }).success).toBe(false);
    expect(VirtualPlayerSchema.safeParse({ id: "p1", name: "Veteran", age: 36 }).success).toBe(
      true,
    );
    expect(VirtualPlayerSchema.safeParse({ id: "p1", name: "Retired", age: 37 }).success).toBe(
      false,
    );
  });

  test("calculates training point costs accurately per attribute tier", () => {
    const baseStats = CreatePlayerInputSchema.parse(BASE_CREATE_INPUT);
    expect(calculateInitialPointsSpent(baseStats)).toBe(0);

    // +10 Constitution (10 * 10 = 100)
    // +3 Height (3 * 50 = 150)
    // +20 Speed (20 * 5 = 100)
    // +10 Stamina (10 * 10 = 100)
    // +15 Handling (15 * 5 = 75)
    // +25 Vision (25 * 20 = 500)
    // Total = 1025 pts
    const customStats = CreatePlayerInputSchema.parse({
      ...BASE_CREATE_INPUT,
      name: "Fly Half Prospect",
      constitution: 70,
      height: 3,
      speed: 60,
      stamina: 60,
      handling: 45,
      vision: 45,
    });

    expect(calculateInitialPointsSpent(customStats)).toBe(1025);
  });

  test("accepts player creation spending exact 5,000 training points and rejects 5,005", () => {
    // 3 * 50 (Height -> 3 = 150)
    // 5 * 10 (Constitution -> 65 = 50)
    // 80 * 20 (Vision -> 100 = 1600)
    // 80 * 20 (Composure -> 100 = 1600)
    // 80 * 20 (Discipline -> 100 = 1600)
    // Exact total: 150 + 50 + 1600 + 1600 + 1600 = 5000 pts
    const exactBudget = CreatePlayerInputSchema.safeParse({
      ...BASE_CREATE_INPUT,
      name: "Mastermind 10",
      height: 3,
      constitution: 65,
      vision: 100,
      composure: 100,
      discipline: 100,
    });
    expect(exactBudget.success).toBe(true);
    if (exactBudget.success) {
      expect(calculateInitialPointsSpent(exactBudget.data)).toBe(INITIAL_TRAINING_POINTS_POOL);
    }

    // Adding +1 Speed (+5 pts -> 5005 total) must fail
    const overBudget = CreatePlayerInputSchema.safeParse({
      ...BASE_CREATE_INPUT,
      name: "Over Budget 10",
      height: 3,
      constitution: 65,
      speed: 41,
      vision: 100,
      composure: 100,
      discipline: 100,
    });
    expect(overBudget.success).toBe(false);
    if (!overBudget.success) {
      expect(overBudget.error.issues[0]?.message).toContain("5005");
    }
  });

  test("rejects creation values below initial base minimums", () => {
    expect(
      CreatePlayerInputSchema.safeParse({
        name: "Weak Constitution",
        constitution: PLAYER_ATTRIBUTE_RULES.constitution.initialValue - 1,
      }).success,
    ).toBe(false);

    expect(
      CreatePlayerInputSchema.safeParse({
        name: "Low Vision",
        vision: PLAYER_ATTRIBUTE_RULES.vision.initialValue - 1,
      }).success,
    ).toBe(false);
  });
});
