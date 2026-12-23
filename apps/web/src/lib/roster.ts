import type { VirtualPlayer } from "@rugbyteam-manager/schemas";

// A bulk save gives all players the same timestamp. Initial IDs end in a numeric slot.
type CreatedPlayer = { createdAt: string; id: string };
export function byCreationOrder(a: CreatedPlayer, b: CreatedPlayer) {
  return (
    a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id, "en", { numeric: true })
  );
}

// Preserve creation order within ties. Custom players follow numbered templates.
export function orderedRoster(players: ReadonlyArray<VirtualPlayer>) {
  const assigned = players.some(
    (player) => player.status === "active" && player.lineupSlot !== null,
  );
  const position = (p: VirtualPlayer) =>
    assigned && p.status === "active"
      ? (p.lineupSlot ?? 26)
      : p.templateApplied === false
        ? 16
        : (p.templatePosition ?? 16);
  return [...players].sort(
    (a, b) =>
      Number(a.status === "youth") - Number(b.status === "youth") || position(a) - position(b),
  );
}

export function starterIds(players: ReadonlyArray<VirtualPlayer>) {
  const active = players.filter((p) => p.status === "active");
  const starters = active.filter((p) => p.lineupSlot !== null && p.lineupSlot <= 15);
  const provisional = active
    .filter((p) => p.lineupSlot === null)
    .slice(0, Math.max(0, 15 - starters.length));
  return new Set([...starters, ...provisional].map((p) => p.id));
}
