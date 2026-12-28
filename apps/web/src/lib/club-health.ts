import { useSyncExternalStore, useEffect, useState } from "react";
import type { ClubStatus } from "@rugbyteam-manager/schemas";
import { useRecoveryPending } from "@/components/RecoveryProvider";

const messages = {
  offline: "This window is offline. Recent requests may be unconfirmed.",
  retry: "A request was interrupted. Its outcome has not been confirmed.",
  presence: "The server did not confirm match presence. The match can still finish.",
  instruction:
    "A live instruction or the latest tactical settings could not be confirmed. No instruction has been queued.",
  daily: "The latest daily settlement is missing. Player energy may be out of date.",
  weekly: "The weekly training cycle has not yet been confirmed. Training data may be incomplete.",
  monthly: "The new season has not yet been confirmed. Fixtures and standings may be incomplete.",
  notifications: "Live updates were interrupted. Some new results may be missing.",
  fixtures: "The latest schedule and results could not be verified.",
  menu: "Match availability could not be verified.",
  friendlySlots:
    "Friendlies are unavailable because your weekly match records are inconsistent. Please contact support.",
  projection: "Today's match activity could not be verified. Energy projections may be incomplete.",
  syncing: "A live notice arrived before the matching fixture update.",
  seasonChange: "Season setup is in progress. Some figures may still belong to the previous month.",
  waiting: "A match update arrived before its saved result. The displayed data may be stale.",
  league: "A division result is overdue. Standings and position changes may be incomplete.",
  cup: "A Cup bracket result is overdue. The next draw may be delayed.",
  own: "Your match has passed its expected finish without a confirmed score.",
  table: "The published standings have not caught up with the division results.",
  draw: "The bracket is complete. The next draw has not yet been published.",
};
export type Signal = keyof typeof messages;
export type HealthLog = Partial<Record<Signal, { resolvedAt: number | null }>>;
export function updateHealth(log: HealthLog, signal: Signal, active: boolean, at: number) {
  if ((log[signal]?.resolvedAt === null) === active) {
    return log;
  }
  return { ...log, [signal]: { resolvedAt: active ? null : at } };
}
const cleared: Record<Signal, string> = {
  offline: "Browser connectivity returned.",
  retry: "The blocking recovery dialog cleared.",
  presence: "Match presence was confirmed.",
  instruction: "Tactical settings were received.",
  daily: "Daily settlement is up to date.",
  weekly: "The weekly training cycle caught up.",
  monthly: "Season information caught up.",
  notifications: "Live updates resumed.",
  fixtures: "The club fixtures were refreshed.",
  menu: "Match options were refreshed.",
  friendlySlots: "Your weekly Friendly match allowance was verified.",
  projection: "Match activity was verified.",
  syncing: "The match update arrived.",
  seasonChange: "The new season is ready.",
  waiting: "The announced match update arrived.",
  league: "The overdue division results arrived.",
  cup: "The overdue Cup results arrived.",
  own: "The delayed match result arrived.",
  table: "The standings caught up.",
  draw: "The next Cup draw was published.",
};
function signalKey(value: string): value is Signal {
  return Object.hasOwn(messages, value);
}
const refreshable = new Set<Signal>(["fixtures", "waiting", "menu", "projection"]);
const automatic = new Set<Signal>([
  "syncing",
  "seasonChange",
  "notifications",
  "own",
  "league",
  "cup",
  "draw",
  "table",
]);

const guidance: Partial<Record<Signal, string>> = {
  table:
    "The published standings and match results do not yet agree. The server needs to finish updating the table.",
  instruction:
    "Reopen the live match to check your saved settings before sending another instruction.",
  retry: "An interrupted reply does not tell us whether the server completed the request.",
  presence:
    "Your connection to the live viewer could not be verified. This does not stop the match clock.",
  weekly: "The stored week may still be the previous one. A refresh cannot run the weekly job.",
  monthly: "This club’s season change is still unconfirmed. A refresh cannot start the draw.",
  daily:
    "Until settlement is confirmed, the last stored values may still be from the previous day.",
};

export function dataAdvice(log: HealthLog, signals: ReadonlyArray<Signal>) {
  const relevant = signals.filter((key) => log[key]?.resolvedAt === null);
  const offline = log.offline?.resolvedAt === null;
  return {
    reasons: relevant.map((key) => guidance[key] ?? messages[key]),
    offline,
    refresh: !offline && relevant.some((key) => refreshable.has(key)),
    wait: relevant.some((key) => automatic.has(key)),
  };
}

export function healthDetails(log: HealthLog, now: number, explained?: ReadonlySet<Signal>) {
  let hasExplained = false;
  const active: Array<{ key: Signal; message: string }> = [];
  const resolved: Array<{ message: string; at: number }> = [];
  for (const key of Object.keys(messages).filter(signalKey)) {
    const item = log[key];
    if (!item) {
      continue;
    }
    if (item.resolvedAt === null) {
      if (explained?.has(key)) {
        hasExplained = true;
      } else {
        active.push({ key, message: messages[key] });
      }
    } else if (now - item.resolvedAt < 3_600_000) {
      resolved.push({ message: cleared[key], at: item.resolvedAt });
    }
  }
  return {
    active,
    resolved,
    hasExplained,
    refresh: dataAdvice(
      log,
      active.map(({ key }) => key),
    ).refresh,
  };
}

// Scoped to the dashboard's authenticated club. Keep no message bodies, player
// details or persistent diagnostics. Repeated failures occupy one slot each.
export function useClubHealth(
  status?: ClubStatus,
  rollover?: { daily: boolean; weekly: boolean; monthly: boolean },
) {
  const pending = useRecoveryPending();
  const [store] = useState(() => {
    let log: HealthLog = {};
    const listeners = new Set<() => void>();
    return {
      get: () => log,
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      report: (key: Signal, active: boolean) => {
        const next = updateHealth(log, key, active, Date.now());
        if (log !== next) {
          log = next;
          for (const listener of listeners) {
            listener();
          }
        }
      },
    };
  });
  const { report } = store;
  const log = useSyncExternalStore(store.subscribe, store.get, store.get);
  useEffect(() => {
    const network = () => report("offline", navigator.onLine === false);
    network();
    window.addEventListener("offline", network);
    window.addEventListener("online", network);
    return () => {
      window.removeEventListener("offline", network);
      window.removeEventListener("online", network);
    };
  }, [report]);
  useEffect(() => {
    report("daily", Boolean(rollover?.daily));
    report("weekly", Boolean(rollover?.weekly));
    report("monthly", Boolean(rollover?.monthly));
  }, [rollover?.daily, rollover?.weekly, rollover?.monthly, report]);
  useEffect(() => report("retry", pending), [pending, report]);
  useEffect(() => {
    if (status) {
      report("league", status.delayedLeague);
      report("cup", status.delayedCup);
      report("own", status.delayedOwn);
      report("table", status.standingsPending);
      report("draw", status.drawPending);
    }
  }, [status, report]);
  return { log, report };
}
