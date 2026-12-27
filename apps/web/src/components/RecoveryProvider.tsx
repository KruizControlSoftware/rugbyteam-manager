import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { Dispatch, ReactNode, SetStateAction } from "react";
import { viewRecovery } from "@/lib/recovery";
import type { Retry } from "@/lib/recovery";
import { RecoveryDialog } from "./RecoveryDialog";

type Issue = NonNullable<ReturnType<typeof viewRecovery>> & { owner: symbol; slot: string };
const Context = createContext<Dispatch<SetStateAction<Array<Issue>>> | null>(null);

const Pending = createContext(false);
export function useRecoveryPending() {
  return useContext(Pending);
}

// Keep recovery scoped to the view that initiated the operation. Navigating away
// releases its callbacks, including any form values retained for a retry.
export function useRecovery() {
  const update = useContext(Context);
  const [owner] = useState(() => Symbol());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      update?.((issues) =>
        issues.some((entry) => entry.owner === owner)
          ? issues.filter((entry) => entry.owner !== owner)
          : issues,
      );
    };
  }, [owner, update]);

  return useCallback(
    (error: unknown, retry?: Retry, slot = "") => {
      const next = viewRecovery(error, retry);
      if (!next || !update) {
        return false;
      }
      if (mounted.current) {
        // A dashboard can have several independent draft fields awaiting retry.
        const issue = { ...next, owner, slot };
        update((issues) => [
          ...issues.filter((entry) => entry.owner !== owner || entry.slot !== slot),
          issue,
        ]);
      }
      return true;
    },
    [owner, update],
  );
}

export function RecoveryProvider({ children }: { children: ReactNode }) {
  const [issues, update] = useState<Array<Issue>>([]);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const current = issues[0];
  async function retry() {
    if (!current?.retry || running.current) {
      return;
    }
    running.current = true;
    setBusy(true);
    try {
      await current.retry();
      // A repeated failure replaces the issue, so only remove the completed one.
      update((queue) => queue.filter((issue) => issue !== current));
    } catch (error) {
      const next = viewRecovery(error, current.retry) ?? { sync: "reload" as const };
      update((queue) =>
        queue.map((issue) =>
          issue === current ? { ...next, owner: current.owner, slot: current.slot } : issue,
        ),
      );
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  return (
    <Context.Provider value={update}>
      <Pending.Provider value={Boolean(current)}>{children}</Pending.Provider>
      {current && (
        <RecoveryDialog
          sync={current.sync}
          retrying={busy}
          onRetry={retry}
          message={
            current.sync === "connection"
              ? "The connection was interrupted.\n\nOnce you’re connected again, click Retry."
              : undefined
          }
        />
      )}
    </Context.Provider>
  );
}
