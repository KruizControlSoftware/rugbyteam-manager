import { latestTactics, matchCommandsOpen } from "@rugbyteam-manager/schemas/match-tactics";
import { expect, test } from "vite-plus/test";
import { renderWithTooltips } from "./render-with-tooltips";
import {
  applyMatchEvent,
  initialProgress,
  matchClock,
  mergeMatchSnapshot,
  readMatchSnapshot,
  readTacticReceipt,
  displayedTactics,
} from "../lib/live-match";
import { MatchFlowNotification } from "../components/MatchFlowNotification";

const match = {
  id: "fixture",
  competitionType: "cup",
  seasonMonth: "2026-12",
  matchDateGmt: "2026-12-26",
  matchTimeGmt: "19:00",
  homeTeamId: "home",
  homeTeamName: "Home",
  awayTeamId: "away",
  awayTeamName: "Away",
  homeIsBot: true,
  awayIsBot: false,
  homeScore: null,
  awayScore: null,
  status: "scheduled",
} as const;
const kickoff = Date.parse("2026-12-26T19:00:00Z");
const started = kickoff + 8473;
const startedAtIso = new Date(started).toISOString();
const session = {
  match: { ...match, status: "live" },
  status: "live",
  startedAtIso,
  homeTries: 1,
  awayTries: 1,
  eventSequence: 2,
  winners: JSON.stringify(["home", "away", "away"]),
};

function notice(offset: number, finished = false) {
  return renderWithTooltips(
    <MatchFlowNotification
      flow="cup"
      match={match}
      score="0 - 0"
      clock={matchClock(kickoff + offset, kickoff, null, finished)}
      onWatch={() => undefined}
    />,
  );
}

test("cup notice appears five minutes before kick-off, unlocks Watch at ten seconds and disappears on completion", () => {
  expect(notice(-300_001)).toBe("");
  expect(notice(-300_000)).toContain("05:00");
  expect(notice(-10_001)).toContain('disabled=""');
  for (const offset of [-10_001, -10_000, 0]) {
    expect(notice(offset)).toContain("give tactical instructions to your own team");
  }
  expect(notice(-10_000)).toContain("00:10");
  expect(notice(-10_000)).not.toContain('disabled=""');
  expect(notice(0)).toContain("Watch");
  expect(notice(250_000, true)).toBe("");
});

test("the tactical controls close at zero even before the full-time event arrives", () => {
  expect(matchCommandsOpen(null, kickoff, false)).toBe(false);
  expect(matchCommandsOpen(started, started - 1, false)).toBe(false);
  expect(matchCommandsOpen(started, started, false)).toBe(true);
  expect(matchCommandsOpen(started, started + 239_999, false)).toBe(true);
  expect(matchCommandsOpen(started, started + 1, true)).toBe(false);
  for (const elapsed of [240_000, 240_150]) {
    expect(matchClock(started + elapsed, kickoff, started, false).time).toBe("00:00");
    expect(matchCommandsOpen(started, started + elapsed, false)).toBe(false);
  }
});

test("clock switches from scheduled countdown to the actual start and handles delayed and skipped ticks", () => {
  expect(matchClock(kickoff - 1, kickoff, null, false).time).toBe("00:01");
  expect(matchClock(kickoff, kickoff, null, false)).toMatchObject({
    label: "Starting",
    time: "04:00",
  });
  for (const [delta, time] of [
    [0, "04:00"],
    [999, "04:00"],
    [1000, "03:59"],
    [60_000, "03:00"],
    [132_501, "01:48"],
    [239_999, "00:01"],
    [240_000, "00:00"],
  ] as const) {
    expect(matchClock(started + delta, kickoff, started, false).time).toBe(time);
  }
  expect(matchClock(started + 240_000, kickoff, started, true)).toMatchObject({
    time: "00:00",
    visible: false,
    canWatch: false,
  });
});

test("the live viewer accepts the manager's vacancy warning only until full time", () => {
  expect(readMatchSnapshot(session).lineupWarning).toBe(false);
  expect(readMatchSnapshot({ ...session, lineupWarning: true }).lineupWarning).toBe(true);
  expect(
    readMatchSnapshot({ ...session, status: "completed", lineupWarning: true }).lineupWarning,
  ).toBe(false);
});

