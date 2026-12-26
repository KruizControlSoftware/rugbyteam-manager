import { expect, test } from "vite-plus/test";
import { MatchTimeGmtSchema, ScheduledMatchFixtureSchema } from "../src/season.ts";

test("the schedule accepts real ad hoc start minutes without relaxing competition or preferred times", () => {
  const match = {
    seasonMonth: "2026-12",
    matchDateGmt: "2026-12-31",
    matchTimeGmt: "17:36",
    homeTeamId: "home",
    homeTeamName: "Home",
    homeIsBot: false,
    awayTeamId: "away",
    awayTeamName: "Away",
    awayIsBot: false,
    homeScore: 5,
    awayScore: 10,
    status: "completed",
  };
  for (const competitionType of ["friendly", "challenge", "league", "cup"]) {
    const row = { ...match, competitionType };
    expect(ScheduledMatchFixtureSchema.safeParse(row).success).toBe(
      competitionType === "friendly" || competitionType === "challenge",
    );
    expect(ScheduledMatchFixtureSchema.safeParse({ ...row, matchTimeGmt: "17:00" }).success).toBe(
      true,
    );
    expect(ScheduledMatchFixtureSchema.safeParse({ ...row, matchTimeGmt: "17:67" }).success).toBe(
      false,
    );
  }
  expect(MatchTimeGmtSchema.safeParse(match.matchTimeGmt).success).toBe(false);
});
