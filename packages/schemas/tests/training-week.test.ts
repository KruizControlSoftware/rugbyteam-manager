import { projectDailyDisplay } from "../src/daily-projection.ts";
import { VirtualPlayerSchema } from "../src/player.ts";
import { expect, test } from "vite-plus/test";
import {
  BUILTIN_TRAINING_OPTIONS,
  builtinDrill,
  TrainingScheduleEntrySchema,
  canFitInCell,
} from "../src/training.ts";

test("all built-in drills fit within five days and have distinct server-recognized references", () => {
  expect(BUILTIN_TRAINING_OPTIONS.length).toBeGreaterThan(0);
  for (const drill of BUILTIN_TRAINING_OPTIONS) {
    expect(builtinDrill(drill.id)).toBe(drill);
    expect(canFitInCell([], 1, 0, drill.durationDays, drill.trainingLanes)).toBe(true);
  }
});

test("schedule validation and planner reject weekend starts and Friday overflow", () => {
  for (const [startDay, durationDays, allowed] of [
    [1, 5, true],
    [4, 2, true],
    [5, 1, true],
    [5, 2, false],
    [6, 1, false],
    [7, 1, false],
  ] as const) {
    const entry = {
      id: "test",
      managerProfileId: "club",
      trainingOptionId: "option",
      exerciseName: "test",
      weekNumber: 1,
      startDay,
      durationDays,
      laneIndex: 0,
      trainingLanes: 1,
      participantIds: [],
    };
    expect(TrainingScheduleEntrySchema.safeParse(entry).success).toBe(allowed);
    expect(canFitInCell([], startDay, 0, durationDays, 1)).toBe(allowed);
  }
});

test("normal recovery waits for midnight to apply player losses", () => {
  const player = VirtualPlayerSchema.parse({
    name: "Test",
    id: "test",
    energy: 95,
    playerSynergies: { teammate: 1 },
  });
  const input = {
    players: [player],
    playerMetadata: [
      {
        playerId: "test",
        lastTrainedAttributes: {},
        lastTrainedSynergies: { teammate: "2026-12-16T21:00:00Z" },
      },
    ],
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
    todayMatches: [],
    now: new Date("2026-12-23T18:00:00Z"),
  };
  const result = projectDailyDisplay(input);
  expect(result.players[0]?.energy).toBe(100);
  expect(result.players[0]?.playerSynergies.teammate).toBe(1);
  expect(result.possibleBoundaryHits).toEqual({});
  expect(player.playerSynergies.teammate).toBe(1);
  const reversed = projectDailyDisplay({
    ...input,
    players: [{ ...player, strength: 100, playerSynergies: { teammate: 100 } }],
    playerMetadata: [
      {
        playerId: "test",
        lastTrainedAttributes: { strength: "2026-12-23T08:00:00Z" },
        lastTrainedSynergies: { teammate: "2026-12-23T08:00:00Z" },
      },
    ],
    lastProcessedGmtDate: "2026-12-23",
    now: new Date("2026-12-23T10:00:00Z"),
    trainingOptions: [
      {
        ...BUILTIN_TRAINING_OPTIONS[0],
        id: "opt",
        durationDays: 1,
        playerBenefit: { strength: 2, playerSynergy: 1 },
      },
    ],
    scheduleEntries: [
      {
        id: "entry",
        managerProfileId: "club",
        trainingOptionId: "opt",
        exerciseName: "test",
        weekNumber: 1,
        startDay: 3,
        laneIndex: 0,
        durationDays: 1,
        trainingLanes: 1,
        participantIds: ["test", "teammate"],
        status: "completed",
        daysCompleted: 1,
      },
    ],
  });
  expect(reversed.possibleBoundaryHits.test).toContain("Teammate synergy");
  expect(reversed.possibleBoundaryHits.test).not.toContain("teammate");
});

test("temporary lineups give the same displayed recovery as published lineups on both sides of 16:00 GMT", () => {
  const starter = VirtualPlayerSchema.parse({ name: "Starter", id: "starter", energy: 30 });
  const youth = VirtualPlayerSchema.parse({
    name: "Academy",
    id: "youth",
    status: "youth",
    energy: 30,
  });
  const input = {
    players: [starter, youth],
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
    todayMatches: [{ status: "scheduled" as const }],
  };
  for (const hour of ["10", "18"]) {
    const now = new Date("2026-12-23T" + hour + ":00:00Z");
    const result = projectDailyDisplay({ ...input, now });
    expect(result.players.map((p) => p.energy)).toEqual([42, 48]);
    expect(result.players[0].lineupSlot).toBeNull();
    const rest = projectDailyDisplay({ ...input, now, todayMatches: [] });
    expect(rest.players.map((p) => p.energy)).toEqual([48, 48]);
  }
  const reversed = projectDailyDisplay({
    ...input,
    now: new Date("2026-12-23T10:00:00Z"),
    lastProcessedGmtDate: "2026-12-23",
    todayMatches: [{ status: "completed" }],
    trainingOptions: [
      {
        ...BUILTIN_TRAINING_OPTIONS[0],
        id: "drill",
        durationDays: 1,
        playerBenefit: { energyCost: 5 },
      },
    ],
    scheduleEntries: [
      {
        id: "entry",
        managerProfileId: "club",
        trainingOptionId: "drill",
        exerciseName: "test",
        weekNumber: 1,
        startDay: 3,
        laneIndex: 0,
        durationDays: 1,
        trainingLanes: 1,
        participantIds: ["starter", "youth"],
        status: "completed",
        daysCompleted: 1,
      },
    ],
  });
  expect(reversed.players.map((p) => p.energy)).toEqual([34, 40]);
  expect(starter.energy).toBe(30);
  expect(starter.lineupSlot).toBeNull();
});

