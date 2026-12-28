import { z } from "zod";

const counts = z.object({ received: z.int().nonnegative(), expected: z.int().nonnegative() });
const period = z.object({
  league: counts,
  cup: counts,
  challenge: counts,
  friendly: counts,
});
export const clubStatusSchema = z.object({
  day: z.iso.date(),
  nextCheckAt: z.number().nullable(),
  position: z.int().positive().nullable(),
  today: period,
  week: period,
  season: period,
  championshipMovement: z.int().nullish(),
  challengeMovement: z.int().nullable(),
  delayedLeague: z.boolean(),
  delayedCup: z.boolean(),
  delayedOwn: z.boolean(),
  standingsPending: z.boolean(),
  drawPending: z.boolean(),
});
export type ClubStatus = z.infer<typeof clubStatusSchema>;
