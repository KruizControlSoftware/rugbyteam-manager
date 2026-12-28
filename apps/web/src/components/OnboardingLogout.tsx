import { FloatingNotice } from "@/components/ui/notice";
import { TextHint } from "@/components/ui/tooltip";
import { useRecovery } from "@/components/RecoveryProvider";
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
import { useState } from "react";
import { signOut } from "aws-amplify/auth";
import { LogOut } from "lucide-react";

export function OnboardingLogout({ beforeLogout }: { beforeLogout?: () => Promise<void> }) {
  const recover = useRecovery();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function logout() {
    setBusy(true);
    setFailed(false);
    try {
      if (beforeLogout) {
        // A slow or offline draft save must never trap the user in the app.
        await Promise.race([
          beforeLogout().catch(() => undefined),
          new Promise((resolve) => {
            setTimeout(resolve, 3000);
          }),
        ]);
      }
      await signOut();
      window.location.replace("/auth");
    } catch (error) {
      setBusy(false);
      if (recover(error, logout)) {
        return;
      }
      setFailed(true);
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) {
          setOpen(next);
          setFailed(false);
        }
      }}
    >
      <TextHint text="Log out">
        <DialogTrigger asChild>
          <button
            type="button"
            aria-label="Log out"

            disabled={busy}
            className="grid size-10 shrink-0 cursor-pointer place-items-center rounded-lg border border-red-400/40 bg-red-950/40 text-red-400 hover:ring-2 hover:ring-sky-300 focus-visible:ring-2 focus-visible:ring-sky-300 disabled:opacity-50"
          >
            <LogOut aria-hidden="true" className="size-5 sm:size-6" />
          </button>
        </DialogTrigger>
      </TextHint>
      <DialogContent
        showCloseButton={false}
        className="max-h-[90dvh] select-none overflow-y-auto border-slate-700 bg-slate-900 p-5 text-slate-100 sm:max-w-md"
      >
        <DialogHeader>
          <DialogTitle>Please Confirm</DialogTitle>
          <DialogDescription className="leading-relaxed text-slate-300">
            This will log you out and abort the onboarding process, but you can finish it later. Do
            you want to proceed?
          </DialogDescription>
        </DialogHeader>
        {failed && (
          <FloatingNotice
            message="Logout failed. Please retry."
            onDismiss={() => setFailed(false)}
          />
        )}
        <DialogFooter>
          <DialogClose asChild>
            <Button
              aria-description="Close this dialog and continue onboarding without logging out."
              type="button"
              variant="outline"
              disabled={busy}
            >
              Cancel
            </Button>
          </DialogClose>
          <Button
            aria-description="Log out and return to the login screen. You can sign in later to continue onboarding from your last saved step."
            type="button"
            className="bg-red-700 text-white hover:bg-red-700"
            disabled={busy}
            onClick={() => void logout()}
          >
            {busy ? "Logging out…" : "Log out"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
