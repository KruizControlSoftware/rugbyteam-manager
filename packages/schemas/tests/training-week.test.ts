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

test("normal recovery and decay to zero do not warn or change stored data", () => {
  const player = VirtualPlayerSchema.parse({
    name: "Test",
    id: "test",
    energy: 95,
    playerSynergies: { teammate: 1 },
  });
  const input = {
    players: [player],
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
    todayMatches: [],
    now: new Date("2026-12-23T18:00:00Z"),
  };
  const result = projectDailyDisplay(input);
  expect(result.players[0]?.energy).toBe(100);
  expect(result.players[0]?.playerSynergies.teammate).toBe(0);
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
  expect(reversed.players.map((p) => p.energy)).toEqual([35, 41]);
  expect(starter.energy).toBe(30);
  expect(starter.lineupSlot).toBeNull();
});
