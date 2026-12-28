import { createHash } from "node:crypto";

// A comparison key for one manager's selection, never an authorization token.
// Exclude mutable display names and ranks. Resolve the candidate from the
// current eligible clubs on every request, never from a client-supplied ID.
export function opponentReference(requester: string, teamId: string) {
  return createHash("sha256")
    .update(JSON.stringify(["opponent-v1", requester, teamId]))
    .digest("base64url");
}

export function opponentOption(
  requester: string,
  { teamId, teamName, ranking }: { teamId: string; teamName: string; ranking: number },
) {
  return { teamName, ranking, opponentRef: opponentReference(requester, teamId) };
}

export function verifyOpponent(requester: string, teamId: string, expected: unknown) {
  const reference = opponentReference(requester, teamId);
  if (expected !== reference) {
    throw new Error(
      "The team ranking changed. Please reload the opponent list and review your selection.",
    );
  }
  return reference;
}
