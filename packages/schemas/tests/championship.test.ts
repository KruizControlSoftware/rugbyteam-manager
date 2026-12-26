import { expect, test } from "vite-plus/test";
import { generateLeagueDoubleRoundRobin, getSeasonCalendarDates } from "../src/season.ts";

const teams = Array.from({ length: 11 }, (_, i) => ({
  id: String(i),
  name: "Team " + i,
  isBot: false,
  preferredTimeGmt: String(10 + i) + ":00",
}));
const draw = (seasonMonth: string, division = 1) =>
  generateLeagueDoubleRoundRobin({ seasonMonth, division, teams });

test("every complete season has 22 dates, two byes per club and one game per venue against each other club", () => {
  for (let year = 2026; year <= 2029; year++) {
    for (let month = 1; month <= 12; month++) {
      const season = String(year) + "-" + String(month).padStart(2, "0");
      const fixtures = draw(season);
      expect(fixtures).toHaveLength(110);
      const dates = new Map<string, Set<string>>();
      const venues = new Set<string>();
      for (const match of fixtures) {
        const { matchDateGmt: date, homeTeamId: home, awayTeamId: away } = match;
        const playing = dates.get(date) ?? new Set<string>();
        playing.add(home);
        playing.add(away);
        dates.set(date, playing);
        venues.add(home + "-" + away);
      }
      expect(dates.size).toBe(22);
      expect(
        [...dates].every(
          ([date, playing]) =>
            date.startsWith(season) && new Date(date).getUTCDay() !== 0 && playing.size === 10,
        ),
      ).toBe(true);
      expect(
        fixtures.every(
          (m) =>
            m.homeTeamId !== m.awayTeamId &&
            m.matchTimeGmt === teams[Number(m.homeTeamId)].preferredTimeGmt,
        ),
      ).toBe(true);
      expect(venues.size).toBe(110);
      for (const team of teams) {
        expect(fixtures.filter((m) => m.homeTeamId === team.id)).toHaveLength(10);
        expect(fixtures.filter((m) => m.awayTeamId === team.id)).toHaveLength(10);
        expect([...dates.values()].filter((ids) => !ids.has(team.id))).toHaveLength(2);
      }
    }
  }
});

test("the draw mixes both legs, changes with the season and is safe to retry after reordering teams", () => {
  const fixtures = draw("2026-12");
  const pairings = (matches: typeof fixtures) => matches.map((m) => [m.homeTeamId, m.awayTeamId]);
  expect(fixtures).toEqual(
    generateLeagueDoubleRoundRobin({
      seasonMonth: "2026-12",
      division: 1,
      teams: [...teams].reverse(),
    }),
  );
  expect(pairings(fixtures)).not.toEqual(pairings(draw("2027-01")));
  expect(pairings(fixtures)).not.toEqual(pairings(draw("2026-12", 2)));
  expect(
    new Set(
      pairings(fixtures)
        .slice(0, 55)
        .map((pair) => pair.sort().join("-")),
    ).size,
  ).toBeLessThan(55);
  expect(() =>
    generateLeagueDoubleRoundRobin({
      seasonMonth: "2026-12",
      division: 1,
      teams: [...teams.slice(1), teams[1]],
    }),
  ).toThrow("distinct");
});

test("December uses 22 weekdays and leaves the 31st free", () => {
  const { championshipDates, cupDates } = getSeasonCalendarDates(2026, 12);
  expect(championshipDates.slice(-3)).toEqual(["2026-12-28", "2026-12-29", "2026-12-30"]);
  expect(championshipDates.every((date) => new Date(date).getUTCDay() !== 0)).toBe(true);
  expect(cupDates).toHaveLength(4);
});

test.each([
  [2027, 2, ["2027-02-06", "2027-02-13"], ["2027-02-07", "2027-02-14", "2027-02-20", "2027-02-27"]],
  [2027, 1, ["2027-01-02"], ["2027-01-03", "2027-01-09", "2027-01-16", "2027-01-23"]],
  [2026, 12, [], ["2026-12-05", "2026-12-12", "2026-12-19", "2026-12-26"]],
] as const)("only displaced cup rounds move to Sunday for %i-%i", (year, month, saturdays, cup) => {
  const { championshipDates, cupDates } = getSeasonCalendarDates(year, month);
  expect(championshipDates.filter((date) => new Date(date).getUTCDay() === 6)).toEqual(saturdays);
  expect(cupDates).toEqual(cup);
  expect(cupDates.some((date) => championshipDates.includes(date))).toBe(false);
});
