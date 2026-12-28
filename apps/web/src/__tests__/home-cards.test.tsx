import { expect, test } from "vite-plus/test";
import { renderWithTooltips } from "./render-with-tooltips";
import { instructionSecondsLeft } from "@rugbyteam-manager/schemas/match-tactics";
import { VirtualPlayerSchema } from "@rugbyteam-manager/schemas";
import type { ComponentProps } from "react";
import type { ClubStatus } from "@rugbyteam-manager/schemas";
import { HomeCards, departures, cupProgress } from "../components/HomeCards";
import { PlayerDetails } from "../components/HomeDetails";
import { dataAdvice, updateHealth, healthDetails } from "../lib/club-health";
import type { SeasonMatchItem } from "../components/SeasonScheduleView";
import { archivedResult, playedResults } from "../lib/match-history";

const now = new Date("2026-12-30T00:00:00Z");
const fixture: SeasonMatchItem = {
  id: "fixture",
  homeTeamId: "club",
  awayTeamId: "other",
  homeTeamName: "A",
  awayTeamName: "B",
  homeIsBot: false,
  awayIsBot: true,
  competitionType: "cup",
  cupLevel: 1,
  cupRound: 3,
  seasonMonth: "2026-12",
  matchDateGmt: "2026-12-30",
  matchTimeGmt: "17:00",
  status: "completed",
  homeScore: 10,
  awayScore: 5,
};
const period = {
  league: { expected: 5, received: 4 },
  cup: { expected: 2, received: 2 },
  challenge: { received: 1, expected: 1 },
  friendly: { expected: 2, received: 2 },
};
const status: ClubStatus = {
  today: period,
  week: period,
  season: period,
  day: "2026-12-30",
  position: 5,
  drawPending: false,
  standingsPending: false,
  delayedCup: false,
  delayedOwn: false,
  delayedLeague: false,
  championshipMovement: 1,
  challengeMovement: -2,
  nextCheckAt: null,
};
const players = Array.from({ length: 25 }, (_, i) => ({
  id: "active" + i,
  age: i === 0 ? 36 : 20,
  name: "Player" + i,
  status: "active" as const,
}));
const academy = [
  { name: "B", id: "y2", age: 19, status: "youth" as const },
  { name: "A", id: "y1", age: 19, status: "youth" as const },
];
test("projected exits allow a promotion in the space freed by a retirement", () => {
  expect(departures([...players, ...academy])).toEqual({
    retired: [players[0]],
    released: [academy[0]],
  });
});
test("cup phase ends after defeat or the final, with no second draw after advancement", () => {
  expect(cupProgress([fixture], "club")).toMatchObject({ phase: "Final", awaitingDraw: true });
  expect(cupProgress([fixture], "other").phase).toBeUndefined();
  expect(cupProgress([{ ...fixture, cupRound: 4 }], "club")).toMatchObject({
    winner: true,
    outcome: "Finished as Cup-winner",
  });
  expect(
    cupProgress([fixture, { ...fixture, cupRound: 4, status: "scheduled" }], "club"),
  ).toMatchObject({ phase: "Final", awaitingDraw: false });
});
function renderHome(overrides: Partial<ComponentProps<typeof HomeCards>> = {}) {
  return renderWithTooltips(
    <HomeCards
      now={now}
      status={status}
      club="club"
      division={1}
      log={{}}
      refresh={() => {}}
      canChallenge
      cupReserved={false}
      matches={[fixture]}
      availability={{ hasOtherHumans: true, friendlyMatchesRemaining: 3 }}
      players={[...players, ...academy].map((p) => VirtualPlayerSchema.parse(p))}
      openMatch={() => {}}
      {...overrides}
    />,
  );
}

test("the two-column events keep both departure lists visible and limit the draw date to 48 hours", () => {
  const html = renderHome();
  const labels = Array.from(
    html.split("Season Status")[0].matchAll(/<dt[^>]*>([^<]*)<\/dt>/g),
    (match) => match[1],
  );
  expect(labels).toEqual([
    "Division",
    "Position",
    "Next season",
    "Cup",
    "Today&#x27;s Fixtures",
    "Challenge",
    "Friendlies",
    "Retiring",
    "Transferring",
  ]);
  expect(html).toContain("Global Ranking");
  expect(html).toContain("1 match pending");
  expect(html).toContain("Player0 — position and attributes");
  expect(html).toContain("B — position and attributes");
  expect(html).not.toContain("A — position and attributes");
  expect(html).not.toContain("New match");
  const early = renderHome({ now: new Date(now.getTime() - 1) });
  expect(early).not.toContain("Next season");
  expect(early).toContain("Retiring");
  expect(early).toContain("Transferring");
});
test.each([
  ["club", "Cup"],
  ["other", "Next Cup"],
])(
  "the %s view separates Cup information, today's fixtures and the departure lists",
  (club, label) => {
    const sections = renderHome({ club }).split("Season Status")[0].split("<hr");
    expect(sections).toHaveLength(3);
    expect(sections[0]).toContain(">" + label + "</dt>");
    expect(sections[1]).toContain("Today&#x27;s Fixtures");
    expect(sections[1]).toContain(">Friendlies</dt>");
    expect(sections[2]).toContain(">Retiring</dt>");
    expect(sections[2]).toContain(">Transferring</dt>");
  },
);

