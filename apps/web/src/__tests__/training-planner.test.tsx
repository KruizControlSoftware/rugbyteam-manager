import { expect, test } from "vite-plus/test";
import {
  BUILTIN_TRAINING_OPTIONS,
  TEAM_SKILL_RULES,
  nextTrainingLayout,
  releasedTrainingDay,
  resolveTrainingLanes,
  nextTrainingEntries,
  trainingLaneMask,
  findEntryOccupyingCell,
  TrainingScheduleEntrySchema,
  VirtualPlayerSchema,
  trainingDayWarning,
} from "@rugbyteam-manager/schemas";
import { DashboardSaveProvider } from "../components/DashboardRefresh";
import { SquadPlayerAttributes } from "../components/SquadPlayerAttributes";
import { TeamChemistryCard } from "../components/TeamChemistryCard";
import { DrillEffects } from "../components/TrainingDrills";
import { TrainingDrillIcon } from "../components/TrainingDrillIcon";
import { WeeklyTrainingScheduler } from "../components/WeeklyTrainingScheduler";
import {
  availableForTraining,
  filterTrainingPlayers,
  trainingDayOfMonth,
  rollingTrainingGrid,
  displacedDrillDay,
  trainingGridEntries,
  drillEffects,
  drillPriority,
  trainingSelection,
  eligibleDrills,
  groupedDrills,
} from "../lib/training-planner";
import { renderWithTooltips } from "./render-with-tooltips";

const camp = BUILTIN_TRAINING_OPTIONS.find((o) => o.name === "Wilderness Survival Camp")!;
const entry = TrainingScheduleEntrySchema.parse({
  id: "camp",
  managerProfileId: "club",
  weekNumber: 1,
  trainingOptionId: camp.id,
  exerciseName: camp.name,
  startDay: 1,
  laneIndex: 0,
  durationDays: 3,
  trainingLanes: 3,
  participantIds: [],
});

function renderCamp(count: number, at?: string, processedDate = at ? undefined : "2026-12-30") {
  const participantIds = Array.from({ length: count }, (_, i) => String(i));
  return renderWithTooltips(
    <DashboardSaveProvider>
      <WeeklyTrainingScheduler
        trainingRevision="initial"
        currentWeek={1}
        displayWeek={1}
        managerProfileId="club"
        players={[]}
        trainingOptions={[camp]}
        now={new Date(at ?? "2026-12-31T00:00:00Z")}
        processedDate={processedDate}
        scheduleEntries={[{ ...entry, participantIds, daysCompleted: processedDate ? 3 : 0 }]}
        onRefresh={() => undefined}
      />
    </DashboardSaveProvider>,
  );
}

const week = (monday: string) => [0, 1, 2, 3, 4].map((i) => trainingDayOfMonth(monday, i));

test("training dates use English ordinals including the teens and leap day", () => {
  expect(week("2026-06-01")).toEqual(["1st", "2nd", "3rd", "4th", "5th"]);
  expect(week("2026-05-11")).toEqual(["11th", "12th", "13th", "14th", "15th"]);
  expect(week("2026-12-21")).toEqual(["21st", "22nd", "23rd", "24th", "25th"]);
  expect(week("2024-02-26")).toEqual(["26th", "27th", "28th", "29th", "1st"]);
});

test("the week heading includes a focusable training and recovery hint", () => {
  const html = renderCamp(0);
  expect(html).toContain("Weekly Training Planner");
  expect(html).toMatch(
    /<span[^>]*data-slot="tooltip-trigger"[^>]*>Weekly Training Planner[^<]*<span[^>]*>Week 1<\/span><\/span>\s*<span[^>]*aria-label="Training and recovery times"/,
  );
  expect(html).toMatch(
    /<span[^>]*tabindex="0"[^>]*aria-label="Training and recovery times"[^>]*data-slot="tooltip-trigger"/,
  );
});

test("camp covers nine cells with no counters and a remove button on each stacked day", () => {
  const html = renderCamp(0);
  expect(html.match(/training-day/g)).toHaveLength(5);
  expect(html.match(/training-continuation/g)).toHaveLength(2);
  expect(html.match(/Defensive Line Chemistry/g)).toHaveLength(1);
  expect(html.match(/Energy Cost/g)).toHaveLength(1);
  expect(html).toContain("grid-column:1 / span 3");
  expect(html).toContain("grid-row:2 / span 3");
  expect(html.match(/<h4/g)).toHaveLength(1);

  expect(html.match(/Remove Wilderness Survival Camp/g)).toHaveLength(3);
  expect(html).not.toMatch(/>[123]\/3</);
  expect(html).not.toContain("days scheduled");
  expect(drillEffects(camp)).toContainEqual({
    key: "energyCost",
    label: "Energy Cost",
    amount: -28,
  });
});

test.each(["2026-12-28T00:00:00Z", "2026-12-29T13:00:00Z", "2026-12-30T23:59:59Z"])(
  "every day of a camp shows the lock and has no removal action at %s",
  (at) => {
    const html = renderCamp(1, at);
    expect(html.match(/All days of this drill are locked/g)).toHaveLength(3);
    expect(html).not.toContain("Remove Wilderness Survival Camp");
    expect(html).not.toContain("+ Add Player");
    expect(html).toContain("Thursday · Lane 1 select drill");
  },
);

test("a multi-day booking uses the drawer artwork once beside the effects", () => {
  const html = renderCamp(0);
  const icon = renderWithTooltips(
    <TrainingDrillIcon name={camp.name} level={camp.level} className="size-full" />,
  );
  expect(html.match(/class="training-slot-icon"/g)).toHaveLength(1);
  expect(html).toContain(`</dl><div class="training-slot-icon">${icon}</div>`);
});

test("the whole scheduled drill and each stacked continuation offer the description", () => {
  const html = renderCamp(0);
  const areas = html.match(/<(?:section|div)\b[^>]*data-hint-area[^>]*>/g) ?? [];
  expect(areas).toHaveLength(3);
  for (const area of areas) {
    expect(area).toContain(`aria-description="${camp.description}"`);
    expect(area).toContain('tabindex="0"');
  }
  expect(html).not.toMatch(/<h4[^>]*data-slot="tooltip-trigger"/);
  expect(html).toContain('aria-description="Choose available players for this drill."');
});

