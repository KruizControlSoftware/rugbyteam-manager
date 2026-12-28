import { DashboardClub, DashboardSaveProvider } from "../components/DashboardRefresh";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vite-plus/test";
import {
  calendarPages,
  calendarWeeks,
  DayMatchList,
  MatchCalendar,
} from "../components/MatchCalendar";
import { TooltipProvider } from "../components/ui/tooltip";
import { SeasonScheduleView } from "../components/SeasonScheduleView";
import type { SeasonMatchItem } from "../components/SeasonScheduleView";
import { localClock, localDateTime, matchInstant } from "../lib/local-time";

const fixture: SeasonMatchItem = {
  id: "one",
  seasonMonth: "2026-12",
  competitionType: "league",
  matchDateGmt: "2026-12-24",
  matchTimeGmt: "16:00",
  homeTeamId: "other",
  homeTeamName: "Bristol Grizzlies",
  homeIsBot: true,
  awayTeamId: "mine",
  awayTeamName: "Falcons",
  awayIsBot: false,
  homeScore: 10,
  awayScore: 5,
  status: "completed",
};

function calendar(fixtures: Array<SeasonMatchItem>, seasonMonth = "2026-12") {
  return renderToStaticMarkup(
    <TooltipProvider>
      <MatchCalendar seasonMonth={seasonMonth} fixtures={fixtures} myTeamId="mine" />
    </TooltipProvider>,
  );
}

test.each([
  ["2026-12", 31, 1, 5],
  ["2024-02", 29, 3, 5],
  ["2021-02", 28, 0, 4],
  ["2026-03", 31, 6, 6],
] as const)("shows every day of %s in complete Monday-first weeks", (month, days, offset, rows) => {
  const weeks = calendarWeeks(month, []);
  expect(weeks).toHaveLength(rows);
  expect(weeks.every((week) => week.length === 7)).toBe(true);
  expect(weeks.flat().findIndex((day) => day !== null)).toBe(offset);
  expect(weeks.flat().flatMap((day) => (day ? [day.label] : []))).toEqual(
    Array.from({ length: days }, (_, i) => String(i + 1)),
  );
});

test("empty days contain no match details", () => {
  const html = calendar([]);
  expect(html.match(/scope="col"/g)).toHaveLength(7);
  expect(html).toMatch(/Monday.*Tuesday.*Wednesday.*Thursday.*Friday.*Saturday.*Sunday/);
  expect(html).not.toMatch(/<article|Scheduled|no fixtures/i);
});

test("the calendar shows every supplied championship fixture beyond the twentieth workday", () => {
  const matches = [29, 30, 31].map((day) => ({
    ...fixture,
    id: String(day),
    matchDateGmt: `2026-12-${day}`,
    homeTeamName: `Visitors ${day}`,
    status: "scheduled" as const,
    homeScore: null,
    awayScore: null,
  }));
  const html = calendar(matches);
  expect(html.match(/>Scheduled</g)).toHaveLength(3);
  for (const match of matches) {
    const instant = matchInstant(match.matchDateGmt, match.matchTimeGmt);
    const cell = html.split("</td>").find((item) => item.includes(instant.toISOString()));
    expect(cell).toContain(match.homeTeamName);
    expect(cell).toContain("bg-card-raised");
  }
});

