import { calculatePlayerQualityGain, VirtualPlayerSchema } from "../src/player.ts";
import { expect, test } from "vite-plus/test";
import {
  completedTrainingGain,
  trainingAgeGroup,
  teamSkillGain,
  trainingGain,
  trainingEnergyCost,
  trainingEnergyDue,
  injuryRecoveryTime,
  trainingSynergy,
  trainingLosses,
  trainingPenalty,
} from "../src/training-effects.ts";
import { TacticalUnitsSchema, tacticalPositions } from "../src/tactical-units.ts";
import {
  applyTeamTraining,
  reviewedSeed,
  evaluateTeamSkillDecay,
  DECAYABLE_TEAM_SKILLS,
  TrainingOptionSchema,
  BUILTIN_TRAINING_OPTIONS,
} from "../src/training.ts";

test("unit overlap includes each eligible position once and rejects ambiguous or invalid lists", () => {
  expect([...tacticalPositions(["Half-back pairing", "Five-eighth"])]).toEqual([9, 10, 12]);
  expect([...tacticalPositions(["Three-quarters", "Back three"])]).toEqual([11, 12, 13, 14, 15]);
  expect(tacticalPositions(["All"]).size).toBe(15);
  for (const units of [[], ["All", "Forwards"], ["unknown"], ["Forwards", "Forwards"]]) {
    expect(TacticalUnitsSchema.safeParse(units).success).toBe(false);
  }
  expect(BUILTIN_TRAINING_OPTIONS).toHaveLength(30);
  expect(
    BUILTIN_TRAINING_OPTIONS.find((d) => d.name === "Olympic Power & Sled Push")?.tacticalUnits,
  ).toEqual(["Forwards"]);
  expect(
    BUILTIN_TRAINING_OPTIONS.filter((d) => d.tacticalUnits?.length === 2).map((d) => d.name),
  ).toEqual([
    "Tactical Territory Kick-Tennis",
    "Goal & Tactical Kicking Lab",
    "Cross-Field & Drop-Goal Clinic",
  ]);
  expect(
    BUILTIN_TRAINING_OPTIONS.find((d) => d.name === "In-House Probables vs Possibles")
      ?.tacticalUnits,
  ).toEqual(["All"]);
  for (const drill of BUILTIN_TRAINING_OPTIONS) {
    expect(drill.tacticalUnits, drill.name).toBeDefined();
    expect(TrainingOptionSchema.safeParse(drill).success, drill.name).toBe(true);
  }
});

test("reviewed limits cover every drill and preserve edited catalog copies", () => {
  expect(BUILTIN_TRAINING_OPTIONS.map((d) => d.maxParticipants)).toEqual([
    16, 16, 6, 25, 35, 35, 15, 12, 35, 10, 24, 35, 35, 18, 6, 16, 24, 15, 6, 35, 25, 6, 35, 25, 14,
    35, 35, 35, 23, 10,
  ]);
  const recovery = BUILTIN_TRAINING_OPTIONS[29];
  const old = { ...recovery, maxParticipants: 35, createdAt: "a", updatedAt: "a" };
  expect(reviewedSeed(old)?.maxParticipants).toBe(10);
  expect(reviewedSeed({ ...old, updatedAt: "b" })).toBeUndefined();
  expect(reviewedSeed({ ...old, maxParticipants: 22 })).toBeUndefined();
  for (const index of [14, 15, 16, 18]) {
    const single = {
      ...BUILTIN_TRAINING_OPTIONS[index],
      maxParticipants: 1,
      level: "Individual",
      createdAt: "a",
      updatedAt: "a",
    };
    expect(reviewedSeed(single)?.level).toBe("Group");
  }
});

test("age shifts, integer awards and precise gains use the same starting value", () => {
  expect([15, 21, 22, 28, 29, 33, 34, 36].map(trainingAgeGroup)).toEqual([
    "Prodigy",
    "Prodigy",
    "Prime",
    "Prime",
    "Veteran",
    "Veteran",
    "Sage",
    "Sage",
  ]);
  expect(trainingGain(20, "strength", 30, 3)).toEqual({ precise: 2.8125, change: 2 });
  expect(trainingGain(21, "agility", 19, 3)).toEqual({ precise: 6.75, change: 6 });
  expect(trainingGain(21, "vision", 40, 3)).toEqual({ precise: 1.5, change: 1 });
  expect(trainingGain(22, "strength", 40, 3)).toEqual({ precise: 4.5, change: 4 });
  expect(trainingGain(29, "speed", 80, 3)).toEqual({ precise: 2.025, change: 2 });
  expect(trainingGain(34, "strength", 90, 1)).toEqual({ precise: 1, change: 1 });
  expect(trainingGain(34, "strength", 100, 1)).toEqual({ precise: 0, change: 0 });
  expect(trainingGain(34, "aggression", 20, 5).change).toBe(0);
  expect(trainingGain(34, "aggression", 40, -3).change).toBe(-3);
  expect(trainingGain(34, "discipline", 99, 4)).toEqual({ precise: 1, change: 1 });
  expect(
    [19, 20, 39, 40, 79, 80, 89, 90].map((v) => trainingGain(22, "handling", v, 10).change),
  ).toEqual([15, 12, 12, 10, 10, 9, 9, 8]);
});

test("daily energy instalments add up and one mentor bonus applies even without base synergy", () => {
  expect([15, 22, 29, 34].map((age) => trainingEnergyCost(age, 22))).toEqual([17, 22, 27, 33]);
  expect([15, 22, 29, 34].map((age) => injuryRecoveryTime(age, 10))).toEqual([5, 10, 12, 15]);
  expect(trainingEnergyDue(21, 22, 3, 0, 1) + trainingEnergyDue(21, 22, 3, 1, 3)).toBe(17);
  expect(trainingSynergy({}, [21, 29, 34])).toBe(1);
  expect(trainingSynergy({ playerSynergy: 1 }, [29, 29])).toBe(2);
  expect(trainingSynergy({}, [22, 28])).toBe(0);
});

