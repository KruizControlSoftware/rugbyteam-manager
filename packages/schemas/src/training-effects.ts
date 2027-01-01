import type { PlayerTrainingBenefit } from "./training.ts";
import type { PriorityAttributeKey } from "./player.ts";

export function trainingAgeGroup(age: number) {
  if (age <= 21) {
    return "Prodigy";
  }
  if (age <= 28) {
    return "Prime";
  }
  if (age <= 33) {
    return "Veteran";
  }
  return "Sage";
}

// Injury types and their base durations belong to the full match engine.
export function injuryRecoveryTime(age: number, duration: number) {
  const percent = { Prodigy: 50, Prime: 100, Veteran: 125, Sage: 150 }[trainingAgeGroup(age)];
  return Math.floor((duration * percent) / 100);
}

export function trainingEnergyCost(age: number, cost = 0) {
  if (age <= 21) {
    return Math.ceil((cost * 3) / 4);
  }
  if (age <= 28) {
    return cost;
  }
  return Math.floor((cost * (age <= 33 ? 5 : 6)) / 4);
}

// Allocate the rounded total exactly once, even on a retry covering several days.
export function trainingEnergyDue(
  age: number,
  cost: number | undefined,
  duration: number,
  from: number,
  through: number,
) {
  const total = trainingEnergyCost(age, cost);
  return Math.round((total * through) / duration) - Math.round((total * from) / duration);
}

export type TrainingAttribute = PriorityAttributeKey | "constitution" | "aggression";

function agePercent(age: number, key: TrainingAttribute) {
  const quick = key === "speed" || key === "agility";
  const power = key === "strength" || key === "stamina";
  const mental = key === "vision" || key === "composure";
  if (age <= 21) {
    if (quick) {
      return 150;
    }
    if (power || key === "discipline") {
      return 75;
    }
    if (mental) {
      return 50;
    }
  } else if (age <= 28) {
    if (power) {
      return 150;
    }
  } else {
    if (power || quick) {
      return age <= 33 ? 75 : 50;
    }
    if (mental || key === "discipline") {
      return 150;
    }
    if (age >= 34 && key === "aggression") {
      return 0;
    }
  }
  return 100;
}

function trainingPercent(current: number) {
  return current < 20 ? 150 : current < 40 ? 125 : current > 89 ? 80 : current > 79 ? 90 : 100;
}

export function teamSkillGain(current: number, base: number) {
  const factor = trainingPercent(current);
  const rounded = (factor < 100 ? Math.ceil : Math.floor)((base * factor) / 100);
  return Math.max(0, Math.min(100 - current, rounded));
}

export function trainingGain(age: number, key: TrainingAttribute, current: number, base = 0) {
  if (base <= 0) {
    const change = Math.max(-current, base);
    return { change, precise: change };
  }
  const ageFactor = agePercent(age, key);
  const ratingFactor = trainingPercent(current);
  // Keep the exact gain for Quality. Only the stored award is rounded down.
  // A Sage's blocked Aggression increase remains zero even with the minimum.
  const precise =
    ageFactor === 0
      ? 0
      : Math.min(100 - current, Math.max(1, (base * ageFactor * ratingFactor) / 10_000));
  return { change: Math.floor(precise), precise };
}

// Call only when a drill is finished or has been stopped permanently.
// Round the exact share once, with half points away from zero. A partial can be zero.
export function completedTrainingGain(
  normalGain: number,
  durationDays: number,
  processedDays: number,
) {
  if (processedDays <= 0) {
    return 0;
  }
  if (processedDays >= durationDays) {
    return normalGain;
  }
  const magnitude = Math.round((Math.abs(normalGain) * processedDays) / durationDays);
  return magnitude ? Math.sign(normalGain) * magnitude : 0;
}

export function trainingSynergy(benefit: PlayerTrainingBenefit, ages: ReadonlyArray<number>) {
  return (benefit.playerSynergy ?? 0) + (ages.some((age) => age >= 29) ? 1 : 0);
}