test("only scheduled drill effect labels have their own focusable tooltips", () => {
  const scheduled = renderCamp(0);
  const labels = scheduled.match(/<dt\b[^>]*>.*?<\/dt>/g) ?? [];
  expect(labels).toHaveLength(drillEffects(camp).length);
  for (const label of labels) {
    expect(label).toContain('data-slot="tooltip-trigger"');
    expect(label).toContain('tabindex="0"');
  }
  const drawer = renderWithTooltips(<DrillEffects option={camp} />);
  expect(drawer).toContain("Energy Cost");
  expect(drawer).not.toContain('data-slot="tooltip-trigger"');
});

test("all covered weekdays are checked, including the final day and the Friday boundary", () => {
  for (const day of [1, 2, 3]) {
    expect(trainingDayWarning(1, 3, day)).toContain("3 consecutive, editable days");
  }
  expect(trainingDayWarning(1, 3, 4)).toBeUndefined();
  expect(trainingDayWarning(3, 3, 2)).toBeUndefined();
  expect(trainingDayWarning(4, 3, 2)).toBeDefined();
});

test("six subjects and custom drills are grouped by training level in catalog order", () => {
  const groups = groupedDrills([
    ...BUILTIN_TRAINING_OPTIONS,
    ...(["Individual", "Team", "Group"] as const).map((level) => ({
      ...camp,
      id: level,
      name: level,
      level,
    })),
    { ...camp, name: "Removed", isActive: false },
  ]);
  expect(groups).toHaveLength(7);
  expect(groups.at(-1)?.label).toBe("Custom drills");
  expect(groups.at(-1)?.levels.map((group) => group.level)).toEqual([
    "Team",
    "Group",
    "Individual",
  ]);
  expect(groups[4].levels[0].drills).toContain(camp);
  expect(groups.flatMap((g) => g.levels.flatMap((l) => l.drills))).toHaveLength(
    BUILTIN_TRAINING_OPTIONS.length + 3,
  );
});

test("camp includes youth, excludes conflicting and selected players and allows adjacent bookings", () => {
  const players = Array.from({ length: 35 }, (_, i) =>
    VirtualPlayerSchema.parse({
      name: "Player " + i,
      id: String(i),
      status: i < 25 ? "active" : "youth",
    }),
  );
  expect(availableForTraining(players, [entry], entry, camp)).toHaveLength(35);
  expect(
    availableForTraining(players, [entry], entry, { ...camp, eligible: "active" }),
  ).toHaveLength(25);
  const rows = [
    { ...entry, participantIds: ["0"] },
    { ...entry, id: "two", startDay: 3, durationDays: 1, participantIds: ["25"] },
    { ...entry, id: "three", startDay: 4, durationDays: 1, participantIds: ["26"] },
  ];
  const available = availableForTraining(players, rows, rows[0], camp).map((p) => p.id);
  expect(available).toHaveLength(33);
  expect(available).not.toContain("25");
  expect(available).toContain("26");
});

test("the entire booking reflects the participant count on every covered day", () => {
  for (const [count, fill] of [
    [0, "empty"],
    [1, "partial"],
    [camp.maxParticipants, "full"],
  ] as const) {
    expect(renderCamp(count).split('data-fill="' + fill + '"')).toHaveLength(4);
  }
});

test("drawer hides drills crossing today, exceeding the week or lanes, or colliding with another booking", () => {
  const players = [VirtualPlayerSchema.parse({ name: "Sample", id: "a", status: "active" })];
  const choices = (day: number, lane = 0) =>
    eligibleDrills([camp, { ...camp, isActive: false }], [], players, { day, lane }, 2);
  expect(choices(1)).toEqual([]);
  expect(choices(3)).toEqual([camp]);
  expect(choices(3, 1)).toEqual([]);
  expect(choices(4)).toEqual([]);
  expect(eligibleDrills([camp], [entry], players, { day: 3, lane: 0 }, 2)).toEqual([]);
});

test("drawer only offers drills with at least one free eligible player for the entire duration", () => {
  const players = [
    VirtualPlayerSchema.parse({ name: "Senior", id: "a", status: "active" }),
    VirtualPlayerSchema.parse({ name: "Junior", id: "b", status: "youth" }),
  ];
  const drill = { ...camp, trainingLanes: 1 };
  const choices = (participantIds: Array<string>) =>
    eligibleDrills(
      [drill, { ...drill, eligible: "active" }],
      [{ ...entry, trainingLanes: 1, participantIds }],
      players,
      { day: 3, lane: 1 },
      2,
    );
  expect(choices([])).toHaveLength(2);
  expect(choices(["a"])).toEqual([drill]);
  expect(choices(["a", "b"])).toEqual([]);
});

test("usefulness counts the best uncapped improvement for the original position only", () => {
  const player = VirtualPlayerSchema.parse({
    id: "prop",
    name: "Prop",
    templatePosition: 1,
    templateApplied: true,
    lineupSlot: 15,
    strength: 99,
    stamina: 50,
    handling: 50,
  });
  const drill = {
    ...camp,
    playerBenefit: { strength: 2, stamina: 1, handling: 1, speed: 2, constitution: 3 },
  };
  expect(drillPriority(player, drill)).toBe(3);
  expect(drillPriority({ ...player, strength: 100 }, drill)).toBe(2);
  expect(drillPriority({ ...player, strength: 100, stamina: 100 }, drill)).toBe(1);
  expect(drillPriority({ ...player, strength: 100, stamina: 100, handling: 100 }, drill)).toBe(0);
  expect(drillPriority({ ...player, templateApplied: false }, drill)).toBe(1);
  expect(
    drillPriority(player, {
      ...drill,
      playerBenefit: { energyCost: 5, aggression: 2, constitution: 1 },
    }),
  ).toBe(0);
});

const trainingPlayer = (id: string, energy = 100) =>
  VirtualPlayerSchema.parse({ id, name: "Player", energy });

const tuesday = { ...entry, startDay: 2, laneIndex: 2, durationDays: 1, trainingLanes: 1 };
const nextReservation = {
  ...entry,
  id: "next",
  weekNumber: 2,
  durationDays: 2,
  trainingLanes: 1,
  participantIds: ["reserved"],
};
const repeatPlan = {
  weekStart: "2027-01-04",
  expandingIds: [nextReservation.id],
  changes: { "1-0": nextReservation },
};

test("Add players and Select all exclude a conflict on the hidden second day of next week's reservation", () => {
  const players = ["reserved", "current", "assigned", "free"].map((id) => trainingPlayer(id));
  const target = { ...tuesday, participantIds: ["assigned"] };
  const other = { ...tuesday, id: "other", laneIndex: 1, participantIds: ["current"] };
  const entries = [target, other];
  const option = { ...camp, durationDays: 1, trainingLanes: 1 };
  const available = availableForTraining(players, entries, target, option, repeatPlan);
  expect(available.map((p) => p.id)).toEqual(["free"]);
  const projection = { entry: target, entries, optionMap: new Map([[option.id, option]]) };
  expect(trainingSelection(available, [], 10, projection).bulk.ids).toEqual(["free"]);
});

