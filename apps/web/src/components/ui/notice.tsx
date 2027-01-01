import { useEffect, useEffectEvent, useState } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { LoaderCircle } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip";

const NOTICE_DURATION = 4000;

// Keep the indicator above modal overlays, without moving controls or taking focus.
export function ServerConfirmation({ action }: { action?: string }) {
  if (!action || typeof document === "undefined") {
    return null;
  }
  return createPortal(
    <div
      role="status"
      aria-atomic="true"
      className="pointer-events-none fixed inset-x-2 top-3 z-[220] mx-auto flex w-fit max-w-[calc(100%-1rem)] items-center gap-3 rounded-lg border border-amber-400 bg-amber-950 px-4 py-2 text-sm text-amber-100 shadow-xl"
    >
      <LoaderCircle
        aria-hidden
        className="size-5 shrink-0 text-amber-300 motion-safe:animate-spin"
      />
      <div>
        <strong className="block text-amber-200">{action}</strong>
        Waiting for server confirmation…
      </div>
    </div>,
    document.body,
  );
}

// Mount only while the operation is in flight, including explicit retries.
export function PendingNotice({ message }: { message: string }) {
  return (
    <div
      role="status"
      className="pointer-events-none fixed inset-x-3 top-3 z-[150] mx-auto w-fit max-w-[calc(100%-1.5rem)] rounded-md border border-sky-400 bg-slate-950 px-3 py-2 text-center text-sm font-medium text-sky-100 shadow-lg"
    >
      {message}
    </div>
  );
}

type NoticeProps = {
  message: string;
  durationMs?: number;
  onDismiss?: () => void;
  above?: boolean;
  success?: boolean;
  info?: boolean;
};

// Keep short, non-blocking feedback out of the layout. Use "above" in a
// relative wrapper around the initiating control, including inside dialogs.
export function FloatingNotice(props: NoticeProps) {
  return <TimedNotice key={props.message} {...props} />;
}

// A disabled button cannot receive pointer events. Anchor the explanation
// to its wrapper without adding a tab stop or enabling the action.
export function DisabledHint({ message, children }: { message?: string; children: ReactNode }) {
  // Only mount the timed trigger while the disabled explanation applies.
  return message ? <TimedHint message={message}>{children}</TimedHint> : children;
}

function TimedHint({ message, children }: { message: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) {
      return;
    }
    const timer = window.setTimeout(() => setOpen(false), NOTICE_DURATION);
    return () => window.clearTimeout(timer);
  }, [open]);
  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      <TooltipTrigger asChild>
        <div>{children}</div>
      </TooltipTrigger>
      <TooltipContent
        sideOffset={6}
        collisionPadding={8}
        className="z-[130] max-w-56 border border-amber-400 bg-amber-950 font-sans text-amber-200"
      >
        {message}
      </TooltipContent>
    </Tooltip>
  );
}

function TimedNotice({
  message,
  onDismiss,
  above,
  success,
  info,
  durationMs = NOTICE_DURATION,
}: NoticeProps) {
  const [visible, setVisible] = useState(true);
  const expire = useEffectEvent(() => {
    setVisible(false);
    onDismiss?.();
  });
  useEffect(() => {
    const timer = window.setTimeout(expire, durationMs);
    return () => window.clearTimeout(timer);
  }, [durationMs]);
  if (!visible) {
    return null;
  }
  const placement = above
    ? "absolute inset-x-0 bottom-full mb-2"
    : "fixed inset-x-3 top-3 mx-auto w-fit max-w-[min(28rem,calc(100%-1.5rem))]";
  const colour = info
    ? "border-sky-400 bg-sky-950 text-sky-100"
    : success
      ? "border-emerald-500 bg-emerald-950 text-emerald-100"
      : "border-amber-400 bg-amber-950 text-amber-200";
  return (
    <div
      role="status"
      className={`pointer-events-none z-[150] rounded-md border px-3 py-2 text-center text-sm font-medium wrap-anywhere shadow-lg ${placement} ${colour}`}
    >
      {message}
    </div>
  );
}

// Unresolved, blocking problems stay first in their view until resolved.
export function CriticalNotice({ message }: { message: string }) {
  return (
    <section
      role="alert"
      className="mb-3 rounded-lg border-2 border-red-400 bg-red-950 p-4 text-sm font-semibold text-red-100"
    >
      {message}
    </section>
  );
}
