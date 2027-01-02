import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import type { DashboardField } from "@rugbyteam-manager/schemas/dashboard-drafts";
import { clubScope } from "./manager-data";
import {
  useDashboardClub,
  useDashboardEditors,
  useDashboardSave,
  useDashboardWrite,
} from "@/components/DashboardRefresh";
import { dashboardEditor, reusableEditor } from "./dashboard-draft";
import type { DraftChoice } from "./dashboard-draft";

type DraftOptions = {
  base?: string;
  publishing?: () => boolean;
  onReplace?: () => void;
};

function storageWarning(editor: ReturnType<typeof dashboardEditor>) {
  return editor.atRisk()
    ? "This browser couldn’t store your draft. Closing or reloading this tab could lose your unsaved changes."
    : undefined;
}

export function useDashboardDraft(
  id: string,
  field: DashboardField,
  saved: string,
  raw: string | null,
  { base = saved, publishing, onReplace }: DraftOptions = {},
) {
  const { busy } = useDashboardSave("profile");
  const savingDetails = useCallback(() => busy("details"), [busy]);
  const isPublishing = publishing ?? savingDetails;
  const { fields, version, recover } = useDashboardEditors();
  const club = useDashboardClub();
  if (club.id !== id) {
    throw new Error("Please reload to verify the current club.");
  }
  const key = clubScope(club) + field;
  const [editor] = useState(
    () =>
      reusableEditor(fields.get(key), version, isPublishing()) ??
      dashboardEditor(club, field, saved, base, raw),
  );
  const seen = useRef({ saved, raw, base });
  const [sequence, render] = useReducer((n: number) => n + 1, 0);
  useEffect(() => editor.subscribe(render), [editor]);
  const timer = useRef<number | undefined>(undefined);
  const explicit = useRef(false);
  const pending = editor.pending();
  const atRisk = editor.atRisk();
  const review = editor.review();
  const beginWrite = useDashboardWrite(pending);

  useEffect(() => {
    if (!atRisk) {
      return;
    }
    const warn = (event: BeforeUnloadEvent) => {
      if (editor.atRisk()) {
        event.preventDefault();
        event.returnValue = true;
      }
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [atRisk, editor]);

  useEffect(() => {
    fields.set(key, { editor, snapshot: version });
    editor.prune();
    const old = seen.current;
    if (old.saved === saved && old.raw === raw && old.base === base) {
      return;
    }
    seen.current = { saved, raw, base };
    try {
      if (editor.receive(saved, base, raw)) {
        onReplace?.();
        render();
      }
    } catch (error) {
      editor.setBlocked(true);
      recover(error, undefined, field, storageWarning(editor));
    }
  }, [fields, version, key, saved, raw, base, editor, recover, field, onReplace]);

  const sync = useCallback(
    async function synchronize() {
      window.clearTimeout(timer.current);
      if (!editor.pending() || explicit.current || editor.blocked() || isPublishing()) {
        return;
      }
      // A panel can unmount while its last draft is still being flushed.
      const endWrite = beginWrite();
      try {
        await editor.flush();
      } catch (error) {
        if (!explicit.current && !editor.blocked() && !isPublishing()) {
          // Hiding or leaving the page must not act as a click on Retry.
          editor.setBlocked(true);
          const retry = () => {
            editor.setBlocked(false);
            return synchronize();
          };
          if (!recover(error, retry, field, storageWarning(editor))) {
            recover(
              new Error("Please reload to check your draft.", { cause: error }),
              undefined,
              field,
              storageWarning(editor),
            );
          }
        }
      } finally {
        endWrite();
      }
    },
    [beginWrite, editor, recover, isPublishing, field],
  );
  useEffect(() => {
    const leave = () => void sync();
    const hide = () => {
      if (document.hidden) {
        void sync();
      }
    };
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", leave);
    return () => {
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
        editor.setBlocked(true);
        recover(error, undefined, field, storageWarning(editor));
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
    async flush(submittedValue?: string) {
      window.clearTimeout(timer.current);
      editor.setBlocked(false);
      explicit.current = true;
      const endWrite = beginWrite();
      try {
        await editor.flush();
        return editor.acknowledged(submittedValue);
      } catch (error) {
        editor.setBlocked(true);
        throw error;
      } finally {
        explicit.current = false;
        endWrite();
      }
    },
    finish(submitted?: { draft: string | null; value: string }) {
      editor.finish(submitted);
    },
  };
}
