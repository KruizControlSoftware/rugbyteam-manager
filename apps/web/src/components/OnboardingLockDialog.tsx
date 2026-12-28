import { useRef, useState } from "react";
import type { ReactNode } from "react";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "./ui/dialog";
import { Label } from "./ui/label";

export function OnboardingLockDialog({
  hints,
  triggerLabel,
  className,
  disabled,
  acknowledgement,
  onLock,
  children,
}: {
  hints: { trigger: string; acknowledgement: string; cancel: string; confirm: string };
  triggerLabel: string;
  className: string;
  disabled: boolean;
  acknowledgement: string;
  onLock: () => Promise<void>;
  children: ReactNode;
}) {
  const [state, setState] = useState<"closed" | "open" | "checked">("closed");
  const cancelRef = useRef<HTMLButtonElement>(null);
  const canLock = !disabled && state === "checked";

  function confirm() {
    if (!canLock) {
      return;
    }
    setState("closed");
    void onLock();
  }

  return (
    <Dialog open={state !== "closed"} onOpenChange={(open) => setState(open ? "open" : "closed")}>
      <DialogTrigger asChild>
        <Button
          aria-description={hints.trigger}
          type="button"
          disabled={disabled}
          className={className}
        >
          {triggerLabel}
        </Button>
      </DialogTrigger>
      <DialogContent
        showCloseButton={false}
        className="max-h-[90dvh] select-none overflow-y-auto border-slate-700 bg-slate-900 p-5 text-slate-100 sm:max-w-md"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          cancelRef.current?.focus({ preventScroll: true });
        }}
      >
        <DialogHeader className="text-left">
          <DialogTitle>Please Confirm</DialogTitle>
          <DialogDescription className="whitespace-pre-line leading-relaxed text-slate-300">
            {children}
          </DialogDescription>
        </DialogHeader>
        <Label className="cursor-pointer items-start gap-3 rounded-lg border border-slate-700 bg-slate-950/60 p-3 leading-5">
          <input
            aria-description={hints.acknowledgement}
            type="checkbox"
            className="size-5 shrink-0 cursor-pointer accent-sky-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-300"
            checked={state === "checked"}
            onChange={(event) => setState(event.target.checked ? "checked" : "open")}
          />
          {acknowledgement}
        </Label>
        <DialogFooter className="flex-col sm:flex-row">
          <DialogClose asChild>
            <Button
              aria-description={hints.cancel}
              ref={cancelRef}
              type="button"
              className="bg-blue-600 text-white hover:bg-blue-600"
            >
              Cancel
            </Button>
          </DialogClose>
          <Button
            type="button"
            className="bg-red-700 text-white hover:bg-red-700 disabled:bg-slate-700 disabled:text-slate-300 disabled:opacity-100"
            aria-description={hints.confirm}
            disabled={!canLock}
            onClick={confirm}
          >
            Lock Permanently
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