test("dashboard projection and daily settlement share age gains, synergy and energy before midnight", () => {
  const players = [22, 34].map((age, i) =>
    VirtualPlayerSchema.parse({
      name: "Player",
      id: i ? "older" : "player",
      age,
      templateApplied: true,
      templatePosition: i ? 11 : 1,
      strength: 50,
      agility: 40,
      speed: 40,
      energy: 30,
    }),
  );
  const result = projectDailyDisplay({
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
    currentWeek: 4,
    todayMatches: [],
    now: new Date("2026-12-23T23:59:00Z"),
    trainingOptions: [
      {
        ...BUILTIN_TRAINING_OPTIONS[0],
        id: "option",
        durationDays: 1,
        playerBenefit: { energyCost: 10, strength: 4 },
      },
    ],
    scheduleEntries: [
      TrainingScheduleEntrySchema.parse({
        id: "training",
        managerProfileId: "club",
        weekNumber: 4,
        startDay: 3,
        laneIndex: 0,
        durationDays: 1,
        trainingLanes: 1,
        exerciseName: "test",
        trainingOptionId: "option",
        participantIds: ["player", "older"],
      }),
    ],
  });
  expect(result.players[0]).toMatchObject({
    strength: 56,
    energy: 32,
    agility: 40,
    playerSynergies: { older: 1 },
  });
  expect(result.players[1]).toMatchObject({
    strength: 52,
    energy: 27,
    agility: 40,
    speed: 40,
    playerSynergies: { player: 1 },
  });
});

test("team projections award once, skip empty drills, and restore the actual pre-cap rating before 16:00", () => {
  const players = ["first", "second"].map((id) =>
    VirtualPlayerSchema.parse({ name: "Sample", id }),
  );
  const skills = {
    scrumCohesion: 19,
    lineoutSynchronisation: 20,
    halfbackLink: 99,
    defensiveLineChemistry: 40,
    setPieceRoutines: 80,
    phasePlayStructure: 90,
  };
  const drill = {
    ...BUILTIN_TRAINING_OPTIONS[0],
    durationDays: 1,
    teamBenefit: { scrumCohesion: 4, halfbackLink: 5 },
  };
  const entry = TrainingScheduleEntrySchema.parse({
    id: "test",
    managerProfileId: "club",
    weekNumber: 1,
    trainingOptionId: drill.id,
    exerciseName: drill.name,
    startDay: 3,
    laneIndex: 0,
    durationDays: 1,
    trainingLanes: 1,
    participantIds: players.map((p) => p.id),
  });
  const input = {
    players,
    playerMetadata: [],
    teamSkills: skills,
    lastTrainedSkills: {},
    currentWeek: 1,
    trainingOptions: [drill],
    scheduleEntries: [entry],
    todayMatches: [],
    now: new Date("2026-12-23T16:00:00Z"),
  };
  const projected = projectDailyDisplay(input).teamSkills;
  expect(projected).toEqual({ ...skills, scrumCohesion: 25, halfbackLink: 100 });
  expect(
    projectDailyDisplay({ ...input, scheduleEntries: [{ ...entry, participantIds: [] }] })
      .teamSkills,
  ).toEqual(skills);
  const timestamp = "2026-12-23T13:00:00Z";
  expect(
    projectDailyDisplay({
      ...input,
      teamSkills: projected,
      now: new Date(timestamp),
      lastProcessedGmtDate: "2026-12-23",
      lastTrainedSkills: { scrumCohesion: timestamp, halfbackLink: timestamp },
      scheduleEntries: [
        {
          ...entry,
          status: "completed",
          daysCompleted: 1,
          appliedTeamGains: { scrumCohesion: 6, halfbackLink: 1 },
        },
      ],
    }).teamSkills,
  ).toEqual(skills);
});