test("drawer checks the full automatic repeat before offering a drill", () => {
  const player = trainingPlayer("reserved");
  const single = { ...camp, durationDays: 1, trainingLanes: 1 };
  const longer = { ...single, durationDays: 2 };
  const wednesday = { ...nextReservation, startDay: 3, durationDays: 1 };
  const plan = { weekStart: repeatPlan.weekStart, changes: { "3-0": wednesday } };
  const choices = (day: number) =>
    eligibleDrills([single, longer], [], [player], { day, lane: 2 }, 1, false, [wednesday], {
      managerProfileId: "club",
      weekNumber: 1,
      plan,
    });
  expect(choices(2)).toEqual([single]);
  expect(choices(3)).toEqual([]);
  expect(choices(4)).toEqual([single, longer]);
  const target = { ...tuesday, durationDays: 2 };
  expect(availableForTraining([player], [target], target, longer, plan)).toEqual([]);
});

test("a repeat that moves keeps its player conflict while a dropped repeat imposes none", () => {
  const player = trainingPlayer("reserved");
  const target = { ...tuesday, laneIndex: 0 };
  const single = { ...camp, durationDays: 1, trainingLanes: 1 };
  const full = { ...single, trainingLanes: 3 };
  expect(availableForTraining([player], [target], target, single, repeatPlan)).toEqual([]);
  const wide = { ...target, trainingLanes: 3 };
  expect(availableForTraining([player], [wide], wide, full, repeatPlan)).toEqual([player]);
  expect(
    eligibleDrills([single, full], [], [player], { day: 2, lane: 0 }, 1, false, [nextReservation], {
      managerProfileId: "club",
      weekNumber: 1,
      plan: repeatPlan,
    }),
  ).toEqual([full]);
});

test("a removed or independently edited repeat does not block this week's players, even with the same ID", () => {
  const player = trainingPlayer("reserved");
  const option = { ...camp, durationDays: 1, trainingLanes: 1 };
  for (const replacement of [null, { ...tuesday, weekNumber: 2 }]) {
    const plan = { ...repeatPlan, changes: { ...repeatPlan.changes, "2-2": replacement } };
    expect(availableForTraining([player], [tuesday], tuesday, option, plan)).toEqual([player]);
    expect(
      eligibleDrills([option], [], [player], { day: 2, lane: 2 }, 1, false, [], {
        managerProfileId: "club",
        weekNumber: 1,
        plan,
      }),
    ).toEqual([option]);
  }
});

test("next-week edits use only next week's bookings and can reuse players busy this week", () => {
  const player = trainingPlayer("reserved");
  const current = { ...tuesday, participantIds: [player.id] };
  const target = { ...nextReservation, participantIds: [] };
  const plan = { ...repeatPlan, changes: { "1-0": target, "2-2": null } };
  const next = nextTrainingEntries([current], plan);
  expect(availableForTraining([player], next, target, camp)).toEqual([player]);
});

test("a shortened occurrence that ends this week has no inherited player conflict", () => {
  const player = trainingPlayer("reserved");
  const target = { ...tuesday, originalStartDay: 1, originalDurationDays: 2 };
  const option = { ...camp, durationDays: 2, trainingLanes: 1 };
  expect(availableForTraining([player], [target], target, option, repeatPlan)).toEqual([player]);
});

test.each([0, 27, 28, 60, 94, 100])(
  "current Energy of %i does not restrict future training",
  (energy) => {
    const player = trainingPlayer("one", energy);
    const target = { ...entry, startDay: 3 };
    expect(eligibleDrills([camp], [], [player], { day: 3, lane: 0 }, 2)).toEqual([camp]);
    const available = availableForTraining([player], [target], target, camp);
    expect(available).toEqual([player]);
    expect(
      trainingSelection(available, [], 1, {
        entry: target,
        entries: [target],
        optionMap: new Map([[camp.id, camp]]),
      }).bulk.ids,
    ).toEqual([player.id]);
  },
);

test("Selected only intersects position choices and search without dropping hidden picks", () => {
  const projection = { entry, entries: [entry], optionMap: new Map([[camp.id, camp]]) };
  const players = [1, 2, 3, 1].map((templatePosition, i) =>
    VirtualPlayerSchema.parse({
      id: String(i),
      name: ["Alex Green", "Emmanuel Richardson", "Alex Blue", "Alex Smith"][i],
      templateApplied: true,
      templatePosition,
    }),
  );
  const filters = {
    usefulness: "selected",
    selected: ["0", "1", "2"],
    positions: ["Loosehead Prop", "Hooker"],
    search: "",
  };
  const result = filterTrainingPlayers(players, camp, projection, filters);
  expect(result.visible).toEqual(players.slice(0, 2));
  expect(
    filterTrainingPlayers(players, camp, projection, { ...filters, search: " ALEX " }).visible,
  ).toEqual([players[0]]);
  expect(
    filterTrainingPlayers(players, camp, projection, { ...filters, positions: [] }).visible,
  ).toEqual(players.slice(0, 3));
  expect(
    filterTrainingPlayers(players, camp, projection, { ...filters, usefulness: "all" }).visible,
  ).toEqual([players[0], players[1], players[3]]);
  const empty = filterTrainingPlayers(players, camp, projection, { ...filters, selected: [] });
  expect(empty.visible).toEqual([]);
  expect(empty.choices).toEqual(filters.positions);
  expect(trainingSelection(result.visible, filters.selected, 10, projection).bulk).toEqual({
    clear: true,
    disabled: false,
    ids: [],
  });
});

test("bulk choice keeps hidden picks and breaks equal Quality gains in visible order", () => {
  const projection = { entry, entries: [entry], optionMap: new Map([[camp.id, camp]]) };
  const visible = [
    trainingPlayer("low", 0),
    trainingPlayer("z", 28),
    trainingPlayer("picked"),
    trainingPlayer("b"),
    trainingPlayer("a"),
  ];
  const result = trainingSelection(visible, ["hidden", "picked"], 4, projection).bulk;
  expect(result).toEqual({ clear: false, disabled: false, ids: ["hidden", "picked", "low", "z"] });
  expect(trainingSelection(visible, result.ids, 4, projection).bulk).toEqual({
    clear: true,
    disabled: false,
    ids: [],
  });
  expect(trainingSelection([], result.ids, 10, projection).bulk).toEqual({
    clear: true,
    disabled: false,
    ids: [],
  });
  expect(trainingSelection([], [], 4, projection).bulk.disabled).toBe(true);
  expect(trainingSelection(visible, [], 1, projection).bulk.ids).toEqual(["low"]);
});

