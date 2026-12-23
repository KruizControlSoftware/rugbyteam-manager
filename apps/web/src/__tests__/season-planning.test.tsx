import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vite-plus/test";
import { VirtualPlayerSchema } from "@rugbyteam-manager/schemas";
import {
  kickoffChangeDate,
  kickoffOptions,
  localClock,
  matchInstant,
  seasonWeek,
} from "../lib/local-time";
import { orderedRoster, starterIds } from "../lib/roster";
import { hasSeasonResults, SeasonReviewModal } from "../components/SeasonReviewModal";
import { WeeklyTrainingScheduler } from "../components/WeeklyTrainingScheduler";
import { TooltipProvider } from "../components/ui/tooltip";
import { SquadRosterTable } from "../components/SquadRosterTable";

test("no season dialog flashes before a manager has a prior result", () => {
  expect(
    renderToStaticMarkup(
      <SeasonReviewModal
        currentMonth="2026-12"
        previousLeagueLevel={1}
        managerProfileId="me"
        onClose={() => undefined}
        onEnterNewSeason={() => undefined}
      />,
    ),
  ).toBe("");
  expect(hasSeasonResults([], "me")).toBe(false);
  expect(
    hasSeasonResults(
      [
        { teamId: "other", played: 1 },
        { teamId: "me", played: 0 },
      ],
      "me",
    ),
  ).toBe(false);
  expect(hasSeasonResults([{ teamId: "me", played: 1 }], "me")).toBe(true);
});

test("calendar weeks reset each month and advance on Mondays", () => {
  expect(
    ["01", "06", "07", "23", "28"].map((day) => seasonWeek(matchInstant("2026-12-" + day))),
  ).toEqual([1, 1, 2, 4, 5]);
  expect(seasonWeek(matchInstant("2027-01-01"))).toBe(1);
});

test("the planner displays the calendar week independently of the stored schedule key", () => {
  const html = renderToStaticMarkup(
    <TooltipProvider>
      <WeeklyTrainingScheduler
        currentWeek={1}
        displayWeek={4}
        managerProfileId="me"
        players={[]}
        trainingOptions={[]}
        scheduleEntries={[]}
        onRefresh={() => undefined}
      />
    </TooltipProvider>,
  );
  expect(html).toContain("Week 4");
  expect(html).toContain("Fri (D5)");
  expect(html).not.toMatch(/Sat \(D6\)|Sun \(D7\)/);
});

test("clock display uses the fixture date for daylight saving and respects fractional offsets", () => {
  const date = matchInstant("2026-12-23", "23:00");
  expect(localClock(date, "Europe/Amsterdam")).toBe("00:00");
  expect(localClock(matchInstant("2026-06-23", "23:00"), "Europe/Amsterdam")).toBe("01:00");
  expect(localClock(date, "Asia/Kolkata")).toBe("04:30");
  expect(kickoffOptions("2026-12-23").at(-1)?.value).toBe("23:00");
  expect(kickoffChangeDate(matchInstant("2026-12-26"))).toBe("2026-12-28");
  expect(kickoffChangeDate(matchInstant("2026-12-27"))).toBe("2027-01-04");
});

function player(
  name: string,
  templatePosition: number,
  status = "active",
  lineupSlot: number | null = null,
) {
  return VirtualPlayerSchema.parse({
    name,
    id: name,
    templatePosition,
    templateApplied: true,
    status,
    lineupSlot,
  });
}
test("a new roster orders by template then custom, keeps youth last, and respects a saved lineup", () => {
  const starters = Array.from({ length: 15 }, (_, i) => player("Starter" + i, 15 - i));
  const replacement = player("Bench", 1);
  const squad = [
    ...starters,
    player("Youth", 1, "youth"),
    { ...player("Manual", 1), templateApplied: false },
    replacement,
  ];
  const sorted = orderedRoster(squad);
  expect(sorted.slice(0, 3).map((p) => p.templatePosition)).toEqual([1, 1, 2]);
  expect(sorted.slice(-2).map((p) => p.name)).toEqual(["Manual", "Youth"]);
  expect(starterIds(squad).has(replacement.id)).toBe(false);
  expect(
    orderedRoster([player("Bench", 1, "active", 16), player("Starter", 15, "active", 2)])[0]?.name,
  ).toBe("Starter");
});

test("the roster has a help control, loyalty label and accessible synergy buttons", () => {
  const html = renderToStaticMarkup(
    <TooltipProvider>
      <SquadRosterTable
        players={[player("Test", 1), player("Bench", 2, "active", 16), player("Youth", 1, "youth")]}
        asOfDescription="Fixture details"
      />
    </TooltipProvider>,
  );
  expect(html).toContain("About the squad roster");
  expect(html).toContain("Speciality");
  expect(html).toContain("Loyalty");
  expect(html).toContain("View synergy for Test");
  expect(html).not.toMatch(/Manager Rapport|50\/100|Club Squad Roster \(|>Status</);
  for (const color of ["green", "blue", "orange"]) {
    expect(html).toContain("text-" + color + "-400");
  }
});
