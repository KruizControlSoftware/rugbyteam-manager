import { getCurrentUser } from "aws-amplify/auth";
import { Hub } from "aws-amplify/utils";
import { classifyFailure } from "./recovery";

const signal = "rugby:session-change";

// Amplify's auth events are local to the document. Tell other tabs to check
// their own session without passing identities, credentials or profile data.
export function announceSessionChanges() {
  return Hub.listen("auth", ({ payload }) => {
    if (payload.event !== "signedIn" && payload.event !== "signedOut") {
      return;
    }
    try {
      const channel = new window.BroadcastChannel(signal);
      channel.postMessage("check");
      channel.close();
    } catch {
      try {
        window.localStorage.setItem(signal, "check");
        window.localStorage.removeItem(signal);
      } catch {
        // Returning to a tab always rechecks, even without shared storage.
      }
    }
  });
}

export type SessionStatus = "ready" | "connection" | "reload" | "ended";

export function watchManagerSession(userId: string, report: (status: SessionStatus) => void) {
  let generation = 0;
  let ended = false;
  let blocked = false;
  let checking = false;
  let verified = false;
  const listeners = new Set<(ready: boolean) => void>();
  function setVerified(ready: boolean) {
    if (verified !== ready) {
      verified = ready;
      for (const listener of listeners) {
        listener(ready);
      }
    }
  }
  const root = document.documentElement;
  function cover() {
    generation++;
    checking = false;
    // Cover portals as well as the page, synchronously before the next paint.
    root.setAttribute("data-session-locked", "");
    setVerified(false);
  }

  function end() {
    ended = true;
    report("ended");
    // Discard the entire old router and its in-memory callbacks. Never sign out
    // the new manager. The auth route checks the current session on a fresh page.
    window.location.replace("/auth");
  }

  async function check() {
    if (ended) {
      return;
    }
    cover();
    checking = true;
    const current = generation;
    try {
      const user = await getCurrentUser();
      if (current !== generation) {
        return;
      }
      checking = false;
      if (!userId || user.userId !== userId) {
        end();
        return;
      }
      blocked = false;
      if (!document.hidden) {
        report("ready");
        root.removeAttribute("data-session-locked");
        setVerified(true);
      }
    } catch (error) {
      if (current !== generation) {
        return;
      }
      checking = false;
      if (error instanceof Error && error.name === "UserUnAuthenticatedException") {
        end();
        return;
      }
      blocked = true;
      report(classifyFailure(error) === "connection" ? "connection" : "reload");
    }
  }

  function resume() {
    if (document.hidden) {
      cover();
    } else if (!blocked && !checking) {
      // Visibility, pageshow and focus can all describe one return. A new
      // departure or a cross-tab identity signal still supersedes this check.
      void check();
    }
  }
  function blur() {
    // Switching windows can leave the document visible. A later focus must
    // recheck the owner even if the previous verification is still pending.
    checking = false;
  }
  function changed() {
    void check();
  }
  function storage(event: StorageEvent) {
    if (event.key === null || (event.key === signal && event.newValue === "check")) {
      changed();
    }
  }
  let channel: BroadcastChannel | undefined;
  try {
    channel = new window.BroadcastChannel(signal);
    channel.onmessage = changed;
  } catch {
    // The storage event is the fallback in browsers without BroadcastChannel.
  }
  window.addEventListener("storage", storage);
  window.addEventListener("pagehide", cover);
  window.addEventListener("pageshow", resume);
  window.addEventListener("blur", blur);
  window.addEventListener("focus", resume);
  document.addEventListener("visibilitychange", resume);
  resume();
  return {
    retry: check,
    subscribe(listener: (ready: boolean) => void) {
      listeners.add(listener);
      listener(verified);
      return () => listeners.delete(listener);
    },
    stop() {
      ended = true;
      generation++;
      setVerified(false);
      listeners.clear();
      channel?.close();
      window.removeEventListener("storage", storage);
      window.removeEventListener("pagehide", cover);
      window.removeEventListener("pageshow", resume);
      window.removeEventListener("blur", blur);
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", resume);
      root.removeAttribute("data-session-locked");
    },
  };
}
