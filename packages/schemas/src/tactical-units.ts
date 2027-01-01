import { z } from "zod";

export const TACTICAL_UNITS = {
  All: Array.from({ length: 15 }, (_, i) => i + 1),
  Forwards: [1, 2, 3, 4, 5, 6, 7, 8],
  "Half-back pairing": [9, 10],
  "Three-quarters": [11, 12, 13, 14],
  "Back three": [11, 14, 15],
  "Five-eighth": [10, 12],
} as const;

export type TacticalUnit = keyof typeof TACTICAL_UNITS;
export const tacticalUnitNames = Object.keys(TACTICAL_UNITS).filter((key): key is TacticalUnit =>
  Object.hasOwn(TACTICAL_UNITS, key),
);
export const TacticalUnitsSchema = z
  .array(z.enum(tacticalUnitNames))
  .min(1)
  .max(5)
  .refine(
    (units) =>
      new Set(units).size === units.length && (!units.includes("All") || units.length === 1),
    "Choose All or one or more distinct tactical units.",
  );

export function tacticalPositions(units: ReadonlyArray<TacticalUnit>) {
  return new Set(units.flatMap((unit) => [...TACTICAL_UNITS[unit]]));
}
