import { useRef, useState } from "react";
import type { ReactNode } from "react";
import { lineupDifferences } from "@/lib/lineup-differences";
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

export function LineupDifferences({
  review,
  players,
  choices,
}: {
  review: DraftReview;
  players: ReadonlyMap<string, VirtualPlayer>;
  choices?: ReactNode;
}) {
  const changes = lineupDifferences(review.current, review.offline);
  function name(id: string | null, lineupSlot: number | null) {
    if (!id) {
      return "Empty";
    }
    const player = players.get(id);
    return player ? <PlayerName player={{ ...player, lineupSlot }} /> : "Unavailable";
  }
  return (
    <table className="w-full table-fixed text-left text-xs [overflow-wrap:anywhere] sm:text-sm">
      <caption className="sr-only">Changed positions and squad membership</caption>
      <thead className="sticky top-0 bg-slate-800">
        <tr>
          <th className="p-2">Position</th>
          <th className="p-2 text-sky-200">Current</th>
          <th className="p-2 text-amber-200">Offline</th>
        </tr>
      </thead>
      <tbody>
        {changes.map(({ label, lineupSlot, current, offline }) => (
          <tr
            key={lineupSlot ?? "replacement-" + (current ?? offline)}
            className="border-b border-slate-700"
          >
            <th className="p-2 font-medium text-slate-300">{label}</th>
            <td className="p-2">{name(current, lineupSlot)}</td>
            <td className="p-2">{name(offline, lineupSlot)}</td>
          </tr>
        ))}
      </tbody>
      {choices && (
        <tfoot className="sticky bottom-0 bg-slate-900">
          <tr>
            <th scope="row" className="text-left font-medium">
              <span className="sr-only">Choose a version</span>
            </th>
            {choices}
          </tr>
        </tfoot>
      )}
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
  players,
}: {
  title: string;
  review: DraftReview;
  resolve: (choice: DraftChoice) => void;
} & (
  | { players: ReadonlyMap<string, VirtualPlayer>; children?: never }
  | { players?: never; children: ReactNode }
)) {
  const recoveryPending = useRecoveryPending();
  const dialog = useRef<HTMLDivElement>(null);
  const [selection, select] = useState<{ review: DraftReview; choice: DraftChoice }>();
  const choice = selection?.review === review ? selection.choice : undefined;
  if (recoveryPending) {
    return null;
  }
  const choices =
    review.compatible &&
    (["current", "offline"] as const).map((option) => {
      const control = (
        <label
          key={option}
          className={`flex cursor-pointer items-center rounded-md border border-slate-600 py-2 has-checked:border-sky-300 has-checked:bg-sky-950 ${players ? "h-full min-h-11 w-full flex-col justify-center gap-1 px-1 text-center text-xs sm:flex-row sm:gap-2 sm:px-2 sm:text-sm" : "gap-2 px-3 text-sm"}`}
        >
          <input
            aria-description={
              option === "current"
                ? "In order to solve a synchronisation mismatch, select the visible data as your current version and discard the conflicting offline edit in memory on this device. You’ll still need to click Apply Choice to discard the edit in memory."
                : "To resolve the synchronisation mismatch, select the offline edit stored on this device as your current version and discard the version currently shown. You’ll still need to enforce this change by saving your data after clicking Apply Choice."
            }
            type="radio"
            name="draft-choice"
            className="shrink-0 accent-sky-400"
            checked={choice === option}
            onChange={() => select({ review, choice: option })}
          />
          {option === "current" ? "Keep current version" : "Use offline edit"}
        </label>
      );
      return players ? (
        <td key={option} className="h-px pt-2 align-top">
          {control}
        </td>
      ) : (
        control
      );
    });
  return (
    <Dialog open>
      <DialogContent
        ref={dialog}
        overlayClassName="z-[180]"
        showCloseButton={false}
        className="z-[181] flex max-h-[92dvh] flex-col overflow-y-auto border-slate-700 bg-slate-900 p-4 text-slate-100 sm:max-w-xl sm:p-5"
        onOpenAutoFocus={(event) => {
          if (review.compatible) {
            // Keep focus inside the modal without highlighting either version.
            event.preventDefault();
            dialog.current?.focus({ preventScroll: true });
          }
        }}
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
        {players ? (
          <div className="min-h-40 overflow-y-auto overscroll-contain sm:min-h-32">
            <LineupDifferences review={review} players={players} choices={choices} />
          </div>
        ) : (
          <>
            <div className="min-h-20 overflow-y-auto overscroll-contain">{children}</div>
            {choices && (
              <fieldset className="grid gap-2 sm:grid-cols-2">
                <legend className="sr-only">Choose a version</legend>
                {choices}
              </fieldset>
            )}
          </>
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
