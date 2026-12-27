import type { generateClient } from "aws-amplify/data";
import type { Schema } from "../../data/resource";

type Client = ReturnType<typeof generateClient<Schema>>;

// The caller checks for live matches first and deletes the simulation and match
// only after all session data is gone. Each page can be retried independently.
export async function deleteMatchSessionData(
  client: Client,
  matchId: string,
  fixtureExists = true,
) {
  const { data: session, errors: sessionErrors } = await client.models.MatchSession.get({
    id: matchId,
  });
  if (sessionErrors?.length) {
    throw new Error(sessionErrors[0]?.message ?? `Could not read match session ${matchId}.`);
  }
  if (session) {
    // The session may only have become visible after the season index check.
    // Preserve it for terminal notification recovery while its fixture exists.
    if (fixtureExists && session.status !== "completed") {
      throw new Error("Wait for full-time publication before cleaning up a match.");
    }
    const deletedSession = await client.models.MatchSession.delete({ id: matchId });
    if (deletedSession.errors?.length) {
      throw new Error(
        deletedSession.errors[0]?.message ?? `Could not delete match session ${matchId}.`,
      );
    }
  }
  for (const [label, fetchPage] of [
    [
      "live event",
      (nextToken?: string) =>
        client.models.MatchLiveEvent.listMatchLiveEventsByMatchAndSequence({
          matchId,
          limit: 100,
          nextToken,
        }),
    ],
    [
      "command",
      (nextToken?: string) =>
        client.models.MatchCommand.listMatchCommandsByMatchAndTime({
          matchId,
          limit: 100,
          nextToken,
        }),
    ],
  ] as const) {
    let nextToken: string | undefined;
    const seenTokens = new Set<string>();
    do {
      const page = await fetchPage(nextToken);
      if (page.errors?.length) {
        throw new Error(page.errors[0]?.message ?? `Could not list match ${label}s ${matchId}.`);
      }
      for (const item of page.data) {
        const deleted = await (label === "live event"
          ? client.models.MatchLiveEvent.delete({ id: String(item.id) })
          : client.models.MatchCommand.delete({ id: String(item.id) }));
        if (deleted.errors?.length) {
          throw new Error(deleted.errors[0]?.message ?? `Could not delete match ${label}.`);
        }
      }
      nextToken = page.nextToken ?? undefined;
      if (nextToken && seenTokens.has(nextToken)) {
        throw new Error(`The match ${label} cleanup query repeated a continuation token.`);
      }
      if (nextToken) {
        seenTokens.add(nextToken);
      }
    } while (nextToken);
  }
}
