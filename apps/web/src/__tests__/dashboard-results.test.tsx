import { TooltipProvider } from "../components/ui/tooltip";
import { DashboardResults, visibleResults } from "../components/DashboardResults";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vite-plus/test";
import { DashboardMatchResult } from "../components/DashboardMatchResult";
import { BOT_AVATAR } from "../components/BotAvatar";
import { localClock, matchInstant } from "../lib/local-time";
import type { ScheduledMatchFixture } from "@rugbyteam-manager/schemas";

const fixture: ScheduledMatchFixture = {
  status: "completed",
  seasonMonth: "2026-12",
  competitionType: "league",
  division: 1,
  matchDateGmt: "2026-12-24",
  matchTimeGmt: "23:00",
  homeTeamId: "other",
  homeTeamName: "Falcons",
  homeIsBot: true,
  homeScore: 10,
  awayTeamId: "mine",
  awayTeamName: "Bulls",
  awayIsBot: false,
  awayScore: 5,
};

function result(overrides: Partial<ScheduledMatchFixture> = {}) {
  return renderToStaticMarkup(
    <TooltipProvider>
      <table>
        <tbody>
          <DashboardMatchResult
            match={{ ...fixture, ...overrides }}
            myTeamId="mine"
            myAvatarUrl="/manager.jpg"
          />
        </tbody>
      </table>
    </TooltipProvider>,
  );
}

test("the dashboard shows local kickoff, match type and both team icons around an away result", () => {
  const html = result();
  const date = matchInstant(fixture.matchDateGmt, fixture.matchTimeGmt);
  const fields = [
    date.toLocaleDateString(undefined, { day: "2-digit", month: "short", year: "numeric" }),
    localClock(date),
    'aria-label="Championship"',
    BOT_AVATAR,
    "Falcons",
    ">10<",
    ">5<",
    "Bulls",
    "/manager.jpg",
  ];
  // React may emit a preload for the avatars before the list item.
  let start = html.indexOf("<tr");
  for (const field of fields) {
    const index = html.indexOf(field, start);
    expect(index).toBeGreaterThanOrEqual(start);
    start = index + field.length;
  }
});

test("the manager avatar moves to the home side and human opponents get a local badge", () => {
  const html = result({ homeTeamId: "mine", homeIsBot: false, awayTeamId: "other" });
  expect(html).toContain('aria-label="Home team, Falcons"');
  expect(html).toContain('aria-label="Away team, Bulls"');
  expect(html).toContain('src="/manager.jpg"');
  expect(html).toContain(">B</span>");
  expect(html.match(/<img /g)).toHaveLength(1);
});

test.each([
  ["league", "green", "Championship"],
  ["cup", "cyan", "Cup"],
  ["challenge", "purple", "Challenge"],
  ["friendly", "white", "Friendly"],
] as const)(
  "the %s tooltip trigger uses the legend name and color",
  (competitionType, color, label) => {
    const html = result({ competitionType });
    expect(html).toContain(`aria-label="${label}"`);
    expect(html).toContain(`text-${color}`);
    expect(html).not.toContain("<title>");
  },
);

const games = [
  { ...fixture, id: "one" },
  {
    ...fixture,
    id: "two",
    competitionType: "cup" as const,
    homeTeamName: "Aces",
    awayTeamName: "Zebras",
    homeScore: 5,
    awayScore: 10,
    matchDateGmt: "2026-12-23",
  },
  {
    ...fixture,
    id: "three",
    competitionType: "friendly" as const,
    homeTeamName: "Rams",
    awayTeamName: "Owls",
    homeScore: 5,
    awayScore: 0,
    matchTimeGmt: "03:00",
  },
];

test.each([
  ["Date", ["two", "three", "one"]],
  ["Type", ["one", "two", "three"]],
  ["Home", ["two", "one", "three"]],
  ["Score", ["three", "two", "one"]],
  ["Away", ["one", "three", "two"]],
] as const)("sorts played matches by %s in both directions", (column, order) => {
  for (const descending of [false, true]) {
    expect(visibleResults(games, "", { column, descending }).map((m) => m.id)).toEqual(
      descending ? [...order].reverse() : order,
    );
  }
});
const findTeams = (query: string) =>
  visibleResults(games, query, { column: "Date", descending: true }).map((m) => m.id);

test("team search matches both sides even when names are hidden", () => {
  expect(findTeams(" FALC ")).toEqual(["one"]);
  expect(findTeams("EBR")).toEqual(["two"]);
  expect(findTeams("absent")).toEqual([]);
  expect(findTeams("")).toEqual(["one", "three", "two"]);
});
test("the results table exposes the search field, sortable headers and default date order", () => {
  const html = renderToStaticMarkup(
    <TooltipProvider>
      <DashboardResults matches={games} myTeamId="mine" />
    </TooltipProvider>,
  );
  expect(html).toContain('type="search"');
  expect(html).toContain('aria-description="Enter all or part of a home or away team');
  const headings = html.match(/<thead>.*?<\/thead>/s)?.[0] ?? "";
  expect(headings.match(/aria-description="Sort matches/g)).toHaveLength(4);
  const type = headings.match(/<button[^>]*>Type/)?.[0];
  expect(type).toContain('data-slot="tooltip-trigger"');
  expect(type).not.toContain("aria-description");
  expect(html).toContain('aria-sort="descending"');
  expect(html.match(/scope="col"/g)).toHaveLength(5);
  expect(html).toContain('aria-label="Away team, Bulls"');
});

test("an incomplete refresh never reports an empty season or hides confirmed scores", () => {
  const render = (state: "loading" | "stale" | "ready", rows: typeof games = []) =>
    renderToStaticMarkup(
      <TooltipProvider>
        <DashboardResults matches={rows} myTeamId="mine" resultsState={state} />
      </TooltipProvider>,
    );
  expect(render("loading")).toContain("Checking results");
  expect(render("stale")).toContain("Results could not be verified");
  expect(render("ready")).toContain("There are no match results yet.");
  const retained = render("stale", games);
  expect(retained).toContain("Showing confirmed results");
  expect(retained).toContain('aria-label="Away team, Bulls"');
});
