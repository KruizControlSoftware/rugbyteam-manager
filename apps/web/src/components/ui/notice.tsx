import { useEffect, useEffectEvent, useState } from "react";
import type { ReactNode } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip";

const NOTICE_DURATION = 4000;

type NoticeProps = {
  message: string;
  durationMs?: number;
  onDismiss?: () => void;
  above?: boolean;
  success?: boolean;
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
        className="z-[130] max-w-56 border border-amber-400 bg-amber-950 text-amber-200"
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
  const colour = success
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
