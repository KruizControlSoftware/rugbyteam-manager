import { z } from "zod";
import { isClubOwner } from "./club-owner";
import { cleanupFields, deletionFields } from "./deletion-fields";
import { read } from "./onboarding-store";

// The API can return just the username. Use one consistent read for both
// the identity and the version that will guard the conditional mutation.
export async function readDeletionProfile(id: string, cleanup = false) {
  const row = await read("ManagerProfile", id, cleanup ? cleanupFields : deletionFields);
  if (!row) {
    return undefined;
  }
  const owner = row.owner?.S;
  const createdAt = row.createdAt?.S;
  if (row.id?.S !== id || !isClubOwner(id, owner) || !createdAt) {
    throw new Error("Manager profile unavailable. Could not verify its owner. Please reload.");
  }
  const deletionDate = row.deletionDate?.S;
  if (
    !Number.isFinite(Date.parse(createdAt)) ||
    (deletionDate !== undefined && !z.iso.date().safeParse(deletionDate).success)
  ) {
    throw new Error("Invalid profile or deletion date. Please reload.");
  }
  const revision = row.deletionRevision?.N;
  const deletionRevision = revision === undefined ? undefined : Number(revision);
  if (
    (row.deletionRevision && !row.deletionRevision.NULL && revision === undefined) ||
    (deletionRevision !== undefined &&
      (!Number.isSafeInteger(deletionRevision) || deletionRevision < 0))
  ) {
    throw new Error("Invalid deletion revision. Please reload.");
  }
  return {
    id,
    owner,
    createdAt,
    deletionRevision,
    alias: row.alias?.S,
    deletionDate,
    deletionStartedAt: row.deletionStartedAt?.S,
    orphanedAt: row.orphanedAt?.S,
    avatarUpdateLeaseUntilEpochSeconds: Number(row.avatarUpdateLeaseUntilEpochSeconds?.N ?? 0),
    avatarKey: row.avatarKey?.S,
    avatarCleanupKey: row.avatarCleanupKey?.S,
  };
}

export type DeletionProfile = NonNullable<Awaited<ReturnType<typeof readDeletionProfile>>>;
