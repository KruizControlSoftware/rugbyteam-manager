import { projectDailyDisplay, VirtualPlayerSchema } from "@rugbyteam-manager/schemas";
import { expect, test } from "vite-plus/test";
import {
  projectionMatches,
  readDailyStatus,
  rememberPlayedFixtures,
  updateMatchDay,
} from "../projection-matches";

const day = "2026-12-27";
const empty = updateMatchDay(undefined, day, readDailyStatus([]));
const friendly = {
  competitionType: "friendly",
  matchDateGmt: day,
  homeTeamId: "club",
  awayTeamId: "opponent",
  status: "live",
} as const;
const challenge = {
  ...friendly,
  competitionType: "challenge",
  homeTeamId: "opponent",
  awayTeamId: "club",
} as const;

const players = [
  ...Array.from({ length: 25 }, (_, index) =>
    VirtualPlayerSchema.parse({
      id: "player-" + index,
      name: "Player " + index,
      lineupSlot: index + 1,
      energy: 30,
    }),
  ),
  VirtualPlayerSchema.parse({ name: "Academy", id: "youth", status: "youth", energy: 30 }),
];
function project(todayMatches: ReturnType<typeof projectionMatches>, at: string, settled = false) {
  return projectDailyDisplay({
    players,
    playerMetadata: [],
    teamSkills: {
      scrumCohesion: 40,
      lineoutSynchronisation: 40,
      halfbackLink: 40,
      defensiveLineChemistry: 40,
      setPieceRoutines: 40,
      phasePlayStructure: 40,
    },
    lastTrainedSkills: {},
    currentWeek: 1,
    trainingOptions: [],
    scheduleEntries: [],
    todayMatches,
    lastProcessedGmtDate: settled ? day : undefined,
    now: new Date(day + "T" + at + "Z"),
  });
}

test.each(["15:59:59", "16:00:00", "23:59:59"])(
  "a new match removes only the A-side rest bonus at %s GMT",
  (at) => {
    const rest = project(projectionMatches("club", day, [], null, empty), at);
    expect(rest.players.every((p) => p.energy === 48)).toBe(true);
    for (const match of [friendly, challenge]) {
      for (const status of ["scheduled", "live", "completed"] as const) {
        const state = projectionMatches("club", day, [{ ...match, status }], null, empty);
        const result = project(state, at);
        expect(result.players.slice(0, 25).map((p) => p.energy)).toEqual(Array(25).fill(42));
        expect(result.players[25].energy).toBe(48);
        expect(result.matchPlayed).toBe(status === "completed");
      }
    }
    expect(players.every((p) => p.energy === 30)).toBe(true);
  },
);

test("a confirmed claim takes effect before either fixture index sees it", () => {
  for (const match of [friendly, { ...friendly, competitionType: "challenge" }]) {
    const state = projectionMatches("club", day, [], match, empty);
    expect(project(state, "08:00:00").players[0].energy).toBe(42);
    expect(projectionMatches("club", day, [match], match, empty)).toEqual([{ status: "live" }]);
  }
});

test("other clubs, past and future fixtures, old claims and yesterday's answers are ignored", () => {
  const past = { ...friendly, matchDateGmt: "2026-12-26" };
  const tomorrow = { ...challenge, matchDateGmt: "2026-12-28" };
  const other = { ...friendly, homeTeamId: "other" };
  const yesterday = updateMatchDay(undefined, past.matchDateGmt, "completed");
  const state = projectionMatches("club", day, [past, other, tomorrow], past, yesterday);
  expect(state).toEqual([]);
  expect(project(state, "00:00:00").players[0].energy).toBe(48);
  expect(projectionMatches("club", tomorrow.matchDateGmt, [tomorrow], null, empty)).toEqual([
    { status: "live" },
  ]);
});

test("a season result and a newer match still give just one match-day deduction", () => {
  const finished = { ...challenge, status: "completed" as const };
  for (const rows of [
    [finished, friendly],
    [friendly, finished],
  ]) {
    const state = projectionMatches(
      "club",
      day,
      rows,
      friendly,
      updateMatchDay(empty, day, "scheduled"),
    );
    expect(state).toEqual([{ status: "completed" }]);
    expect(project(state, "17:00:00").players[0].energy).toBe(42);
  }
});

test("a fresh daily lookup covers a missing schedule entry, including JSON responses", () => {
  const statuses = [{ status: "live" }, { status: "completed" }, { status: "scheduled" }];
  for (const data of [statuses, JSON.stringify(statuses)]) {
    const checked = updateMatchDay(empty, day, readDailyStatus(data));
    expect(projectionMatches("club", day, [], null, checked)).toEqual([{ status: "completed" }]);
  }
  expect(() => readDailyStatus([{ status: "invalid" }])).toThrow();
});

test("closing the live viewer and a delayed empty response cannot re-award rest", () => {
  const live = updateMatchDay(empty, day, "live");
  const finished = updateMatchDay(live, day, "completed");
  for (const known of [live, finished]) {
    const late = updateMatchDay(known, day, readDailyStatus([]));
    expect(projectionMatches("club", day, [], null, late)).toEqual([{ status: known.status }]);
    expect(updateMatchDay(late, "2026-12-28").status).toBeUndefined();
  }
  expect(updateMatchDay(updateMatchDay(empty, day, "scheduled"), day).status).toBeUndefined();
});

test("nothing is deducted twice after persisted settlement", () => {
  const state = projectionMatches("club", day, [challenge], null, empty);
  const result = project(state, "18:00:00", true);
  expect(result.isProjected).toBe(false);
  expect(result.players.map((p) => p.energy)).toEqual(players.map((p) => p.energy));
});

test("a later empty schedule and an empty daily lookup cannot erase confirmed play", () => {
  for (const status of ["live", "completed"] as const) {
    const confirmed = rememberPlayedFixtures(empty, "club", day, [{ ...challenge, status }]);
    const missing = rememberPlayedFixtures(confirmed, "club", day, []);
    const delayed = updateMatchDay(missing, day, readDailyStatus([]));
    const state = projectionMatches("club", day, [], null, delayed);
    expect(project(state, "18:00:00").players[0].energy).toBe(42);
    expect(project(state, "18:00:00").matchPlayed).toBe(status === "completed");
  }
});

test("a withdrawn schedule entry does not count as confirmed play", () => {
  const scheduled = rememberPlayedFixtures(empty, "club", day, [
    { ...friendly, status: "scheduled" },
  ]);
  expect(projectionMatches("club", day, [], null, scheduled)).toEqual([]);
});

test("a callback from before midnight cannot replace the next day's match state", () => {
  const today = updateMatchDay(empty, "2026-12-28", "live");
  expect(rememberPlayedFixtures(today, "club", day, [challenge])).toBe(today);
  expect(updateMatchDay(today, day, "completed")).toBe(today);
});
