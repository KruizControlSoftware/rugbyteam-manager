import type { Schema } from "../../data/resource";
import {
  CreatePlayerInputSchema,
  VirtualPlayerSchema,
  calculateInitialPointsSpent,
  getInitialTrainingPointsPool,
} from "@rugbyteam-manager/schemas";

export const handler: Schema["createCustomPlayer"]["functionHandler"] = async (event) => {
  const identity = event.identity;
  if (!identity || !("sub" in identity)) {
    throw new Error("Unauthorized");
  }

  const validatedInput = CreatePlayerInputSchema.parse(event.arguments);
  const pool = getInitialTrainingPointsPool(validatedInput.status, validatedInput.age);
  const pointsSpent = calculateInitialPointsSpent(validatedInput);
  const remainingPoints = pool - pointsSpent;

  const player = VirtualPlayerSchema.parse({
    id: crypto.randomUUID(),
    ...validatedInput,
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
