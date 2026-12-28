import { expect, test } from "vite-plus/test";
import { OpponentResults, opponentResultsSchema } from "../components/OpponentResults";
import { renderWithTooltips } from "./render-with-tooltips";

const awayWin = {
  competitionType: "cup",
  cupRound: 2,
  matchDateGmt: "2026-12-26",
  matchTimeGmt: "19:00",
  teamName: "Visitors",
  opponentTeamName: "Rovers",
  teamScore: 15,
  opponentScore: 5,
  isHome: false,
  opponentIsBot: true,
} as const;

test("scores stay in home–away order and outcomes follow the selected opponent", () => {
  const results = opponentResultsSchema.parse([
    awayWin,
    { ...awayWin, isHome: true, teamScore: 0, competitionType: "friendly" },
    { ...awayWin, teamScore: 5, competitionType: "league" },
  ]);
  const html = renderWithTooltips(<OpponentResults results={results} />);
  expect(html).toContain("Cup · Quarter-Final");
  expect(html).toContain('dateTime="2026-12-26T19:00:00.000Z"');
  expect(html).toContain("robot-team-name");
  const text = html.replaceAll(/<[^>]+>/g, "");
  expect(text).toContain("Home Rovers5–15Away VisitorsWin");
  expect(text).toContain("Home Visitors0–5Away RoversLoss");
  expect(text).toContain("Home Rovers5–5Away VisitorsDraw");
});

test("the initial preview stays compact when older results are available", () => {
  const results = Array.from({ length: 6 }, (_, i) => ({
    ...awayWin,
    opponentTeamName: "Team " + i,
  }));
  const html = renderWithTooltips(<OpponentResults results={results} />);
  expect(html).toContain("Team 4");
  expect(html).not.toContain("Team 5");
  expect(html).toContain("Show all (6)");
  expect(html).toContain('aria-expanded="false"');
});

test("missing and invalid results cannot appear as an empty season", () => {
  expect(renderWithTooltips(<OpponentResults results={[]} />)).toContain("No completed matches");
  expect(renderWithTooltips(<OpponentResults />)).toContain("Previous results are unavailable");
  expect(renderWithTooltips(<OpponentResults loading />)).toContain("Checking results");
  expect(opponentResultsSchema.safeParse([{ ...awayWin, matchTimeGmt: "25:00" }]).success).toBe(
    false,
  );
  expect(opponentResultsSchema.safeParse([{ ...awayWin, teamScore: null }]).success).toBe(false);
});
