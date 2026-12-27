import { assertServiceResult } from "@/lib/manager-data";
import { useRecovery } from "@/components/RecoveryProvider";
import { localDateTime } from "@/lib/local-time";
import { useState } from "react";
import { useDashboardWrite } from "./DashboardRefresh";
import { useRouter } from "@tanstack/react-router";
import { loadAmplifyDataClient } from "@/lib/load-amplify-data-client";
import { Button } from "@/components/ui/button";

export function MarkedForDeletionOverlay({
  profileId,
  createdAt,
  deletionDate,
  deletionRevision,
  started,
  onCancelled,
}: {
  profileId: string;
  createdAt: string;
  deletionDate: string;
  deletionRevision: number;
  started: boolean;
  onCancelled: () => void;
}) {
  const recover = useRecovery();
  const router = useRouter();
  const [isUndoing, setIsUndoing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useDashboardWrite(isUndoing);

  async function undo() {
    if (!profileId || started || isUndoing) {
      return;
    }
    setIsUndoing(true);
    setError(null);
    try {
      const client = await loadAmplifyDataClient();
      const { data, errors } = await client.mutations.cancelProfileDeletion({
        managerProfileId: profileId,
        expectedCreatedAt: createdAt,
        expectedRevision: deletionRevision,
        expectedDate: deletionDate,
      });
      assertServiceResult(errors, "Please reload to verify the deletion status.", data === true);
      onCancelled();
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
        {started ? (
          <p>Profile deletion has started and can no longer be undone.</p>
        ) : (
          <p>This profile will be deleted on {localDateTime(deletionDate)}.</p>
        )}
        <p className="mt-2">
          Your club and login will also be deleted. To play again after deletion, register a new
          account.
        </p>
        {error && (
          <p className="mt-3 text-sm text-red-300" role="alert">
            {error}
          </p>
        )}
        <Button
          className="mt-5"
          type="button"
          variant="outline"
          disabled={isUndoing || started}
          onClick={() => void undo()}
        >
          {isUndoing ? "Undoing…" : "Undo"}
        </Button>
      </section>
    </div>
  );
}
