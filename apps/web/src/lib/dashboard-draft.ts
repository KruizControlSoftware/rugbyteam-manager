import type { ClubIdentity } from "./manager-data";
import { z } from "zod";
import {
  draftConflict,
  draftColumn,
  DashboardFieldSchema,
  DraftLineupSchema,
  parseDashboardDraft,
  publishedDraft,
} from "@rugbyteam-manager/schemas/dashboard-drafts";
import type { DashboardField, DraftColumn } from "@rugbyteam-manager/schemas/dashboard-drafts";
import { readDraft, saveDraft } from "./onboarding-draft";
import { lineupDifferences } from "./lineup-differences";
import { loadAmplifyDataClient } from "./load-amplify-data-client";
import { assertServiceResult, clubScope } from "./manager-data";
import type { Schema } from "../../../../amplify/data/resource";

const pendingSchema = z.strictObject({
  previous: z.string().nullable(),
  sending: z.string().nullable(),
  next: z.string(),
});

export type DashboardDrafts = Partial<Record<DraftColumn, string | null>>;

export type CachedDraft = {
  editor: ReturnType<typeof dashboardEditor>;
  snapshot: symbol;
};

// An unrelated save can replace the dashboard data while a panel is closed.
// Only a settled writer may be replaced by a fresh copy from a new snapshot.
export function reusableEditor(
  entry: CachedDraft | undefined,
  snapshot: symbol,
  publishing: boolean,
) {
  if (!entry) {
    return;
  }
  const { editor } = entry;
  return entry.snapshot === snapshot || publishing || editor.pending() || editor.blocked()
    ? editor
    : undefined;
}

export function dashboardDrafts(
  profile: Pick<Schema["ManagerProfile"]["type"], DraftColumn>,
): DashboardDrafts {
  const drafts: DashboardDrafts = {};
  for (const field of DashboardFieldSchema.options) {
    const column = draftColumn(field);
    const raw = profile[column];
    if (typeof raw === "string") {
      drafts[column] = raw;
    }
  }
  return drafts;
}

function playerIds(raw: string) {
  const lineup = DraftLineupSchema.parse(JSON.parse(raw));
  return [
    ...Object.values(lineup.starters).filter((id) => id !== null),
    ...lineup.replacementIds,
  ].sort();
}

function parseCopy(
  field: DashboardField,
  raw: string | null,
): ReturnType<typeof parseDashboardDraft> | undefined {
  if (!raw) {
    return;
  }
  try {
    return parseDashboardDraft(field, raw);
  } catch {
    return;
  }
}

// Retirement or promotion can change the roster even without a lineup save.
function sameRoster(field: DashboardField, saved: string, proposed: string) {
  if (field !== "lineup") {
    return true;
  }
  return JSON.stringify(playerIds(saved)) === JSON.stringify(playerIds(proposed));
}

function usable(field: DashboardField, raw: string | null, base: string, saved: string) {
  if (raw === null) {
    return saved;
  }
  const data = parseCopy(field, raw);
  if (!data || !("value" in data)) {
    return data ? saved : undefined;
  }
  return data.base === base && sameRoster(field, saved, data.value) ? data.value : undefined;
}

export type DraftChoice = "current" | "offline";
export type DraftReview = { current: string; offline: string; compatible: boolean };

async function write(
  club: ClubIdentity,
  field: DashboardField,
  expectedDraft: string | null,
  nextDraft: string,
) {
  const client = await loadAmplifyDataClient();
  const result = await client.mutations.saveDashboardDraft({
    managerProfileId: club.id,
    expectedCreatedAt: club.createdAt,
    field,
    expectedDraft,
    nextDraft,
  });
  assertServiceResult(result.errors, "Please reload to check your draft.", result.data === true);
}

