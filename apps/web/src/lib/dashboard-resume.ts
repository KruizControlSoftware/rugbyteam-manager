type Observer<T> = {
  session?: { subscribe: (listener: (ready: boolean) => void) => () => void };
  read: () => Promise<T>;
  apply: (data: T) => void;
  failure: (error: unknown, retry: () => Promise<void>) => void;
};

// One instance per signed-in club, across panel switches and loader updates.
// A return stays pending until the latest read succeeds or enters recovery.
export function createDashboardResume<T>() {
  let observer: Observer<T> | undefined;
  let writes = 0;
  let blocked = false;
  let verified = true;
  let requested: "dashboard" | (() => void) | undefined;
  let generation = 0;
  let visit = 0;
  let timer: number | undefined;

  function invalidate() {
    generation++;
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timer = undefined;
    }
  }

  async function check(retry = false) {
    if (!observer || !verified || document.hidden || writes || (blocked && !retry)) {
      return;
    }
    if (typeof requested === "function") {
      const refreshFixtures = requested;
      requested = undefined;
      refreshFixtures();
      return;
    }
    const current = ++generation;
    const { read, apply, failure } = observer;
    try {
      const data = await read();
      if (current === generation && !document.hidden) {
        requested = undefined;
        apply(data);
      }
    } catch (error) {
      if (current === generation && !document.hidden) {
        requested = undefined;
        failure(error, retryRead);
      }
    }
  }

  async function retryRead() {
    if (!observer) {
      return;
    }
    invalidate();
    requested = "dashboard";
    await check(true);
  }

  // Invalidate immediately on a save, even if the old read never resolves.
  // Only the last writer can resume a queued read. Saving alone never queues one.
  function schedule() {
    invalidate();
    if (requested && observer && verified && !blocked && !writes && !document.hidden) {
      timer = window.setTimeout(() => {
        timer = undefined;
        void check();
      }, 120);
    }
  }

  // Subviews can receive replies before a returning tab's new revision renders.
  // An explicit retry owns a blocking dialog across focus changes, but even a
  // retry must stop when the originating view or query has been replaced.
  function beginRead(active = () => true, retrying = false) {
    const started = visit;
    return () => active() && (retrying || (verified && started === visit && !document.hidden));
  }

  function leave() {
    visit++;
    requested = undefined;
    invalidate();
  }

  function request() {
    visit++;
    requested = "dashboard";
    schedule();
  }

  // An activation or match event already includes the fixtures. A delayed
  // follow-up must never interrupt that read or bypass its save/dialog guards.
  function requestFixtures(refresh: () => void) {
    if (!requested) {
      requested = refresh;
      schedule();
    }
  }

  function resume() {
    if (document.hidden) {
      leave();
    } else if (!blocked) {
      request();
    }
  }

  function beginWrite() {
    writes++;
    invalidate();
    let done = false;
    return () => {
      if (!done) {
        done = true;
        writes--;
        if (!writes) {
          schedule();
        }
      }
    };
  }

  function setBlocked(pending: boolean) {
    if (pending !== blocked) {
      blocked = pending;
      schedule();
    }
  }

  function watch(next: Observer<T>) {
    observer = next;
    // Keep a return queued during identity checks, including a failed check
    // awaiting Retry. Invalidate older replies before they can queue a second
    // recovery dialog. The save and recovery guards still apply after success.
    const unsubscribe = next.session?.subscribe((ready) => {
      verified = ready;
      schedule();
    });
    if (!next.session) {
      verified = true;
      schedule();
    }
    window.addEventListener("focus", resume);
    window.addEventListener("pageshow", resume);
    window.addEventListener("pagehide", leave);
    document.addEventListener("visibilitychange", resume);
    return () => {
      // Replacing a loader baseline invalidates its response but carries the
      // request to the next observer. A different club gets a fresh instance.
      observer = undefined;
      unsubscribe?.();
      invalidate();
      window.removeEventListener("focus", resume);
      window.removeEventListener("pageshow", resume);
      window.removeEventListener("pagehide", leave);
      document.removeEventListener("visibilitychange", resume);
    };
  }

  return { watch, beginRead, beginWrite, setBlocked, request, requestFixtures };
}
