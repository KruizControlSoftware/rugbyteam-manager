import { useState } from "react";
import type { ReactNode } from "react";
import { DraftLineupSchema } from "@rugbyteam-manager/schemas/dashboard-drafts";
import { STARTING_POSITIONS } from "@rugbyteam-manager/schemas";
import type { VirtualPlayer } from "@rugbyteam-manager/schemas";
import { PlayerName } from "./PlayerName";
import type { DraftChoice, DraftReview } from "@/lib/dashboard-draft";
import { useRecoveryPending } from "./RecoveryProvider";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";

const positions = [...STARTING_POSITIONS].sort((a, b) => a.number - b.number);

function lineupSlots(raw: string) {
  const { starters, replacementIds } = DraftLineupSchema.parse(JSON.parse(raw));
  return [
    ...positions.map(({ number, label }) => ({
      label: number + ". " + label,
      id: starters[number],
      lineupSlot: number,
    })),
    ...replacementIds.map((id, index) => ({ label: "Bench " + (index + 1), id, lineupSlot: null })),
  ];
}

export function LineupDifferences({
  review,
  players,
}: {
  review: DraftReview;
  players: ReadonlyMap<string, VirtualPlayer>;
}) {
  const current = lineupSlots(review.current);
  const offline = lineupSlots(review.offline);
  function name(slot: (typeof current)[number] | undefined) {
    if (!slot?.id) {
      return "Empty";
    }
    const player = players.get(slot.id);
    return player ? (
      <PlayerName player={{ ...player, lineupSlot: slot.lineupSlot }} />
    ) : (
      "Unavailable"
    );
  }
  return (
    <table className="w-full table-fixed text-left text-xs [overflow-wrap:anywhere] sm:text-sm">
      <caption className="sr-only">Changed positions and bench order</caption>
      <thead className="sticky top-0 bg-slate-800">
        <tr>
          <th className="p-2">Position</th>
          <th className="p-2 text-sky-200">Current</th>
          <th className="p-2 text-amber-200">Offline</th>
        </tr>
      </thead>
      <tbody>
        {Array.from({ length: Math.max(current.length, offline.length) }, (_, index) => {
          const a = current[index];
          const b = offline[index];
          return a?.id === b?.id ? null : (
            <tr key={index} className="border-b border-slate-700">
              <th className="p-2 font-medium text-slate-300">{a?.label ?? b?.label}</th>
              <td className="p-2">{name(a)}</td>
              <td className="p-2">{name(b)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

// This choice is only available after the current data has loaded. Network
// failures and stale writes still go through the shared Retry or Reload flow.
export function OfflineDraftReview({
  title,
  review,
  resolve,
  children,
}: {
  title: string;
  review: DraftReview;
  resolve: (choice: DraftChoice) => void;
  children: ReactNode;
}) {
  const recoveryPending = useRecoveryPending();
  const [selection, select] = useState<{ review: DraftReview; choice: DraftChoice }>();
  const choice = selection?.review === review ? selection.choice : undefined;
  if (recoveryPending) {
    return null;
  }
  return (
    <Dialog open>
      <DialogContent
        overlayClassName="z-[180]"
        showCloseButton={false}
        className="z-[181] flex max-h-[92dvh] flex-col overflow-y-auto border-slate-700 bg-slate-900 p-4 text-slate-100 sm:max-w-xl sm:p-5"
        onEscapeKeyDown={(event) => event.preventDefault()}
        onInteractOutside={(event) => event.preventDefault()}
      >
        <DialogHeader className="text-left">
          <DialogTitle>Review Offline Changes</DialogTitle>
          <DialogDescription className="text-slate-300">
            {review.compatible
              ? "This device has an unsynced edit. Choose which version to keep as your draft. You’ll still need to save it."
              : "The squad has changed. You can review your offline lineup, but it no longer fits the current squad."}
          </DialogDescription>
        </DialogHeader>
        <h3 className="font-semibold">{title}</h3>
        <div className="min-h-20 overflow-y-auto overscroll-contain">{children}</div>
        {review.compatible && (
          <fieldset className="grid gap-2 sm:grid-cols-2">
            <legend className="sr-only">Choose a version</legend>
            {(["current", "offline"] as const).map((option) => (
              <label
                key={option}
                className="flex cursor-pointer items-center gap-2 rounded-md border border-slate-600 px-3 py-2 text-sm has-checked:border-sky-300 has-checked:bg-sky-950"
              >
                <input
                  aria-description={
                    option === "current"
                      ? "In order to solve a synchronisation mismatch, select the visible data as your current version and discard the conflicting offline edit in memory on this device. You’ll still need to click Apply Choice to discard the edit in memory."
                      : "To resolve the synchronisation mismatch, select the offline edit stored on this device as your current version. You’ll still need to save it after clicking Apply Choice."
                  }
                  type="radio"
                  name="draft-choice"
                  className="accent-sky-400"
                  checked={choice === option}
                  onChange={() => select({ review, choice: option })}
                />
                {option === "current" ? "Keep current version" : "Use offline edit"}
              </label>
            ))}
          </fieldset>
        )}
        <DialogFooter>
          <Button
            aria-description={
              review.compatible
                ? "Use the selected version as the version to keep using, discard the other and close this dialog. You’ll still need to save any changes."
                : "Keep your current lineup and discard the offline lineup on this device. The offline lineup can no longer be used because your squad has changed."
            }
            type="button"
            className="bg-sky-600 text-white hover:bg-sky-600"
            disabled={review.compatible && !choice}
            onClick={() => resolve(choice ?? "current")}
          >
            {review.compatible ? "Apply Choice" : "Keep Current Lineup"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
