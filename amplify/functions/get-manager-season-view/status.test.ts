import { expect, test } from "vite-plus/test";
import { competitionStatus } from "./status";
import { buildLeagueStandings } from "../shared/championship";

const month = "2026-12",
  now = new Date("2026-12-27T18:12:00Z");
const teams = Array.from({ length: 11 }, (_, i) => ({
  id: "T" + i,
  name: "Team " + i,
  isBot: i !== 0,
}));
const league = {
  id: "game",
  competitionType: "league",
  homeTeamId: "T0",
  awayTeamId: "T1",
  homeTeamName: "Team 0",
  awayTeamName: "Team 1",
  homeScore: 10,
  awayScore: 5,
  status: "completed",
  matchDateGmt: "2026-12-27",
  matchTimeGmt: "18:00",
};
test("pending games are counted separately from the last verified Championship change", () => {
  const table = buildLeagueStandings(month, 1, teams, [league]);
  const pending = { ...league, id: "missing", status: "live", homeTeamId: "T3", awayTeamId: "T4" };
  const first = competitionStatus(
    month,
    1,
    "T0",
    teams,
    [league, pending],
    [],
    [league],
    table,
    null,
    now,
  );
  expect(first.today.league).toEqual({ expected: 2, received: 1 });
  expect(first).toMatchObject({ delayedLeague: true, delayedOwn: false });
  const waiting = competitionStatus(month, 1, "T0", teams, [league], [], [league], [], null, now);
  expect(waiting.standingsPending).toBe(true);
  expect(waiting.championshipMovement).toBeNull();
  const finished = competitionStatus(
    month,
    1,
    "T0",
    teams,
    [league],
    [],
    [league],
    table,
    null,
    now,
  );
  expect(first.championshipMovement).toBe(finished.championshipMovement);
  expect(finished.championshipMovement).toBe(
    buildLeagueStandings(month, 1, teams, []).findIndex((r) => r.teamId === "T0"),
  );
  expect(finished.nextCheckAt).toBeNull();
});
test("current position is measured against results registered before our latest kick-off", () => {
  const prior = { ...league, id: "prior", matchDateGmt: "2026-12-26" };
  const morning = {
    ...league,
    id: "morning",
    homeScore: 15,
    awayScore: 0,
    homeTeamId: "T3",
    awayTeamId: "T4",
    matchTimeGmt: "10:00",
    updatedAt: "2026-12-27T10:04:00Z",
  };
  const last = {
    ...league,
    homeTeamId: "T2",
    awayTeamId: "T0",
    homeScore: 15,
    awayScore: 0,
    liveStartedAtIso: "2026-12-27T18:02:00Z",
    updatedAt: "2026-12-27T18:06:00Z",
  };
  // One earlier kick-off finished during our match. A third match ended later.
  const overlapping = {
    ...morning,
    id: "overlap",
    homeTeamId: "T5",
    awayTeamId: "T6",
    matchTimeGmt: "17:59",
    updatedAt: "2026-12-27T18:03:00Z",
  };
  const late = {
    ...morning,
    id: "late",
    homeTeamId: "T7",
    awayTeamId: "T8",
    matchTimeGmt: "18:07",
    updatedAt: "2026-12-27T18:11:00Z",
  };
  const matches = [late, last, morning, prior, overlapping];
  const table = buildLeagueStandings(month, 1, teams, matches);
  const position = (scored: typeof matches) =>
    buildLeagueStandings(month, 1, teams, scored).findIndex((row) => row.teamId === "T0");
  const expected = position([prior, morning]) - position(matches);
  expect(position([prior, morning, overlapping])).not.toBe(position([prior, morning]));
  expect(position(matches)).not.toBe(position(matches.slice(1)));
  for (const games of [matches, [...matches].reverse()]) {
    const status = competitionStatus(
      month,
      1,
      "T0",
      teams,
      games,
      [],
      [prior, last],
      table,
      null,
      now,
    );
    expect(status.championshipMovement).toBe(expected);
  }
  expect(
    competitionStatus(month, 1, "T10", teams, matches, [], [], table, null, now)
      .championshipMovement,
  ).toBeNull();
});

test("day and week boundaries, next draw and Cup ties never produce premature completion", () => {
  const semi = { ...league, competitionType: "cup", cupRound: 3 };
  const second = { ...semi, id: "another", matchDateGmt: "2026-12-26" };
  const friendly = { ...league, competitionType: "friendly", matchDateGmt: "2026-12-20" };
  const result = competitionStatus(
    month,
    1,
    "T0",
    teams,
    [],
    [semi, second],
    [friendly],
    [],
    null,
    now,
  );
  expect(result.today.cup).toEqual({ expected: 1, received: 1 });
  expect(result.week.cup.received).toBe(2);
  expect(result.season.cup).toEqual({ expected: 3, received: 2 });
  expect(result.drawPending).toBe(true);
  expect(result.season.friendly.received).toBe(1);
  expect(result.week.friendly.received).toBe(0);
  const tied = competitionStatus(
    month,
    1,
    "T0",
    teams,
    [],
    [semi, { ...second, awayScore: 10 }],
    [],
    [],
    null,
    now,
  );
  expect(tied.drawPending).toBe(false);
  expect(tied.delayedCup).toBe(true);
  expect(tied.season.cup.received).toBe(1);
});
