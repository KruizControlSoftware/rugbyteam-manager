import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import type { DashboardField } from "@rugbyteam-manager/schemas/dashboard-drafts";
import { clubScope } from "./manager-data";
import {
  useDashboardClub,
  useDashboardEditors,
  useDashboardWrite,
} from "@/components/DashboardRefresh";
import { dashboardEditor } from "./dashboard-draft";
import type { DraftChoice } from "./dashboard-draft";
import { useRecovery } from "@/components/RecoveryProvider";

export function useDashboardDraft(
  id: string,
  field: DashboardField,
  saved: string,
  raw: string | null,
  base = saved,
) {
  const recover = useRecovery();
  const cache = useDashboardEditors();
  const club = useDashboardClub();
  if (club.id !== id) {
    throw new Error("Please reload to verify the current club.");
  }
  const key = clubScope(club) + field;
  const [editor] = useState(
    () => cache?.get(key) ?? dashboardEditor(club, field, saved, base, raw),
  );
  const seen = useRef({ saved, raw, base });
  const [sequence, render] = useReducer((n: number) => n + 1, 0);
  const timer = useRef<number | undefined>(undefined);
  const explicit = useRef(false);
  const blocked = useRef(false);
  const mounted = useRef(false);
  const pending = editor.pending();
  const review = editor.review();
  useDashboardWrite(pending);

  useEffect(() => {
    cache?.set(key, editor);
    editor.prune();
    const old = seen.current;
    if (old.saved === saved && old.raw === raw && old.base === base) {
      return;
    }
    seen.current = { saved, raw, base };
    try {
      editor.receive(saved, base, raw);
      render();
    } catch (error) {
      blocked.current = true;
      recover(error);
    }
  }, [cache, key, saved, raw, base, editor, recover]);

  const sync = useCallback(
    async function synchronize() {
      window.clearTimeout(timer.current);
      if (!editor.pending() || explicit.current || blocked.current) {
        return;
      }
      try {
        await editor.flush();
        if (mounted.current) {
          render();
        }
      } catch (error) {
        if (mounted.current && !explicit.current && !blocked.current) {
          // Hiding or leaving the page must not act as a click on Retry.
          blocked.current = true;
          const retry = () => {
            blocked.current = false;
            return synchronize();
          };
          if (!recover(error, retry)) {
            recover(new Error("Please reload to check your draft.", { cause: error }));
          }
        }
      }
    },
    [editor, recover],
  );
  useEffect(() => {
    mounted.current = true;
    const leave = () => void sync();
    const hide = () => {
      if (document.hidden) {
        void sync();
      }
    };
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", leave);
    return () => {
      mounted.current = false;
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", leave);
      void sync();
    };
  }, [sync]);
  useEffect(() => {
    if (pending) {
      timer.current = window.setTimeout(() => void sync(), 350);
    }
    return () => window.clearTimeout(timer.current);
  }, [pending, sequence, sync]);

  return {
    value: editor.current(),
    saved: editor.saved(),
    dirty: editor.changed(),
    ignored: editor.ignored(),
    pending,
    review,
    resolve: (choice: DraftChoice) => {
      if (!review || editor.review() !== review) {
        return;
      }
      try {
        editor.resolve(choice);
        render();
      } catch (error) {
        blocked.current = true;
        recover(error);
      }
    },
    set: (next: string) => {
      editor.stage(next);
      render();
    },
    discard() {
      editor.discard();
      render();
    },
    async flush() {
      window.clearTimeout(timer.current);
      blocked.current = false;
      explicit.current = true;
      try {
        await editor.flush();
        render();
        return editor.acknowledged();
      } catch (error) {
        blocked.current = true;
        throw error;
      } finally {
        explicit.current = false;
      }
    },
    finish() {
      editor.finish();
      render();
    },
  };
}
