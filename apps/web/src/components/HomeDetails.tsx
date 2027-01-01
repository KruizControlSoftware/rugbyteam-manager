import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { CircleHelp } from "lucide-react";
import { Popover } from "radix-ui";
import { SquadPlayerAttributes as PlayerDetails } from "./SquadPlayerAttributes";
import { PlayerName } from "./PlayerName";
import { useDashboardRefreshing } from "./DashboardRefresh";
import { DEFAULT_TOOLTIP_DELAY } from "./ui/tooltip";
import type { VirtualPlayer } from "@rugbyteam-manager/schemas";
import { dataAdvice } from "@/lib/club-health";
import type { HealthLog, Signal } from "@/lib/club-health";

// A refresh action must be reachable by keyboard and touch. A role=tooltip
// cannot contain an interactive control, so use a non-modal popover.
function Detail({
  label,
  trigger,
  preceding,
  className,
  children,
}: {
  label: string;
  trigger: ReactNode;
  preceding?: ReactNode;
  className: string;
  children: ReactNode;
}) {
  const [mode, setMode] = useState<"hover" | "active" | null>(null);
  const restoreFocus = useRef(false);
  const closeTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(closeTimer.current), []);
  function keepOpen() {
    window.clearTimeout(closeTimer.current);
  }
  function leave() {
    keepOpen();
    if (mode === "hover") {
      closeTimer.current = window.setTimeout(() => setMode(null), 200);
    }
  }
  return (
    <Popover.Root
      open={mode !== null}
      onOpenChange={(open) => {
        keepOpen();
        setMode(open ? "active" : null);
      }}
    >
      {preceding !== undefined && (
        <span
          onPointerEnter={(event) => {
            keepOpen();
            if (event.pointerType === "mouse" && !mode) {
              closeTimer.current = window.setTimeout(() => setMode("hover"), DEFAULT_TOOLTIP_DELAY);
            }
          }}
          onPointerLeave={leave}
        >
          {preceding}
        </span>
      )}
      <Popover.Trigger
        type="button"
        aria-label={label}
        className={"rounded-sm focus-visible:outline-2 focus-visible:outline-sky-300 " + className}
        onPointerEnter={(event) => {
          keepOpen();
          if (event.pointerType === "mouse" && !mode) {
            if (preceding !== undefined) {
              setMode("hover");
            } else {
              closeTimer.current = window.setTimeout(() => setMode("hover"), DEFAULT_TOOLTIP_DELAY);
            }
          }
        }}
        onPointerLeave={leave}
        onClick={(event) => {
          if (mode === "hover") {
            event.preventDefault();
            keepOpen();
            setMode("active");
          }
        }}
      >
        {trigger}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          aria-label={label}
          side="top"
          align="center"
          sideOffset={4}
          collisionPadding={8}
          onOpenAutoFocus={(event) => {
            if (mode === "hover") {
              event.preventDefault();
            }
          }}
          onEscapeKeyDown={() => {
            restoreFocus.current = mode === "active";
          }}
          onCloseAutoFocus={(event) => {
            // Moving the mouse must never move keyboard focus or scroll the page.
            if (!restoreFocus.current) {
              event.preventDefault();
            }
            restoreFocus.current = false;
          }}
          onPointerEnter={keepOpen}
          onPointerLeave={leave}
          onFocusCapture={keepOpen}
          className="z-50 max-h-[var(--radix-popover-content-available-height)] w-72 max-w-[calc(100vw-1rem)] overflow-auto rounded-lg border border-slate-600 bg-slate-950 p-3 text-left text-xs leading-snug text-slate-100 shadow-xl"
        >
          {children}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export const HomeHints = createContext<{ log: HealthLog; refresh: () => void } | null>(null);

export const matchSignals = [
  "offline",
  "syncing",
  "seasonChange",
  "monthly",
  "fixtures",
  "notifications",
  "waiting",
] as const;
export const positionSignals = [...matchSignals, "league", "table"] as const;
export const cupSignals = [...matchSignals, "cup", "draw"] as const;

// Keep the popover open until the warning clears or the user moves away.
// A read can confirm the same value without resolving the underlying issue.
function RefreshLink({ refresh }: { refresh: () => void }) {
  const refreshing = useDashboardRefreshing();
  const [requested, setRequested] = useState(false);
  return (
    <>
      <button
        aria-description={
          requested
            ? "Ask the server again whether the latest values are available."
            : "Check for updated values. The warning will disappear once the data is confirmed."
        }
        type="button"
        disabled={refreshing}
        aria-busy={refreshing}
        className="font-tooltip-description cursor-pointer rounded-sm text-left font-semibold text-sky-200 underline underline-offset-2 focus-visible:outline-2"
        onClick={() => {
          setRequested(true);
          refresh();
        }}
      >
        {refreshing
          ? "Refreshing…"
          : requested
            ? "Check again"
            : "Refresh data to check for the latest values"}
      </button>
      {requested && (
        <p role="status">Refresh requested. This warning clears when the data is confirmed.</p>
      )}
    </>
  );
}

export function DataHint({
  field,
  children,
  signals,
  note,
}: {
  field: string;
  children: ReactNode;
  signals: ReadonlyArray<Signal>;
  note?: string;
}) {
  const context = useContext(HomeHints);
  if (!context) {
    return children;
  }
  const advice = dataAdvice(context.log, signals);
  if (!advice.reasons.length && !note) {
    return children;
  }
  return (
    <Detail
      preceding={children}
      label={"About the accuracy of " + field}
      trigger={<CircleHelp className="size-3.5" aria-hidden="true" />}
      className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center align-middle text-amber-200 hover:text-amber-100"
    >
      <div className="space-y-1.5">
        <strong className="font-tooltip-functional text-xs text-amber-200">{field}</strong>
        {note && <p className="font-tooltip-description">{note}</p>}
        {advice.reasons.map((reason) => (
          <p key={reason} className="font-tooltip-description">
            {reason}
          </p>
        ))}
        {advice.offline ? (
          <p className="font-tooltip-description">
            Reconnect first. This window will check for updates when the connection returns.
          </p>
        ) : (
          <>
            {advice.wait && (
              <p className="font-tooltip-description">
                This delay is usually temporary. Please wait while the dashboard checks for updates.
              </p>
            )}
            {advice.refresh && !advice.wait && (
              <p className="font-tooltip-description">
                This window may be temporarily out of date.
              </p>
            )}
            {advice.refresh && <RefreshLink refresh={context.refresh} />}
          </>
        )}
      </div>
    </Detail>
  );
}

export { PlayerDetails };

export function DepartingPlayer({ player }: { player: VirtualPlayer }) {
  return (
    <Detail
      label={player.name + " — position and attributes"}
      className="min-w-0 cursor-pointer text-left font-sans leading-6 wrap-anywhere text-sky-200 hover:text-white"
      trigger={<PlayerName player={player} />}
    >
      <PlayerDetails player={player} />
    </Detail>
  );
}
