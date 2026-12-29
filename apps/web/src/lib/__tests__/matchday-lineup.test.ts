import { expect, test } from "vite-plus/test";
import { VirtualPlayerSchema } from "@rugbyteam-manager/schemas";
import { autoAssignAction, autoAssignLineup, autoAssignMessage, orderedRoster } from "../roster";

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

test("the first auto-assignment can proceed and an identical draft needs no new write", () => {
  const generated = autoAssignLineup([...startingXV, ...replacements]);
  const empty = {
    starters: Object.fromEntries(positions.map((number) => [number, null])),
    replacementIds: [...startingXV, ...replacements].map((p) => p.id),
  };
  expect(autoAssignAction(structuredClone(empty), empty, generated)).toBe("assign");
  expect(autoAssignMessage(empty, generated)).toBe("Auto-filled 15 starting positions.");
  expect(autoAssignAction(structuredClone(generated), empty, generated)).toBe("unchanged");
  expect(autoAssignAction(generated, generated, generated)).toBe("unchanged");
  const partial = {
    starters: { ...empty.starters, 1: startingXV[0].id },
    replacementIds: empty.replacementIds.slice(1),
  };
  expect(autoAssignAction(partial, empty, generated)).toBe("confirm");
  expect(autoAssignMessage(partial, generated)).toBe("Auto-filled 14 starting positions.");
});

test("restoring a single starter counts only the changed position, not the bench swap", () => {
  const published = autoAssignLineup([...startingXV, ...replacements]);
  const draft = structuredClone(published);
  draft.replacementIds.push(draft.starters[3]!);
  draft.starters[3] = null;
  expect(autoAssignMessage(draft, published)).toBe("Auto-filled 1 starting position.");
  draft.starters[3] = draft.replacementIds.shift()!;
  expect(autoAssignMessage(draft, published)).toBe("Updated 1 starting position.");
});

test("auto-assignment protects changes to either starters or bench even when it would clear the draft", () => {
  const published = autoAssignLineup([...startingXV, ...replacements]);
  const edited = structuredClone(published);
  [edited.starters[1], edited.starters[2]] = [edited.starters[2], edited.starters[1]];
  const reordered = { ...published, replacementIds: [...published.replacementIds].reverse() };
  expect(autoAssignMessage(edited, published)).toBe("Updated 2 starting positions.");
  expect(autoAssignMessage(reordered, published)).toBe("Updated the replacements.");
  expect(autoAssignAction(edited, published, published)).toBe("confirm");
  expect(autoAssignAction(reordered, published, published)).toBe("confirm");
  expect(autoAssignAction(edited, published, reordered)).toBe("confirm");
  expect(autoAssignAction(reordered, published, structuredClone(reordered))).toBe("unchanged");
  expect(autoAssignAction(published, published, reordered)).toBe("assign");
});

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

test("a missing specialist uses the strongest overlap before a custom fallback", () => {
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
