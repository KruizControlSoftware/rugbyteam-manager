import { expect, test } from "vite-plus/test";
import {
  STARTING_POSITIONS,
  TOTAL_INITIAL_SQUAD_SIZE,
  VirtualPlayerSchema,
  applyPositionPriorityTemplate,
  calculateInitialPointsSpent,
  getInitialTrainingPointsPool,
} from "@rugbyteam-manager/schemas";
import {
  generatePlayerName,
  needsPlayerSaveConfirmation,
  newPlayerTemplateBudget,
} from "../new-player";

test("only first saves below 67% of the player's own allowance require confirmation", () => {
  const pool = getInitialTrainingPointsPool("active", 18);
  expect(needsPlayerSaveConfirmation(false, 0, pool)).toBe(true);
  expect(needsPlayerSaveConfirmation(false, 1670, pool)).toBe(true);
  expect(needsPlayerSaveConfirmation(false, 1675, pool)).toBe(false);
  expect(needsPlayerSaveConfirmation(false, 1680, pool)).toBe(false);
  expect(needsPlayerSaveConfirmation(true, 0, pool)).toBe(false);

  for (const [age, belowThreshold] of [
    [15, 1600],
    [16, 1620],
    [17, 1640],
    [18, 1660],
  ]) {
    const youthPool = getInitialTrainingPointsPool("youth", age);
    expect(needsPlayerSaveConfirmation(false, belowThreshold, youthPool)).toBe(true);
    expect(needsPlayerSaveConfirmation(false, belowThreshold + 5, youthPool)).toBe(false);
  }
});

test("suggests distinct surnames for a full squad", () => {
  const names = new Set<string>();
  for (let i = 0; i < TOTAL_INITIAL_SQUAD_SIZE; i++) {
    const name = generatePlayerName(names);
    expect(name).toMatch(/^\S+ \S+$/);
    expect(name.length).toBeLessThanOrEqual(30);
    names.add(name);
  }
  const surnames = new Set(Array.from(names, (name) => name.split(" ")[1]));
  expect(surnames.size).toBe(TOTAL_INITIAL_SQUAD_SIZE);
});

test("repeated templates preserve at least ten percent for manual allocation", () => {
  const base = VirtualPlayerSchema.parse({
    id: "test",
    name: "Kai Martin",
    positionGroup: "Front Row",
  });
  for (const status of ["active", "youth"] as const) {
    for (let age = status === "active" ? 17 : 15; age <= (status === "active" ? 27 : 18); age++) {
      const pool = getInitialTrainingPointsPool(status, age);
      const cap = newPlayerTemplateBudget(pool);
      expect(cap).toBe(Math.floor((pool * 9) / 10));
      for (const { number } of STARTING_POSITIONS) {
        const stats = applyPositionPriorityTemplate(base, number, cap);
        expect(calculateInitialPointsSpent(stats)).toBeGreaterThan(0);
        expect(calculateInitialPointsSpent(stats)).toBeLessThanOrEqual(cap);
        expect(applyPositionPriorityTemplate(stats, number, cap)).toEqual(stats);
      }
    }
  }
});
