import { z } from "zod";
import { MAX_ACTIVE_PLAYERS, TOTAL_INITIAL_SQUAD_SIZE } from "@rugbyteam-manager/schemas";
import { ManagerDataError } from "./manager-data";
import { loadAmplifyDataClient } from "./load-amplify-data-client";

const publication = z.object({
  revision: z.number().int().nonnegative(),
  draft: z.string().nullable(),
  players: z
    .array(
      z.object({
        id: z.string().min(1),
        status: z.enum(["active", "youth"]),
        lineupSlot: z.number().int().min(1).max(MAX_ACTIVE_PLAYERS).nullable(),
      }),
    )
    .max(TOTAL_INITIAL_SQUAD_SIZE),
});

// Keep the owner's unpublished draft paired with its actual base revision.
// Never combine a newer revision with old slots from the player index.
export async function publishedLineup(managerProfileId: string) {
  const client = await loadAmplifyDataClient();
  const { data, errors } = await client.queries.getManagerLineup({ managerProfileId });
  if (errors?.length || !data) {
    throw new ManagerDataError("squad", { errors });
  }
  const parsed = publication.safeParse(typeof data === "string" ? JSON.parse(data) : data);
  if (!parsed.success) {
    throw new ManagerDataError("squad");
  }
  return parsed.data;
}

export function mergePublishedSlots<T extends { id: string }>(
  rows: Array<T>,
  slots: z.infer<typeof publication>["players"],
) {
  const byId = new Map(slots.map((slot) => [slot.id, slot]));
  if (byId.size !== slots.length || rows.length !== slots.length) {
    throw new ManagerDataError("squad");
  }
  return rows.map((row) => {
    const saved = byId.get(row.id);
    if (!saved) {
      throw new ManagerDataError("squad");
    }
    byId.delete(row.id);
    return { ...row, status: saved.status, lineupSlot: saved.lineupSlot };
  });
}
