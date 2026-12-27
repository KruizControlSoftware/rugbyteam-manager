import { STARTING_POSITIONS } from "@rugbyteam-manager/schemas";
import type { DraftLineup } from "@rugbyteam-manager/schemas/dashboard-drafts";
import { createDashboardSave } from "./dashboard-save";
import type { Retry } from "./recovery";

// Compare the actual published slots, including bench order. A draft can be
// saved, restored or undone independently of the team's published lineup.
export function lineupToPublish(
  lineup: DraftLineup,
  players: ReadonlyMap<string, { lineupSlot?: number | null }>,
) {
  const ids = [
    ...Array.from({ length: STARTING_POSITIONS.length }, (_, i) => lineup.starters[i + 1]),
    ...lineup.replacementIds,
  ];
  if (ids.length !== players.size || new Set(ids).size !== ids.length) {
    return null;
  }
  const assignments = [];
  for (const [index, playerId] of ids.entries()) {
    const player = playerId && players.get(playerId);
    if (!playerId || !player) {
      return null;
    }
    assignments.push({ playerId, lineupSlot: index + 1, previousSlot: player.lineupSlot ?? null });
  }
  return assignments.some((a) => a.lineupSlot !== a.previousSlot) ? assignments : null;
}

type Publication = {
  flush: () => Promise<string | null>;
  submit: (expectedDraft: string | null) => Promise<void>;
  finish: (expectedDraft: string | null) => void;
  refresh?: () => Promise<void>;
  failure: (error: unknown) => void;
};

// One operation per club dashboard. Planning panels can disappear and return
// while the server is still checking the original revision and assignments.
export function createLineupPublication(
  beginWrite: () => () => void,
  recover: (error: unknown, retry?: Retry) => boolean,
  setSaving: (saving: boolean) => void,
) {
  const save = createDashboardSave(beginWrite, recover, (key) => setSaving(key !== null));
  return {
    mount: save.mount,
    busy: save.busy,
    publish(job: Publication) {
      let expectedDraft: string | null | undefined;
      return save.run({
        key: "lineup",
        policy: "retry",
        async write(active) {
          // null is a valid draft version. Never replace it after a lost reply.
          if (expectedDraft === undefined) {
            expectedDraft = await job.flush();
          }
          if (active()) {
            await job.submit(expectedDraft);
            if (active()) {
              job.finish(expectedDraft);
            }
          }
        },
        refresh: job.refresh,
        failure: job.failure,
      });
    },
  };
}
