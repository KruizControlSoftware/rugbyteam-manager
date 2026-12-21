import { Amplify } from "aws-amplify";
import { z } from "zod";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { env } from "$amplify/env/save-manager-lineup";
import type { Schema } from "../../data/resource";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();

const AssignmentsSchema = z.array(
  z.object({ playerId: z.string().min(1), lineupSlot: z.number().int().min(1).max(25) }),
);

export const handler: Schema["saveManagerLineup"]["functionHandler"] = async (event) => {
  const identity = event.identity;
  if (!identity || !("sub" in identity) || typeof identity.sub !== "string") {
    throw new Error("Unauthorized");
  }
  const managerProfileId = String(event.arguments.managerProfileId);
  const { data: profile, errors: profileErrors } = await client.models.ManagerProfile.get({
    id: managerProfileId,
  });
  if (profileErrors?.length) {
    throw new Error(profileErrors[0]?.message ?? "Could not verify the manager profile.");
  }
  if (
    !profile ||
    !(profile.owner === identity.sub || String(profile.owner ?? "").startsWith(`${identity.sub}::`))
  ) {
    throw new Error("Not authorized to save this lineup.");
  }
  if (profile.deletionDate) {
    throw new Error("A profile scheduled for deletion is managed as a bot.");
  }

  let raw: unknown = event.arguments.assignments;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw) as unknown;
    } catch {
      throw new Error("Lineup assignments are invalid JSON.");
    }
  }
  const parsed = AssignmentsSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error("Lineup assignments are invalid.");
  }
  const playerIds = new Set(parsed.data.map((assignment) => assignment.playerId));
  const slots = new Set(parsed.data.map((assignment) => assignment.lineupSlot));
  if (playerIds.size !== parsed.data.length || slots.size !== parsed.data.length) {
    throw new Error("A player or lineup slot was assigned more than once.");
  }

  const { data: players, errors: playerErrors } =
    await client.models.Player.listPlayersByManagerProfileId({ managerProfileId });
  if (playerErrors?.length) {
    throw new Error(playerErrors[0]?.message ?? "Could not load squad players.");
  }
  const ownPlayers = players.filter(
    (player) => String(player.owner ?? "") === String(profile.owner ?? ""),
  );
  const ownIds = new Set(ownPlayers.map((player) => String(player.id)));
  if (parsed.data.some((assignment) => !ownIds.has(assignment.playerId))) {
    throw new Error("Lineup includes a player outside this manager's squad.");
  }
  const slotsByPlayer = new Map(
    parsed.data.map((assignment) => [assignment.playerId, assignment.lineupSlot]),
  );
  for (let index = 0; index < ownPlayers.length; index += 10) {
    const batch = ownPlayers.slice(index, index + 10);
    const results = await Promise.all(
      batch.map((player) =>
        client.models.Player.update({
          id: String(player.id),
          lineupSlot: slotsByPlayer.get(String(player.id)) ?? null,
        }),
      ),
    );
    const failed = results.find((result) => result.errors?.length);
    if (failed?.errors?.length) {
      throw new Error(failed.errors[0]?.message ?? "Could not persist every lineup position.");
    }
  }
  return true;
};
