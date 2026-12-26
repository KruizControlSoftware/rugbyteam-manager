import { z } from "zod";
import { loadAmplifyDataClient } from "./load-amplify-data-client";
import { readDraft, saveDraft } from "./onboarding-draft";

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

const pendingSquadDraft = z.object({
  base: z.string().nullable(),
  inFlight: z.string().nullable(),
  next: z.string().nullable(),
});

// Only replay interrupted work against the exact draft it was based on. An
// empty server draft can mean Cancel Edit, even if a private tab kept a copy.
export function squadDraftSource(key: string, remote: string | null) {
  const pending = readDraft(key, pendingSquadDraft);
  if (remote === clearedDraft) {
    return null;
  }
  if (pending && (pending.base === remote || (remote !== null && pending.inFlight === remote))) {
    return pending.next;
  }
  return remote;
}

export function createSquadDraftWriter(id: string, key: string, initial: string | null) {
  let latest = initial === clearedDraft ? null : initial;
  let inFlight: string | null = null;
  function cache(base: string | null) {
    saveDraft(key, { base, inFlight, next: latest });
  }
  const writer = createDraftWriter(id, initial, async (managerId, previous, next) => {
    inFlight = next;
    cache(previous);
    await writeSquadDraft(managerId, previous, next);
    inFlight = null;
    const pending = readDraft(key, pendingSquadDraft);
    if (pending?.next === latest && pending.base === previous && pending.inFlight === next) {
      if (latest === next) {
        saveDraft(key, null);
      } else {
        cache(next);
      }
    }
  });
  return {
    ...writer,
    async flushRequiredDraft() {
      await writer.flush();
      const saved = writer.acknowledged();
      if (!saved) {
        throw new Error("Your draft is not saved yet. Please retry.");
      }
      return saved;
    },
    stage(value: string | null) {
      if (value === latest) {
        return;
      }
      latest = value;
      writer.stage(value);
      const base = writer.acknowledged();
      if (value === base && inFlight === null) {
        saveDraft(key, null);
      } else {
        cache(base);
      }
    },
  };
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