// One writer per independent setting and one for the entire lineup. Only
// interrupted writes live in browser storage, never avatars or whole profiles.
export function dashboardEditor(
  club: ClubIdentity,
  field: DashboardField,
  saved: string,
  base: string,
  remote: string | null,
) {
  const key = clubScope(club) + "dashboard:" + field;
  // Two tabs may share localStorage. Keep a tab's own interrupted write through
  // a reload even if another tab edits the same field and finishes first.
  const pendingCopy = () =>
    readDraft(key, pendingSchema, "sessionStorage") ?? readDraft(key, pendingSchema);
  const cached = pendingCopy();
  const resume =
    cached &&
    (cached.previous === remote || (remote !== null && cached.sending === remote)) &&
    usable(field, cached.next, base, saved) !== undefined;
  let latest = resume ? cached.next : remote;
  let sending =
    resume && cached.previous === remote && usable(field, cached.sending, base, saved) !== undefined
      ? cached.sending
      : null;
  let value = usable(field, latest, base, saved);
  let ignored = value === undefined;
  let running: Promise<void> | undefined;
  // Draft sync outlives the initiating panel. Notify the current editor on
  // completion and keep automatic sync paused across remounts until Retry.
  let blocked = false;
  const listeners = new Set<() => void>();
  function notify() {
    for (const listener of listeners) {
      listener();
    }
  }
  // A competing edit is for review only. Never put it in the upload queue
  // until the user has seen the current version and explicitly chosen it.
  function compareOfflineCopy(): DraftReview | undefined {
    if (!cached || resume) {
      return;
    }
    const copy = parseCopy(field, cached.next);
    if (!copy || !("value" in copy)) {
      return;
    }
    const current = value ?? saved;
    if (copy.value === current || copy.revision === parseCopy(field, remote)?.revision) {
      return;
    }
    if (field === "lineup" && !lineupDifferences(current, copy.value).length) {
      return;
    }
    return {
      current,
      offline: copy.value,
      compatible: sameRoster(field, saved, copy.value),
    };
  }
  let review = compareOfflineCopy();
  function cache(replacing: string | null) {
    const copy = { previous: remote, sending, next: latest };
    saveDraft(key, copy, "sessionStorage");
    const shared = readDraft(key, pendingSchema);
    if (!shared || shared.next === replacing || !readDraft(key, pendingSchema, "sessionStorage")) {
      saveDraft(key, copy);
    }
  }
  function removeIfOwned(raw: string | null) {
    for (const storage of ["sessionStorage", "localStorage"] as const) {
      if (readDraft(key, pendingSchema, storage)?.next === raw) {
        saveDraft(key, null, storage);
      }
    }
  }
  function stage(next: string, replacing: string | null) {
    if (review || (!ignored && value === next)) {
      return;
    }
    const revision = crypto.getRandomValues(new Uint32Array(4)).join("-");
    latest = JSON.stringify(next === saved ? { revision } : { revision, base, value: next });
    ignored = false;
    value = next;
    cache(replacing);
  }
  async function drain() {
    while (remote !== latest && latest !== null) {
      // If the previous response was lost, verify that exact write before
      // sending a subsequent edit based on it.
      sending ??= latest;
      const request = sending;
      // Another tab can have staged a newer edit in shared browser storage.
      // Only a user edit may replace that copy, never an older background flush.
      if (pendingCopy()?.next === latest) {
        cache(latest);
      }
      await write(club, field, remote, request);
      remote = request;
      sending = null;
      if (latest === request) {
        removeIfOwned(request);
      }
    }
  }

  function acknowledged(submittedValue?: string) {
    if (
      submittedValue !== undefined &&
      (latest !== remote || (value ?? saved) !== submittedValue)
    ) {
      throw new Error(draftConflict);
    }
    return remote;
  }

  return {
    current: () => value ?? saved,
    saved: () => saved,
    changed: () => ignored || (value ?? saved) !== saved,
    ignored: () => ignored,
    pending: () => remote !== latest,
    blocked: () => blocked,
    setBlocked(paused: boolean) {
      blocked = paused;
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    acknowledged,
    review: () => review,
    resolve(choice: DraftChoice) {
      if (!review || !cached || (choice === "offline" && !review.compatible)) {
        return;
      }
      if (pendingCopy()?.next !== cached.next) {
        throw new Error(draftConflict);
      }
      const { offline } = review;
      review = undefined;
      if (choice === "current") {
        removeIfOwned(cached.next);
      } else {
        // Stage a fresh draft against the version just reviewed. A further
        // change on another device must still fail the conditional write.
        stage(offline, cached.next);
      }
    },
    prune() {
      if (cached && !review && (!resume || cached.next === remote)) {
        removeIfOwned(cached.next);
      }
    },
    stage: (next: string) => stage(next, latest),
    discard() {
      this.stage(saved);
    },
    flush() {
      running ??= drain()
        .then(notify)
        .finally(() => {
          running = undefined;
        });
      return running;
    },
    finish(submitted?: { draft: string | null; value: string }) {
      if (submitted && acknowledged(submitted.value) !== submitted.draft) {
        // A delayed acknowledgement must never consume a different edit.
        throw new Error(draftConflict);
      }
      // The final mutation consumed this version. Never clear another tab's cache.
      removeIfOwned(remote);
      if (remote) {
        remote = publishedDraft(field, remote);
      }
      latest = remote;
      saved = value ?? saved;
      base = field === "lineup" ? String(Number(base) + 1) : saved;
      notify();
    },
    // Only signal a replacement when a refresh actually supersedes the editor.
    // The first refresh after a local draft save or publication can echo our own write.
    receive(nextSaved: string, nextBase: string, nextRemote: string | null): boolean {
      if (nextRemote === remote && nextBase === base && nextSaved === saved) {
        return false;
      }
      if (this.pending()) {
        if (
          nextBase === base &&
          nextSaved === saved &&
          ((sending !== null && nextRemote === sending) || nextRemote === latest)
        ) {
          return false;
        }
        throw new Error(draftConflict);
      }
      saved = nextSaved;
      base = nextBase;
      remote = nextRemote;
      latest = remote;
      value = usable(field, remote, base, saved);
      ignored = value === undefined;
      if (review && cached) {
        review = compareOfflineCopy();
        if (!review) {
          removeIfOwned(cached.next);
        }
      }
      return true;
    },
  };
}
