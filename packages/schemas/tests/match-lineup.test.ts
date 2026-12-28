import { expect, test } from "vite-plus/test";
import { autoAssignLineup, effectiveMatchLineup, matchDayPlayerIds } from "../src/match-lineup.ts";

const positions = [
  1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 1, 2, 3, 4, 7, 9, 10, 11, 13, 15,
];
const squad = positions.map((templatePosition, index) => ({
  id: "club-" + (index + 1),
  createdAt: "2026-12-01T10:00:00Z",
  status: "active",
  templatePosition,
  templateApplied: true,
  lineupSlot: index + 1,
}));
const youth = { ...squad[0], id: "youth", status: "youth" };
const ids = squad.map((p) => p.id);

test("published XV and bench take precedence over specialists, even after bench retirements", () => {
  const saved = squad.slice(0, 17).map((player, i) => ({ ...player, lineupSlot: 17 - i }));
  const selections = effectiveMatchLineup([...saved, youth]);
  expect(selections.map(({ player }) => player.id)).toEqual(ids.slice(0, 17).reverse());
  expect(selections.map(({ lineupSlot }) => lineupSlot)).toEqual(
    squad.slice(0, 17).map((p) => p.lineupSlot),
  );
});

test("incomplete or conflicting slots preserve exact specialist assignments without mutating saved rows", () => {
  const partial = squad.map((p) => ({
    ...p,
    lineupSlot: p.lineupSlot === 1 ? null : p.lineupSlot === 2 ? 3 : p.lineupSlot,
  }));
  const source = [...partial, youth].reverse();
  const before = structuredClone(source);
  const automatic = autoAssignLineup(partial);
  const temporary = effectiveMatchLineup(source);
  expect(temporary.map(({ player }) => player.id)).toEqual([
    ...Object.values(automatic.starters),
    ...automatic.replacementIds,
  ]);
  expect(temporary.map(({ lineupSlot }) => lineupSlot)).toEqual(squad.map((p) => p.lineupSlot));
  expect(source).toEqual(before);
});

test("only explicit Auto-Assign uses overlap for a gap until the manager publishes", () => {
  const rows = [
    ...squad.slice(0, 15).filter((player) => player.templatePosition !== 8),
    { ...squad[15], templatePosition: 7 },
    { ...squad[16], templatePosition: 12 },
    { ...squad[17], templatePosition: 8, templateApplied: false },
    { ...youth, templatePosition: 8 },
  ];
  const before = structuredClone(rows);
  const proposal = autoAssignLineup(rows);
  expect(proposal.starters[8]).toBe("club-17");
  expect(proposal.starters[12]).toBe("club-12");
  expect(proposal.replacementIds).toEqual(["club-16", "club-18"]);
  expect(effectiveMatchLineup(rows)[7].player.id).toBe("club-16");
  expect(rows).toEqual(before);
});

test("a retired starter is covered by the matching reserve and the remaining bench closes the gap", () => {
  const selected = effectiveMatchLineup([...squad.slice(1), youth]);
  expect(selected[0]).toMatchObject({ lineupSlot: 1, player: { id: "club-16" } });
  expect(selected.slice(15).map(({ player }) => player.id)).toEqual(ids.slice(16));
  expect(selected.at(-1)?.lineupSlot).toBe(24);
});

test("a bulk-created squad is stable across page order, duplicate rows and later signings", () => {
  const unassigned = squad.map((p) => ({ ...p, lineupSlot: null }));
  const later = { ...unassigned[0], id: "club-0", createdAt: "2026-12-02T10:00:00Z" };
  const rows = [later, ...unassigned.toReversed(), unassigned[2]];
  expect(effectiveMatchLineup(rows).map(({ player }) => player.id)).toEqual(ids);
  expect(matchDayPlayerIds(rows, true)).toEqual(new Set(ids));
  expect(matchDayPlayerIds(rows, false).size).toBe(0);
});

test("youth and unrecognized statuses cannot fill vacancies, even with saved slots", () => {
  expect(effectiveMatchLineup([youth, { ...squad[1], status: "retired" }])).toEqual([]);
  const rows = [...squad.slice(0, 14), { ...youth, lineupSlot: 15 }];
  expect(effectiveMatchLineup(rows)).toHaveLength(14);
  expect(matchDayPlayerIds(rows, true).has(youth.id)).toBe(false);
});