test("the clock can start before instructions are enabled by the worker", () => {
  const waiting = readMatchSnapshot({ ...session, status: "starting", eventSequence: 0 }).progress;
  expect(waiting).toMatchObject({ started, sequence: -1 });
  expect(applyMatchEvent(waiting, "home", 0, "started", { startedAtIso }).sequence).toBe(0);
  expect(
    mergeMatchSnapshot(waiting, readMatchSnapshot({ ...session, eventSequence: 0 }).progress)
      .sequence,
  ).toBe(0);
});

test("a scheduled snapshot at sequence zero allows the later start event", () => {
  const early = readMatchSnapshot({
    match,
    status: "scheduled",
    startedAtIso: "",
    homeTries: 0,
    awayTries: 0,
    eventSequence: 0,
  }).progress;
  expect(early.started).toBeNull();
  const live = applyMatchEvent(early, "home", 0, "started", JSON.stringify({ startedAtIso }));
  expect(live.started).toBe(started);
});

test("a live snapshot restores the published tries without showing planned tries or reading the unfilled final score", () => {
  const saved = readMatchSnapshot(JSON.stringify(session)).progress;
  expect(saved).toMatchObject({ started, homeScore: 5, awayScore: 5, finished: false });
  expect(saved.tries).toHaveLength(2);
  const updated = applyMatchEvent(saved, "home", 3, "try", {
    teamId: "away",
    homeScore: 5,
    awayScore: 10,
  });
  expect(mergeMatchSnapshot(updated, saved)).toEqual(updated);
  expect(
    applyMatchEvent(updated, "home", 3, "try", { teamId: "away", homeScore: 5, awayScore: 10 }),
  ).toBe(updated);
  expect(updated.tries).toHaveLength(3);
  const final = applyMatchEvent(updated, "home", 4, "completed", { homeScore: 5, awayScore: 10 });
  expect(final.finished).toBe(true);
  expect(mergeMatchSnapshot(final, saved)).toBe(final);
});

test("reconnect fills a gap in commentary and the final record wins over a lagging session", () => {
  const partial = applyMatchEvent(
    initialProgress(),
    "home",
    2,
    "try",
    JSON.stringify({ teamId: "away", homeScore: 5, awayScore: 5 }),
  );
  const synced = mergeMatchSnapshot(partial, readMatchSnapshot(session).progress);
  expect(synced.started).toBe(started);
  expect(synced.tries.map((t) => t.sequence)).toEqual([1, 2]);
  const final = readMatchSnapshot({
    ...session,
    match: { ...match, status: "completed", homeScore: 5, awayScore: 10 },
  }).progress;
  expect(mergeMatchSnapshot(synced, final)).toMatchObject({
    homeScore: 5,
    awayScore: 10,
    finished: true,
  });
});

test("reopening restores explicit On and Off, ignores unknown settings and keeps defaults for untouched switches", () => {
  const { tactics } = readMatchSnapshot(
    JSON.stringify({
      ...session,
      managerStrategy: [
        { switchId: "wideTempo", enabled: true },
        { switchId: "territoryKick", enabled: false },
        { switchId: "unknown", enabled: true },
        { switchId: "benchImpact", enabled: "true" },
      ],
    }),
  );
  expect(displayedTactics(tactics)).toEqual({
    blitzDefense: false,
    territoryKick: false,
    wideTempo: true,
    pickAndGo: true,
    jackalContest: false,
    benchImpact: false,
  });
  const legacy = readMatchSnapshot(session);
  expect(legacy.tactics).toEqual([]);
  expect(displayedTactics(legacy.tactics).territoryKick).toBe(true);
});

function setting(ms: number, enabled: boolean) {
  return {
    switchId: "wideTempo" as const,
    enabled,
    version: String(ms).padStart(13, "0") + "-" + "a".repeat(32),
  };
}

test("only saved switches appear, receipts survive delayed snapshots and yield to newer edits", () => {
  const earlier = setting(10, true);
  const request = { accepted: true, commandId: "save", tactic: setting(20, false) };
  const saved = readTacticReceipt(JSON.stringify(request), "save", "wideTempo");
  expect(displayedTactics([earlier]).wideTempo).toBe(true);
  const confirmed = latestTactics([earlier], [saved]);
  const stale = latestTactics(confirmed, [earlier]);
  expect(displayedTactics(stale).wideTempo).toBe(false);
  expect(displayedTactics(latestTactics(stale, [setting(30, true)])).wideTempo).toBe(true);
  expect(() => readTacticReceipt(request, "other", "wideTempo")).toThrow();
  expect(() => readTacticReceipt(request, "save", "pickAndGo")).toThrow();
});
