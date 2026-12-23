import {
  CreatePlayerInputSchema,
  MAX_ACTIVE_PLAYERS,
  STARTING_POSITIONS,
  TOTAL_INITIAL_SQUAD_SIZE,
  buildTemplateStats,
  generatePlayerName,
  generateRandomPlayerAge,
} from "@rugbyteam-manager/schemas";
import type { StartingPositionNumber } from "@rugbyteam-manager/schemas";

// Preserve creation order independently of pitch coordinates and the order of the template menu.
const templates = [
  1,
  2,
  3,
  4,
  5,
  6,
  7,
  8,
  9,
  10,
  11,
  12,
  13,
  14,
  15, // Starters
  1,
  2,
  3,
  4,
  7,
  9,
  10,
  11,
  13,
  15, // Replacements
  1,
  2,
  3,
  5,
  6,
  9,
  10,
  12,
  14,
  15, // Youth
] as const satisfies ReadonlyArray<StartingPositionNumber>;

export function generateInitialPlayers() {
  if (templates.length !== TOTAL_INITIAL_SQUAD_SIZE) {
    throw new Error("Incomplete squad template.");
  }
  const names = new Set<string>();
  return templates.map((number, slot) => {
    const position = STARTING_POSITIONS.find((item) => item.number === number);
    if (!position) {
      throw new Error("Unknown position template.");
    }
    const status = slot < MAX_ACTIVE_PLAYERS ? "active" : "youth";
    const age = generateRandomPlayerAge(status);
    const name = generatePlayerName(names);
    names.add(name);
    return CreatePlayerInputSchema.parse({
      name,
      status,
      age,
      positionGroup: position.unit,
      templatePosition: number,
      templateApplied: true,
      ...buildTemplateStats(number, status, age),
    });
  });
}
