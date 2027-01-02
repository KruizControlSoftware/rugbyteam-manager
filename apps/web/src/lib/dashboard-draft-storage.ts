import { z } from "zod";
import { readDraft, saveDraft } from "./onboarding-draft";

function revisionOf(raw: string): string | undefined {
  try {
    const data: unknown = JSON.parse(raw);
    if (!data || typeof data !== "object" || !("revision" in data)) {
      return;
    }
    const { revision } = data;
    return typeof revision === "string" && /^[0-9a-z-]{1,72}$/.test(revision)
      ? revision
      : undefined;
  } catch {
    return;
  }
}

const pendingSchema = z.strictObject({
  previous: z.string().nullable(),
  sending: z.string().nullable(),
  next: z.string().refine((value) => revisionOf(value) !== undefined),
  paused: z.boolean().optional(),
});
export type PendingDraft = z.infer<typeof pendingSchema>;
const shared = (name: string) => readDraft(name, pendingSchema);

// The tab remembers which copy to show first. Never revive a version already
// resolved in another tab. Only keep a full tab-only copy if persistence fails.
const tabSchema = z.union([z.strictObject({ key: z.string() }), pendingSchema]);

export function draftStorage(key: string) {
  const prefix = key + ":";
  const tab = () => readDraft(key, tabSchema, "sessionStorage");
  function nameOf(raw: string) {
    // All staged drafts use a fresh revision. A duplicated tab can inherit
    // sessionStorage, so a tab ID alone would not isolate subsequent edits.
    return prefix + revisionOf(raw);
  }

  function list() {
    const copies = new Map<string, PendingDraft>();
    function include(copy?: PendingDraft) {
      if (copy) {
        copies.set(copy.next, copy);
      }
    }
    const session = tab();
    if (session && "next" in session) {
      include(session);
    } else if (session?.key.startsWith(prefix)) {
      include(shared(session.key));
    }
    // Older builds stored one full copy under the unsuffixed key in each area.
    include(shared(key));
    try {
      const storage = globalThis.window?.localStorage;
      if (storage) {
        for (let i = 0; i < storage.length; i++) {
          const name = storage.key(i);
          if (name?.startsWith(prefix)) {
            const copy = shared(name);
            if (copy && nameOf(copy.next) === name) {
              include(copy);
            }
          }
        }
      }
    } catch {
      // Storage may be disabled. Keep any readable tab copy.
    }
    return [...copies.values()];
  }

  function remove(raw: string) {
    const name = nameOf(raw);
    const session = tab();
    if (session && ("next" in session ? session.next === raw : session.key === name)) {
      saveDraft(key, null, "sessionStorage");
    }
    for (const candidate of [name, key]) {
      if (shared(candidate)?.next === raw) {
        saveDraft(candidate, null);
      }
    }
  }

  function put(copy: PendingDraft) {
    const name = nameOf(copy.next);
    saveDraft(name, copy);
    const stored = shared(name);
    const durable =
      stored?.next === copy.next &&
      stored.paused === copy.paused &&
      stored.previous === copy.previous &&
      stored.sending === copy.sending;
    saveDraft(key, durable ? { key: name } : copy, "sessionStorage");
    if (durable && shared(key)?.next === copy.next) {
      saveDraft(key, null);
    }
    return durable;
  }

  function migrate(copy: PendingDraft) {
    // Older tabs may have the only remaining copy of a competing edit.
    // Promote it on mount, before a further reload or tab closure.
    const session = tab();
    if (session && "next" in session && session.next === copy.next) {
      put(copy);
    }
  }

  function get(raw: string) {
    const stored = shared(nameOf(raw));
    return stored?.next === raw ? stored : undefined;
  }

  return { list, put, migrate, remove, get };
}