test("bulk choice prioritises incremental Quality over list order, absolute rating and star changes", () => {
  const option = { ...camp, playerBenefit: { strength: 10, energyCost: 28 } };
  const target = { ...entry, startDay: 4, durationDays: 1 };
  const prior = { ...entry, id: "prior", participantIds: ["prior"] };
  const projection = {
    entry: target,
    entries: [prior, target],
    optionMap: new Map([[option.id, option]]),
  };
  const prop = {
    ...trainingPlayer("prop", 28),
    templatePosition: 1,
    templateApplied: true,
    strength: 90,
  };
  const visible = [
    { ...prop, id: "fullback", lineupSlot: 15 },
    { ...prop, id: "capped", strength: 100 },
    { ...prop, id: "prior" },
    { ...prop, id: "low", energy: 0 },
    { ...prop, id: "starter", templatePosition: 15, lineupSlot: 1 },
    prop,
  ];
  expect(trainingSelection(visible, ["hidden"], 3, projection).bulk.ids).toEqual([
    "hidden",
    "low",
    "starter",
  ]);
  expect(
    trainingSelection(visible, [], 1, {
      ...projection,
      entries: [{ ...prior, status: "completed" }],
    }).bulk.ids,
  ).toEqual(["prior"]);
  expect(visible[2].strength).toBe(90);
});

test("displayed drill gains use 6, 3 and 1 weights, rounding and caps even when all places are selected", () => {
  // A loosehead prop has 31 total weight. Start all relevant values at 50.
  const prop = {
    ...trainingPlayer("prop"),
    templatePosition: 1,
    templateApplied: true,
    strength: 50,
    stamina: 50,
    handling: 50,
    tackling: 50,
    rucking: 50,
    composure: 50,
    discipline: 50,
  };
  const option = { ...camp, playerBenefit: { strength: 10, stamina: 10, handling: 10, speed: 10 } };
  const projection = { entry, entries: [entry], optionMap: new Map([[option.id, option]]) };
  const capped = { ...prop, id: "capped", strength: 100, stamina: 100, handling: 100 };
  const visible = [capped, prop];
  const { rows, bulk } = trainingSelection(visible, [], 1, projection);
  // Prodigy. (7.5*6 + 7.5*3 + 10*1 + 15*0) / 31 = 2.50.
  expect(rows.map(({ gain }) => gain)).toEqual([0, 2.5]);
  expect(bulk.ids).toEqual(["prop"]);
  expect(trainingSelection(visible, bulk.ids, 1, projection).rows).toEqual(rows);
});

test("8-Pack highlights real changes even when rounded Quality stays unchanged", () => {
  const option = BUILTIN_TRAINING_OPTIONS.find((o) => o.name === "8-Pack Scrum Live Machine")!;
  const target = {
    ...entry,
    trainingOptionId: option.id,
    startDay: 3,
    durationDays: 2,
    trainingLanes: 2,
  };
  const prop = {
    ...trainingPlayer("prop", 0),
    templatePosition: 1,
    templateApplied: true,
    strength: 50,
    stamina: 50,
    handling: 50,
    tackling: 50,
    rucking: 50,
    composure: 50,
    discipline: 50,
  };
  const players = [
    prop,
    { ...prop, id: "second", strength: 51 },
    { ...prop, id: "capped", strength: 100, constitution: 100 },
    { ...prop, id: "partial", strength: 99 },
    { ...prop, id: "lock", lineupSlot: 4 },
    { ...prop, id: "wing", lineupSlot: 11 },
    { ...prop, id: "scrum-half", lineupSlot: 9 },
  ];
  const { rows } = trainingSelection(players, [], 8, {
    entry: target,
    entries: [target],
    optionMap: new Map([[option.id, option]]),
  });
  // Identical gains stay equal even when only one crosses a whole-point threshold.
  expect(rows.map((row) => row.gain)).toEqual([0.29, 0.29, 0, 0.19, 0.26, 0.05, 0]);
  expect(rows[0].affected).toEqual(new Set(["strength", "constitution", "energy"]));
  expect(rows[2].affected).toEqual(new Set(["energy"]));
  const html = renderWithTooltips(
    <SquadPlayerAttributes player={prop} drillEffects={rows[0].affected} />,
  );
  expect(html).toMatch(/aria-description="Stamina" class="[^"]*opacity-60/);
  expect(html).not.toMatch(/aria-description="Strength" class="[^"]*opacity-60/);
  expect(html).toContain('aria-label="Attribute legend"');
  expect(renderWithTooltips(<SquadPlayerAttributes player={prop} />)).not.toContain("opacity-60");
});

test("earlier pending drills can cap a gain before a later drill starts", () => {
  const player = { ...trainingPlayer("prop"), strength: 99, constitution: 99, morale: 99 };
  const option = { ...camp, playerBenefit: { strength: 2, constitution: 1, moraleBoost: 2 } };
  const target = { ...entry, startDay: 4, durationDays: 1 };
  const prior = { ...entry, id: "prior", participantIds: [player.id] };
  const projection = {
    entry: target,
    entries: [prior, target],
    optionMap: new Map([[option.id, option]]),
  };
  expect(trainingSelection([player], [], 1, projection).rows[0].affected.size).toBe(0);
  expect(
    trainingSelection([player], [], 1, { ...projection, entries: [target] }).rows[0].affected,
  ).toEqual(new Set(["strength", "constitution", "morale"]));
});

test("8-Pack follows published field roles and permits custom players off the field", () => {
  const players = [1, 8, 9, 10, 11, 15].map((slot) => ({
    ...trainingPlayer(String(slot)),
    templatePosition: slot,
    templateApplied: true,
    lineupSlot: null,
  }));
  const drill = BUILTIN_TRAINING_OPTIONS[0];
  const roster = [
    ...players,
    { ...players[0], id: "manual", templateApplied: false },
    { ...players[0], id: "manual-bench", templateApplied: false, lineupSlot: 22 },
    { ...players[0], id: "manual-starter", templateApplied: false, lineupSlot: 10 },
    { ...players[0], id: "prop-at-fullback", lineupSlot: 15 },
    { ...players[5], id: "fullback-at-prop", lineupSlot: 1 },
    { ...players[5], id: "fullback-bench", lineupSlot: 16 },
  ];
  expect(
    availableForTraining(roster, [], entry, drill)
      .map((p) => p.id)
      .sort(),
  ).toEqual(["1", "8", "fullback-at-prop", "manual", "manual-bench"]);
  expect(eligibleDrills([drill], [], players.slice(2), { day: 3, lane: 0 }, 2)).toEqual([]);
});

