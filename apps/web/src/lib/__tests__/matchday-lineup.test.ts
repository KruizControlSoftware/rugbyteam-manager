import { expect, test } from "vite-plus/test";
import { VirtualPlayerSchema } from "@rugbyteam-manager/schemas";
import { autoAssignLineup, orderedRoster } from "../roster";

function player(id: string, templatePosition: number | null, lineupSlot: number | null = null) {
  return VirtualPlayerSchema.parse({
    id,
    name: id,
    templatePosition,
    templateApplied: templatePosition !== null,
    lineupSlot,
  });
}

const positions = Array.from({ length: 15 }, (_, i) => i + 1);
const startingXV = positions.map((number) => player("Starter " + number, number));
const replacements = [1, 2, 3, 4, 7, 9, 10, 11, 13, 15].map((number) =>
  player("Bench " + number, number),
);
const youth = [1, 2, 3, 5, 6, 9, 10, 12, 14, 15].map((number) =>
  VirtualPlayerSchema.parse({ ...player("Youth " + number, number), status: "youth" }),
);

test("the generated A-side keeps all 15 original starters and the ten replacements in order", () => {
  const squad = [...startingXV, ...replacements, ...youth];
  const displayOrder = orderedRoster(squad);
  const lineup = autoAssignLineup(squad);
  expect(positions.map((number) => lineup.starters[number])).toEqual(startingXV.map((p) => p.id));
  expect(lineup.replacementIds).toEqual(replacements.map((p) => p.id));
  expect(autoAssignLineup(squad)).toEqual(lineup);
  expect(orderedRoster(squad)).toEqual(displayOrder);
  expect(squad.every((p) => p.lineupSlot === null)).toBe(true);
});

test("exact templates are reserved before filling gaps, regardless of creation or pitch order", () => {
  const squad = [
    ...startingXV.slice(1).reverse(),
    { ...player("Custom", 1), templateApplied: false },
    player("Specialist", 1),
  ];
  const lineup = autoAssignLineup(squad);
  expect(lineup.starters[1]).toBe("Specialist");
  for (const number of positions.slice(1)) {
    expect(lineup.starters[number]).toBe("Starter " + number);
  }
  expect(lineup.replacementIds).toEqual(["Custom"]);
});

test("a missing specialist uses an available club-mate in the same unit before a general fallback", () => {
  const squad = [
    player("Custom", null),
    ...startingXV.filter((p) => p.templatePosition !== 2 && p.templatePosition !== 15),
    player("Spare prop", 3),
    ...youth,
  ];
  const lineup = autoAssignLineup(squad);
  expect(lineup.starters[2]).toBe("Spare prop");
  expect(lineup.starters[3]).toBe("Starter 3");
  expect(lineup.starters[15]).toBe("Custom");
  expect(lineup.replacementIds).toEqual([]);
});

test("a saved specialist wins a tie and a shortened bench retains its saved order", () => {
  const lineup = autoAssignLineup([
    player("Second reserve", 1, 17),
    player("First reserve", 7, 16),
    ...startingXV.map((p) => ({ ...p, lineupSlot: p.templatePosition ?? null })),
  ]);
  expect(lineup.starters[1]).toBe("Starter 1");
  expect(lineup.starters[7]).toBe("Starter 7");
  expect(lineup.replacementIds).toEqual(["First reserve", "Second reserve"]);
});

test("custom players keep a saved slot when possible and fill other vacancies in numeric order", () => {
  const squad = positions.map((number) => player("Custom " + number, null));
  const lineup = autoAssignLineup([player("Saved", null, 8), ...squad]);
  expect(lineup.starters[7]).toBe("Custom 7");
  expect(lineup.starters[8]).toBe("Saved");
  expect(lineup.starters[9]).toBe("Custom 8");
  expect(lineup.replacementIds).toEqual(["Custom 15"]);
});

test("an undersized A-side leaves gaps instead of selecting youth or duplicating players", () => {
  const lineup = autoAssignLineup([...youth, ...startingXV.slice(1)]);
  expect(lineup.starters[1]).toBeNull();
  expect(Object.values(lineup.starters).filter(Boolean)).toEqual(
    startingXV.slice(1).map((p) => p.id),
  );
  expect(lineup.replacementIds).toEqual([]);
});
