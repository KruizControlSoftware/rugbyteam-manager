import { matchSubject, ownsTeam } from "./match-identity";
import { matchOwnerFields, matchControlFields } from "./lineup-fields";
import { readTogether } from "./read-together";

// Read the actual owners together before settlement or event publication.
// Generated bots have no ManagerProfile and must never become recipients.
export async function readMatchOwners(ids: Array<string>) {
  if (!ids.length) {
    return [];
  }
  const rows = await readTogether(
    ids.map((id) => ({ model: "ManagerProfile", id, fields: matchOwnerFields })),
  );
  return ids.map((id, i) => {
    const row = rows[i];
    if (row?.id?.S !== id || !ownsTeam(id, row.owner?.S)) {
      throw new Error("Could not verify the match participants.");
    }
    return row.owner.S;
  });
}

// Watch and the match session need just the owner and deletion status.
// Check both in the same read, including the ten seconds before kick-off.
export async function readMatchControl(id: string) {
  const [profile] = await readTogether([
    { model: "ManagerProfile", id, fields: matchControlFields },
  ]);
  if (profile?.id?.S !== id || !ownsTeam(id, profile.owner?.S)) {
    throw new Error("Not authorized to access this team.");
  }
  return { deletionDate: profile.deletionDate?.S, deletionStartedAt: profile.deletionStartedAt?.S };
}

// Verify the caller before either lookup. Claims must compare the exact
// stored value inside the reservation transaction, even after a retry.
export async function ownedMatchProfile<T extends { id: string }>(
  identity: unknown,
  id: string,
  load: () => Promise<{ data: T | null; errors?: ReadonlyArray<{ message: string }> }>,
  denial: string,
) {
  if (matchSubject(identity) !== id) {
    throw new Error(denial);
  }
  const [{ data, errors }, [owner]] = await Promise.all([load(), readMatchOwners([id])]);
  if (errors?.length) {
    throw new Error(errors[0]?.message ?? "Could not load your team profile.");
  }
  if (data?.id !== id) {
    throw new Error(denial);
  }
  return { ...data, owner };
}
