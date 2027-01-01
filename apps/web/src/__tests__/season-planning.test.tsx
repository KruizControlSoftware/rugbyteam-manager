import { DashboardSaveProvider } from "../components/DashboardRefresh";
import { renderWithTooltips } from "./render-with-tooltips";
import { expect, test } from "vite-plus/test";
import {
  getAttunementLabel,
  PRIORITY_ATTRIBUTE_KEYS,
  VirtualPlayerSchema,
} from "@rugbyteam-manager/schemas";
import {
  kickoffChangeDate,
  kickoffOptions,
  localClock,
  matchInstant,
  seasonWeek,
} from "../lib/local-time";
import {
  orderedRoster,
  playerAttributePriority,
  rosterAttributes,
  rosterCategories,
  rosterGroup,
  rosterPosition,
  rosterPositionLabel,
  rosterPositionOrder,
  rosterPositions,
  starterIds,
  synergyTeammates,
  usesSynergyColor,
} from "../lib/roster";
import { hasSeasonResults, SeasonReviewModal } from "../components/SeasonReviewModal";
import { WeeklyTrainingScheduler } from "../components/WeeklyTrainingScheduler";
import { TooltipProvider } from "../components/ui/tooltip";
import { SquadRosterTable } from "../components/SquadRosterTable";
import {
  PriorityLabel,
  RatingBadge,
  RatingValue,
  playerRatingStyle,
  ratingColor,
} from "../components/ui/rating";

