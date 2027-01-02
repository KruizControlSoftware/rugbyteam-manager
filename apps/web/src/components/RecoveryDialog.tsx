import { createContext, useContext } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

// Only the session prompt may own focus while the manager is unverified.
export const SessionRecoveryActive = createContext(false);

export function RecoveryDialog({
  sync,
  retrying = false,
  onRetry,
  message,
  warning,
  sessionCheck,
}: {
  sync: "conflict" | "connection" | "reload";
  retrying?: boolean;
  onRetry?: () => Promise<void>;
  message?: string;
  warning?: string;
  sessionCheck?: boolean;
}) {
  if (useContext(SessionRecoveryActive)) {
    return null;
  }
  const reload = sync !== "connection" || !onRetry;
  return (
    <Dialog open>
      <DialogContent
        data-session-recovery={sessionCheck || undefined}
        overlayClassName="z-[200]"
        showCloseButton={false}
        className="z-[201] max-h-[90dvh] overflow-y-auto border-slate-700 bg-slate-900 p-5 text-slate-100 sm:max-w-md"
        onEscapeKeyDown={(event) => event.preventDefault()}
        onInteractOutside={(event) => event.preventDefault()}
      >
        <DialogHeader className="text-left">
          <DialogTitle>{reload ? "Please Reload" : "Connection Error"}</DialogTitle>
          <DialogDescription className="whitespace-pre-line leading-relaxed text-slate-300">
            {warning && <span className="mb-3 block font-semibold text-amber-200">{warning}</span>}
            {message ??
              (sync === "conflict"
                ? "Your window showed incorrect data, because some values already have been updated elsewhere.\n\nBefore making any changes, please refresh the data in this window with the button reload button first."
                : sync === "reload"
                  ? "We couldn’t verify the latest data.\n\nCheck your connection and reload this window to see the latest saved data before continuing."
                  : "Due to a problem with the internet connection, it was not possible to save your data.\n\nPlease retry after the connection appears to be restored by clicking on the button underneath.")}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button
            aria-description={
              reload
                ? "Reload this window to retrieve the latest data from the server before making further changes."
                : "Try the interrupted action again once your internet connection has been restored."
            }
            type="button"
            className={
              retrying
                ? "bg-amber-300 font-bold text-amber-950 disabled:opacity-100"
                : "bg-sky-600 text-white hover:bg-sky-600"
            }
            disabled={retrying}
            aria-busy={retrying}
            onClick={reload ? () => window.location.reload() : () => void onRetry()}
          >
            {reload ? "Reload" : retrying ? "Retrying…" : "Retry"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
