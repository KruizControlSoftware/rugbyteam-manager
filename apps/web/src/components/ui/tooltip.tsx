import * as React from "react";
import { createPortal } from "react-dom";
import { isElement } from "@/lib/utils";
import { cn } from "cn";
import { Tooltip as TooltipPrimitive } from "radix-ui";

export const DEFAULT_TOOLTIP_DELAY = 1200;

// For hover targets that extend beyond a Radix trigger. Moving between
// children of the same target should not restart the wait.
export function useTooltipDelay(enabled: boolean) {
  const timer = React.useRef<number | undefined>(undefined);
  const cancel = React.useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
  }, []);
  React.useEffect(() => {
    if (enabled) {
      return cancel;
    }
  }, [enabled, cancel]);

  const schedule = React.useCallback(
    (show: () => void) => {
      if (enabled && timer.current === undefined) {
        timer.current = window.setTimeout(() => {
          timer.current = undefined;
          show();
        }, DEFAULT_TOOLTIP_DELAY);
      }
    },
    [enabled],
  );
  return { schedule, cancel };
}

function TooltipProvider({
  delayDuration = DEFAULT_TOOLTIP_DELAY,
  children,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Provider>) {
  return (
    <TooltipPrimitive.Provider
      data-slot="tooltip-provider"
      delayDuration={delayDuration}
      skipDelayDuration={0}
      {...props}
    >
      {children}
      <ControlHints />
    </TooltipPrimitive.Provider>
  );
}

// Keep native controls and Radix triggers intact, including their refs, focus,
// data-state and form behaviour. One listener set also covers portalled dialogs.
function describedControl(target: EventTarget | null) {
  if (!target || !isElement(target)) {
    return null;
  }
  const control =
    target.closest<HTMLElement>(
      'button, input, select, textarea, a, [role="separator"], [data-slot^="select-scroll-"]',
    ) ?? target.closest("label")?.control;
  if (
    !control?.hasAttribute("aria-description") ||
    control.matches(
      '[aria-invalid="true"], [aria-expanded="true"], [data-player-preview] [role="combobox"]',
    )
  ) {
    return null;
  }
  return control;
}

const hintStyle = "pointer-events-none z-[250] bg-slate-950 wrap-anywhere text-slate-100";

function ControlHints() {
  const [anchor, setAnchor] = React.useState<HTMLElement | null>(null);
  const { schedule, cancel } = useTooltipDelay(true);
  const bubble = React.useRef<HTMLDivElement>(null);
  const active = React.useRef<HTMLElement | null>(null);
  const hide = React.useCallback(() => {
    if (active.current) {
      active.current = null;
      cancel();
      setAnchor(null);
    }
  }, [cancel]);

  React.useEffect(() => {
    let keyboard = false;
    function over(event: PointerEvent) {
      if (event.pointerType === "touch" || event.buttons) {
        return;
      }
      const control = describedControl(event.target);
      if (!control || control === active.current) {
        return;
      }
      hide();
      active.current = control;
      schedule(() => {
        if (control.isConnected && describedControl(control)) {
          setAnchor(control);
        } else {
          hide();
        }
      });
    }
    function out(event: PointerEvent) {
      if (active.current && describedControl(event.relatedTarget) !== active.current) {
        hide();
      }
    }
    function pointerDown() {
      keyboard = false;
      hide();
    }
    function keyDown(event: KeyboardEvent) {
      keyboard = event.key === "Tab" || event.key.startsWith("Arrow");
      hide();
    }
    function focus(event: FocusEvent) {
      if (!keyboard) {
        return;
      }
      hide();
      active.current = describedControl(event.target);
      setAnchor(active.current);
    }
    function scroll(event: Event) {
      const { target } = event;
      if (
        active.current &&
        (target === document || (target && isElement(target) && target.contains(active.current)))
      ) {
        hide();
      }
    }
    const listeners = new AbortController();
    const options = { signal: listeners.signal, capture: true };
    document.addEventListener("pointerover", over, options);
    document.addEventListener("pointerout", out, options);
    document.addEventListener("pointerdown", pointerDown, options);
    document.addEventListener("pointercancel", hide, options);
    document.addEventListener("keydown", keyDown, options);
    document.addEventListener("focusin", focus, options);
    document.addEventListener("focusout", hide, options);
    document.addEventListener("scroll", scroll, options);
    window.addEventListener("blur", hide, { signal: listeners.signal });
    window.addEventListener("resize", hide, options);
    return () => listeners.abort();
  }, [hide, schedule]);

  React.useLayoutEffect(() => {
    const node = bubble.current;
    if (!node || !anchor) {
      return;
    }
    const rect = anchor.getBoundingClientRect();
    const { width, height } = node.getBoundingClientRect();
    const left = rect.left + (rect.width - width) / 2;
    const top = rect.top >= height + 14 ? rect.top - height - 6 : rect.bottom + 6;
    node.style.left = Math.max(8, Math.min(left, window.innerWidth - width - 8)) + "px";
    node.style.top = Math.max(8, Math.min(top, window.innerHeight - height - 8)) + "px";
    const changes = new MutationObserver(hide);
    changes.observe(anchor, {
      attributeFilter: ["aria-description", "aria-invalid", "aria-expanded"],
    });
    const size = new ResizeObserver(() => {
      if (!anchor.getClientRects().length) {
        hide();
      }
    });
    size.observe(anchor);
    return () => {
      changes.disconnect();
      size.disconnect();
    };
  }, [anchor, hide]);

  // The accessible description is already on the control, even before hover.
  return (
    anchor &&
    createPortal(
      <div
        ref={bubble}
        role="tooltip"
        aria-hidden="true"
        data-slot="tooltip-content"
        className={cn(
          hintStyle,
          "fixed top-0 left-0 w-max max-w-[min(18rem,calc(100vw-1rem))] rounded-md px-3 py-1.5 text-xs text-balance shadow-lg",
        )}
      >
        {anchor.getAttribute("aria-description")}
      </div>,
      document.body,
    )
  );
}

// Browser title attributes cannot honour the application's hover delay.
export function TextHint({
  text,
  children,
  open,
  side,
}: {
  text?: string;
  children: React.ReactElement;
  open?: boolean;
  side?: React.ComponentProps<typeof TooltipPrimitive.Content>["side"];
}) {
  if (!text) {
    return children;
  }
  return (
    <Tooltip disableHoverableContent open={open}>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent
        side={side}
        sideOffset={6}
        collisionPadding={8}
        className={cn(hintStyle, "max-w-[min(18rem,var(--radix-tooltip-content-available-width))]")}
      >
        {text}
      </TooltipContent>
    </Tooltip>
  );
}

function Tooltip({ ...props }: React.ComponentProps<typeof TooltipPrimitive.Root>) {
  return <TooltipPrimitive.Root data-slot="tooltip" {...props} />;
}

function TooltipTrigger({ ...props }: React.ComponentProps<typeof TooltipPrimitive.Trigger>) {
  return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...props} />;
}

function TooltipContent({
  className,
  sideOffset = 0,
  children,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Content>) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        data-slot="tooltip-content"
        sideOffset={sideOffset}
        className={cn(
          "z-50 w-fit origin-(--radix-tooltip-content-transform-origin) animate-in rounded-md bg-foreground px-3 py-1.5 text-xs text-balance text-background fade-in-0 zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95",
          className,
        )}
        {...props}
      >
        {children}
        <TooltipPrimitive.Arrow className="z-50 size-2.5 translate-y-[calc(-50%_-_2px)] rotate-45 rounded-[2px] bg-foreground fill-foreground" />
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  );
}

export { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider };
