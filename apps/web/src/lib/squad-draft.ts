import { loadAmplifyDataClient } from "./load-amplify-data-client";

const clearedDraft = "null";

async function saveProgress(
  managerProfileId: string,
  action: "squad" | "lock" | "chemistry" | "submit",
  previous: string | null,
  value: string | null,
) {
  const client = await loadAmplifyDataClient();
  const result = await client.mutations.saveOnboardingProgress({
    managerProfileId,
    action,
    expectedDraft: previous ?? clearedDraft,
    nextDraft: value ?? clearedDraft,
  });
  if (result.errors?.length || result.data !== true) {
    throw new Error(
      action === "lock"
        ? "Could not lock the squad. Reload to check for changes before trying again."
        : "Unable to save onboarding progress. Reload to check for changes.",
      { cause: result },
    );
  }
}

export function writeSquadDraft(id: string, previous: string | null, value: string | null) {
  return saveProgress(id, "squad", previous, value);
}

export function lockSquad(id: string) {
  return saveProgress(id, "lock", null, null);
}

export function updateChemistryProfile(
  id: string,
  previous: string | null,
  draft: string,
  submit = false,
) {
  return saveProgress(id, submit ? "submit" : "chemistry", previous, draft);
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