test("the Team tab shows six inline descriptions and the planner distinguishes potential and settled gains", () => {
  const skills = {
    scrumCohesion: 19,
    lineoutSynchronisation: 20,
    halfbackLink: 39,
    defensiveLineChemistry: 40,
    setPieceRoutines: 80,
    phasePlayStructure: 90,
  };
  const html = renderWithTooltips(<TeamChemistryCard skills={skills} asOfDescription="" />);
  expect(html).not.toContain("What this measures");
  for (const rule of Object.values(TEAM_SKILL_RULES)) {
    expect(html).toContain(rule.description);
  }
  const option = { ...camp, teamBenefit: { scrumCohesion: 4 } };
  expect(drillEffects(option, skills)[0].amount).toBe(6);
  expect(drillEffects(option, skills, { scrumCohesion: 1 })[0].amount).toBe(1);
  expect(drillEffects(option, skills, {})[0].amount).toBe(0);
});

const renderAfterTraining = (at: string, processedDate: string, daysCompleted: number) =>
  renderWithTooltips(
    <DashboardSaveProvider>
      <WeeklyTrainingScheduler
        managerProfileId="club"
        currentWeek={1}
        displayWeek={5}
        trainingRevision="initial"
        players={[]}
        trainingOptions={[camp]}
        scheduleEntries={[{ ...entry, daysCompleted, status: "in_progress" }]}
        now={new Date("2026-12-29T" + at + "Z")}
        processedDate={processedDate}
        onRefresh={() => undefined}
      />
    </DashboardSaveProvider>,
  );
const headers = (html: string) =>
  Array.from(html.matchAll(/<h3[^>]*>([^<]+)<\/h3>/g), (match) => match[1]);

test("earlier weekdays show next week's dates while today waits for training to unlock", () => {
  const current = [
    "Monday (4th)",
    "Tuesday (29th)",
    "Wednesday (30th)",
    "Thursday (31st)",
    "Friday (1st)",
  ];
  expect(headers(renderAfterTraining("15:59:59", "2026-12-29", 2))).toEqual(current);
  expect(headers(renderAfterTraining("16:00:00", "2026-12-28", 2))).toEqual(current);
  expect(headers(renderAfterTraining("16:00:00", "2026-12-29", 1))).toEqual(current);
  expect(headers(renderAfterTraining("16:00:00", "2026-12-29", 2))).toEqual([
    current[0],
    "Tuesday (5th)",
    ...current.slice(2),
  ]);
});

test("amber marks today's date only until its column rolls into next week", () => {
  const pending = renderAfterTraining("16:00:00", "2026-12-29", 1);
  expect(pending).toMatch(/<h3[^>]*bg-amber-950 text-amber-200[^>]*>Tuesday \(29th\)/);
  const released = renderAfterTraining("16:00:00", "2026-12-29", 2);
  expect(released).toMatch(/<h3[^>]*bg-slate-700 text-white[^>]*>Tuesday \(5th\)/);
  expect(released).not.toMatch(/<h3[^>]*amber/);
});

test("a previous day stays dated and locked until both the club and the drill confirm it", () => {
  const option = BUILTIN_TRAINING_OPTIONS.find((o) => o.name === "Footwork & Evasion Ladder")!;
  const tuesday = {
    ...entry,
    trainingOptionId: option.id,
    exerciseName: option.name,
    startDay: 2,
    trainingLanes: option.trainingLanes,
    durationDays: option.durationDays,
  };
  const render = (processedDate: string | undefined, daysCompleted: number) =>
    renderWithTooltips(
      <DashboardSaveProvider>
        <WeeklyTrainingScheduler
          managerProfileId="club"
          currentWeek={1}
          displayWeek={5}
          trainingRevision="initial"
          players={[]}
          trainingOptions={[option]}
          scheduleEntries={[{ ...tuesday, daysCompleted }]}
          now={new Date("2026-12-30T00:02:00Z")}
          processedDate={processedDate}
          onRefresh={() => undefined}
        />
      </DashboardSaveProvider>,
    );
  for (const html of [
    render(undefined, 0),
    render("2026-12-28", 0),
    render("2026-12-28", 1),
    render("2026-12-29", 0),
  ]) {
    expect(headers(html)[1]).toBe("Tuesday (29th)");
    expect(html).toContain("All days of this drill are locked");
    expect(html).not.toContain("Remove Footwork");
    expect(html).not.toContain("Tuesday · Lane 1 select drill");
    expect(html).toContain("Tuesday · Lane 2 locked");
    expect(html).toContain("Earlier days stay locked until training is confirmed.");
    expect(html).toContain("Thursday · Lane 1 select drill");
  }
  const confirmed = render("2026-12-29", 1);
  expect(headers(confirmed)[1]).toBe("Tuesday (5th)");
  expect(confirmed).toContain("Remove next week’s drill and its participants only.");
  expect(confirmed).toContain("Tuesday · Lane 2 select drill");
  expect(confirmed).not.toContain("Earlier days stay locked");
});

test("weekday headings follow confirmed training through Friday and the new week on Monday", () => {
  const upcoming = [
    "Monday (4th)",
    "Tuesday (5th)",
    "Wednesday (6th)",
    "Thursday (7th)",
    "Friday (8th)",
  ];
  for (const date of ["2027-01-01", "2027-01-02", "2027-01-03"]) {
    const pending = renderCamp(0, date + "T00:00:00Z");
    expect(headers(pending)).toEqual([
      "Monday (28th)",
      "Tuesday (29th)",
      "Wednesday (30th)",
      "Thursday (31st)",
      "Friday (1st)",
    ]);
    expect(pending).not.toContain("Remove Wilderness Survival Camp");
    expect(headers(renderCamp(0, date + "T16:01:00Z", "2027-01-01"))).toEqual(upcoming);
  }
  expect(headers(renderCamp(0, "2027-01-04T00:00:00Z"))).toEqual(upcoming);
});

