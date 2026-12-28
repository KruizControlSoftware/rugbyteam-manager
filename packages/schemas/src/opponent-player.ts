import { z } from "zod";
import { HEIGHT_LABELS, PRIORITY_ATTRIBUTE_KEYS, STARTING_POSITIONS } from "./player.ts";

// The only public measurements are age in years and the height description.
export const OPPONENT_COLOURS = ["rose", "amber", "sky", "emerald"] as const;
const colour = z.enum(OPPONENT_COLOURS);
export type OpponentColour = z.infer<typeof colour>;
export const OpponentRatingsSchema = z.strictObject({
  template: z.enum(STARTING_POSITIONS.map((position) => position.code)).nullable(),
  quality: colour,
  age: z.int().min(15).max(36),
  height: z.enum(Object.values(HEIGHT_LABELS)),
  constitution: colour,
  energy: colour,
  morale: colour,
  skills: z.partialRecord(z.enum(PRIORITY_ATTRIBUTE_KEYS), colour),
});
export type OpponentRatings = z.infer<typeof OpponentRatingsSchema>;
