import { expect, test } from "vite-plus/test";
import {
  POSITION_ATTRIBUTE_PRIORITIES,
  PRIORITY_ATTRIBUTE_KEYS,
  STARTING_POSITIONS,
} from "../src/player.ts";
import type { StartingPositionNumber } from "../src/player.ts";
import {
  matchReplacementPositions,
  replacementOrder,
  starOverlap,
} from "../src/replacement-priorities.ts";

// Treat each star as a distinct token to check the matrix independently of the
// min/max implementation. Two unstarred attributes never earn a shared token.
function stars(position: StartingPositionNumber) {
  return new Set(
    Object.entries(POSITION_ATTRIBUTE_PRIORITIES[position]).flatMap(([key, count]) =>
      Array.from({ length: count }, (_, level) => key + level),
    ),
  );
}

for (const vacancy of STARTING_POSITIONS) {
  test("all replacement scores and their order for " + vacancy.label, () => {
    const row = replacementOrder(vacancy.number);
    expect(row).toHaveLength(15);
    expect(new Set(row.map(({ number }) => number)).size).toBe(15);
    expect(row[0]).toMatchObject({ number: vacancy.number, score: 100 });
    const target = stars(vacancy.number);
    let previous = 100;
    for (const { number, shared, union, score } of row) {
      const candidate = stars(number);
      expect(shared).toBe([...candidate].filter((token) => target.has(token)).length);
      expect(union).toBe(new Set([...candidate, ...target]).size);
      expect(score).toBe((shared * 100) / union);
      expect(score).toBeLessThanOrEqual(previous);
      expect(score).toBeGreaterThanOrEqual(0);
      previous = score;
    }
  });
}

test("unrelated stars give zero even when several attributes have zero on both sides", () => {
  const blank = { ...POSITION_ATTRIBUTE_PRIORITIES[1] };
  for (const key of PRIORITY_ATTRIBUTE_KEYS) {
    blank[key] = 0;
  }
  expect(starOverlap({ ...blank, strength: 3 }, { ...blank, speed: 2 })).toEqual({
    shared: 0,
    union: 5,
    score: 0,
  });
  expect(starOverlap(blank, blank).score).toBe(0);
});

test("matching positions precede identical templates even when the other player comes first", () => {
  for (const [left, right] of [
    [1, 3],
    [4, 5],
    [11, 14],
  ] as const) {
    expect(replacementOrder(right)[1]).toMatchObject({ number: left, score: 100 });
    expect(matchReplacementPositions([right], [left, right]).get(right)).toBe(1);
    expect(matchReplacementPositions([left], [right, left]).get(left)).toBe(1);
  }
});

test("rank by the full fraction, preserving candidate order for true ties", () => {
  // 16/21 beats 19/25 even though both display as 76.
  expect(matchReplacementPositions([4], [7, 1]).get(4)).toBe(1);
  expect(matchReplacementPositions([4], [3, 1]).get(4)).toBe(0);
  expect(matchReplacementPositions([8], [4, 7, 12]).get(8)).toBe(2);
  expect(matchReplacementPositions([8], [null, 0, 16])).toEqual(new Map());
});

test("allocate scarce players where they help most, with no reuse and no invented players", () => {
  // Fly-half slightly beats Loosehead Prop at 7 but is a much better fit at 9.
  expect(matchReplacementPositions([7, 9], [10, 1])).toEqual(
    new Map([
      [7, 1],
      [9, 0],
    ]),
  );
  expect(matchReplacementPositions([7, 9], [10])).toEqual(new Map([[9, 0]]));
  expect(matchReplacementPositions([7, 9, 10], [10])).toEqual(new Map([[10, 0]]));
  expect(matchReplacementPositions([7, 9, 10], [10, 10])).toEqual(
    new Map([
      [9, 1],
      [10, 0],
    ]),
  );
  expect(matchReplacementPositions([7], [])).toEqual(new Map());
});

test("multiple gaps maximise total unrounded overlap across all possible choices", () => {
  const candidates = [7, 11, 12, 15, 3];
  const vacancies = [1, 6, 8, 10] as const;
  const rows = vacancies.map((v) => replacementOrder(v));
  function total(selection: Array<number>) {
    return selection.reduce(
      (sum, index, i) => sum + rows[i].find(({ number }) => number === candidates[index])!.score,
      0,
    );
  }
  function exhaustive(selected: Array<number>): number {
    if (selected.length === vacancies.length) {
      return total(selected);
    }
    return Math.max(
      ...candidates.map((_, i) => (selected.includes(i) ? 0 : exhaustive([...selected, i]))),
    );
  }
  const assignment = matchReplacementPositions(vacancies, candidates);
  expect(total(vacancies.map((v) => assignment.get(v)!))).toBeCloseTo(exhaustive([]), 10);
});
