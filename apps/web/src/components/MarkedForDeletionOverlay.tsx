import { assertServiceResult } from "@/lib/manager-data";
import { useRecovery } from "@/components/RecoveryProvider";
import { localDateTime } from "@/lib/local-time";
import { useEffect, useState } from "react";
import { useDashboardWrite } from "./DashboardRefresh";
import { useRouter } from "@tanstack/react-router";
import { loadAmplifyDataClient } from "@/lib/load-amplify-data-client";
import { Button } from "@/components/ui/button";

export function MarkedForDeletionOverlay({
  profileId,
  savedDate,
}: {
  profileId: string;
  savedDate: string | null;
}) {
  const recover = useRecovery();
  const router = useRouter();
  const [deletionDate, setDeletionDate] = useState(savedDate);
  const [isUndoing, setIsUndoing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useDashboardWrite(isUndoing);

  useEffect(() => {
    const onScheduled = (event: Event) => {
      if ("detail" in event && typeof event.detail === "string") {
        setDeletionDate(event.detail);
      }
    };
    window.addEventListener("rugbyteam:profile-deletion-date", onScheduled);
    return () => window.removeEventListener("rugbyteam:profile-deletion-date", onScheduled);
  }, []);

  async function undo() {
    if (!profileId) {
      return;
    }
    setIsUndoing(true);
    setError(null);
    try {
      const client = await loadAmplifyDataClient();
      const { data, errors } = await client.mutations.cancelProfileDeletion({
        managerProfileId: profileId,
      });
      assertServiceResult(errors, "Could not cancel profile deletion.", data === true);
      setDeletionDate(null);
      void router.invalidate();
    } catch (error_) {
      if (recover(error_)) {
        return;
      }
      setError(error_ instanceof Error ? error_.message : "Could not cancel profile deletion.");
    } finally {
      setIsUndoing(false);
    }
  }

  if (!deletionDate) {
    return null;
  }
  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="profile-deletion-title"
    >
      <section className="w-full max-w-md rounded-xl border border-orange-400/50 bg-slate-900 p-6 text-center text-slate-100 shadow-2xl">
        <h2 id="profile-deletion-title" className="mb-3 text-lg font-semibold">
          Profile deletion scheduled
        </h2>
        <p>This profile will be deleted on {localDateTime(deletionDate)}.</p>
        {error && (
          <p className="mt-3 text-sm text-red-300" role="alert">
            {error}
          </p>
        )}
        <Button
          className="mt-5"
          type="button"
          variant="outline"
          disabled={isUndoing}
          onClick={() => void undo()}
        >
          {isUndoing ? "Undoing…" : "Undo"}
        </Button>
      </section>
    </div>
  );
}
