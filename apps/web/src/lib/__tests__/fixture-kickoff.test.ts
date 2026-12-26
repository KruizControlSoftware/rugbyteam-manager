import { expect, test } from "vite-plus/test";
import type { ScheduledMatchFixture } from "@rugbyteam-manager/schemas";
import { projectPendingKickoff } from "../fixture-kickoff";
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
