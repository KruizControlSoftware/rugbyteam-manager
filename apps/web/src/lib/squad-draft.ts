import type { GraphQLQuery } from "aws-amplify/api";
import { loadAmplifyDataClient } from "./load-amplify-data-client";

// The owner can update this string, but a GraphQL null is a field deletion.
// JSON null clears the player details while keeping the update owner-authorized.
const clearedDraft = "null";

const mutation = `mutation UpdateSquadProfile($input: UpdateManagerProfileInput!, $condition: ModelManagerProfileConditionInput!) {
  updateManagerProfile(input: $input, condition: $condition) { id }
}`;

async function updateSquadProfile(
  id: string,
  previous: string | null,
  changes: { onboardingPlayerDraft: string } | { isPlayersLocked: true },
) {
  const client = await loadAmplifyDataClient();
  const result = await client.graphql<
    GraphQLQuery<{ updateManagerProfile: { id: string } | null }>
  >({
    query: mutation,
    variables: {
      input: { id, ...changes },
      condition: {
        and: [
          {
            or: [
              { isPlayersLocked: { attributeExists: false } },
              { isPlayersLocked: { eq: false } },
            ],
          },
          previous === null
            ? {
                or: [
                  { onboardingPlayerDraft: { attributeExists: false } },
                  { onboardingPlayerDraft: { attributeType: "_null" } },
                  { onboardingPlayerDraft: { eq: clearedDraft } },
                ],
              }
            : { onboardingPlayerDraft: { eq: previous } },
        ],
      },
    },
  });
  if (!("data" in result) || result.errors?.length || !result.data?.updateManagerProfile) {
    throw new Error(
      "isPlayersLocked" in changes
        ? "Could not lock the squad. Reload to check for changes before trying again."
        : "Unable to save player draft.",
    );
  }
}

export function writeSquadDraft(id: string, previous: string | null, value: string | null) {
  return updateSquadProfile(id, previous, { onboardingPlayerDraft: value ?? clearedDraft });
}

export function lockSquad(id: string) {
  // Only lock an unlocked squad with no outstanding edit, including in another tab.
  return updateSquadProfile(id, null, { isPlayersLocked: true });
}

// Serialize writes so each conditional update compares against the last acknowledged draft.
export function createDraftWriter(id: string, initial: string | null, write = writeSquadDraft) {
  let saved = initial === clearedDraft ? null : initial;
  let latest = saved;
  let running: Promise<void> | undefined;
  async function drain() {
    while (saved !== latest) {
      const value = latest;
      await write(id, saved, value);
      saved = value;
    }
  }
  return {
    stage(value: string | null) {
      latest = value;
    },
    flush() {
      running ??= drain().finally(() => {
        running = undefined;
      });
      return running;
    },
  };
}
