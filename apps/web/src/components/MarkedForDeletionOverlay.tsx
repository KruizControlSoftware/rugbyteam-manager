import { localDateTime } from "@/lib/local-time";
import { useEffect, useState } from "react";
import { getCurrentUser } from "aws-amplify/auth";
import { loadAmplifyDataClient } from "@/lib/load-amplify-data-client";
import { Button } from "@/components/ui/button";

const DELETION_DATE_EVENT = "rugbyteam:profile-deletion-date";

export function MarkedForDeletionOverlay() {
  const [profileId, setProfileId] = useState<string | null>(null);
  const [deletionDate, setDeletionDate] = useState<string | null>(null);
  const [isUndoing, setIsUndoing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;
    const onScheduled = (event: Event) => {
      if (!("detail" in event)) {
        return;
      }
      const date: unknown = event.detail;
      if (typeof date === "string" && mounted) {
        setDeletionDate(date);
      }
    };
    window.addEventListener(DELETION_DATE_EVENT, onScheduled);
    void (async () => {
      try {
        const user = await getCurrentUser();
        const client = await loadAmplifyDataClient();
        const { data, errors } = await client.models.ManagerProfile.list();
        if (errors?.length) {
          throw new Error(errors[0]?.message ?? "Could not load profile status.");
        }
        const profile = data.find(
          (item) =>
            item.owner === user.userId || String(item.owner ?? "").startsWith(`${user.userId}::`),
        );
        if (mounted && profile) {
          setProfileId(String(profile.id));
          setDeletionDate(typeof profile.deletionDate === "string" ? profile.deletionDate : null);
        }
      } catch {
        if (mounted) {
          setError("Could not load the profile deletion status.");
        }
      }
    })();
    return () => {
      mounted = false;
      window.removeEventListener(DELETION_DATE_EVENT, onScheduled);
    };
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
      if (errors?.length || data !== true) {
        throw new Error(errors?.[0]?.message ?? "Could not cancel profile deletion.");
      }
      setDeletionDate(null);
    } catch (error_) {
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
