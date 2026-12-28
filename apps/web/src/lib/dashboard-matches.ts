import { loadAmplifyDataClient } from "./load-amplify-data-client";

type MatchChange = { eventType: "started" | "completed"; matchId: string };
const retryDelays = [1000, 4000, 15_000];

// Amplify normally keeps the subscription across a transport interruption.
// Only replace a listener that failed to start, errored or actually ended.
export function watchDashboardMatches(
  changed: (event?: MatchChange) => void,
  failure: (error: Error, retry: () => void) => void,
  interrupted?: () => void,
) {
  let generation = 0;
  let attempts = 0;
  let stopped = false;
  let waiting = false;
  let blocked = false;
  let timer: number | undefined;
  let subscription: { unsubscribe: () => void } | undefined;
  let stopListening: (() => void) | undefined;

  function retry() {
    if (stopped || !blocked) {
      return;
    }
    attempts = 0;
    blocked = false;
    void connect(true);
  }

  function resume() {
    if (!waiting || document.hidden || !(globalThis.navigator?.onLine ?? true)) {
      return;
    }
    window.clearTimeout(timer);
    void connect(true);
  }

  function online() {
    if (waiting) {
      resume();
    } else if (subscription && !blocked) {
      changed();
    }
  }

  async function connect(replacing: boolean) {
    waiting = false;
    const current = ++generation;
    let listeningSince: number | undefined;
    function ended(cause?: unknown) {
      if (current !== generation) {
        return;
      }
      interrupted?.();
      generation++;
      subscription?.unsubscribe();
      subscription = undefined;
      // Quiet days without a single event must not exhaust the next outage's retries.
      if (listeningSince !== undefined && Date.now() - listeningSince >= 60_000) {
        attempts = 0;
      }
      const delay = retryDelays[attempts++];
      if (delay === undefined) {
        blocked = true;
        failure(new Error("Could not reconnect to live match notifications.", { cause }), retry);
        return;
      }
      waiting = true;
      timer = window.setTimeout(resume, delay);
    }

    try {
      const [client, { onMatchReconnect }] = await Promise.all([
        loadAmplifyDataClient(),
        import("./match-reconnect"),
      ]);
      if (current !== generation) {
        return;
      }
      stopListening ??= onMatchReconnect(() => {
        if (subscription) {
          changed();
        }
      }, interrupted);
      const listener = client.models.MatchLiveEvent.onCreate().subscribe({
        next: ({ eventType, matchId }) => {
          if (current !== generation) {
            return;
          }
          attempts = 0;
          if (
            (eventType === "started" || eventType === "completed") &&
            typeof matchId === "string" &&
            matchId.length > 0
          ) {
            changed({ eventType, matchId });
          }
        },
        error: ended,
        complete: () => ended(),
      });
      // An observable may terminate synchronously inside subscribe().
      if (current !== generation) {
        listener.unsubscribe();
        return;
      }
      subscription = listener;
      listeningSince = Date.now();
      if (replacing) {
        changed();
      }
    } catch (error) {
      ended(error);
    }
  }

  window.addEventListener("online", online);
  document.addEventListener("visibilitychange", resume);
  void connect(false);
  return () => {
    stopped = true;
    generation++;
    waiting = false;
    window.clearTimeout(timer);
    window.removeEventListener("online", online);
    document.removeEventListener("visibilitychange", resume);
    stopListening?.();
    subscription?.unsubscribe();
    subscription = undefined;
  };
}
