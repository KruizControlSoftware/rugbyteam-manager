import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import type { Schema } from "../../data/resource";
import {
  CreatePlayerInputSchema,
  VirtualPlayerSchema,
  calculateInitialPointsSpent,
  getInitialTrainingPointsPool,
} from "@rugbyteam-manager/schemas";
import { env } from "$amplify/env/create-player";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();

function requireOwner(owner: unknown): string {
  if (typeof owner !== "string") {
    throw new Error("The player owner value is missing or invalid.");
  }
  return owner;
}

export const handler: Schema["createCustomPlayer"]["functionHandler"] = async (event) => {
  const identity = event.identity;
  if (!identity || !("sub" in identity) || typeof identity.sub !== "string") {
    throw new Error("Unauthorized");
  }

  const { data: profile, errors: profileErrors } = await client.models.ManagerProfile.get({
    id: String(event.arguments.managerProfileId),
  });
  if (profileErrors?.length) {
    throw new Error(profileErrors[0]?.message ?? "Could not verify the manager profile.");
  }
  if (
    !profile ||
    !(profile.owner === identity.sub || String(profile.owner ?? "").startsWith(`${identity.sub}::`))
  ) {
    throw new Error("Not authorized to create a player for this manager profile.");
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
    managerAttunement: 50,
    availableTrainingPoints: remainingPoints,
  });

  const playerId = event.arguments.playerId;
  if (typeof playerId === "string" && playerId.length > 0) {
    const { data: existing, errors: existingErrors } = await client.models.Player.get({
      id: playerId,
    });
    if (existingErrors?.length) {
      throw new Error(existingErrors[0]?.message ?? "Could not load player for editing.");
    }
    if (
      !existing ||
      String(existing.managerProfileId) !== String(profile.id) ||
      !(
        existing.owner === identity.sub ||
        String(existing.owner ?? "").startsWith(`${identity.sub}::`)
      )
    ) {
      throw new Error("Not authorized to edit this player.");
    }
    const updated = await client.models.Player.update({
      id: playerId,
      name: player.name,
      status: player.status,
      positionGroup: player.positionGroup,
      age: player.age,
      constitution: player.constitution,
      height: player.height,
      strength: player.strength,
      speed: player.speed,
      agility: player.agility,
      stamina: player.stamina,
      handling: player.handling,
      tackling: player.tackling,
      rucking: player.rucking,
      kicking: player.kicking,
      vision: player.vision,
      composure: player.composure,
      discipline: player.discipline,
      availableTrainingPoints: remainingPoints,
    });
    if (updated.errors?.length || !updated.data) {
      throw new Error(updated.errors?.[0]?.message ?? "Could not update player.");
    }
    return { ...updated.data, owner: requireOwner(updated.data.owner) };
  }

  const created = await client.models.Player.create({
    id: player.id,
    owner: String(profile.owner ?? identity.sub),
    managerProfileId: String(profile.id),
    name: player.name,
    status: player.status,
    positionGroup: player.positionGroup,
    age: player.age,
    constitution: player.constitution,
    height: player.height,
    strength: player.strength,
    speed: player.speed,
    agility: player.agility,
    stamina: player.stamina,
    handling: player.handling,
    tackling: player.tackling,
    rucking: player.rucking,
    kicking: player.kicking,
    vision: player.vision,
    composure: player.composure,
    discipline: player.discipline,
    aggression: player.aggression,
    energy: player.energy,
    morale: player.morale,
    availableTrainingPoints: player.availableTrainingPoints,
    managerAttunement: 50,
    playerSynergies: JSON.stringify({}),
  });
  if (created.errors?.length || !created.data) {
    throw new Error(created.errors?.[0]?.message ?? "Could not create player.");
  }
  return { ...created.data, owner: requireOwner(created.data.owner) };
};