function seasonDetails(overrides: Partial<ComponentProps<typeof HomeCards>> = {}) {
  return renderHome(overrides).split("Season Status")[1].split("System Status")[0];
}

test.each([
  ["2026-12-30", "Today", "1 match pending"],
  ["2026-12-27", "Week", "3 matches pending"],
  ["2026-12-31", "Season", "All matches processed"],
  ["2027-01-31", "Season", "All matches processed"],
  ["2028-02-29", "Season", "All matches processed"],
  ["2028-03-01", "Today", "1 match pending"],
])("only the correct settlement period is shown on %s GMT", (day, label, expected) => {
  const html = seasonDetails({
    now: new Date(day + "T23:59:59Z"),
    status: {
      ...status,
      day,
      week: { ...period, cup: { expected: 4, received: 2 } },
      season: { ...period, league: { expected: 5, received: 5 } },
    },
  });
  const labels = Array.from(html.matchAll(/<dt[^>]*>([^<]*)<\/dt>/g), (match) => match[1]);
  expect(labels).toEqual([label, "Championship", "Cup Result", "Global Ranking"]);
  const sections = html.split("<hr");
  expect(sections).toHaveLength(2);
  expect(sections[0]).toContain("Pending Settlements");
  expect(sections[0]).toContain(expected);
  expect(sections[1]).toContain("Changes");
  expect(html).not.toContain("<table");
});

test("settlement includes both kinds of ad hoc game and position changes use signed colours", () => {
  const html = seasonDetails({
    status: {
      ...status,
      today: {
        ...period,
        challenge: { expected: 2, received: 1 },
        friendly: { expected: 5, received: 2 },
      },
    },
  });
  expect(html).toContain("5 matches pending");
  expect(html).toContain('text-green-400">+1</span>');
  expect(html).toContain('text-red-400">-2</span>');
  const unchanged = seasonDetails({
    status: { ...status, championshipMovement: 0, challengeMovement: 0 },
  });
  expect(unchanged.split('text-sky-200">0</span>')).toHaveLength(3);
  expect(unchanged).not.toContain("No result yet");
});

test("other clubs playing does not imply a first result, and unconfirmed values never show zero", () => {
  const empty = seasonDetails({
    matches: [],
    status: {
      ...status,
      championshipMovement: null,
      challengeMovement: null,
      season: { ...period, challenge: { received: 0, expected: 1 } },
    },
  });
  expect(empty.split("No result yet")).toHaveLength(4);
  expect(empty).not.toContain("About the accuracy");
  const pending = seasonDetails({
    matches: [{ ...fixture, competitionType: "league" }],
    status: {
      ...status,
      championshipMovement: null,
      challengeMovement: null,
      standingsPending: true,
    },
    log: { table: { resolvedAt: null } },
  });
  expect(pending).toContain(">Pending<");
  expect(pending).toContain(">Unconfirmed<");
  expect(pending).toContain("About the accuracy of Championship");
  expect(pending).toContain("About the accuracy of Global Ranking");
  expect(pending).not.toContain(">0</span>");
});

test.each([
  [1, "Quarter-Final"],
  [2, "Semi-Final"],
  [3, "Final"],
])("Cup advancement after round %i uses the next round even before the draw", (cupRound, phase) => {
  const matches = [{ ...fixture, cupRound }];
  expect(seasonDetails({ matches })).toContain('text-white">Through to the ' + phase);
  expect(
    seasonDetails({
      matches: [
        ...matches,
        {
          ...fixture,
          id: "next",
          cupRound: cupRound + 1,
          status: "scheduled",
          homeScore: null,
          awayScore: null,
        },
      ],
    }),
  ).toContain('text-white">Through to the ' + phase);
});