test("no season dialog flashes before a manager has a prior result", () => {
  expect(
    renderWithTooltips(
      <SeasonReviewModal
        currentMonth="2026-12"
        previousDivision={1}
        currentDivision={1}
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
  const html = renderWithTooltips(
    <TooltipProvider>
      <DashboardSaveProvider>
        <WeeklyTrainingScheduler
          trainingRevision="initial"
          currentWeek={1}
          displayWeek={4}
          now={new Date("2026-12-23T12:00:00Z")}
          processedDate="2026-12-22"
          managerProfileId="me"
          players={[]}
          trainingOptions={[]}
          scheduleEntries={[]}
          onRefresh={() => undefined}
        />
      </DashboardSaveProvider>
    </TooltipProvider>,
  );
  expect(html).toContain("Week 4");
  for (const name of [
    "Monday (28th)",
    "Tuesday (29th)",
    "Wednesday (23rd)",
    "Thursday (24th)",
    "Friday (25th)",
  ]) {
    expect(html).toContain(">" + name + "</h3>");
  }
  expect(html).not.toMatch(/Saturday|Sunday|League Match|Team Chemistry/);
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
  const html = renderWithTooltips(
    <TooltipProvider>
      <SquadRosterTable
        players={[
          player("Test", 1, "active", 1),
          player("Bench", 2, "active", 16),
          player("Youth", 1, "youth"),
        ]}
      />
    </TooltipProvider>,
  );
  expect(html).toContain("Club Roster");
  for (const label of ["Physical", "Technical", "Mental"]) {
    expect(html).toContain(`>${label}</button>`);
  }
  expect(html).toContain("overflow-x-auto");
  expect(html).toContain("min-w-max whitespace-nowrap");
  const sortIndicators = html.match(/<span[^>]*>⇅<\/span>/g) ?? [];
  expect(sortIndicators.length).toBeGreaterThan(0);
  for (const indicator of sortIndicators) {
    expect(indicator).toContain("w-3 shrink-0");
  }
  expect(html).not.toContain("<article");
  expect(html.match(/<tbody[^>]*>(.*?)<\/tbody>/s)?.[1]?.match(/<tr /g)).toHaveLength(3);
  expect(html).toContain("About the club roster");
  expect(html).not.toMatch(/Club Squad Roster|Dynamic &amp; Points|Train Pts|Training points/);
  expect(html).toContain("size-3.5!");
  expect(html).toContain("Filter by speciality");
  expect(html).toContain("Filter by position");
  expect(html).not.toContain("Search player name");
  expect(html).not.toMatch(/rounded-full border px-2/);
  expect(html).toContain("Speciality");
  expect(html).toContain("Loyalty");
  expect(html).toContain(">Lacking</span>");
  expect(html).toContain("View synergy for Test");
  const name = html.match(/<button[^>]*\bno-underline\b[^>]*>.*?<\/button>/s)?.[0];
  expect(name).toContain(">Test</span>");
  expect(name).toContain('data-slot="tooltip-trigger"');
  expect(name).toContain("quality-stars");
  expect(name).toMatch(/aria-label="Player Quality [1-5] of 5 stars"/);
  expect(name).not.toContain("data-player-preview");
  expect(html).not.toMatch(/Manager Rapport|50\/100|Club Squad Roster \(|>Status</);
  for (const color of ["green", "blue", "orange"]) {
    expect(html).toContain("text-" + color + "-400");
  }
});

test.each([
  ...(["constitution", "energy", "morale"] as const).flatMap((key) => [
    [key, 0, 30, "Poor", "text-rose-200"] as const,
    [key, 31, 59, "Lacking", "text-amber-200"] as const,
    [key, 60, 74, "Good", "text-sky-100"] as const,
    [key, 75, 100, "Excellent", "text-emerald-200"] as const,
  ]),
  ["aggression", 0, 25, "Passive", "text-rose-200"],
  ["aggression", 26, 50, "Uninspired", "text-amber-200"],
  ["aggression", 51, 80, "Good", "text-sky-100"],
  ["aggression", 81, 100, "Hot-headed", "text-emerald-200"],
] as const)(
  "%s ratings from %i to %i match across numbers, labels and bars",
  (attribute, min, max, label, color) => {
    for (const value of [min, max]) {
      const suffix = attribute === "energy" ? "%" : "";
      const props = { player: player("Lock", 4), value, attribute, suffix };
      const number = renderWithTooltips(
        <TooltipProvider>
          <RatingValue {...props} />
        </TooltipProvider>,
      );
      const badge = renderWithTooltips(<RatingBadge value={value} attribute={attribute} />);
      expect(number).toContain('data-slot="tooltip-trigger"');
      expect(number).toContain(`aria-label="${value}${suffix}, ${label}"`);
      expect(number).not.toContain("title=");
      const preview = renderWithTooltips(<RatingValue {...props} inTooltip />);
      expect(preview).toContain(`class="${color}">${label}</span>`);
      if (attribute === "aggression") {
        expect(preview).toContain(`>${value}</span>`);
      } else {
        expect(preview).not.toContain(`>${value}${suffix}</span>`);
      }
      expect(preview).not.toMatch(/tooltip-trigger|title=|Crucial|Important|Niche/);
      expect(badge).toContain(`>${label}</span>`);
      expect(number).toContain(color);
      expect(badge).toContain(color);
      expect(playerRatingStyle(player("Lock", 4), attribute, value)).toBe(color);
      if (attribute !== "aggression") {
        expect(getAttunementLabel(value)).toBe(label);
        expect(ratingColor(value)).toBe(color);
      }
    }
  },
);

test("roster priority uses the applied template, independent of lineup and player status", () => {
  const lock = player("Lock", 4, "active", 15);
  expect(playerAttributePriority(lock, "agility")).toBe(0);
  expect(playerAttributePriority(lock, "speed")).toBe(1);
  expect(playerAttributePriority(lock, "vision")).toBe(2);
  expect(playerAttributePriority(lock, "strength")).toBe(3);
  expect(playerAttributePriority(player("Fullback", 15, "youth"), "strength")).toBe(1);
  const manual = { ...lock, templateApplied: false };
  const unassigned = { ...lock, templatePosition: null };
  for (const key of PRIORITY_ATTRIBUTE_KEYS) {
    expect(playerAttributePriority(manual, key)).toBe(1);
    expect(playerAttributePriority(unassigned, key)).toBe(1);
  }
  for (const key of ["constitution", "aggression", "energy", "morale"] as const) {
    expect(playerAttributePriority(lock, key)).toBeUndefined();
    expect(playerAttributePriority(manual, key)).toBeUndefined();
    expect(playerAttributePriority(unassigned, key)).toBeUndefined();
  }
});

test.each([
  [0, 30, "text-rose-200", "text-rose-300"],
  [31, 59, "text-amber-200", "text-amber-300"],
  [60, 74, "text-sky-200", "text-sky-300"],
  [75, 100, "text-emerald-200", "text-emerald-300"],
] as const)("roster star colours and emphasis for %i through %i", (low, high, oneStar, primary) => {
  for (const value of [low, high]) {
    const styles = ["text-neutral-400", oneStar, primary, primary];
    for (const priority of [0, 1, 2, 3] as const) {
      const attribute = (["agility", "speed", "vision", "strength"] as const)[priority];
      const lock = player("Lock", 4);
      const html = renderWithTooltips(
        <TooltipProvider>
          <RatingValue value={value} attribute={attribute} player={lock} />
        </TooltipProvider>,
      );
      expect(playerRatingStyle(lock, attribute, value)).toBe(
        styles[priority] + (priority === 3 ? " font-bold underline" : ""),
      );
      expect(html).toContain(styles[priority]);
      expect(html.includes("font-bold")).toBe(priority === 3);
      expect(html.includes("underline")).toBe(priority === 3);
      expect(html).toContain(`>${value}</span>`);
    }
    const lock = player("Lock", 4);
    for (const custom of [
      { ...lock, templateApplied: false },
      { ...lock, templatePosition: null },
    ]) {
      for (const key of PRIORITY_ATTRIBUTE_KEYS) {
        expect(playerRatingStyle(custom, key, value)).toBe(oneStar);
      }
    }
  }
});

test.each([
  ["strength", "Crucial", "text-red-400"],
  ["vision", "Important", "text-orange-400"],
  ["speed", "Niche", "text-yellow-400"],
] as const)(
  "standalone and preview %s ratings include the same template priority",
  (attribute, label, color) => {
    const lock = player("Lock", 4);
    const heading = renderWithTooltips(
      <PriorityLabel columnWide priority={playerAttributePriority(lock, attribute)} />,
    );
    expect(heading).toContain(`${color}">All ${label}</span>`);
    const rating = <RatingValue player={lock} attribute={attribute} value={50} />;
    const cell = renderWithTooltips(<TooltipProvider>{rating}</TooltipProvider>);
    expect(cell).toContain(`aria-label="50, Lacking, ${label}"`);
    expect(cell).not.toContain("title=");
    const preview = renderWithTooltips(
      <RatingValue player={lock} attribute={attribute} value={50} inTooltip />,
    );
    expect(preview).toContain(`${color}">${label}</span>`);
    expect(preview).toContain('aria-description="Lacking"');
    expect(preview).toContain(">50</span>");
    expect(preview).not.toMatch(/[★☆]/);
  },
);

test("custom attributes show Niche while unstarred and independent values have no priority", () => {
  const lock = player("Lock", 4);
  for (const attribute of ["agility", "constitution", "aggression", "energy", "morale"] as const) {
    expect(
      renderWithTooltips(
        <PriorityLabel columnWide priority={playerAttributePriority(lock, attribute)} />,
      ),
    ).toBe("");
    const html = renderWithTooltips(
      <RatingValue player={lock} attribute={attribute} value={50} inTooltip />,
    );
    expect(html).not.toMatch(/Crucial|Important|Niche/);
  }
  for (const custom of [
    { ...lock, templateApplied: false },
    { ...lock, templatePosition: null },
  ]) {
    const html = renderWithTooltips(
      <RatingValue player={custom} attribute="agility" value={50} inTooltip />,
    );
    expect(html).toContain('text-yellow-400">Niche</span>');
  }
});

test("the roster ends mental skills with energy and morale and omits training points everywhere", () => {
  expect(rosterCategories).toEqual(["ALL", "Core Physical", "Technical Skill", "Mental Skill"]);
  const mental = rosterAttributes("Mental Skill");
  expect(mental.map(([, code]) => code)).toEqual(["VIS", "CMP", "DSC", "AGG", "NRG", "MOR"]);
  expect(rosterAttributes("ALL").slice(-mental.length)).toEqual(mental);
  for (const category of rosterCategories) {
    const keys = rosterAttributes(category).map(([key]) => key);
    expect(keys).not.toContain("availableTrainingPoints");
    expect(new Set(keys).size).toBe(keys.length);
  }
});

test("position choices are numbered in order and distinguish locks and custom settings", () => {
  expect(rosterPositions("ALL").map((pos) => pos.number)).toEqual(
    Array.from({ length: 15 }, (_, i) => i + 1),
  );
  expect(rosterPositions("Second Row").map((pos) => pos.label)).toEqual(["Lock (4)", "Lock (5)"]);
  expect(rosterPosition(player("Starter", 5, "active", 4))).toBe("5");
  expect(rosterPosition({ ...player("Custom", 1), templateApplied: false })).toBe("CUSTOM");
  expect(rosterPosition({ ...player("Unknown", 1), templatePosition: null })).toBe("CUSTOM");
});
test("speciality order follows template numbers regardless of lineup slot or alphabet", () => {
  const custom = { ...player("Manual", 1), templateApplied: false };
  const squad = [
    custom,
    player("Wing", 11),
    player("Half", 9),
    player("Lock", 5, "active", 15),
    player("Prop", 1, "active", 14),
  ];
  const sorted = squad.sort((a, b) => rosterPositionOrder(a) - rosterPositionOrder(b));
  expect(sorted.map(rosterPositionLabel)).toEqual([
    "Loosehead Prop",
    "Lock (5)",
    "Scrum-half",
    "Left Winger",
    "Custom Setting",
  ]);
});

test("synergy colours follow the selected template for all positions, including custom players", () => {
  const pack = [1, 2, 3, 4, 5, 6, 7, 8, 9];
  const outside = [10, 11, 12, 13, 14];
  const all = [...pack, ...outside, 15];
  const mates = all.map((position) => player("Mate" + position, position, "youth"));
  const custom = { ...player("Manual", 9), templateApplied: false };
  const unknown = { ...player("Unknown", 9), templatePosition: null };
  const coloured = (selected: ReturnType<typeof player>) =>
    [...mates, custom, unknown].flatMap((mate) =>
      usesSynergyColor(selected, mate) ? [rosterPosition(mate)] : [],
    );
  const cases: Array<[number, Array<number>]> = [
    [1, pack],
    [2, pack],
    [3, pack],
    [4, pack],
    [5, pack],
    [6, pack],
    [7, pack],
    [8, pack],
    [9, [...pack, 10, 12]],
    [10, [9, ...outside, 15]],
    [11, outside],
    [12, [9, ...outside]],
    [13, outside],
    [14, outside],
    [15, [10, 15]],
  ];
  for (const [position, expected] of cases) {
    expect(coloured(player("Selected", position, "active", 19))).toEqual(expected.map(String));
  }
  expect(coloured(custom)).toEqual(all.map(String));
  expect(coloured(unknown)).toEqual(all.map(String));
});

test("monochrome synergy badges retain the standard labels and four distinct neutral shades", () => {
  const shades = new Set<string>();
  for (const value of [0, 50, 60, 100]) {
    const badge = renderWithTooltips(<RatingBadge value={value} monochrome />);
    expect(badge).toContain(`>${getAttunementLabel(value)}</span>`);
    expect(badge).toMatch(/text-neutral-\d+ border-neutral-\d+ bg-neutral-\d+/);
    shades.add(badge.match(/text-neutral-\d+/)?.[0] ?? "");
  }
  expect(shades.size).toBe(4);
});

test("synergy filters combine squad and position without including the selected player or reassigning roles", () => {
  const selected = player("Selected", 5, "active", 1);
  const squad = [
    selected,
    player("Starter", 4, "active", 2),
    player("Bench", 5, "active", 16),
    player("Academy", 5, "youth"),
    { ...player("Manual", 5, "youth"), templateApplied: false },
  ];
  const starters = starterIds(squad);
  const names = (group: Parameters<typeof synergyTeammates>[3], position = "ALL") =>
    synergyTeammates(squad, selected, starters, group, position).map((mate) => mate.name);
  expect(names("All club-mates")).toEqual(["Starter", "Bench", "Academy", "Manual"]);
  expect(names("A-side")).toEqual(["Starter", "Bench"]);
  expect(names("Starting XV", "5")).toEqual([]);
  expect(names("Replacements", "5")).toEqual(["Bench"]);
  expect(names("Youth", "5")).toEqual(["Academy"]);
  expect(names("Youth", "CUSTOM")).toEqual(["Manual"]);
});

test("Only Affected matches the coloured synergy badges and combines with both dropdowns", () => {
  const selected = player("Lock", 4, "active", 4);
  const squad = [
    selected,
    player("Bench", 4, "active", 19),
    player("Fly", 10, "active", 10),
    player("Scrum", 9, "youth"),
    player("Wing", 11, "youth"),
  ];
  const starters = starterIds(squad);
  const names = (
    group: Parameters<typeof synergyTeammates>[3],
    position: string,
    affected: boolean,
  ) =>
    synergyTeammates(squad, selected, starters, group, position, affected).map((mate) => mate.name);
  expect(names("All club-mates", "ALL", false)).toEqual(["Bench", "Fly", "Scrum", "Wing"]);
  expect(names("All club-mates", "ALL", true)).toEqual(["Bench", "Scrum"]);
  expect(names("Youth", "9", true)).toEqual(["Scrum"]);
  expect(names("Youth", "11", true)).toEqual([]);
  expect(names("Youth", "11", false)).toEqual(["Wing"]);
  expect(names("Replacements", "4", true)).toEqual(["Bench"]);
});

test("status groups retain the requested name order even when filtered", () => {
  const players = [
    player("Avery", 1, "youth"),
    player("Bill", 1, "active", 16),
    player("Chris", 1, "active", 1),
    player("Drew", 2, "active", 2),
  ];
  const starters = starterIds(players);
  const group = (a: (typeof players)[number], b: (typeof players)[number]) =>
    rosterGroup(a, starters) - rosterGroup(b, starters);
  expect([...players].sort(group).map((p) => p.name)).toEqual(["Chris", "Drew", "Bill", "Avery"]);
  expect(
    [...players]
      .reverse()
      .sort(group)
      .map((p) => p.name),
  ).toEqual(["Drew", "Chris", "Bill", "Avery"]);
  expect(
    players
      .filter((p) => rosterPosition(p) === "1")
      .sort(group)
      .map((p) => p.name),
  ).toEqual(["Chris", "Bill", "Avery"]);
});