test("daily losses never stack for overlapping units and deadlines use GMT dates", () => {
  const now = new Date("2026-12-30T00:01:00Z");
  const loss = trainingLosses(15, 1);
  expect(trainingPenalty(loss, "discipline", "2026-12-23T23:59:59Z", now, 1)).toBe(5);
  expect(trainingPenalty(loss, "discipline", "2026-12-22", now, 1)).toBe(2);
  expect(trainingPenalty(loss, "synergy", "2026-12-16", now, 1)).toBe(4);
  expect(trainingPenalty(loss, "synergy", "2026-12-16", now, 8)).toBe(6);
  expect(trainingLosses(34, 8).daily).toMatchObject({ agility: 2, stamina: 2, speed: 1 });
  expect(trainingLosses(34, 10).daily).toMatchObject({ agility: 1, stamina: 1, speed: 1 });
  for (const slot of [11, 12, 13, 14, 15]) {
    expect(trainingLosses(34, slot).daily).toMatchObject({ agility: 2, stamina: 1, speed: 2 });
  }
});

test("fractional training gains round half-way values only once", () => {
  const player = VirtualPlayerSchema.parse({ name: "Sample", id: "p", templateApplied: false });
  const after = { ...player, strength: player.strength + 1.595 };
  expect(calculatePlayerQualityGain(player, after)).toBe(0.15);
});

test("age 15 receives all Prodigy modifiers", () => {
  for (const key of [
    "speed",
    "agility",
    "strength",
    "stamina",
    "vision",
    "composure",
    "discipline",
  ] as const) {
    expect(trainingGain(15, key, 50, 5)).toEqual(trainingGain(21, key, 50, 5));
  }
  expect(trainingLosses(15, 1)).toEqual(trainingLosses(21, 1));
  expect(trainingEnergyCost(15, 17)).toBe(trainingEnergyCost(21, 17));
});

const initialSkills = {
  scrumCohesion: 19,
  lineoutSynchronisation: 20,
  halfbackLink: 39,
  defensiveLineChemistry: 40,
  setPieceRoutines: 80,
  phasePlayStructure: 90,
};
test("team gains round only by rating and cap, with no age, mentor or player multipliers", () => {
  expect([19, 20, 39, 40, 79, 80, 89, 90, 99, 100].map((v) => teamSkillGain(v, 7))).toEqual([
    10, 8, 8, 7, 7, 7, 7, 6, 1, 0,
  ]);
  const skills = { ...initialSkills };
  const trained = {};
  const benefits = Object.fromEntries(DECAYABLE_TEAM_SKILLS.map((k) => [k, 10]));
  expect(applyTeamTraining(skills, trained, benefits, false, "2026-12-30")).toEqual({});
  expect(skills).toEqual(initialSkills);
  expect(trained).toEqual({});
  const gains = applyTeamTraining(skills, trained, benefits, true, "2026-12-30");
  expect(Object.values(gains)).toEqual([15, 12, 12, 10, 9, 8]);
  expect(Object.values(trained)).toEqual(Array(6).fill("2026-12-30"));
  skills.phasePlayStructure = 100;
  expect(applyTeamTraining(skills, trained, { phasePlayStructure: 3 }, true, "2026-12-31")).toEqual(
    { phasePlayStructure: 0 },
  );
  expect(trained).toMatchObject({ phasePlayStructure: "2026-12-31" });
});

test("each team skill loses one daily and incurs only the missed GMT deadlines after training", () => {
  const dates = {
    scrumCohesion: "2026-12-23T23:59:59Z",
    lineoutSynchronisation: "2026-12-16",
    halfbackLink: "2026-12-22",
    defensiveLineChemistry: "2026-12-30",
    setPieceRoutines: "2026-12-15",
  };
  const now = new Date("2026-12-30T23:59:59Z");
  expect(Object.values(evaluateTeamSkillDecay(initialSkills, dates, now).updatedSkills)).toEqual([
    16, 15, 38, 39, 79, 89,
  ]);
  expect(
    evaluateTeamSkillDecay(initialSkills, dates, now, 8).updatedSkills.lineoutSynchronisation,
  ).toBe(6);
  expect(
    evaluateTeamSkillDecay({ ...initialSkills, scrumCohesion: 2 }, dates, now).updatedSkills
      .scrumCohesion,
  ).toBe(0);
});

test.each([
  [2, 0, 9, 0],
  [2, 1, 9, 5],
  [2, 1, 1, 1],
  [2, 2, 9, 9],
  [3, 0, 10, 0],
  [3, 1, 10, 3],
  [3, 1, 1, 0],
  [3, 2, 1, 1],
  [3, 1, 3, 1],
  [3, 2, 3, 2],
  [3, 2, 10, 7],
  [3, 3, 10, 10],
  [3, 2, 0, 0],
  [3, 3, -2, -2],
  [3, 1, -2, -1],
  [2, 1, -3, -2],
  [3, 2, 50, 33],
  [4, 1, 10, 3],
  [4, 2, 8, 4],
  [4, 3, -2, -2],
  [5, 1, -2, 0],
  [5, 2, -5, -2],
  [5, 3, 8, 5],
  [5, 4, 10, 8],
])(
  "a %i-day drill ending after %i days awards %i adjusted to %i",
  (duration, days, gain, expected) => {
    expect(completedTrainingGain(gain, duration, days)).toBe(expected);
  },
);