type Penalties = Partial<Record<PriorityAttributeKey | "synergy", number>>;
type LossTable = { daily: Penalties; week: Penalties; fortnight: Penalties };

const technical = { handling: 1, tackling: 1, rucking: 1, kicking: 1 };
const mental = { vision: 1, composure: 1 };
const physical = { speed: 1, agility: 1, strength: 1, stamina: 1 };
const veteranDaily = { ...physical, discipline: 1 };
const penalties: Record<ReturnType<typeof trainingAgeGroup>, LossTable> = {
  Prodigy: {
    daily: { strength: 2, stamina: 1, ...technical, discipline: 2 },
    week: {
      speed: 2,
      agility: 2,
      strength: 1,
      stamina: 2,
      handling: 1,
      tackling: 2,
      rucking: 2,
      kicking: 1,
      ...mental,
      discipline: 3,
      synergy: 2,
    },
    fortnight: {
      speed: 2,
      agility: 2,
      strength: 1,
      stamina: 1,
      handling: 2,
      tackling: 2,
      rucking: 3,
      kicking: 2,
      ...mental,
      discipline: 4,
      synergy: 4,
    },
  },
  Prime: {
    daily: { ...physical, ...technical, discipline: 1 },
    week: {
      ...physical,
      strength: 2,
      stamina: 2,
      ...technical,
      ...mental,
      discipline: 1,
      synergy: 1,
    },
    fortnight: {
      speed: 2,
      agility: 2,
      strength: 3,
      stamina: 3,
      ...technical,
      ...mental,
      discipline: 2,
      synergy: 3,
    },
  },
  Veteran: {
    daily: veteranDaily,
    week: {
      speed: 2,
      agility: 2,
      strength: 3,
      stamina: 3,
      ...technical,
      ...mental,
      discipline: 1,
      synergy: 1,
    },
    fortnight: {
      speed: 3,
      agility: 3,
      strength: 3,
      stamina: 3,
      ...technical,
      ...mental,
      discipline: 2,
      synergy: 2,
    },
  },
  Sage: {
    daily: veteranDaily,
    week: { speed: 3, agility: 3, strength: 3, stamina: 3, discipline: 1 },
    fortnight: {
      speed: 4,
      agility: 4,
      strength: 4,
      stamina: 4,
      ...technical,
      discipline: 2,
      synergy: 1,
    },
  },
};

export function trainingLosses(age: number, position: number | null) {
  const table = penalties[trainingAgeGroup(age)];
  if (age < 34 || !position) {
    return table;
  }
  if (position <= 8) {
    return { ...table, daily: { ...table.daily, agility: 2, stamina: 2 } };
  }
  if (position >= 11) {
    return { ...table, daily: { ...table.daily, speed: 2, agility: 2 } };
  }
  return table;
}

// Count UTC calendar boundaries. An interrupted worker can cross both deadlines.
export function trainingPenalty(
  table: LossTable,
  key: keyof Penalties,
  last: string | undefined,
  now: Date,
  days: number,
) {
  return lossAtDeadlines(
    last,
    now,
    days,
    table.daily[key] ?? 0,
    table.week[key] ?? 0,
    table.fortnight[key] ?? 0,
  );
}

export function lossAtDeadlines(
  last: string | undefined,
  now: Date,
  days: number,
  daily: number,
  week: number,
  fortnight: number,
) {
  const since =
    Math.floor(now.getTime() / 86_400_000) - Math.floor(Date.parse(last ?? "") / 86_400_000);
  const crossed = (deadline: number) => since >= deadline && since - days < deadline;
  return daily * days + (crossed(7) ? week : 0) + (crossed(14) ? fortnight : 0);
}

export function settlementDays(lastDate: unknown, today: string): number {
  if (typeof lastDate !== "string") {
    return 1;
  }
  const diff = Date.parse(`${today}T00:00:00Z`) - Date.parse(`${lastDate}T00:00:00Z`);
  return Number.isFinite(diff) && diff > 0 ? Math.max(1, Math.round(diff / 86_400_000)) : 1;
}
