import {
  POSITION_ATTRIBUTE_PRIORITIES,
  STARTING_POSITIONS,
  templatePosition,
} from "@rugbyteam-manager/schemas";
import type {
  PositionGroup,
  PriorityAttributeKey,
  VirtualPlayer,
} from "@rugbyteam-manager/schemas";
import type { DraftLineup } from "@rugbyteam-manager/schemas/dashboard-drafts";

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

export function rosterPositionOrder(player: VirtualPlayer) {
  return templatePosition(player) ?? numberedPositions.length + 1;
}

function rosterTemplate(player: PlayerTemplateSelection) {
  const number = templatePosition(player);
  return numberedPositions.find((p) => p.number === number);
}

export function rosterPositionLabel(player: PlayerTemplateSelection) {
  return rosterTemplate(player)?.label ?? "Custom Setting";
}

export function rosterPositionCode(player: PlayerTemplateSelection) {
  return rosterTemplate(player)?.code;
}

export function qualityStars(value: number) {
  return Math.max(1, Math.ceil(value / 20));
}

export function playerAttributePriority(player: PlayerTemplateSelection, key: PlayerRatingKey) {
  // Undefined keeps the standard rating palette. Custom players get one star.
  if (key === "constitution" || key === "aggression" || key === "energy" || key === "morale") {
    return undefined;
  }
  const template = rosterTemplate(player);
  return template ? POSITION_ATTRIBUTE_PRIORITIES[template.number][key] : 1;
}

export const rosterColors = ["text-green-400", "text-blue-400", "text-orange-400"] as const;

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

export { autoAssignLineup, byCreationOrder, starterIds } from "@rugbyteam-manager/schemas";

export function sameLineup(a: DraftLineup, b: DraftLineup) {
  return (
    numberedPositions.every(({ number }) => a.starters[number] === b.starters[number]) &&
    a.replacementIds.length === b.replacementIds.length &&
    a.replacementIds.every((id, index) => id === b.replacementIds[index])
  );
}

// Partial lineups and bench-only edits also need protection. A synced private
// draft can still differ from the published lineup.
export function autoAssignAction(current: DraftLineup, saved: DraftLineup, proposed: DraftLineup) {
  if (sameLineup(current, proposed)) {
    return "unchanged";
  }
  return sameLineup(current, saved) ? "assign" : "confirm";
}

export function changedStartingPositions(current: DraftLineup, proposed: DraftLineup) {
  return numberedPositions.filter(
    ({ number }) => current.starters[number] !== proposed.starters[number],
  );
}

export function autoAssignMessage(current: DraftLineup, proposed: DraftLineup) {
  const changed = changedStartingPositions(current, proposed);
  if (!changed.length) {
    return "Updated the replacements.";
  }
  const action = changed.every(({ number }) => !current.starters[number])
    ? "Auto-filled"
    : "Updated";
  return `${action} ${changed.length} starting position${changed.length === 1 ? "" : "s"}.`;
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