test("Cup exits, a final victory, and an undecided Cup match are distinct", () => {
  const final = { ...fixture, cupRound: 4 };
  expect(seasonDetails({ matches: [final] })).toContain('text-emerald-400">Finished as Cup-winner');
  expect(seasonDetails({ matches: [final], club: "other" })).toContain(
    'text-amber-300">Out of the Cup',
  );
  expect(seasonDetails({ matches: [{ ...fixture, awayScore: 15 }] })).toContain(
    'text-amber-300">Out of the Cup',
  );
  expect(seasonDetails({ matches: [{ ...fixture, awayScore: 10 }] })).toContain("No result yet");
});

test("a busy day shows every fixture and every departure, even with long names", () => {
  const matches = Array.from({ length: 5 }, (_, i) => ({
    ...fixture,
    id: "fixture" + i,
    competitionType: "friendly" as const,
    awayTeamName: "Visitors With Very Long Names " + i,
  }));
  const retiring = players.map((player) => VirtualPlayerSchema.parse({ ...player, age: 36 }));
  const html = renderHome({ matches, players: retiring });
  for (const match of matches) {
    expect(html).toContain(match.awayTeamName);
  }
  for (const player of retiring) {
    expect(html).toContain(player.name + " — position and attributes");
  }
});

test("friendlies count remaining against the day's opening allowance and ignore incoming games", () => {
  const friendly = { ...fixture, competitionType: "friendly" as const };
  const html = renderHome({
    matches: [
      { ...friendly, id: "a", initiatorTeamId: "club" },
      { ...friendly, id: "b", initiatorTeamId: "other" },
      fixture,
    ],
  });
  expect(html).toContain("Challenge (3/4)");
  expect(html).not.toContain("Challenge (3/5)");
  expect(html).toContain("You have 3 left out of the 4 you had at the start of today (GMT).");
  expect(html).toContain("five weekly slots reset every Monday at 00:00 GMT");
  expect(html).toContain("Only matches you start count.");
  expect(html).not.toContain("daily allowance");
  for (const hidden of [
    renderHome({ cupReserved: true }),
    renderHome({ availability: null }),
    renderHome({ availability: { hasOtherHumans: false, friendlyMatchesRemaining: 3 } }),
    renderHome({
      canChallenge: false,
      availability: { hasOtherHumans: true, friendlyMatchesRemaining: 0 },
    }),
  ]) {
    expect(hidden).not.toContain(">Challenge</dt>");
    expect(hidden).not.toContain(">Friendlies</dt>");
  }
});
test("Cup winner, current stage and next opening draw are mutually exclusive", () => {
  const final = renderHome({ matches: [{ ...fixture, cupRound: 4 }] });
  expect(final).toContain("Cup Winner 🏆");
  expect(final).not.toContain("Next Cup");
  expect(renderHome()).toContain(">Final<");
  for (const rows of [[], [{ ...fixture, awayScore: 15 }]]) {
    const html = renderHome({ matches: rows });
    expect(html).toContain("Next Cup");
    expect(html).not.toContain(">Cup</dt>");
    expect(html).toContain(
      new Date("2027-01-01T00:00:00Z").toLocaleDateString(undefined, { dateStyle: "medium" }),
    );
  }
});
test("the player detail uses template priorities and preserves the custom player fallback", () => {
  const player = VirtualPlayerSchema.parse({
    id: "one",
    name: "Test Prop",
    age: 36,
    constitution: 83,
    height: 3,
    energy: 55,
    morale: 29,
    templatePosition: 1,
    templateApplied: true,
  });
  const html = renderWithTooltips(<PlayerDetails player={player} />);
  for (const label of ["Loosehead Prop", "Strength", "Stamina", "Crucial", "Important", "Niche"]) {
    expect(html).toContain(label);
  }
  for (const label of [
    "Age 36",
    "Height Huge",
    "Constitution",
    "Energy",
    "Morale",
    "Excellent",
    "Lacking",
    "Poor",
  ]) {
    expect(html).toContain(label);
  }
  for (const label of ["Speed", "Agility", "Kicking", "Aggression", ">83<", ">55%<", ">29<"]) {
    expect(html).not.toContain(label);
  }
  const custom = renderWithTooltips(
    <PlayerDetails player={{ ...player, templateApplied: false }} />,
  );
  expect(custom).toContain("Custom Setting");
  expect(custom.match(/Niche/g)).toHaveLength(11);
});
test("uncertain fields carry contextual advice and verified fields stay clean", () => {
  const log = updateHealth({}, "league", true, 1);
  const html = renderHome({ log });
  expect(html).toContain("About the accuracy of Position");
  expect(html).toContain("About the accuracy of Championship");
  expect(html).not.toContain("About the accuracy of System Status");
  expect(html).not.toContain("A division result is overdue.");
  expect(html).toContain("No additional issues to report.");
  expect(html).not.toContain("About the accuracy of Division");
  expect(html).not.toContain("About the accuracy of Friendlies");
  expect(renderHome({ matches: [] })).not.toContain("About the accuracy");
  expect(dataAdvice(log, ["league"])).toMatchObject({ wait: true, refresh: false });
  expect(dataAdvice(log, ["cup"]).reasons).toEqual([]);
  const failed = updateHealth(log, "fixtures", true, 2);
  expect(dataAdvice(failed, ["fixtures"])).toMatchObject({ refresh: true, wait: false });
  expect(dataAdvice(updateHealth(failed, "offline", true, 3), ["fixtures"]).refresh).toBe(false);
  expect(renderHome({ status: { ...status, challengeMovement: null } })).toContain(
    "About the accuracy of Global Ranking",
  );
});
test("an invalid Friendly allowance is reported separately from Challenges and clears when verified", () => {
  const log = updateHealth({}, "friendlySlots", true, 1);
  const html = renderHome({
    log,
    availability: { hasOtherHumans: true, friendlyMatchesRemaining: 0 },
  });
  expect(html).toContain(
    "Friendlies are unavailable because your weekly match records are inconsistent.",
  );
  expect(html).not.toContain(">Friendlies</dt>");
  expect(html).toContain(">Challenge</dt>");
  expect(html).not.toContain("Refresh Data");
  const resolved = updateHealth(log, "friendlySlots", false, now.getTime());
  expect(renderHome({ log: resolved })).toContain(
    "Your weekly Friendly match allowance was verified.",
  );
});

