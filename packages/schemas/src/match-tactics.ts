import { z } from "zod";

// The placeholder engine runs four minutes from the actual server start.
export const LIVE_MATCH_WINDOW_MS = 240_000;
export const WATCH_WINDOW_MS = 10_000;
export const WATCH_RENEWAL_MS = 15_000;
export const WATCH_LEASE_MS = 3 * WATCH_RENEWAL_MS;
export const INSTRUCTION_COOLDOWN_MS = 15_000;

export function instructionSecondsLeft(until: number, now: number) {
  return Math.max(0, Math.ceil((until - now) / 1000));
}

export function matchCommandsOpen(started: number | null, now: number, finished: boolean) {
  return !finished && started !== null && now >= started && now < started + LIVE_MATCH_WINDOW_MS;
}

export const TacticSchema = z.object({
  switchId: z.enum([
    "blitzDefense",
    "territoryKick",
    "wideTempo",
    "pickAndGo",
    "jackalContest",
    "benchImpact",
  ]),
  enabled: z.boolean(),
});
export type TacticId = z.infer<typeof TacticSchema>["switchId"];

export const DEFAULT_TACTICS: Readonly<Record<TacticId, boolean>> = {
  blitzDefense: false,
  territoryKick: true,
  wideTempo: false,
  pickAndGo: true,
  jackalContest: false,
  benchImpact: false,
};

// Earlier checkpoints only had a switch and its value. Versioned settings
// always win over that baseline, even when the new value is explicitly false.
export const SavedTacticSchema = TacticSchema.extend({
  version: z
    .string()
    .regex(/^\d{13}-[0-9a-f]{32}$/)
    .optional(),
});
export type SavedTactic = z.infer<typeof SavedTacticSchema>;

export function latestTactics(
  current: ReadonlyArray<SavedTactic>,
  updates: ReadonlyArray<SavedTactic>,
) {
  const values = new Map(current.map((item) => [item.switchId, item]));
  for (const update of updates) {
    const saved = values.get(update.switchId);
    if (!saved || (update.version ?? "") > (saved.version ?? "")) {
      values.set(update.switchId, update);
    }
  }
  return [...values.values()];
}
