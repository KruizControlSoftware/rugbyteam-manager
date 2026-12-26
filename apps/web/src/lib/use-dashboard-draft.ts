import { useEffect, useState } from "react";
import { useRecovery } from "@/components/RecoveryProvider";

// Keep edits against their original persisted value. A newly fetched copy of
// the same record shouldn't reset input, selection, or a lineup in progress.
export function draftStatus(saved: string, previous: string, local: string) {
  if (saved === previous) {
    return "unchanged";
  }
  return local === previous || local === saved ? "adopt" : "conflict";
}

export function useDashboardDraft<T>(saved: T) {
  const recover = useRecovery();
  const version = JSON.stringify(saved);
  const [base, setBase] = useState(version);
  const [value, setValue] = useState(saved);
  const status = draftStatus(version, base, JSON.stringify(value));
  if (status === "adopt") {
    setBase(version);
    setValue(saved);
  }
  useEffect(() => {
    if (status === "conflict") {
      recover(new Error("This value was updated elsewhere."));
    }
  }, [status, recover]);
  return [value, setValue] as const;
}