test("System Status keeps independent issues and only offers refresh for those issues", () => {
  const fixtures = updateHealth({}, "fixtures", true, 1);
  const daily = updateHealth(fixtures, "daily", true, 2);
  const html = renderHome({ log: daily });
  expect(html).toContain("About the accuracy of Position");
  expect(html).not.toContain("The latest schedule and results could not be verified.");
  expect(html).toContain("The latest daily settlement is missing.");
  expect(html).not.toContain("Refresh Data");

  const log = updateHealth(daily, "projection", true, 3);
  expect(renderHome({ log })).toContain("Refresh Data");
  expect(renderHome({ log: updateHealth(log, "offline", true, 4) })).not.toContain("Refresh Data");
  const resolved = updateHealth(log, "fixtures", false, now.getTime());
  expect(renderHome({ log: resolved }).match(/The club fixtures were refreshed/g)).toHaveLength(1);
});

test("System Status covers missing match controls and fixtures without a weekly hint", () => {
  const log = updateHealth(updateHealth({}, "menu", true, 1), "weekly", true, 2);
  const scheduled = renderHome({ log, matches: [{ ...fixture, status: "scheduled" }] });
  expect(scheduled).toContain("About the accuracy of Challenge");
  expect(scheduled).toContain("About the accuracy of Cup · B");
  expect(scheduled).not.toContain("About the accuracy of System Status");
  expect(scheduled).not.toContain("Refresh Data");

  const hidden = renderHome({ log, availability: null });
  expect(hidden).toContain("Match availability could not be verified.");
  expect(hidden).toContain("The weekly training cycle has not yet been confirmed.");
  expect(hidden).toContain("Refresh Data");
});

test("Cup and match warnings stay available while season details are missing", () => {
  const log = updateHealth(updateHealth({}, "cup", true, 1), "own", true, 2);
  const missing = renderHome({
    status: undefined,
    log,
    availability: null,
    matches: [{ ...fixture, awayScore: 15 }],
  });
  expect(missing).toContain("A Cup bracket result is overdue.");
  expect(missing).toContain("Your match has passed its expected finish");
  const visible = renderHome({ log, availability: null, matches: [] });
  expect(visible).toContain("About the accuracy of Next Cup");
  expect(visible).not.toContain("About the accuracy of System Status");
});

test("a server standings delay offers automatic checking, not a local refresh", () => {
  const log = updateHealth({}, "table", true, 1);
  expect(dataAdvice(log, ["table"])).toMatchObject({ wait: true, refresh: false });
  const html = renderHome({ log });
  expect(html).toContain("About the accuracy of Position");
  expect(html).not.toContain("Refresh Data");
  expect(renderHome({ log: updateHealth(log, "table", false, now.getTime()) })).not.toContain(
    "About the accuracy of Position",
  );
});

