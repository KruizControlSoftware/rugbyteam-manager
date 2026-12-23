import type { GraphQLQuery } from "aws-amplify/api";
import type { TeamChemistryInput } from "@rugbyteam-manager/schemas";
import { loadAmplifyDataClient } from "./load-amplify-data-client";

// The owner can update this string, but a GraphQL null is a field deletion.
// JSON null clears the draft while keeping the update owner-authorized.
const clearedDraft = "null";

const mutation = `mutation UpdateSquadProfile($input: UpdateManagerProfileInput!, $condition: ModelManagerProfileConditionInput!) {
  updateManagerProfile(input: $input, condition: $condition) { id }
}`;

type DraftUpdate = { onboardingPlayerDraft: string };
type ChemistryUpdate =
  | DraftUpdate
  | (DraftUpdate & TeamChemistryInput & { lastTrainedSkills: string });

// The two editors share one owner-only field. The squad lock separates their writes.
async function updateSquadProfile(
  id: string,
  previous: string | null,
  changes: ChemistryUpdate | { isPlayersLocked: true },
  step: "squad" | "chemistry",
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
          step === "chemistry"
            ? { isPlayersLocked: { eq: true }, isSquadInitialized: { eq: false } }
            : {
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
    if (step === "chemistry") {
      throw new Error(
        "Could not save Team Chemistry. Reload to check for changes on another device.",
        { cause: result },
      );
    }
    throw new Error(
      "isPlayersLocked" in changes
        ? "Could not lock the squad. Reload to check for changes before trying again."
        : "Unable to save player draft.",
    );
  }
}

export function writeSquadDraft(id: string, previous: string | null, value: string | null) {
  return updateSquadProfile(
    id,
    previous,
    { onboardingPlayerDraft: value ?? clearedDraft },
    "squad",
  );
}

export function lockSquad(id: string) {
  // Only lock an unlocked squad with no outstanding edit, including in another tab.
  return updateSquadProfile(id, null, { isPlayersLocked: true }, "squad");
}

export function updateChemistryProfile(
  id: string,
  previous: string | null,
  changes: ChemistryUpdate,
) {
  return updateSquadProfile(id, previous, changes, "chemistry");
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
    acknowledged: () => saved,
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