test("only match cells use translucent backgrounds, including in the last week", () => {
  const html = calendar([fixture]);
  const cells = html
    .split("<td ")
    .slice(1)
    .map((part) => part.split("</td>")[0]);
  for (const cell of cells) {
    if (!cell.includes("<article")) {
      expect(cell).toMatch(/bg-slate-9[05]0"/);
    }
  }
  expect(html.match(/bg-blue-950 /g)).toHaveLength(7);
});

test("Next Season appears once, in the Friday cell immediately after December 31", () => {
  const html = calendar([]);
  const lastWeek = html.split("<tr>").at(-1)!.split("</td>");
  expect(lastWeek[3]).toContain(">31<");
  expect(lastWeek[4]).toContain("Next Season");
  expect(html.match(/Next Season/g)).toHaveLength(1);
});

test("a Sunday month-end adds neither a next-season label nor an extra week", () => {
  const html = calendar([], "2021-02");
  expect(html).not.toContain("Next Season");
  expect(html.match(/<td /g)).toHaveLength(28);
});

test("a local New Year's Day fixture keeps its cell instead of a season label", () => {
  const html = calendar([{ ...fixture, matchDateGmt: "2026-12-31", matchTimeGmt: "23:00" }]);
  const crossesMidnight = matchInstant("2026-12-31", "23:00").getDate() === 1;
  expect(html.includes("Next Season")).toBe(!crossesMidnight);
  expect(html).toContain("Bristol Grizzlies");
});

test("local kick-offs stay on the correct weekday even across a season boundary", () => {
  for (const [date, time] of [
    ["2026-12-01", "00:00"],
    ["2026-12-31", "23:00"],
  ]) {
    const kickoff = matchInstant(date, time);
    const days = calendarWeeks("2026-12", [
      { ...fixture, matchDateGmt: date, matchTimeGmt: time },
    ]).flat();
    const i = days.findIndex((day) => day?.fixtures.length);
    expect(i % 7).toBe((kickoff.getDay() + 6) % 7);
    expect(days[i]?.fixtures[0].kickoff).toEqual(kickoff);
    expect(days[i]?.label).toBe(
      kickoff.getMonth() === 11
        ? String(kickoff.getDate())
        : kickoff.toLocaleDateString(undefined, { month: "short", day: "numeric" }),
    );
  }
});

test.each([
  ["12345678901234567890", "12345678901234567890"],
  ["Bristol Grizzlies United", "Bristol Grizzlies…"],
  ["1234567890123456789 United", "1234567890123456789…"],
  ["12345678901234567890 United", "1234567890123456789…"],
  ["123456789012345678901", "1234567890123456789…"],
])("calendar shortens %s at the last available word boundary", (name, label) => {
  const html = calendar([{ ...fixture, homeTeamName: name, homeIsBot: false }]);
  expect(html).toContain(">" + label + "</span>");
  if (label !== name) {
    expect(html).toContain('aria-label="' + name + '"');
  }
});

test.each(["home", "away"])("highlights only the manager's %s team in bold yellow", (side) => {
  const html = calendar([
    {
      ...fixture,
      homeTeamId: side === "home" ? "mine" : "other",
      awayTeamId: side === "away" ? "mine" : "other",
    },
  ]);
  expect(html.match(/font-bold text-yellow-300/g)).toHaveLength(1);
  expect(html).toContain(
    'class="font-bold text-yellow-300">' +
      (side === "home" ? "Bristol Grizzlies" : "Falcons") +
      "</span>",
  );
});

test.each(["home", "away"])("marks a %s bot with metallic silver and a tooltip", (side) => {
  const html = calendar([
    {
      ...fixture,
      homeIsBot: side === "home",
      awayIsBot: side === "away",
      homeTeamId: side === "home" ? "other" : "mine",
      awayTeamId: side === "home" ? "mine" : "other",
    },
  ]);
  expect(html.match(/robot-team-name/g)).toHaveLength(1);
  expect(html).toContain(
    'aria-label="' + (side === "home" ? "Bristol Grizzlies" : "Falcons") + ', AI controlled"',
  );
  expect(calendar([{ ...fixture, homeIsBot: false }])).not.toContain("AI controlled");
});

test.each([
  ["league", "green-400"],
  ["cup", "cyan-400"],
  ["challenge", "purple-400"],
  ["friendly", "white"],
] as const)("uses the %s icon color for local time", (competitionType, color) => {
  const html = calendar([{ ...fixture, competitionType }]);
  expect(html).toMatch(new RegExp('<time class="[^"]*text-' + color + '"'));
});

test.each([
  [1, "Round of 16"],
  [2, "Quarter-Final"],
  [3, "Semi-Final"],
  [4, "Final"],
] as const)("shows cup round %i in white between the cup and time", (cupRound, phase) => {
  const html = calendar([
    {
      ...fixture,
      competitionType: "cup",
      cupRound,
      status: "scheduled",
      homeScore: null,
      awayScore: null,
    },
  ]);
  const phaseLabel = html.match(
    /<\/svg>.*?<span class="[^"]*text-white[^"]*">([^<]+)<\/span><time/,
  );
  expect(phaseLabel?.[1]).toBe(phase);
  expect(html).toContain('text-gray-300 italic">Scheduled</span>');
});

test("the day tooltip lists full names in home and away order and preserves zero scores", () => {
  const games: Array<SeasonMatchItem> = [
    fixture,
    {
      ...fixture,
      id: "two",
      homeTeamName: "Falcons",
      homeScore: 0,
      awayScore: 15,
      awayTeamName: "An exceptionally long club name",
    },
    { ...fixture, id: "three", status: "live", homeScore: 0, awayScore: 0 },
    { ...fixture, id: "four", status: "scheduled", homeScore: null, awayScore: null },
  ];
  const html = renderToStaticMarkup(
    <DayMatchList
      fixtures={games.map((match) => ({
        match,
        kickoff: matchInstant(match.matchDateGmt, match.matchTimeGmt),
      }))}
    />,
  );
  expect(
    Array.from(html.matchAll(/<li [^>]+>(.*?)<\/li>/g), (row) => row[1].replaceAll(/<[^>]*>/g, "")),
  ).toEqual([
    "Bristol Grizzlies 10 - 5 Falcons",
    "Falcons 0 - 15 An exceptionally long club name",
    "Bristol Grizzlies In progress Falcons",
    "Bristol Grizzlies Scheduled Falcons",
  ]);
});

test("multiple games share one fixed-height cell with a next-match control", () => {
  const fixtures: Array<SeasonMatchItem> = [
    fixture,
    {
      ...fixture,
      id: "two",
      competitionType: "cup",
      cupRound: 3,
      status: "scheduled",
      homeScore: null,
      awayScore: null,
    },
    {
      ...fixture,
      id: "three",
      competitionType: "friendly",
      status: "live",
      homeScore: 0,
      awayScore: 0,
    },
  ];
  const html = calendar(fixtures);
  expect(html.match(/<article/g)).toHaveLength(1);
  expect(html).toContain("Match 1 of 3. Show next match");
  expect(html).toContain(localClock(matchInstant(fixture.matchDateGmt, fixture.matchTimeGmt)));
  expect(html).toContain('aria-label="Championship"');
  expect(calendar([fixtures[1]])).toContain('aria-label="Cup · Semi-Final"');
  expect(html).not.toContain("<img");

  for (const [i, status] of ["10 – 5", "Scheduled", "In progress"].entries()) {
    const content = calendar([fixtures[i]])
      .split("<article")[1]
      .split("</article>")[0]
      .replaceAll(/<[^>]*>/g, " ")
      .replaceAll(/\s+/g, " ");
    expect(content).toContain(status);
    expect(content.indexOf(status)).toBeLessThan(content.indexOf("Bristol Grizzlies"));
    expect(content).toMatch(/Bristol Grizzlies - Falcons/);
  }
});

test("scroll stops cover Monday through Sunday with only full columns", () => {
  for (let visible = 1; visible <= 7; visible++) {
    const starts = calendarPages(visible);
    expect(starts[0]).toBe(0);
    expect(starts.at(-1)).toBe(7 - visible);
    expect([
      ...new Set(starts.flatMap((start) => Array.from({ length: visible }, (_, i) => start + i))),
    ]).toEqual([0, 1, 2, 3, 4, 5, 6]);
  }
});

test("the full Quarter-Final label remains visible on shared dates", () => {
  const html = calendar([
    { ...fixture, competitionType: "cup", cupRound: 2 },
    { ...fixture, id: "two" },
  ]);
  expect(html).toContain(">Quarter-Final</span>");
  expect(html).not.toContain(">QF<");
});
test("a lopsided score and team names use matching centered grid tracks", () => {
  const html = calendar([{ ...fixture, homeScore: 5, awayScore: 105 }]);
  expect(html.match(/grid-cols-\[1fr_auto_1fr\]/gu)).toHaveLength(2);
  expect(html).toMatch(/>5<\/span><span[^>]*>–<\/span><span[^>]*>105<\/span>/);
  const upcoming = calendar([
    { ...fixture, status: "scheduled", homeScore: null, awayScore: null },
  ]);
  expect(upcoming).toContain("grid h-4");
  expect(upcoming).toMatch(/text-\[0\.625rem\].*Scheduled/u);
});

const schedule = (pending: string | null) =>
  renderToStaticMarkup(
    <TooltipProvider>
      <DashboardClub.Provider value={{ id: "mine", createdAt: "2026-12-01T10:00:00.000Z" }}>
        <DashboardSaveProvider>
          <SeasonScheduleView
            displayMode="schedule"
            myTeamId="mine"
            currentDivision={1}
            seasonMonth="2026-12"
            preferredMatchTimeGmt="17:00"
            pendingPreferredMatchTimeGmt={pending}
            preferredMatchTimeEffectiveDateGmt="2026-12-28"
            matches={[]}
            archives={[]}
          />
        </DashboardSaveProvider>
      </DashboardClub.Provider>
    </TooltipProvider>,
  );
test("only a changed home kick-off is amber until the effective GMT midnight", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date("2026-12-27T23:59:59.999Z"));
    for (const unchanged of [null, "17:00"]) {
      expect(schedule(unchanged)).toContain('text-slate-400">Changes take effect on');
    }
    expect(schedule("18:00")).toContain(
      'text-amber-300">Pending change applies ' + localDateTime("2026-12-28"),
    );
    vi.setSystemTime(new Date("2026-12-28T00:00:00Z"));
    expect(schedule("18:00")).toContain('text-slate-400">Changes take effect on');
  } finally {
    vi.useRealTimers();
  }
});

