import type { ClubIdentity } from "./manager-data";
import {
  draftConflict,
  draftColumn,
  DashboardFieldSchema,
  DraftLineupSchema,
  parseDashboardDraft,
  publishedDraft,
} from "@rugbyteam-manager/schemas/dashboard-drafts";
import type { DashboardField, DraftColumn } from "@rugbyteam-manager/schemas/dashboard-drafts";
import { draftStorage } from "./dashboard-draft-storage";
import type { PendingDraft } from "./dashboard-draft-storage";
import { lineupDifferences } from "./lineup-differences";
import { loadAmplifyDataClient } from "./load-amplify-data-client";
import { assertServiceResult, clubScope } from "./manager-data";
import type { Schema } from "../../../../amplify/data/resource";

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
  const storage = draftStorage(clubScope(club) + "dashboard:" + field);
  const copies = storage.list();
  let outstanding = copies.filter(({ next }) => {
    const data = parseCopy(field, next);
    return data && data.revision !== parseCopy(field, remote)?.revision;
  });
  const cached = outstanding.length === 1 ? outstanding[0] : undefined;
  function canResume(copy: PendingDraft) {
    return (
      (copy.previous === remote || (remote !== null && copy.sending === remote)) &&
      usable(field, copy.next, base, saved) !== undefined
    );
  }
  const resume = cached && !cached.paused && canResume(cached);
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
  let durable = Boolean(resume && storage.get(cached.next));
  let paused = false;
  const superseded = new Set<string>();
  const listeners = new Set<() => void>();
  function notify() {
    for (const listener of listeners) {
      listener();
    }
  }
  // Compare competing edits one at a time. Leave all candidates intact until
  // the last choice so a crash halfway through cannot silently choose a winner.
  let selected: string | undefined;
  let index = 0;
  function compareOfflineCopies(): DraftReview | undefined {
    const current = selected ?? value ?? saved;
    for (; index < outstanding.length; index++) {
      const candidate = outstanding[index];
      const copy = parseCopy(field, candidate.next);
      if (!copy || copy.revision === parseCopy(field, remote)?.revision) {
        continue;
      }
      // An interrupted discard can only be offered against its original draft.
      const offline = "value" in copy ? copy.value : canResume(candidate) ? saved : undefined;
      if (
        offline === undefined ||
        offline === current ||
        (field === "lineup" && !lineupDifferences(current, offline).length)
      ) {
        continue;
      }
      return { current, offline, compatible: sameRoster(field, saved, offline) };
    }
  }
  let review = resume ? undefined : compareOfflineCopies();
  function clearSuperseded() {
    for (const raw of superseded) {
      storage.remove(raw);
    }
    superseded.clear();
  }
  function cache() {
    if (latest !== null) {
      durable = storage.put({ previous: remote, sending, next: latest, paused });
      if (durable) {
        clearSuperseded();
      }
    }
  }
  function stage(next: string) {
    if (review || (!ignored && value === next)) {
      return;
    }
    const replacing = latest !== remote ? latest : null;
    const revision = crypto.getRandomValues(new Uint32Array(4)).join("-");
    latest = JSON.stringify(next === saved ? { revision } : { revision, base, value: next });
    ignored = false;
    value = next;
    paused = false;
    // A duplicated tab can inherit another live editor's pending revision.
    // Only collapse consecutive keystrokes created by this editor.
    if (replacing && durable && replacing !== cached?.next) {
      superseded.add(replacing);
    }
    cache();
  }
  async function drain() {
    while (remote !== latest && latest !== null) {
      // If the previous response was lost, verify that exact write before
      // sending a subsequent edit based on it.
      sending ??= latest;
      const request = sending;
      // A review in another tab may already have resolved this exact copy.
      if (durable) {
        const stored = storage.get(latest);
        if (!stored || (stored.paused && !paused)) {
          throw new Error(draftConflict);
        }
      }
      cache();
      await write(club, field, remote, request);
      remote = request;
      sending = null;
      storage.remove(request);
      if (latest === request) {
        clearSuperseded();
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
    atRisk: () => remote !== latest && !durable,
    blocked: () => blocked,
    setBlocked(block: boolean) {
      blocked = block;
      // Another tab must not treat a known failure as a new, unsent edit.
      if (block && latest !== null && latest !== remote) {
        const stored = storage.get(latest);
        if (durable && (!stored || stored.paused)) {
          return;
        }
        paused = true;
        cache();
      }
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
      if (!review || (choice === "offline" && !review.compatible)) {
        return;
      }
      const stored = storage.list();
      if (
        stored.some(({ next }) => !copies.some((copy) => copy.next === next)) ||
        outstanding.some(({ next }) => !stored.some((copy) => copy.next === next))
      ) {
        throw new Error(draftConflict);
      }
      if (choice === "offline") {
        selected = review.offline;
      }
      index++;
      review = compareOfflineCopies();
      if (!review) {
        for (const copy of outstanding) {
          superseded.add(copy.next);
        }
        if (selected !== undefined) {
          stage(selected);
        }
        if (!this.pending()) {
          clearSuperseded();
        }
        outstanding = [];
      }
    },
    prune() {
      for (const copy of copies) {
        if (superseded.has(copy.next)) {
          continue;
        }
        if (!outstanding.includes(copy) || (!review && !resume)) {
          storage.remove(copy.next);
        } else {
          storage.migrate(copy);
          if (resume && latest === copy.next) {
            durable ||= Boolean(storage.get(copy.next));
          }
        }
      }
    },
    stage,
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
      if (remote) {
        storage.remove(remote);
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
      if (review) {
        selected = undefined;
        index = 0;
        outstanding = outstanding.filter(
          ({ next }) => parseCopy(field, next)?.revision !== parseCopy(field, remote)?.revision,
        );
        review = compareOfflineCopies();
        this.prune();
      }
      return true;
    },
  };
}
