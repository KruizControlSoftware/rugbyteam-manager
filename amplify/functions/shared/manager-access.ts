import { isClubOwner } from "./club-owner";
import { matchSubject } from "./match-identity";
import { read } from "./onboarding-store";
import { matchOwnerFields } from "./lineup-fields";

// Check the requested key before reading anything. AppSync can project the
// username, so read the original owner and any required fields together.
export async function readOwnManager(
  identity: unknown,
  requestedId: unknown,
  denial: string,
  fields = matchOwnerFields,
) {
  const id = matchSubject(identity);
  if (requestedId !== id) {
    throw new Error(denial);
  }
  const row = await read("ManagerProfile", id, fields);
  const owner = row?.owner?.S;
  if (row?.id?.S !== id || !isClubOwner(id, owner)) {
    throw new Error(denial);
  }
  return { id, owner, row };
}
