import { describe, expect, test, vi } from "vite-plus/test";
import {
  CreatePlayerInputSchema,
  HEIGHT_LABELS,
  HeightTier,
  INITIAL_TRAINING_POINTS_POOL,
  PLAYER_ATTRIBUTE_RULES,
  VirtualPlayerSchema,
  calculateInitialPointsSpent,
  generateRandomPlayerAge,
  generateBotRosterFromHumanBounds,
  getInitialTrainingPointsPool,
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

function spendFullAllowance(pool: number) {
  // Maxing vision costs 1,600. Spend the rest in 20- and 5-point increments.
  const remainder = pool - 1600;
  return {
    vision: 100,
    composure: 20 + Math.floor(remainder / 20),
    speed: 40 + (remainder % 20) / 5,
  };
}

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
      morale: 75,
      managerAttunement: 50,
      playerSynergies: {},
      // Skill Improve (19)
      availableTrainingPoints: 2475,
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

  test("enforces each active age budget at creation and preserves stored balances", () => {
    const pools = [2475, 2500, 2525, 2550, 2575, 2600, 2625, 2650, 2675, 2700, 2725];
    for (const [index, pool] of pools.entries()) {
      const age = index + 17;
      expect(getInitialTrainingPointsPool("active", age)).toBe(pool);
      const player = { ...BASE_CREATE_INPUT, age, ...spendFullAllowance(pool) };
      expect(calculateInitialPointsSpent(CreatePlayerInputSchema.parse(player))).toBe(pool);
      expect(
        CreatePlayerInputSchema.safeParse({ ...player, speed: player.speed + 1 }).success,
      ).toBe(false);
      expect(
        VirtualPlayerSchema.parse({ ...player, id: "test", availableTrainingPoints: 0 })
          .availableTrainingPoints,
      ).toBe(0);
    }
    for (const age of [16, 28, 34, 35, 36, 37]) {
      expect(CreatePlayerInputSchema.safeParse({ ...BASE_CREATE_INPUT, age }).success).toBe(false);
    }
  });

  test("A-side ages 21–24 have double weight and youth ages stay uniform", () => {
    const random = vi.spyOn(Math, "random");
    try {
      // Sample the midpoint of every equally likely interval, avoiding random test failures.
      const rolls = (status: "active" | "youth", count: number) =>
        Array.from({ length: count }, (_, index) => {
          random.mockReturnValueOnce((index + 0.5) / count);
          return generateRandomPlayerAge(status);
        });
      expect(rolls("active", 15)).toEqual([
        17, 18, 19, 20, 21, 21, 22, 22, 23, 23, 24, 24, 25, 26, 27,
      ]);
      expect(rolls("youth", 4)).toEqual([15, 16, 17, 18]);
    } finally {
      random.mockRestore();
    }
  });

  test("rolls active ages from 17 through 27 while allowing older saved players", () => {
    const random = vi.spyOn(Math, "random");
    try {
      random.mockReturnValueOnce(0).mockReturnValueOnce(1 - Number.EPSILON);
      expect(generateRandomPlayerAge("active")).toBe(17);
      expect(generateRandomPlayerAge("active")).toBe(27);
    } finally {
      random.mockRestore();
    }
    const veteran = VirtualPlayerSchema.parse({
      ...BASE_CREATE_INPUT,
      id: "veteran",
      age: 35,
      availableTrainingPoints: 125,
    });
    expect(veteran.availableTrainingPoints).toBe(125);
    expect(getInitialTrainingPointsPool("active", 35)).toBe(INITIAL_TRAINING_POINTS_POOL);
  });

  test.each([
    [15, 2390],
    [16, 2420],
    [17, 2450],
    [18, 2480],
  ])("enforces the youth allowance at age %i of %i points", (age, pool) => {
    const player = { ...BASE_CREATE_INPUT, status: "youth" as const, age };
    expect(getInitialTrainingPointsPool("youth", age)).toBe(pool);
    expect(VirtualPlayerSchema.parse({ ...player, id: "youth" }).availableTrainingPoints).toBe(
      pool,
    );
    const exact = { ...player, ...spendFullAllowance(pool) };
    expect(calculateInitialPointsSpent(CreatePlayerInputSchema.parse(exact))).toBe(pool);
    expect(CreatePlayerInputSchema.safeParse({ ...exact, speed: exact.speed + 1 }).success).toBe(
      false,
    );
  });

  test("accepts 2,500 initial points and rejects 2,505", () => {
    const exact = {
      ...BASE_CREATE_INPUT,
      age: 18,
      height: 3,
      constitution: 65,
      vision: 100,
      composure: 55,
    };
    expect(calculateInitialPointsSpent(CreatePlayerInputSchema.parse(exact))).toBe(
      INITIAL_TRAINING_POINTS_POOL,
    );
    const overBudget = CreatePlayerInputSchema.safeParse({ ...exact, speed: 41 });
    expect(overBudget.success).toBe(false);
    if (!overBudget.success) {
      expect(overBudget.error.issues[0]?.message).toContain("2505");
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

test("player saves require 3 to 30 characters after trimming, while old records remain readable", () => {
  for (const name of ["", "   ", "A", " Al  ", "a".repeat(31)]) {
    expect(CreatePlayerInputSchema.safeParse({ ...BASE_CREATE_INPUT, name }).success).toBe(false);
  }
  expect(CreatePlayerInputSchema.parse({ ...BASE_CREATE_INPUT, name: "  Sam " }).name).toBe("Sam");
  expect(VirtualPlayerSchema.parse({ id: "legacy", name: "Al" }).name).toBe("Al");
});

test("a saved template must be a valid position in the player's group", () => {
  const input = { ...BASE_CREATE_INPUT, templatePosition: 3 };
  expect(CreatePlayerInputSchema.parse(input).templatePosition).toBe(3);
  for (const templatePosition of [0, 4, 16, 2.5]) {
    expect(CreatePlayerInputSchema.safeParse({ ...input, templatePosition }).success).toBe(false);
  }
});

test("new players and robot squads start at 75 morale and saved zero remains valid", () => {
  expect(PLAYER_ATTRIBUTE_RULES.morale.initialValue).toBe(75);
  for (const status of ["active", "youth"]) {
    const player = { id: "test", name: "Test Player", status };
    expect(VirtualPlayerSchema.parse(player).morale).toBe(75);
    expect(VirtualPlayerSchema.parse({ ...player, morale: 0 }).morale).toBe(0);
  }
  expect(generateBotRosterFromHumanBounds([], 1).map((player) => player.morale)).toEqual(
    Array(25).fill(75),
  );
});
