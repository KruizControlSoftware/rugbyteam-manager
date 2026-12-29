import { WATCH_RENEWAL_MS } from "@rugbyteam-manager/schemas/match-tactics";

export interface ViewerSignal {
  commandId: string;
  payload: { open: boolean; sequence: number };
}

// Each mount and each return from the back/forward cache gets an independent
// visit. A delayed request from a previous visit cannot close the new one.
export function trackViewer(
  lifecycle: EventTarget,
  send: (signal: ViewerSignal) => Promise<void>,
  report: (unconfirmed: boolean) => void,
  finished: () => boolean,
) {
  let commandId = "";
  let sequence = 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  function notify(open: boolean) {
    if (!commandId || finished()) {
      return;
    }
    const id = commandId;
    const order = ++sequence;
    void send({ commandId: id, payload: { open, sequence: order } }).then(
      () => {
        if (id === commandId && order === sequence && open) {
          report(false);
        }
      },
      () => {
        if (id === commandId && order === sequence && open && !finished()) {
          report(true);
        }
      },
    );
  }
  function renew() {
    notify(true);
  }
  function enter() {
    if (commandId || finished()) {
      return;
    }
    commandId = crypto.randomUUID();
    sequence = 0;
    renew();
    timer = setInterval(renew, WATCH_RENEWAL_MS);
  }
  function leave() {
    clearInterval(timer);
    notify(false);
    commandId = "";
  }
  enter();
  lifecycle.addEventListener("pagehide", leave);
  lifecycle.addEventListener("pageshow", enter);
  lifecycle.addEventListener("online", renew);
  return () => {
    lifecycle.removeEventListener("pagehide", leave);
    lifecycle.removeEventListener("pageshow", enter);
    lifecycle.removeEventListener("online", renew);
    leave();
  };
}
