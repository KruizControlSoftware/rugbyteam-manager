import type { SeasonMatchItem } from "@/components/SeasonScheduleView";

type Fixture = Pick<
  SeasonMatchItem,
  "id" | "homeTeamId" | "awayTeamId" | "status" | "homeScore" | "awayScore"
>;
type Phase = "started" | "completed";
const delays = [400, 1000, 2500, 5000];

// Subscription delivery can precede both fixture indexes. Wait for the
// announced match itself, never infer a date, score or opponent from a push.
export function createAnnouncedMatches(
  club: string,
  queue: (refresh: () => void) => void,
  refresh: () => void,
) {
  const recent = new Map<string, { phase: Phase; attempts: number; missing: boolean }>();
  let timer: number | undefined;

  function announce(id: string, phase: Phase) {
    const previous = recent.get(id);
    if (previous && (previous.phase === "completed" || phase === "started")) {
      return false;
    }
    // Keep a short history so a repeated push or a late snapshot cannot
    // restart the retry budget. A club can only play one match at a time.
    if (recent.size >= 8 && !previous) {
      const oldest = recent.keys().next().value;
      if (oldest) {
        recent.delete(oldest);
      }
    }
    window.clearTimeout(timer);
    timer = undefined;
    recent.set(id, { phase, attempts: 0, missing: true });
    return true;
  }

  function retry() {
    if (document.hidden || !(globalThis.navigator?.onLine ?? true)) {
      return;
    }
    let needed = false;
    for (const entry of recent.values()) {
      if (entry.missing && entry.attempts < delays.length) {
        entry.attempts++;
        needed = true;
      }
    }
    if (needed) {
      refresh();
    }
  }

  function observed(rows: ReadonlyArray<Fixture>) {
    for (const [id, entry] of recent) {
      // Changing seasons must not restart checks for an earlier result.
      if (!entry.missing) {
        continue;
      }
      const match = rows.find(
        (row) => row.id === id && (row.homeTeamId === club || row.awayTeamId === club),
      );
      const finished =
        match?.status === "completed" &&
        typeof match.homeScore === "number" &&
        typeof match.awayScore === "number";
      entry.missing = !finished && !(entry.phase === "started" && match?.status === "live");
    }
    schedulePending();
  }

  function schedulePending() {
    let delay = Infinity;
    for (const entry of recent.values()) {
      if (entry.missing && entry.attempts < delays.length) {
        delay = Math.min(delay, delays[entry.attempts]);
      }
    }
    if (delay === Infinity) {
      window.clearTimeout(timer);
      timer = undefined;
    } else if (timer === undefined) {
      timer = window.setTimeout(() => {
        timer = undefined;
        queue(retry);
      }, delay);
    }
  }

  function clear() {
    window.clearTimeout(timer);
    timer = undefined;
    recent.clear();
  }

  return {
    announce,
    observed,
    schedulePending,
    clear,
    refresh: () => queue(refresh),
    checking: () =>
      [...recent.values()].some((entry) => entry.missing && entry.attempts < delays.length),
    behind: () =>
      [...recent.values()].some((entry) => entry.missing && entry.attempts >= delays.length),
  };
}