test("calendar prompts expire at local midnight and never appear outside the month", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date(2026, 11, 25, 23, 59, 59));
    const html = calendar([]);
    expect(html.match(/>Play Friendlies</g)).toHaveLength(6);
    expect(html.match(/>Play Challenge or Friendlies</g)).toHaveLength(1);
    expect(html).toMatch(/>27<.*text-gray-300 italic h-full">Play Challenge or Friendlies</);
    expect(html.split("Next Season")[1]).not.toContain("Play ");
    vi.setSystemTime(new Date(2026, 11, 26));
    expect(calendar([]).match(/>Play Friendlies</g)).toHaveLength(5);
    vi.setSystemTime(new Date(2026, 11, 28));
    expect(calendar([])).not.toContain("Play Challenge");
    vi.setSystemTime(new Date(2027, 0, 1));
    expect(calendar([])).not.toContain("Play ");
  } finally {
    vi.useRealTimers();
  }
});

test("a Sunday prompt coexists with friendly results but disappears for any cup fixture on that day", () => {
  const today = new Date(2026, 11, 25).getTime();
  const localNoon = new Date(2026, 11, 27, 12).toISOString();
  const friendly = {
    ...fixture,
    competitionType: "friendly" as const,
    matchDateGmt: localNoon.slice(0, 10),
    matchTimeGmt: localNoon.slice(11, 16),
  };
  const day = (games: Array<SeasonMatchItem>) =>
    calendarWeeks("2026-12", games, today)
      .flat()
      .find((d) => d?.label === "27");
  expect(day([friendly])?.prompt).toBe("Play Challenge or Friendlies");
  expect(
    day([friendly, { ...friendly, id: "cup", competitionType: "cup" }])?.prompt,
  ).toBeUndefined();
  const mondayNoon = new Date(2026, 11, 28, 12).toISOString();
  const monday = calendarWeeks(
    "2026-12",
    [
      {
        ...friendly,
        matchDateGmt: mondayNoon.slice(0, 10),
        matchTimeGmt: mondayNoon.slice(11, 16),
      },
    ],
    today,
  )
    .flat()
    .find((d) => d?.label === "28");
  expect(monday?.prompt).toBeUndefined();
});
