import { MAX_ACTIVE_PLAYERS, STARTING_POSITIONS } from "./player.js";
import { matchReplacementPositions } from "./replacement-priorities.ts";

interface LineupPlayer {
  id: string;
  status: string;
  createdAt?: string;
  lineupSlot?: number | null;
  templatePosition?: number | null;
  templateApplied?: boolean | null;
}

export function templatePosition(
  player: Pick<LineupPlayer, "templatePosition" | "templateApplied">,
) {
  return player.templateApplied === false ? null : (player.templatePosition ?? null);
}

// Training uses the published lineup. Bench slots 16–25 have no field role.
export function trainingPosition(
  player: Pick<LineupPlayer, "status" | "lineupSlot" | "templatePosition" | "templateApplied">,
) {
  const slot = player.lineupSlot;
  return player.status === "active" && slot && slot >= 1 && slot <= 15
    ? slot
    : templatePosition(player);
}

// A bulk save gives all players the same timestamp. Initial IDs end in a numeric slot.
type CreatedPlayer = Pick<LineupPlayer, "createdAt" | "id">;
export function byCreationOrder(a: CreatedPlayer, b: CreatedPlayer) {
  return (
    (a.createdAt ?? "").localeCompare(b.createdAt ?? "") ||
    a.id.localeCompare(b.id, "en", { numeric: true })
  );
}

export function starterIds(players: ReadonlyArray<LineupPlayer>) {
  const active = players.filter((p) => p.status === "active");
  const starters = active.filter(
    (p) =>
      typeof p.lineupSlot === "number" &&
      p.lineupSlot >= 1 &&
      p.lineupSlot <= STARTING_POSITIONS.length,
  );
  // Only an untouched squad uses provisional starters. A saved vacancy can
  // leave more reserves than there are numbered bench slots.
  const selected = active.some((p) => p.lineupSlot)
    ? starters
    : active.slice(0, STARTING_POSITIONS.length);
  return new Set(selected.map((p) => p.id));
}

export function hasStartingXV(players: ReadonlyArray<Pick<LineupPlayer, "status" | "lineupSlot">>) {
  const slots = new Set(
    players.flatMap((player) => (player.status === "active" ? [player.lineupSlot] : [])),
  );
  return STARTING_POSITIONS.every(({ number }) => slots.has(number));
}

// Use the original roster here. The display list groups duplicate templates
// together, and STARTING_POSITIONS is arranged by pitch coordinates.
export function autoAssignLineup(players: ReadonlyArray<LineupPlayer>) {
  const numberedPositions = [...STARTING_POSITIONS].sort((a, b) => a.number - b.number);
  const preferred = starterIds(players);
  let available = players
    .filter((player) => player.status === "active")
    .sort(
      (a, b) =>
        Number(preferred.has(b.id)) - Number(preferred.has(a.id)) ||
        (a.lineupSlot ?? 26) - (b.lineupSlot ?? 26),
    );
  const starters: Record<number, string | null> = {};
  function fill(
    matches: (player: LineupPlayer, position: (typeof STARTING_POSITIONS)[number]) => boolean,
  ) {
    for (const position of numberedPositions) {
      if (starters[position.number]) {
        continue;
      }
      const index = available.findIndex((player) => matches(player, position));
      starters[position.number] = index < 0 ? null : available.splice(index, 1)[0].id;
    }
  }

  // Prefer the specialist if legacy rows claim the same jersey, then protect
  // every other saved starter before considering anyone for a vacancy.
  fill(
    (player, position) =>
      player.lineupSlot === position.number && templatePosition(player) === position.number,
  );
  fill((player, position) => player.lineupSlot === position.number);
  const vacancies = numberedPositions.filter(({ number }) => !starters[number]);
  const assignments = matchReplacementPositions(
    vacancies.map(({ number }) => number),
    available.map(templatePosition),
  );
  for (const [slot, index] of assignments) {
    starters[slot] = available[index].id;
  }
  const selected = new Set(assignments.values());
  available = available.filter((_, index) => !selected.has(index));
  fill(() => true);

  return { starters, replacementIds: available.map((player) => player.id) };
}

// Complete lineups need no temporary selections. Never modify the supplied rows.
export function effectiveMatchLineup<T extends LineupPlayer>(players: ReadonlyArray<T>) {
  const active = players.filter((player) => player.status === "active" && player.id);
  const byId = new Map(active.map((player) => [player.id, player]));
  const ordered = [...byId.values()].sort((a, b) => (a.lineupSlot ?? 0) - (b.lineupSlot ?? 0));
  if (
    ordered.length >= STARTING_POSITIONS.length &&
    ordered.length <= MAX_ACTIVE_PLAYERS &&
    ordered.every((player, index) => player.lineupSlot === index + 1)
  ) {
    return ordered.map((player, index) => ({ player, lineupSlot: index + 1 }));
  }

  const { starters, replacementIds } = autoAssignLineup(ordered.sort(byCreationOrder));
  // Retain holes in a short-handed XV, so a specialist still plays in their own position.
  const slots = Array.from({ length: STARTING_POSITIONS.length }, (_, i) => starters[i + 1]);
  return [...slots, ...replacementIds].slice(0, MAX_ACTIVE_PLAYERS).flatMap((id, index) => {
    const player = id && byId.get(id);
    return player ? [{ player, lineupSlot: index + 1 }] : [];
  });
}

export function matchDayPlayerIds(players: ReadonlyArray<LineupPlayer>, matchDay: boolean) {
  return new Set(matchDay ? effectiveMatchLineup(players).map(({ player }) => player.id) : []);
}
