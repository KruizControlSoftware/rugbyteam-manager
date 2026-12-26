import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { watchDashboardResume } from "@/lib/dashboard-resume";
import { useRecovery, useRecoveryPending } from "./RecoveryProvider";

const Revision = createContext(0);
const Writes = createContext<(() => () => void) | null>(null);

// Independent reads should include this value in their effect dependencies.
export function useDashboardRevision() {
  return useContext(Revision);
}

export function useDashboardWrite(busy: boolean) {
  const pause = useContext(Writes);
  useEffect(() => (busy ? pause?.() : undefined), [busy, pause]);
}

export function DashboardRefresh<T>({
  baseline,
  read,
  children,
}: {
  baseline: T;
  read: () => Promise<T>;
  children: (data: T) => ReactNode;
}) {
  const recover = useRecovery();
  const [snapshot, setSnapshot] = useState<{ baseline: T; value: T }>();
  const [revision, setRevision] = useState(0);
  const writes = useRef({ active: 0, epoch: 0 });
  const pause = useCallback(() => {
    writes.current.active++;
    writes.current.epoch++;
    return () => {
      writes.current.active--;
    };
  }, []);
  const pending = useRecoveryPending();
  const blocked = useRef(false);
  useEffect(() => {
    blocked.current = pending;
  }, [pending]);

  useEffect(() => {
    return watchDashboardResume(
      read,
      (value) => {
        setSnapshot({ baseline, value });
        setRevision((value) => value + 1);
      },
      (error, retry) => {
        if (!recover(error, retry)) {
          recover(new Error("Please reload to verify the latest club data.", { cause: error }));
        }
      },
      () => (writes.current.active ? null : writes.current.epoch),
      () => blocked.current,
    );
  }, [baseline, read, recover]);
  return (
    <Writes.Provider value={pause}>
      <Revision.Provider value={revision}>
        {children(snapshot && snapshot.baseline === baseline ? snapshot.value : baseline)}
      </Revision.Provider>
    </Writes.Provider>
  );
}
