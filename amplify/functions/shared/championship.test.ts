import { expect, test } from "vite-plus/test";
import { buildLeagueStandings } from "./championship";

const teams = ["a", "b", "c", "d"].map((id) => ({ id, name: "Team " + id, isBot: id === "c" }));
const ids = (rows: ReturnType<typeof buildLeagueStandings>) => rows.map((row) => row.teamId);

test("the same clubs keep their draw through renames, bot handovers and changed read order", () => {
  const december = buildLeagueStandings("2026-12", 1, teams, []);
  expect(ids(december)).toEqual(["c", "b", "a", "d"]);
  const changed = [...teams]
    .reverse()
    .map((team) => ({ ...team, name: "Same name", isBot: !team.isBot }));
  expect(ids(buildLeagueStandings("2026-12", 1, changed, []))).toEqual(ids(december));
  const remaining = buildLeagueStandings(
    "2026-12",
    1,
    changed.filter(({ id }) => id !== "c"),
    [],
  );
  expect(ids(remaining)).toEqual(["b", "a", "d"]);
  expect(remaining.map((row) => row.rank)).toEqual([1, 2, 3]);
  expect(ids(buildLeagueStandings("2027-01", 1, teams, []))).toEqual(["d", "b", "c", "a"]);
  for (const row of december) {
    expect(row).not.toHaveProperty("draw");
  }
});

function results(
  team: string,
  opponent: string,
  scores: readonly [number, number, number, number],
) {
  const [firstFor, firstAgainst, secondFor, secondAgainst] = scores;
  return [
    { homeTeamId: team, awayTeamId: opponent, homeScore: firstFor, awayScore: firstAgainst },
    { homeTeamId: opponent, awayTeamId: team, homeScore: secondAgainst, awayScore: secondFor },
  ];
}

// Each club's two scores are listed as points for, points against.
// December's draw favours B. A wins each test on an earlier criterion.
test.each([
  ["table points", [5, 0, 0, 7], [20, 20, 20, 20]],
  ["points difference", [5, 5, 5, 5], [20, 0, 0, 30]],
  ["points scored", [10, 10, 10, 10], [15, 0, 0, 15]],
  ["wins", [15, 0, 0, 15], [10, 10, 5, 5]],
] as const)("prioritize %s before the remaining criteria", (_, a, b) => {
  const rows = buildLeagueStandings("2026-12", 1, teams, [
    ...results("a", "c", a),
    ...results("b", "d", b),
  ]);
  expect(ids(rows).filter((id) => id === "a" || id === "b")).toEqual(["a", "b"]);
});