test("only remaining days show their original ordinal before the lock", () => {
  const html = renderAfterTraining("15:59:59", "2026-12-28", 1);
  expect(html).not.toContain(">1/3<");
  for (const ordinal of [2, 3]) {
    expect(html).toContain(`aria-label="Day ${ordinal} of 3">${ordinal}/3</span><svg`);
  }
});

test("confirmed progress releases today's lanes and shows only the unfinished part of the active camp", () => {
  for (const html of [
    renderAfterTraining("15:59:59", "2026-12-29", 2),
    renderAfterTraining("16:00:00", "2026-12-28", 2),
    renderAfterTraining("16:00:00", "2026-12-29", 1),
  ]) {
    expect(html).not.toContain("Tuesday · Lane 1 select drill");
    // Monday is already next week. Only that repeat is removable.
    expect(html.match(/Remove Wilderness Survival Camp/g)).toHaveLength(1);
    expect(html).toContain("All days of this drill are locked");
  }
  const open = renderAfterTraining("16:00:00", "2026-12-29", 2);
  for (const lane of [1, 2, 3]) {
    expect(open).toContain("Tuesday · Lane " + lane + " select drill");
  }
  expect(open).toContain("Remove Wilderness Survival Camp");
  expect(open).toContain("Player changes are locked");
  expect(open).toContain("Day 3 of 3");
  expect(open).not.toContain(">1/3<");
  expect(open).toContain(">3/3<");
  expect(open).toContain("Remove next week’s drill and its participants only.");
});

test("rolling reservations preserve current bookings while next week's drill expands", () => {
  const active = { ...entry, startDay: 2, durationDays: 2, participantIds: ["a"] };
  const growing = { ...entry, id: "new", weekNumber: 2 };
  for (const through of [1, 2, 3]) {
    const grid = rollingTrainingGrid([active], [growing], through, false);
    for (const day of [1, 2, 3]) {
      for (const lane of [0, 1, 2]) {
        expect(findEntryOccupyingCell(grid, day, lane)?.id).toBe(day <= through ? "new" : "camp");
      }
    }
  }
  expect(active.participantIds).toEqual(["a"]);
  expect(active.durationDays).toBe(2);
});

test("the full next-week reservation is retained as confirmed weekdays reveal the camp", () => {
  const planned = { ...entry, weekNumber: 2, startDay: 3 };
  const inherited = { ...entry, weekNumber: 2, id: "continuing" };
  const current = [{ ...entry, id: "continuing" }];
  for (const [at, processed, unlocked, width] of [
    ["2026-12-30T16:00:00Z", "2026-12-30", true, 1],
    ["2026-12-31T15:59:59Z", "2026-12-31", false, 1],
    ["2026-12-31T16:00:00Z", "2026-12-30", false, 1],
    ["2026-12-31T16:00:00Z", "2026-12-31", true, 2],
    ["2027-01-01T10:00:00Z", "2026-12-31", false, 2],
    ["2027-01-01T16:00:00Z", "2027-01-01", false, 2],
    ["2027-01-01T16:30:00Z", "2027-01-01", true, 3],
    ["2027-01-02T00:01:00Z", "2027-01-01", false, 3],
  ] as const) {
    const progress = releasedTrainingDay(
      new Date(at),
      processed,
      unlocked ? [] : [{ ...entry, startDay: new Date(at).getUTCDay(), durationDays: 1 }],
    );
    const [cell, original] = trainingGridEntries([planned, inherited], current, progress);
    expect(cell.durationDays, at).toBe(width);
    expect(
      displacedDrillDay(planned, [cell, original], planned.startDay + width - 1),
      at,
    ).toBeUndefined();
    expect(displacedDrillDay(inherited, [cell, original], 3), at).toBeUndefined();
    expect(cell.trainingLanes).toBe(3);
    expect(original).toBe(inherited);
    expect(planned.durationDays).toBe(3);
  }
  const quick = BUILTIN_TRAINING_OPTIONS[29];
  expect(
    eligibleDrills([quick], [planned], [trainingPlayer("free")], { day: 5, lane: 2 }, 0),
  ).toEqual([]);
});

test("only an earlier missing day triggers the counter, even in split lanes or across weeks", () => {
  const split = { ...entry, trainingLanes: 2, laneMasks: "553" };
  const full = trainingGridEntries([split], [], 3);
  expect(displacedDrillDay(split, full, 3)).toBeUndefined();
  const gap = { ...split, laneMasks: "503" };
  const grid = trainingGridEntries([gap], [], 3);
  expect(displacedDrillDay(gap, grid, 1)).toBeUndefined();
  expect(displacedDrillDay(gap, [...grid, { ...entry, weekNumber: 2 }], 3)).toBe(3);
  const single = { ...entry, durationDays: 1 };
  expect(displacedDrillDay(single, [single], 1)).toBeUndefined();
});

test("a missing last day is not counted as a missing first day", () => {
  const shortened = { ...entry, startDay: 2, durationDays: 2, originalDurationDays: 3 };
  const trailing = TrainingScheduleEntrySchema.parse({ ...shortened, originalStartDay: 2 });
  const leading = TrainingScheduleEntrySchema.parse({ ...shortened, originalStartDay: 1 });
  for (const day of [2, 3]) {
    expect(displacedDrillDay(trailing, [trailing], day)).toBeUndefined();
    expect(displacedDrillDay(leading, [leading], day)).toBe(day);
  }
  expect(TrainingScheduleEntrySchema.safeParse({ ...shortened, originalStartDay: 3 }).success).toBe(
    false,
  );
  expect(displacedDrillDay(shortened, [shortened], 2)).toBeUndefined();
});

