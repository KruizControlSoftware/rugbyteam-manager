import { expect, test } from "vite-plus/test";
import type { ScheduledMatchFixture } from "@rugbyteam-manager/schemas";
import { fixtureFromClaim, projectPendingKickoff } from "../fixture-kickoff";
import { initialProgress, matchClock } from "../live-match";
import { localClock, matchInstant } from "../local-time";

const monday: ScheduledMatchFixture = {
  status: "scheduled",
  seasonMonth: "2026-12",
  competitionType: "league",
  matchDateGmt: "2026-12-28",
  matchTimeGmt: "19:00",
  homeTeamId: "host",
  homeTeamName: "Hosts",
  homeIsBot: true,
  homeScore: null,
  awayTeamId: "mine",
  awayTeamName: "Visitors",
  awayIsBot: false,
  awayScore: null,
};

function project(match: ScheduledMatchFixture) {
  return projectPendingKickoff(match, "mine", "18:00", "2026-12-28");
}

test("a bot host uses the visiting club's new time starting on the effective Monday", () => {
  const match = project(monday);
  expect(localClock(matchInstant(match.matchDateGmt, match.matchTimeGmt), "Europe/Amsterdam")).toBe(
    "19:00",
  );
  expect(monday.matchTimeGmt).toBe("19:00");
  expect(
    project({ ...monday, matchDateGmt: "2026-12-29", competitionType: "cup" }).matchTimeGmt,
  ).toBe("18:00");
  expect(
    project({ ...monday, homeTeamId: "mine", awayTeamId: "visitor", homeIsBot: false })
      .matchTimeGmt,
  ).toBe("18:00");
  expect(projectPendingKickoff(monday, "mine", null, null)).toBe(monday);
  expect(projectPendingKickoff(monday, "mine", "16:00", "2026-12-28").matchTimeGmt).toBe("16:00");
});

test("only eligible fixtures change, even while the manager has a pending preference", () => {
  const excluded: Array<Partial<ScheduledMatchFixture>> = [
    { matchDateGmt: "2026-12-27" },
    { homeIsBot: false },
    { awayTeamId: "someone-else" },
    { status: "live" },
    { status: "completed" },
    { competitionType: "friendly" },
    { competitionType: "challenge" },
  ];
  for (const fields of excluded) {
    const match = { ...monday, ...fields };
    expect(project(match)).toBe(match);
  }
});

const home = { id: "mine", teamName: "Hosts" };
const liveClaim = {
  matchId: "confirmed",
  opponentTeamId: "away",
  teamName: "Visitors",
  slot: 2,
  liveStartedAtIso: "2026-12-27T15:36:47.321Z",
};

test.each(["friendly", "challenge"] as const)(
  "%s shows the admitted local minute and resumes the clock from the exact start",
  (mode) => {
    const match = fixtureFromClaim(mode, home, liveClaim);
    expect(match).toMatchObject({
      id: liveClaim.matchId,
      awayTeamId: liveClaim.opponentTeamId,
      competitionType: mode,
      matchDateGmt: "2026-12-27",
      matchTimeGmt: "15:36",
      liveStartedAtIso: liveClaim.liveStartedAtIso,
    });
    const kick = matchInstant(match.matchDateGmt, match.matchTimeGmt);
    expect(localClock(kick, "Europe/Amsterdam")).toBe("16:36");
    const { started } = initialProgress(match.liveStartedAtIso);
    const reopened = Date.parse("2026-12-27T15:38:17.321Z");
    expect(matchClock(reopened, kick.getTime(), started, false).time).toBe("02:30");
    expect(match.initiatorFriendlySlot).toBe(mode === "friendly" ? 2 : undefined);
    expect(match.initiatorFriendlyWeek).toBe(mode === "friendly" ? "2026-12-21" : undefined);
  },
);

test("a Friendly recovered after a Sunday month end keeps the original week and season", () => {
  const match = fixtureFromClaim("friendly", home, {
    ...liveClaim,
    liveStartedAtIso: "2027-01-31T23:59:49.456Z",
  });
  expect(match).toMatchObject({
    matchDateGmt: "2027-01-31",
    matchTimeGmt: "23:59",
    seasonMonth: "2027-01",
    initiatorFriendlyWeek: "2027-01-25",
  });
  const kick = matchInstant(match.matchDateGmt, match.matchTimeGmt);
  expect(localClock(kick, "Europe/Amsterdam")).toBe("00:59");
});

test.each([undefined, "invalid", "2026-12-27T15:36:47"])(
  "an unconfirmed kick-off (%s) requires a refresh instead of guessing the time",
  (liveStartedAtIso) => {
    expect(() => fixtureFromClaim("challenge", home, { ...liveClaim, liveStartedAtIso })).toThrow(
      "Please reload",
    );
  },
);