test.each([
  [2, 1, 3],
  [3, 1, 2],
  [3, 2, 4],
  [4, 2, 3],
  [5, 3, 4],
])(
  "projection honours %i-day drills stopped after %i days only at the next cutoff",
  (durationDays, daysCompleted, gain) => {
    const drill = {
      ...BUILTIN_TRAINING_OPTIONS[0],
      durationDays,
      playerBenefit: { energyCost: 24, strength: 4, moraleBoost: 6, aggression: -2 },
      teamBenefit: { scrumCohesion: 4 },
    };
    const entry = TrainingScheduleEntrySchema.parse({
      id: "test",
      managerProfileId: "club",
      weekNumber: 1,
      trainingOptionId: drill.id,
      exerciseName: drill.name,
      startDay: 1,
      laneIndex: 0,
      durationDays,
      daysCompleted,
      status: "in_progress",
      trainingLanes: 1,
      participantIds: ["first", "second"],
    });
    const input = {
      players: ["first", "second"].map((id) =>
        VirtualPlayerSchema.parse({
          name: "Sample",
          id,
          age: 25,
          energy: 30,
          strength: 50,
          aggression: 45,
          morale: 75,
        }),
      ),
      playerMetadata: [],
      teamSkills: {
        scrumCohesion: 19,
        lineoutSynchronisation: 20,
        halfbackLink: 99,
        defensiveLineChemistry: 40,
        setPieceRoutines: 80,
        phasePlayStructure: 90,
      },
      lastTrainedSkills: {},
      currentWeek: 1,
      trainingOptions: [drill],
      scheduleEntries: [],
      todayMatches: [],
      pendingTrainingCredits: JSON.stringify([{ entry, dueFrom: "2026-12-23" }]),
      now: new Date("2026-12-23T16:00:00Z"),
    };
    const display = projectDailyDisplay(input);
    expect(display.teamSkills.scrumCohesion).toBe(19 + gain);
    expect(input.teamSkills.scrumCohesion).toBe(19);
    for (const p of display.players) {
      expect(p).toMatchObject({
        energy: 48,
        strength: 50 + gain,
        morale: 75 + gain,
        aggression: 44,
      });
    }
    for (const prior of [new Date("2026-12-22T18:00:00Z"), new Date("2026-12-23T15:59:59Z")]) {
      expect(projectDailyDisplay({ ...input, now: prior }).players[0].strength).toBe(50);
    }
    expect(
      projectDailyDisplay({ ...input, lastProcessedGmtDate: "2026-12-23" }).players[0].strength,
    ).toBe(50 + gain);
    expect(
      projectDailyDisplay({
        ...input,
        lastProcessedGmtDate: "2026-12-23",
        pendingTrainingCredits: "[]",
      }).players[0].strength,
    ).toBe(50);
  },
);

test("in-progress bookings only charge energy until completion", () => {
  const option = {
    ...BUILTIN_TRAINING_OPTIONS[0],
    durationDays: 3,
    playerBenefit: { energyCost: 24, strength: 4 },
    teamBenefit: { scrumCohesion: 4 },
  };
  const result = projectDailyDisplay({
    players: [
      VirtualPlayerSchema.parse({ id: "first", name: "Sample", age: 25, energy: 30, strength: 50 }),
    ],
    playerMetadata: [],
    teamSkills: {
      scrumCohesion: 19,
      lineoutSynchronisation: 20,
      halfbackLink: 99,
      defensiveLineChemistry: 40,
      setPieceRoutines: 80,
      phasePlayStructure: 90,
    },
    lastTrainedSkills: {},
    currentWeek: 1,
    trainingOptions: [option],
    todayMatches: [],
    scheduleEntries: [
      TrainingScheduleEntrySchema.parse({
        id: "test",
        managerProfileId: "club",
        weekNumber: 1,
        trainingOptionId: option.id,
        exerciseName: option.name,
        startDay: 2,
        laneIndex: 0,
        durationDays: 3,
        daysCompleted: 1,
        status: "in_progress",
        trainingLanes: 1,
        participantIds: ["first"],
      }),
    ],
    now: new Date("2026-12-23T16:00:00Z"),
  });
  expect(result.teamSkills.scrumCohesion).toBe(19);
  expect(result.players[0]).toMatchObject({ energy: 34, strength: 50 });
});

test("a displaced Friday booking still projects the entire gain and energy cost", () => {
  const option = {
    ...BUILTIN_TRAINING_OPTIONS[0],
    durationDays: 3,
    playerBenefit: { energyCost: 24, strength: 4 },
    teamBenefit: { scrumCohesion: 4 },
  };
  const result = projectDailyDisplay({
    players: [
      VirtualPlayerSchema.parse({ id: "first", name: "Sample", age: 25, energy: 30, strength: 50 }),
    ],
    playerMetadata: [],
    teamSkills: {
      scrumCohesion: 19,
      lineoutSynchronisation: 20,
      halfbackLink: 99,
      defensiveLineChemistry: 40,
      setPieceRoutines: 80,
      phasePlayStructure: 90,
    },
    lastTrainedSkills: {},
    currentWeek: 1,
    trainingOptions: [option],
    todayMatches: [],
    scheduleEntries: [
      TrainingScheduleEntrySchema.parse({
        id: "test",
        managerProfileId: "club",
        weekNumber: 1,
        trainingOptionId: option.id,
        exerciseName: option.name,
        startDay: 5,
        laneIndex: 0,
        durationDays: 1,
        originalDurationDays: 3,
        trainingLanes: 1,
        participantIds: ["first"],
      }),
    ],
    now: new Date("2026-12-25T16:00:00Z"),
  });
  expect(result.teamSkills.scrumCohesion).toBe(25);
  expect(result.players[0]).toMatchObject({ energy: 18, strength: 56 });
});
