import type { Schema } from "../../data/resource";
import {
  CreatePlayerInputSchema,
  INITIAL_TRAINING_POINTS_POOL,
  VirtualPlayerSchema,
  calculateInitialPointsSpent,
} from "@rugbyteam-manager/schemas";

export const handler: Schema["createCustomPlayer"]["functionHandler"] = async (event) => {
  const identity = event.identity;
  if (!identity || !("sub" in identity)) {
    throw new Error("Unauthorized");
  }

  // 1. Validate inputs & enforce the 5,000-point budget on the server
  const validatedInput = CreatePlayerInputSchema.parse(event.arguments);
  const pointsSpent = calculateInitialPointsSpent(validatedInput);
  const remainingPoints = INITIAL_TRAINING_POINTS_POOL - pointsSpent;

  // 2. Construct the full 19-attribute player with canonical defaults
  const player = VirtualPlayerSchema.parse({
    id: crypto.randomUUID(),
    ...validatedInput,
    age: 15,
    aggression: 75,
    energy: 100,
    morale: 0,
    availableTrainingPoints: remainingPoints,
  });

  const now = new Date().toISOString();

  return {
    ...player,
    managerProfileId: event.arguments.managerProfileId,
    owner: identity.sub,
    createdAt: now,
    updatedAt: now,
  };
};