test("only recoverable staleness offers a refresh, cleared incidents age out within an hour", () => {
  const at = now.getTime();
  const server = updateHealth({}, "cup", true, at);
  expect(healthDetails(server, at).refresh).toBe(false);
  const failed = updateHealth(server, "fixtures", true, at);
  expect(healthDetails(failed, at).refresh).toBe(true);
  expect(healthDetails(updateHealth(failed, "offline", true, at), at).refresh).toBe(false);
  const cleared = updateHealth(failed, "fixtures", false, at);
  expect(updateHealth(cleared, "fixtures", false, at + 500)).toBe(cleared);
  expect(healthDetails(cleared, at + 3_599_999).resolved).toHaveLength(1);
  expect(healthDetails(cleared, at + 3_600_000).resolved).toHaveLength(0);
});
test("archive presentation restores the actual home team, score direction and owner, with one row per match", () => {
  const result = archivedResult(
    {
      id: "unique",
      seasonMonth: "2026-11",
      competitionType: "league",
      matchDateGmt: "2026-11-30",
      matchTimeGmt: "18:00",
      isHome: false,
      teamName: "A",
      teamScore: 5,
      opponentScore: 10,
      opponentTeamName: "B",
      opponentIsBot: true,
    },
    "club",
  );
  expect(result).toMatchObject({
    homeTeamName: "B",
    homeIsBot: true,
    homeScore: 10,
    awayTeamId: "club",
    awayScore: 5,
    awayIsBot: false,
  });
  expect(
    playedResults(
      [fixture, result, result, { ...result, id: "x", status: "live" }],
      "club",
      "2026-11",
    ),
  ).toEqual([result]);
  expect(playedResults([fixture, result], "unrelated", "2026-12")).toEqual([]);
});
test("the instruction clock remains locked through the last millisecond", () => {
  expect(
    [0, 999, 1000, 14_999, 15_000, 17_000].map((time) => instructionSecondsLeft(15_000, time)),
  ).toEqual([15, 15, 14, 1, 0, 0]);
});

test("rollover signals are scoped to this club and respect the normal recovery period", async () => {
  const { rolloverIssues } = await import("../lib/dashboard-rollover");
  const club = {
    createdAt: "2026-10-01",
    lastProcessedGmtDate: "2026-12-24",
    lastTrainingWeekStart: "2026-12-21",
    lastMonthlyRolloverMonth: "2026-11",
  };
  const at = new Date("2026-12-28T03:00:00Z");
  expect(rolloverIssues(club, new Date("2026-12-28T01:59:59Z"))).toEqual({
    daily: false,
    weekly: false,
    monthly: false,
  });
  expect(rolloverIssues(club, at)).toEqual({ daily: true, weekly: true, monthly: true });
  expect(
    rolloverIssues(
      {
        ...club,
        lastProcessedGmtDate: "2026-12-27",
        lastTrainingWeekStart: "2026-12-28",
        lastMonthlyRolloverMonth: "2026-12",
      },
      at,
    ),
  ).toEqual({ daily: false, weekly: false, monthly: false });
});

test("new season advice covers the old snapshot and ends when rollover is confirmed", async () => {
  const { seasonChangePending } = await import("../lib/dashboard-rollover");
  const club = { createdAt: "2026-10-04", lastMonthlyRolloverMonth: "2026-12" };
  const at = new Date("2027-01-01T00:02:00Z");
  expect(seasonChangePending(club, "2026-12", at)).toBe(true);
  expect(seasonChangePending(club, "2027-01", at)).toBe(true);
  expect(seasonChangePending({ ...club, lastMonthlyRolloverMonth: "2027-01" }, "2027-01", at)).toBe(
    false,
  );
  expect(seasonChangePending({ ...club, createdAt: "2027-01-01" }, "2027-01", at)).toBe(false);
});
test("projected fixtures and automatic checks are marked without encouraging a duplicate request", () => {
  const pending = { ...fixture, status: "scheduled" as const, homeScore: null, awayScore: null };
  const html = renderHome({ matches: [pending], projectedKickoffs: [pending] });
  expect(html).toContain("About the accuracy of Cup · B");
  expect(html).not.toContain("About the accuracy of Position");
  const live = renderHome({ matches: [{ ...pending, status: "live" }] });
  expect(live).not.toContain(">Challenge</dt>");
  expect(live).not.toContain(">Friendlies</dt>");
  const log = updateHealth({}, "syncing", true, 1);
  expect(dataAdvice(log, ["syncing"])).toMatchObject({ wait: true, refresh: false });
  expect(dataAdvice(updateHealth({}, "waiting", true, 1), ["waiting"])).toMatchObject({
    wait: false,
    refresh: true,
  });
});
