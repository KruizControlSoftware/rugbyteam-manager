import { expect, test } from "vite-plus/test";
import { standingsRefreshDelay } from "../season-view";

const result = {
  id: "game",
  competitionType: "league",
  status: "completed",
  homeTeamId: "home",
  awayTeamId: "away",
  division: 1,
};
const row = { teamId: "away", played: 1, rank: 1 };
test("an open table catches up to full time when the fixture or standings trail the event", () => {
  expect(standingsRefreshDelay([{ ...result, status: "live" }], [], "away", 1, "game", 0)).toBe(
    400,
  );
  expect(standingsRefreshDelay([result], [], "away", 1, undefined, 1)).toBe(800);
  expect(standingsRefreshDelay([result], [row], "away", 1, "game", 2)).toBeUndefined();
  expect(
    standingsRefreshDelay([result], [row, { ...row, teamId: "home" }], "away", 1, "game", 2),
  ).toBeGreaterThan(0);
  expect(standingsRefreshDelay([result], [], "away", 1, "game", 8)).toBeUndefined();
});
test("no polling for other divisions, clubs, Cup, ad hoc or scheduled fixtures", () => {
  for (const data of [
    { competitionType: "cup" },
    { competitionType: "challenge" },
    { competitionType: "friendly" },
    { division: 2 },
    { awayTeamId: "other" },
    { status: "scheduled" },
  ]) {
    expect(
      standingsRefreshDelay([{ ...result, ...data }], [], "away", 1, undefined, 0),
    ).toBeUndefined();
  }
});
