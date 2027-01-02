import { createContext, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { watchManagerSession } from "@/lib/manager-session";
import { RecoveryDialog, SessionRecoveryActive } from "./RecoveryDialog";
import { RecoveryProvider } from "./RecoveryProvider";

type Session = ReturnType<typeof watchManagerSession>;
export const SessionVerification = createContext<Pick<Session, "subscribe"> | undefined>(undefined);

export function ManagerSession({ userId, children }: { userId: string; children: ReactNode }) {
  const [session, setSession] = useState<Session>();
  const [issue, setIssue] = useState<"reload" | "connection">();
  const [retrying, setRetrying] = useState(false);
  const watcher = useRef<Session | null>(null);

  useLayoutEffect(() => {
    const active = watchManagerSession(userId, (status) => {
      if (status === "connection" || status === "reload") {
        setIssue(status);
      } else {
        setSession(status === "ready" ? active : undefined);
        setIssue(undefined);
      }
    });
    watcher.current = active;
    return () => {
      watcher.current = null;
      active.stop();
    };
  }, [userId]);

  async function retry() {
    if (retrying) {
      return;
    }
    setRetrying(true);
    try {
      await watcher.current?.retry();
    } finally {
      setRetrying(false);
    }
  }

  // Keep the masked view mounted during a recheck so a returning manager
  // retains unsaved edits and any pending recovery action.
  return (
    <>
      {session && (
        <SessionVerification.Provider value={session}>
          <SessionRecoveryActive.Provider value={Boolean(issue)}>
            <RecoveryProvider>{children}</RecoveryProvider>
          </SessionRecoveryActive.Provider>
        </SessionVerification.Provider>
      )}
      {issue && (
        <RecoveryDialog
          sessionCheck
          sync={issue}
          retrying={retrying}
          onRetry={retry}
          message={
            issue === "connection"
              ? "We couldn’t verify who is signed in. Check your connection, then click Retry."
              : "We couldn’t verify who is signed in. Reload this window to check your session."
          }
        />
      )}
    </>
  );
}
