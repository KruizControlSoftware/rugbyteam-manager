import { expect, test } from "vite-plus/test";
import { BOT_CLUBS } from "../src/bot-clubs.ts";
import { botClubName, TEAMS_PER_CUP, TEAMS_PER_LEAGUE } from "../src/season.ts";

function draw(month: string, levels: number) {
  return Array.from({ length: levels }, (_, index) => [
    ...Array.from({ length: TEAMS_PER_LEAGUE }, (_, i) =>
      botClubName(month, "league", index + 1, i + 1),
    ),
    ...Array.from({ length: TEAMS_PER_CUP }, (_, i) => botClubName(month, "cup", index + 1, i + 1)),
  ]).flat();
}

test("all twelve countries appear in the seasonal draw and retries keep their original names", () => {
  const pool = Object.values(BOT_CLUBS).flat();
  expect(Object.keys(BOT_CLUBS)).toHaveLength(12);
  expect(new Set(pool).size).toBe(54);
  const names = draw("2026-12", 2);
  expect(new Set(names)).toEqual(new Set(pool));
  expect(draw("2026-12", 2)).toEqual(names);
  expect(draw("2027-01", 2)).not.toEqual(names);
});

test("cup and league slots remain distinct even after the pool has been used up", () => {
  const names = draw("2026-12", 5);
  expect(new Set(names).size).toBe(names.length);
  expect(() => botClubName("2026-12", "league", 1, 12)).toThrow();
  expect(() => botClubName("2026-12", "cup", 0, 1)).toThrow();
});
