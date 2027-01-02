import { z } from "zod";
import { kickoffChangeDate, MatchTimeGmtSchema } from "@rugbyteam-manager/schemas";
import type { Schema } from "../../data/resource";
import { commit, guardDeletion, valueOf } from "../shared/onboarding-store";
import { matchSubject } from "../shared/match-identity";
import { isClubOwner } from "../shared/club-owner";
import { changeKickoff, readKickoff, staleKickoff } from "../shared/kickoff-preference";
import type { Kickoff } from "../shared/kickoff-preference";

const request = z.object({
  managerProfileId: z.string().min(1),
  preferredMatchTimeGmt: MatchTimeGmtSchema.unwrap(),
  expectedRevision: z.int().nonnegative(),
  expectedEffectiveDateGmt: z.iso.date(),
});

export async function handler(event: {
  identity?: unknown;
  arguments: Parameters<Schema["updatePreferredMatchTime"]["functionHandler"]>[0]["arguments"];
}) {
  const sub = matchSubject(event.identity);
  const {
    managerProfileId: id,
    preferredMatchTimeGmt: time,
    expectedRevision,
    expectedEffectiveDateGmt: date,
  } = request.parse(event.arguments);
  if (id !== sub) {
    throw new Error("This manager profile is unavailable. Please reload.");
  }
  const current = await readKickoff(id);
  if (!current || !isClubOwner(sub, current.owner)) {
    throw new Error("This manager profile is unavailable. Please reload.");
  }

  // A repeat of the same successful save must not re-stage it for a later week.
  const acknowledged = (saved: Kickoff | undefined) =>
    saved?.owner === current.owner &&
    saved.revision === expectedRevision + 1 &&
    saved.pending === time &&
    saved.effective === date;
  if (acknowledged(current)) {
    return time;
  }
  const now = new Date();
  if (
    current.revision !== expectedRevision ||
    date !== kickoffChangeDate(now) ||
    (current.effective && current.effective <= now.toISOString().slice(0, 10))
  ) {
    throw new Error(staleKickoff);
  }

  try {
    await commit([
      guardDeletion(id),
      changeKickoff(current, {
        pendingPreferredMatchTimeGmt: valueOf(time),
        preferredMatchTimeEffectiveDateGmt: valueOf(date),
      }),
    ]);
  } catch (error) {
    const saved = await readKickoff(id);
    if (!acknowledged(saved)) {
      if (
        !saved ||
        saved.owner !== current.owner ||
        saved.revision !== expectedRevision ||
        (error instanceof Error && error.name === "TransactionCanceledException")
      ) {
        throw new Error(staleKickoff, { cause: error });
      }
      throw error;
    }
  }
  return time;
}