test("next-week expansion takes newly unlocked days only once per displaced booking", () => {
  const single = { ...entry, id: "single", startDay: 2, durationDays: 1, trainingLanes: 1 };
  const multi = {
    ...entry,
    id: "multi",
    startDay: 2,
    durationDays: 3,
    laneIndex: 1,
    trainingLanes: 2,
    participantIds: ["first"],
  };
  const outside = { ...entry, id: "outside", startDay: 4, durationDays: 1, trainingLanes: 1 };
  const current = [single, multi, outside];
  const plan = {
    weekStart: "2027-01-04",
    expandingIds: [entry.id],
    changes: { "1-0": { ...entry, weekNumber: 2 } },
  };
  const monday = nextTrainingLayout(current, plan, 1);
  expect(monday.displacements).toHaveLength(0);
  expect(monday.entries).toHaveLength(4);
  const tuesday = nextTrainingLayout(current, plan, 2);
  expect(tuesday.displacements.map((d) => d.source.id)).toEqual(["single", "multi"]);
  expect(tuesday.entries.find((s) => s.id === "single")).toBeUndefined();
  expect(tuesday.entries.find((s) => s.id === "multi")).toBeUndefined();
  const final = nextTrainingEntries(current, plan);
  expect(final.find((s) => s.id === "outside")).toMatchObject({ startDay: 4, durationDays: 1 });
  expect(final.find((s) => s.id === "multi")).toBeUndefined();
  expect(multi.participantIds).toEqual(["first"]);
  expect(multi).toMatchObject({ startDay: 2, durationDays: 3 });
});
test("next-week drawer permits occupied adjacent lanes and later days, never Friday overflow", () => {
  const multi = {
    ...entry,
    id: "future",
    startDay: 2,
    durationDays: 3,
    laneIndex: 1,
    trainingLanes: 2,
    participantIds: ["first"],
  };
  const player = trainingPlayer("first");
  const choices = (day: number, nextWeek: boolean) =>
    eligibleDrills([camp], [multi], [player], { day, lane: 0 }, 0, nextWeek);
  expect(choices(1, true)).toEqual([camp]);
  expect(choices(1, false)).toEqual([]);
  expect(choices(2, true)).toEqual([camp]);
  expect(choices(4, true)).toEqual([]);
});

test.each([
  [0, 1, "66"],
  [1, 1, "55"],
])(
  "expansion from lane %i spanning %i preserves a two-day drill and its players (%s)",
  (laneIndex, trainingLanes, expected) => {
    const growing = { ...entry, laneIndex, trainingLanes, durationDays: 2 };
    const source = {
      ...entry,
      id: "moving",
      startDay: 2,
      durationDays: 2,
      trainingLanes: 2,
      participantIds: ["first"],
    };
    const plan = {
      weekStart: "2027-01-04",
      expandingIds: [growing.id],
      changes: { ["1-" + laneIndex]: growing },
    };
    const early = nextTrainingLayout([source], plan, 1);
    expect(early.displacements).toEqual([]);
    const layout = nextTrainingLayout([source], plan, 2);
    expect(layout.displacements).toHaveLength(1);
    const moved = layout.entries.find((s) => s.id === source.id)!;
    expect(TrainingScheduleEntrySchema.parse(moved)).toMatchObject({
      laneMasks: expected,
      durationDays: 2,
      trainingLanes: 2,
      participantIds: ["first"],
    });
    const grid = trainingGridEntries(layout.entries, [source], 2);
    for (const day of [2, 3]) {
      for (const lane of [0, 1, 2]) {
        const intended =
          trainingLaneMask(moved, day) & (1 << lane)
            ? source.id
            : day === 2
              ? growing.id
              : undefined;
        expect(findEntryOccupyingCell(grid, day, lane)?.id).toBe(intended);
        expect(grid.filter((part) => findEntryOccupyingCell([part], day, lane))).toHaveLength(
          intended ? 1 : 0,
        );
      }
    }
    expect(source).not.toHaveProperty("laneMasks");
    expect(
      eligibleDrills(
        [{ ...camp, durationDays: 2, trainingLanes }],
        [source],
        [trainingPlayer("first")],
        { day: 1, lane: laneIndex },
        0,
        true,
      ),
    ).toEqual([]);
  },
);

test("a move checks beyond both the incoming drill and the currently released day", () => {
  const incoming = { ...entry, trainingLanes: 1, durationDays: 2 };
  const repeat = { ...entry, id: "repeat", startDay: 2, trainingLanes: 1, participantIds: ["a"] };
  const thursday = {
    ...repeat,
    id: "late",
    startDay: 4,
    durationDays: 1,
    laneIndex: 1,
    participantIds: [],
  };
  const layout = resolveTrainingLanes([repeat, thursday], [incoming], 2, true);
  expect(layout.displacements).toHaveLength(1);
  expect(layout.entries).toMatchObject([
    { id: "repeat", laneIndex: 2, laneMasks: "444", participantIds: ["a"] },
    thursday,
  ]);
  expect(repeat).not.toHaveProperty("laneMasks");
});

test("separately available lanes on different days cannot rescue a repeat", () => {
  const repeat = { ...entry, id: "repeat", trainingLanes: 1, participantIds: ["only"] };
  const tuesday = {
    ...repeat,
    id: "busy2",
    startDay: 2,
    durationDays: 1,
    laneIndex: 1,
    participantIds: [],
  };
  const wednesday = { ...tuesday, id: "busy3", startDay: 3, laneIndex: 2 };
  const incoming = { ...entry, trainingLanes: 1, durationDays: 1 };
  const existing = [repeat, tuesday, wednesday];
  const layout = resolveTrainingLanes(existing, [incoming], 1, true);
  expect(layout.entries).toEqual([tuesday, wednesday]);
  expect(layout.displacements).toMatchObject([{ source: repeat, day: 1, remaining: null }]);
  const option = { ...camp, durationDays: 1, trainingLanes: 1 };
  // Removing the repeat frees its player in the drawer simulation too.
  expect(
    eligibleDrills([option], existing, [trainingPlayer("only")], { day: 1, lane: 0 }, 1, true),
  ).toEqual([option]);
});

test("a mid-drill move leaves earlier days in place and keeps a split pair together thereafter", () => {
  const repeat = { ...entry, id: "prior", durationDays: 5, trainingLanes: 2 };
  const incoming = { ...entry, startDay: 3, durationDays: 2, laneIndex: 1, trainingLanes: 1 };
  const layout = resolveTrainingLanes([repeat], [incoming], 5, true);
  expect(layout.displacements).toHaveLength(1);
  expect(layout.entries[0]).toMatchObject({ laneIndex: 0, laneMasks: "33555" });
  const friday = {
    ...entry,
    id: "friday",
    startDay: 5,
    durationDays: 1,
    laneIndex: 2,
    trainingLanes: 1,
  };
  expect(resolveTrainingLanes([repeat, friday], [incoming], 5, true).entries).toEqual([friday]);
});

