import { POSITION_ATTRIBUTE_PRIORITIES, STARTING_POSITIONS } from "@rugbyteam-manager/schemas";
import type {
  PositionGroup,
  PriorityAttributeKey,
  VirtualPlayer,
} from "@rugbyteam-manager/schemas";

const numberedPositions = [...STARTING_POSITIONS].sort((a, b) => a.number - b.number);
export type PlayerTemplateSelection = Pick<VirtualPlayer, "templatePosition" | "templateApplied">;
export type PlayerRatingKey =
  | PriorityAttributeKey
  | "constitution"
  | "aggression"
  | "energy"
  | "morale";

export function rosterPositions(speciality: PositionGroup | "ALL") {
  return numberedPositions.filter(
    (position) => speciality === "ALL" || position.unit === speciality,
  );
}

// A custom player can still have a selected template number without having used it.
export function rosterPosition(player: VirtualPlayer) {
  const position = templatePosition(player);
  return position === null ? "CUSTOM" : String(position);
}

function templatePosition(player: PlayerTemplateSelection) {
  return player.templateApplied === false ? null : (player.templatePosition ?? null);
}

export function rosterPositionOrder(player: VirtualPlayer) {
  return templatePosition(player) ?? numberedPositions.length + 1;
}

function rosterTemplate(player: PlayerTemplateSelection) {
  const number = templatePosition(player);
  return numberedPositions.find((p) => p.number === number);
}

export function rosterPositionLabel(player: VirtualPlayer) {
  return rosterTemplate(player)?.label ?? "Custom Setting";
}

export function playerAttributePriority(player: PlayerTemplateSelection, key: PlayerRatingKey) {
  // Undefined keeps the standard rating palette. Custom players get one star.
  if (key === "constitution" || key === "aggression" || key === "energy" || key === "morale") {
    return undefined;
  }
  const template = rosterTemplate(player);
  return template ? POSITION_ATTRIBUTE_PRIORITIES[template.number][key] : 1;
}

export function rosterGroup(player: VirtualPlayer, starters: ReadonlySet<string>) {
  if (player.status === "youth") {
    return 2;
  }
  return starters.has(player.id) ? 0 : 1;
}

export const synergyGroups = [
  "All club-mates",
  "A-side",
  "Starting XV",
  "Replacements",
  "Youth",
] as const;

// Direction matters. Use the template positions displayed in the matrix, even on the bench.
export function usesSynergyColor(selected: VirtualPlayer, mate: VirtualPlayer) {
  const own = templatePosition(selected);
  const other = templatePosition(mate);
  if (other === null) {
    return false;
  }
  if (own !== null && own >= 1 && own <= 8) {
    return other <= 9;
  }
  switch (own) {
    case 9: // Scrum-half
      return other <= 10 || other === 12;
    case 10: // Fly-half
      return other >= 9;
    case 12: // Inside Centre
      return other >= 9 && other <= 14;
    case 11: // Left Winger
    case 13: // Outside Centre
    case 14: // Right Winger
      return other >= 10 && other <= 14;
    case 15: // Fullback
      return other === 10 || other === 15;
    default: // No assigned template
      return true;
  }
}

export function synergyTeammates(
  players: ReadonlyArray<VirtualPlayer>,
  selected: VirtualPlayer,
  starters: ReadonlySet<string>,
  group: (typeof synergyGroups)[number],
  position: string,
  onlyAffected = false,
) {
  return players.filter((mate) => {
    if (
      mate.id === selected.id ||
      (position !== "ALL" && rosterPosition(mate) !== position) ||
      (onlyAffected && !usesSynergyColor(selected, mate))
    ) {
      return false;
    }
    switch (group) {
      case "A-side":
        return mate.status === "active";
      case "Starting XV":
        return rosterGroup(mate, starters) === 0;
      case "Replacements":
        return rosterGroup(mate, starters) === 1;
      case "Youth":
        return mate.status === "youth";
      default:
        return group === "All club-mates";
    }
  });
}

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
    assigned && p.status === "active" ? (p.lineupSlot ?? 26) : rosterPositionOrder(p);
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

// The desktop columns, mobile cards and player tooltips share the same order.
export const rosterCategories = [
  "ALL",
  "Core Physical",
  "Technical Skill",
  "Mental Skill",
] as const;
export type RosterCategory = (typeof rosterCategories)[number];

const attributeGroups = {
  "Core Physical": [
    ["constitution", "CON"],
    ["height", "Height"],
    ["strength", "STR"],
    ["speed", "SPD"],
    ["agility", "AGI"],
    ["stamina", "STA"],
  ],
  "Technical Skill": [
    ["handling", "HND"],
    ["tackling", "TCK"],
    ["rucking", "RCK"],
    ["kicking", "KCK"],
  ],
  "Mental Skill": [
    ["vision", "VIS"],
    ["composure", "CMP"],
    ["discipline", "DSC"],
    ["aggression", "AGG"],
    ["energy", "NRG"],
    ["morale", "MOR"],
  ],
} as const;

const allAttributes = Object.values(attributeGroups).flat();
export function rosterAttributes(category: RosterCategory) {
  return category === "ALL" ? allAttributes : attributeGroups[category];
}
