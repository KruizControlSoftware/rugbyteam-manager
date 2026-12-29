import { changedStartingPositions } from "./roster";
import { DraftLineupSchema } from "@rugbyteam-manager/schemas/dashboard-drafts";
import type { DraftLineup } from "@rugbyteam-manager/schemas/dashboard-drafts";

// Bench order is derived. A move between the bench and the pitch is already
// visible at the affected position. Only report other changes in squad membership.
function uniqueReplacements(side: DraftLineup, other: DraftLineup) {
  const otherSquad = new Set([...Object.values(other.starters), ...other.replacementIds]);
  return side.replacementIds.filter((id) => !otherSquad.has(id));
}

export function lineupDifferences(currentRaw: string, offlineRaw: string) {
  const current = DraftLineupSchema.parse(JSON.parse(currentRaw));
  const offline = DraftLineupSchema.parse(JSON.parse(offlineRaw));
  const changedPositions = changedStartingPositions(current, offline).map(({ number, label }) => ({
    label: number + ". " + label,
    lineupSlot: number,
    current: current.starters[number],
    offline: offline.starters[number],
  }));
  const currentOnly = uniqueReplacements(current, offline);
  const offlineOnly = uniqueReplacements(offline, current);
  const changedReplacements = Array.from(
    { length: Math.max(currentOnly.length, offlineOnly.length) },
    (_, index) => ({
      label: "Replacement",
      lineupSlot: null,
      current: currentOnly[index] ?? null,
      offline: offlineOnly[index] ?? null,
    }),
  );
  return [...changedPositions, ...changedReplacements];
}