test("a reservation across locked today preserves only fully relocatable repeats", () => {
  const expanding = { ...entry, id: "new", weekNumber: 2, trainingLanes: 2, durationDays: 2 };
  const single = { ...entry, id: "one", startDay: 2, durationDays: 1, trainingLanes: 1 };
  const multi = { ...single, id: "many", laneIndex: 1, durationDays: 2, participantIds: ["a"] };
  const plan = {
    weekStart: "2027-01-04",
    changes: { "1-0": expanding },
    expandingIds: ["new"],
  };
  const current = [single, multi];
  expect(nextTrainingLayout(current, plan, 1).displacements).toHaveLength(0);
  const revealed = nextTrainingLayout(current, plan, 2);
  expect(revealed.displacements).toHaveLength(2);
  expect(revealed.entries.find((e) => e.id === single.id)).toMatchObject({ laneIndex: 2 });
  expect(revealed.entries.find((e) => e.id === multi.id)).toBeUndefined();
  expect(current.map((e) => e.startDay)).toEqual([2, 2]);
});

test("one-day drills move to an empty lane without pushing unrelated players aside", () => {
  const single = {
    ...entry,
    id: "moving",
    startDay: 2,
    trainingLanes: 1,
    durationDays: 1,
    participantIds: ["first"],
  };
  const neighbour = { ...single, id: "fixed", laneIndex: 1, participantIds: ["other"] };
  const plan = {
    weekStart: "2027-01-04",
    expandingIds: [entry.id],
    changes: { "1-0": { ...entry, trainingLanes: 1 } },
  };
  const next = nextTrainingEntries([neighbour, single], plan);
  expect(findEntryOccupyingCell(next, 2, 2)).toMatchObject({
    id: single.id,
    participantIds: ["first"],
  });
  expect(findEntryOccupyingCell(next, 2, 1)?.id).toBe(neighbour.id);
});

test("a displaced multi-day drill stays until confirmed completion and never repeats", () => {
  const shifted = {
    ...entry,
    durationDays: 2,
    laneMasks: "43",
    laneIndex: 2,
    daysCompleted: 1,
    status: "in_progress" as const,
  };
  const display = (booking: typeof entry) =>
    renderWithTooltips(
      <DashboardSaveProvider>
        <WeeklyTrainingScheduler
          trainingRevision="initial"
          currentWeek={1}
          displayWeek={1}
          managerProfileId="club"
          players={[]}
          trainingOptions={[camp]}
          scheduleEntries={[booking]}
          onRefresh={() => undefined}
        />
      </DashboardSaveProvider>,
    );
  expect(display(shifted)).toContain(camp.name);
  expect(display({ ...shifted, daysCompleted: 2 })).toContain(camp.name);
  const finished = { ...shifted, daysCompleted: 2, status: "completed" as const };
  expect(display(finished)).not.toContain(camp.name);
  expect(nextTrainingEntries([finished])).toEqual([]);
  expect(
    nextTrainingEntries([
      { ...finished, originalDurationDays: 2, durationDays: 1, laneMasks: "4", daysCompleted: 1 },
    ]),
  ).toEqual([]);
  expect(nextTrainingEntries([{ ...entry, status: "completed", daysCompleted: 3 }])).toHaveLength(
    1,
  );
});

test("insufficient capacity removes the entire repeat while protecting unrelated bookings", () => {
  const growing = { ...entry, trainingLanes: 2 };
  const moved = {
    ...entry,
    id: "moving",
    startDay: 2,
    durationDays: 2,
    trainingLanes: 2,
    participantIds: ["first"],
  };
  const other = {
    ...entry,
    id: "other",
    startDay: 3,
    laneIndex: 2,
    trainingLanes: 1,
    durationDays: 1,
  };
  const plan = { weekStart: "2027-01-04", expandingIds: [entry.id], changes: { "1-0": growing } };
  const final = nextTrainingEntries([moved, other], plan);
  expect(final.find((e) => e.id === moved.id)).toBeUndefined();
  expect(findEntryOccupyingCell(final, 3, 2)?.id).toBe(other.id);
});

test("an explicit next-week booking blocks any overlapping multi-day option, including hidden future days", () => {
  const player = trainingPlayer("free");
  const protectedDrill = {
    ...entry,
    id: "next",
    weekNumber: 2,
    startDay: 5,
    durationDays: 1,
    laneIndex: 2,
    trainingLanes: 1,
  };
  const cell = { day: 3, lane: 0 };
  const options = [camp, { ...camp, trainingLanes: 2 }, { ...camp, durationDays: 1 }];
  expect(
    eligibleDrills(options, [protectedDrill], [player], cell, 4, true, [protectedDrill]),
  ).toEqual(options.slice(1));
  expect(eligibleDrills(options, [protectedDrill], [player], cell, 4, true, [])).toEqual(options);
  expect(eligibleDrills(options, [], [player], cell, 1, false, [protectedDrill])).toEqual(
    options.slice(1),
  );
  expect(eligibleDrills(options, [protectedDrill], [player], { day: 4, lane: 0 }, 4, true)).toEqual(
    [options[2]],
  );
});
test("an adjacent repeat can relocate for a one-day drill but keeps its players busy", () => {
  const player = trainingPlayer("only");
  const occupied = {
    ...entry,
    trainingLanes: 1,
    laneIndex: 1,
    durationDays: 1,
    participantIds: [player.id],
  };
  const option = { ...camp, trainingLanes: 2, durationDays: 1 };
  expect(eligibleDrills([option], [occupied], [player], { day: 1, lane: 0 }, 1, true)).toEqual([]);
  expect(
    eligibleDrills([option], [occupied], [trainingPlayer("free")], { day: 1, lane: 0 }, 1, true),
  ).toEqual([option]);
});
test("each released lane opens the drawer with an independent remove control and continuing details appear once", () => {
  const html = renderAfterTraining("16:00:00", "2026-12-29", 2);
  expect(html.match(/training-released/g)).toHaveLength(3);
  expect(html.match(/Remove Wilderness Survival Camp/g)).toHaveLength(5);
  // One set for the active week, another for next Monday's repeat.
  expect(html.match(/Defensive Line Chemistry/g)).toHaveLength(2);
  expect(renderAfterTraining("16:00:00", "2026-12-29", 1)).not.toContain("training-released");
});

test("at midnight the whole repeat can be deleted separately from a locked occurrence", () => {
  const active = { ...entry, daysCompleted: 1 };
  const repeat = { ...entry, daysCompleted: 0, weekNumber: 2 };
  const after = rollingTrainingGrid([active], [repeat], 1, false);
  expect(after).toMatchObject([
    { weekNumber: 2, startDay: 1, durationDays: 1 },
    { weekNumber: 1, startDay: 2, durationDays: 2 },
  ]);
  expect(rollingTrainingGrid([active], [], 1, false)).toEqual(after.slice(1));
  expect(rollingTrainingGrid([active], [repeat], 1, true)).toEqual([repeat]);
});
