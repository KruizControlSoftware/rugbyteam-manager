import { FloatingNotice } from "@/components/ui/notice";
import { assertServiceResult } from "@/lib/manager-data";
import { localDateTime } from "@/lib/local-time";
import { useState } from "react";
import { useDashboardSave } from "./DashboardRefresh";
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
  const account = useDashboardSave("profile");
  const router = useRouter();
  const isUndoing = account.pending === "undo";
  const [error, setError] = useState<string | null>(null);

  async function undo() {
    if (!profileId || started || isUndoing) {
      return;
    }
    setError(null);
    return account.run({
      key: "undo",
      confirmation: "Cancelling account deletion",
      policy: "reload",
      async write(active) {
        const client = await loadAmplifyDataClient();
        if (!active()) {
          return;
        }
        const { data, errors } = await client.mutations.cancelProfileDeletion({
          managerProfileId: profileId,
          expectedCreatedAt: createdAt,
          expectedRevision: deletionRevision,
          expectedDate: deletionDate,
        });
        assertServiceResult(errors, "Please reload to verify the deletion status.", data === true);

        if (active()) {
          onCancelled();
        }
      },
      refresh: () => router.invalidate(),
      failure(error) {
        setError(error instanceof Error ? error.message : "Could not cancel profile deletion.");
      },
    });
  }

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="profile-deletion-title"
    >
      <section className="w-full max-w-md rounded-xl border border-orange-400/50 bg-slate-900 p-6 text-center text-slate-100 shadow-2xl">
        <h2 id="profile-deletion-title" className="font-heading mb-3 text-lg font-semibold">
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
        {error && <FloatingNotice message={error} onDismiss={() => setError(null)} />}
        <Button
          aria-description="Cancel the scheduled deletion and keep your account, profile, team, players and any progress that you have made."
          className="mt-5"
          type="button"
          variant="outline"
          disabled={account.pending !== null || started}
          onClick={() => void undo()}
        >
          {isUndoing ? "Undoing…" : "Undo"}
        </Button>
      </section>
    </div>
  );
}
