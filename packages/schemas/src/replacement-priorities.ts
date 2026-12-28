import {
  POSITION_ATTRIBUTE_PRIORITIES,
  PRIORITY_ATTRIBUTE_KEYS,
  STARTING_POSITIONS,
} from "./player.ts";
import type { StartingPositionNumber } from "./player.ts";

type Template = (typeof POSITION_ATTRIBUTE_PRIORITIES)[StartingPositionNumber];

// Weighted Jaccard. Two absent attributes contribute nothing to either total.
// Keep the full ratio for selection. Only a displayed percentage is rounded.
export function starOverlap(a: Template, b: Template) {
  let shared = 0;
  let union = 0;
  for (const key of PRIORITY_ATTRIBUTE_KEYS) {
    shared += Math.min(a[key], b[key]);
    union += Math.max(a[key], b[key]);
  }
  return { shared, union, score: union ? (100 * shared) / union : 0 };
}

// An exact specialist precedes any other position with an identical template.
// Jersey number is only for stable display within a tied group.
export function replacementOrder(vacancy: StartingPositionNumber) {
  return STARTING_POSITIONS.map(({ number }) => ({
    number,
    ...starOverlap(POSITION_ATTRIBUTE_PRIORITIES[vacancy], POSITION_ATTRIBUTE_PRIORITIES[number]),
  })).sort(
    (a, b) =>
      Number(b.number === vacancy) - Number(a.number === vacancy) ||
      b.score - a.score ||
      a.number - b.number,
  );
}

// A vacancy can compete with other vacancies for the same player. Maximise
// combined overlap with the rectangular Hungarian algorithm. Rows are vacant
// positions, columns are eligible players in preference order. Extra columns
// score zero and represent empty slots when the club must play short-handed.
function bestAssignment(scores: Array<Array<number>>) {
  const rows = scores.length;
  const columns = Math.max(rows, scores[0]?.length ?? 0);
  const rowCost = Array<number>(rows + 1).fill(0);
  const columnCost = Array<number>(columns + 1).fill(0);
  const assignedRow = Array<number>(columns + 1).fill(0);
  const previous = Array<number>(columns + 1).fill(0);

  for (let row = 1; row <= rows; row++) {
    // Column zero starts the search for a path to an unused player.
    assignedRow[0] = row;
    let column = 0;
    const visited = Array<boolean>(columns + 1).fill(false);
    const distance = Array<number>(columns + 1).fill(Infinity);
    do {
      visited[column] = true;
      const current = assignedRow[column];
      let delta = Infinity;
      let next = 0;
      for (let j = 1; j <= columns; j++) {
        if (visited[j]) {
          continue;
        }
        const cost = 100 - (scores[current - 1][j - 1] ?? 0) - rowCost[current] - columnCost[j];
        if (cost < distance[j]) {
          distance[j] = cost;
          previous[j] = column;
        }
        if (distance[j] < delta) {
          delta = distance[j];
          next = j;
        }
      }
      for (let j = 0; j <= columns; j++) {
        if (visited[j]) {
          rowCost[assignedRow[j]] += delta;
          columnCost[j] -= delta;
        } else {
          distance[j] -= delta;
        }
      }
      column = next;
    } while (assignedRow[column] !== 0);

    do {
      const prior = previous[column];
      assignedRow[column] = assignedRow[prior];
      column = prior;
    } while (column !== 0);
  }
  return assignedRow.slice(1);
}

// The caller filters for eligibility and orders equally suitable players first.
// Unknown templates have no score. Leave those players for the caller's
// custom-player fallback. Return indexes so equal templates remain distinct.
export function matchReplacementPositions(
  vacancies: ReadonlyArray<StartingPositionNumber>,
  templates: ReadonlyArray<number | null>,
) {
  const result = new Map<StartingPositionNumber, number>();
  const remaining = templates.slice();
  for (const vacancy of vacancies) {
    const index = remaining.indexOf(vacancy);
    if (index >= 0) {
      result.set(vacancy, index);
      remaining[index] = null;
    }
  }
  const gaps = vacancies.filter((vacancy) => !result.has(vacancy));
  if (!gaps.length || !remaining.some((number) => number !== null)) {
    return result;
  }

  const scores = gaps.map((vacancy) => {
    const row = new Map<number, number>(
      replacementOrder(vacancy).map(({ number, score }) => [number, score]),
    );
    return remaining.map((position) => (position === null ? 0 : (row.get(position) ?? 0)));
  });
  for (const [index, row] of bestAssignment(scores).entries()) {
    if (row && scores[row - 1][index] > 0) {
      result.set(gaps[row - 1], index);
    }
  }
  return result;
}
