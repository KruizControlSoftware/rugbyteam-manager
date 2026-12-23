import { localDateTime } from "@/lib/local-time";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { DEFAULT_KIT_COLOR, normalizeKitColor } from "@rugbyteam-manager/schemas";
import { loadAmplifyDataClient } from "@/lib/load-amplify-data-client";
import { MatchFlowNotification } from "@/components/MatchFlowNotification";
import type { MatchFlowKind } from "@/components/MatchFlowNotification";
import type { SeasonMatchItem } from "./SeasonScheduleView";

interface TacticalInstruction {
  id: string;
  label: string;
  category: string;
  tooltip: string;
}

const TACTICAL_INSTRUCTIONS: ReadonlyArray<TacticalInstruction> = [
  {
    id: "blitzDefense",
    label: "Rush Blitz Defense",
    category: "Defense",
    tooltip:
      "Line speed surges upward to shut down the opposition fly-half early, increasing tackle dominance at the risk of wide overlap gaps.",
  },
  {
    id: "territoryKick",
    label: "Kick for Territory",
    category: "Tactics",
    tooltip:
      "Halfbacks prioritize spiral touch-finders and 50:22 exits to pin the opponent deep inside their own 22m zone.",
  },
  {
    id: "wideTempo",
    label: "High-Tempo Wide Ball",
    category: "Attack",
    tooltip:
      "Quick ruck recycling and wide miss-passes stretch the defensive wall toward the touchlines, demanding high handling and stamina.",
  },
  {
    id: "pickAndGo",
    label: "Forward Pick & Go",
    category: "Attack",
    tooltip:
      "Tight-five forwards carry narrow around the fringes to wear down opposition defenders and build close-range phases.",
  },
  {
    id: "jackalContest",
    label: "Aggressive Jackal",
    category: "Breakdown",
    tooltip:
      "Back-rowers compete fiercely over the tackled ball to win turnover penalties, increasing penalty concession risk.",
  },
  {
    id: "benchImpact",
    label: "Early Impact Bench",
    category: "Management",
    tooltip:
      "Deploys fresh front-row and back-row finishers early to inject late-game energy and set-piece power.",
  },
];

interface MatchActionEvent {
  id: string;
  minuteLabel: string;
  text: string;
  highlight: boolean;
}

interface MatchTeamKit {
  jerseyColor: string;
  shortsColor: string;
}

interface MatchKitColors {
  home: MatchTeamKit;
  away: MatchTeamKit;
}

const DEFAULT_MATCH_KIT: MatchTeamKit = {
  jerseyColor: DEFAULT_KIT_COLOR,
  shortsColor: DEFAULT_KIT_COLOR,
};
const DEFAULT_MATCH_KIT_COLORS: MatchKitColors = {
  home: DEFAULT_MATCH_KIT,
  away: DEFAULT_MATCH_KIT,
};

function MatchKitSwatches({
  teamName,
  kit,
  align = "left",
}: {
  teamName: string;
  kit: MatchTeamKit;
  align?: "left" | "right";
}) {
  return (
    <div
      aria-label={`${teamName} kit colors`}
      className={`mt-1 flex items-center gap-2 text-[9px] text-slate-400 ${align === "right" ? "justify-end" : "justify-start"}`}
    >
      <span className="inline-flex items-center gap-1">
        Jersey
        <span
          aria-label={`Jersey ${kit.jerseyColor}`}
          className="inline-block h-3 w-3 rounded-sm border border-slate-500"
          style={{ backgroundColor: kit.jerseyColor }}
        />
      </span>
      <span className="inline-flex items-center gap-1">
        Shorts
        <span
          aria-label={`Shorts ${kit.shortsColor}`}
          className="inline-block h-3 w-3 rounded-sm border border-slate-500"
          style={{ backgroundColor: kit.shortsColor }}
        />
      </span>
    </div>
  );
}

export interface LiveMatchWindowProps {
  myTeamId: string;
  matches: ReadonlyArray<SeasonMatchItem>;
  manualMatch?: SeasonMatchItem | null;
  onManualMatchClosed?: () => void;
  onMatchCompleted: (match: SeasonMatchItem, source: "scheduled" | "manual") => void;
}

function parseMatchKickoffMs(match: SeasonMatchItem): number {
  return Date.parse(`${match.matchDateGmt}T${match.matchTimeGmt}:00Z`);
}

function getMatchFlowKind(
  match: SeasonMatchItem,
  myTeamId: string,
  isManual: boolean,
): MatchFlowKind {
  if (match.competitionType === "cup") {
    return "cup";
  }
  if (match.competitionType === "friendly") {
    const viewerIsHome = match.homeTeamId === myTeamId;
    const viewerInitiated =
      typeof match.initiatedByHomeTeam === "boolean"
        ? match.initiatedByHomeTeam === viewerIsHome
        : isManual;
    return viewerInitiated ? "outgoing-friendly" : "incoming-friendly";
  }
  if (match.competitionType === "challenge") {
    const viewerIsHome = match.homeTeamId === myTeamId;
    const viewerInitiated =
      typeof match.initiatedByHomeTeam === "boolean"
        ? match.initiatedByHomeTeam === viewerIsHome
        : isManual;
    return viewerInitiated ? "outgoing-challenge" : "incoming-challenge";
  }
  return "championship";
}

function formatMmSs(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

const COUNTDOWN_WINDOW_MS = 5 * 60 * 1000;
const LIVE_MATCH_WINDOW_MS = 4 * 60 * 1000;
const PRESENCE_HEARTBEAT_INTERVAL_MS = 90 * 1000;

export function LiveMatchWindow({
  myTeamId,
  matches,
  manualMatch = null,
  onManualMatchClosed,
  onMatchCompleted,
}: LiveMatchWindowProps) {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [activeMatchId, setActiveMatchId] = useState<string | null>(null);
  const [isMatchFinished, setIsMatchFinished] = useState(false);
  const [hasDismissedFinishedBanner, setHasDismissedFinishedBanner] = useState(false);

  const [displayHomeScore, setDisplayHomeScore] = useState<number>(0);
  const [displayAwayScore, setDisplayAwayScore] = useState<number>(0);
  const [matchKitColors, setMatchKitColors] = useState<MatchKitColors>(DEFAULT_MATCH_KIT_COLORS);
  const [matchStartedAtMs, setMatchStartedAtMs] = useState<number | null>(null);
  const [clockText, setClockText] = useState<string>("0:00");
  const [actionLog, setActionLog] = useState<Array<MatchActionEvent>>([]);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [reconnectNonce, setReconnectNonce] = useState(0);
  const [switches, setSwitches] = useState<Record<string, boolean>>({
    blitzDefense: false,
    territoryKick: true,
    wideTempo: false,
    pickAndGo: true,
    jackalContest: false,
    benchImpact: false,
  });

  // Draggable splitter percentages
  const [leftColPct, setLeftColPct] = useState<number>(64);
  const [topRowPct, setTopRowPct] = useState<number>(56);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const leftColRef = useRef<HTMLDivElement | null>(null);
  const draggingAxisRef = useRef<"horizontal" | "vertical" | null>(null);
  const triggeredMatchIdsRef = useRef<Set<string>>(new Set());
  const lastEventSequenceRef = useRef<Record<string, number>>({});
  const completionNotifiedRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const retainedMatchIds = new Set(matches.map((match) => match.id));
    if (manualMatch) {
      retainedMatchIds.add(manualMatch.id);
    }
    for (const matchId of triggeredMatchIdsRef.current) {
      if (!retainedMatchIds.has(matchId)) {
        triggeredMatchIdsRef.current.delete(matchId);
      }
    }
    for (const matchId of completionNotifiedRef.current) {
      if (!retainedMatchIds.has(matchId)) {
        completionNotifiedRef.current.delete(matchId);
      }
    }
    for (const matchId of Object.keys(lastEventSequenceRef.current)) {
      if (!retainedMatchIds.has(matchId)) {
        delete lastEventSequenceRef.current[matchId];
      }
    }
  }, [manualMatch, matches]);

  const nextScheduledKickoffMs = useMemo(() => {
    return matches
      .filter(
        (match) =>
          match.status === "scheduled" &&
          (match.homeTeamId === myTeamId || match.awayTeamId === myTeamId),
      )
      .map(parseMatchKickoffMs)
      .filter((kickoffMs) => kickoffMs > nowMs)
      .sort((left, right) => left - right)[0];
  }, [matches, myTeamId, nowMs]);

  // Keep the countdown precise near kickoff and sleep for the rest of the day.
  useEffect(() => {
    let timeout: number | undefined;
    let interval: number | undefined;

    const clearTimers = () => {
      if (timeout !== undefined) {
        window.clearTimeout(timeout);
        timeout = undefined;
      }
      if (interval !== undefined) {
        window.clearInterval(interval);
        interval = undefined;
      }
    };

    const updateClock = () => setNowMs(Date.now());

    const configureClock = () => {
      clearTimers();
      updateClock();

      if (
        document.visibilityState !== "visible" ||
        activeMatchId !== null ||
        nextScheduledKickoffMs === undefined
      ) {
        return;
      }

      const remainingMs = nextScheduledKickoffMs - Date.now();
      if (remainingMs > COUNTDOWN_WINDOW_MS) {
        timeout = window.setTimeout(configureClock, remainingMs - COUNTDOWN_WINDOW_MS);
        return;
      }

      if (remainingMs > 0) {
        interval = window.setInterval(() => {
          const currentMs = Date.now();
          setNowMs(currentMs);
          if (currentMs >= nextScheduledKickoffMs && interval !== undefined) {
            window.clearInterval(interval);
            interval = undefined;
          }
        }, 1000);
      }
    };

    configureClock();
    document.addEventListener("visibilitychange", configureClock);
    window.addEventListener("pageshow", configureClock);
    return () => {
      clearTimers();
      document.removeEventListener("visibilitychange", configureClock);
      window.removeEventListener("pageshow", configureClock);
    };
  }, [activeMatchId, nextScheduledKickoffMs]);

  const presenceWindowEndsAtMs = useMemo(() => {
    const currentMs = nowMs;
    let latestEndMs: number | undefined;
    for (const match of matches) {
      if (match.homeTeamId !== myTeamId && match.awayTeamId !== myTeamId) {
        continue;
      }
      const kickoffMs = parseMatchKickoffMs(match);
      const endMs = kickoffMs + LIVE_MATCH_WINDOW_MS;
      const startMs = kickoffMs - COUNTDOWN_WINDOW_MS;
      if (
        (match.status === "scheduled" || match.status === "live") &&
        currentMs >= startMs &&
        currentMs <= endMs
      ) {
        latestEndMs = Math.max(latestEndMs ?? endMs, endMs);
      }
    }
    return latestEndMs;
  }, [matches, myTeamId, nowMs]);

  // Presence only matters to the hourly dispatcher around an actual match.
  useEffect(() => {
    if (presenceWindowEndsAtMs === undefined) {
      return;
    }

    let inFlight = false;
    let disposed = false;
    let heartbeat: number | undefined;
    const presenceDeadline = window.setTimeout(
      () => {
        disposed = true;
        if (heartbeat !== undefined) {
          window.clearInterval(heartbeat);
          heartbeat = undefined;
        }
      },
      Math.max(0, presenceWindowEndsAtMs - Date.now()),
    );

    const sendHeartbeat = async () => {
      if (
        inFlight ||
        disposed ||
        Date.now() >= presenceWindowEndsAtMs ||
        document.visibilityState !== "visible"
      ) {
        return;
      }
      inFlight = true;
      try {
        const client = await loadAmplifyDataClient();
        const result = await client.mutations.recordManagerHeartbeat({
          managerProfileId: myTeamId,
        });
        if (!disposed && result.errors?.length) {
          console.error("Could not record manager heartbeat:", result.errors[0]?.message);
        }
      } catch (error) {
        if (!disposed) {
          console.error("Could not record manager heartbeat:", error);
        }
      } finally {
        inFlight = false;
      }
    };

    const startVisibleHeartbeat = () => {
      if (document.visibilityState !== "visible" || Date.now() >= presenceWindowEndsAtMs) {
        if (heartbeat !== undefined) {
          window.clearInterval(heartbeat);
          heartbeat = undefined;
        }
        return;
      }

      if (heartbeat === undefined) {
        void sendHeartbeat();
        heartbeat = window.setInterval(() => void sendHeartbeat(), PRESENCE_HEARTBEAT_INTERVAL_MS);
      }
    };

    startVisibleHeartbeat();
    document.addEventListener("visibilitychange", startVisibleHeartbeat);
    return () => {
      disposed = true;
      window.clearTimeout(presenceDeadline);
      document.removeEventListener("visibilitychange", startVisibleHeartbeat);
      if (heartbeat !== undefined) {
        window.clearInterval(heartbeat);
      }
    };
  }, [myTeamId, presenceWindowEndsAtMs]);

  // Find next upcoming match (within 5 minutes) or currently live match
  const candidateMatch = useMemo(() => {
    if (manualMatch) {
      return manualMatch;
    }
    const myMatches = matches.filter((m) => m.homeTeamId === myTeamId || m.awayTeamId === myTeamId);

    if (activeMatchId) {
      const existing = myMatches.find((m) => m.id === activeMatchId);
      if (existing) {
        return existing;
      }
    }

    const live = myMatches.find((m) => m.status === "live");
    if (live) {
      return live;
    }

    const upcoming = myMatches
      .filter((m) => m.status === "scheduled")
      .map((m) => ({ match: m, kickoffMs: parseMatchKickoffMs(m) }))
      .filter(
        ({ kickoffMs }) => kickoffMs - nowMs <= 5 * 60 * 1000 && nowMs - kickoffMs <= 4 * 60 * 1000,
      )
      .sort((a, b) => a.kickoffMs - b.kickoffMs);

    return upcoming[0]?.match ?? null;
  }, [matches, myTeamId, activeMatchId, nowMs, manualMatch]);

  const secondsUntilKickoff = useMemo(() => {
    if (!candidateMatch) {
      return null;
    }
    const kickoffMs = parseMatchKickoffMs(candidateMatch);
    return Math.ceil((kickoffMs - nowMs) / 1000);
  }, [candidateMatch, nowMs]);

  // Both participants observe the same server events through Amplify Data's
  // owner-authorized AppSync WebSocket subscriptions. Clients never simulate or
  // persist a match score themselves.
  const applyMatchPayload = useCallback(
    (match: SeasonMatchItem, sequence: number, eventType: string, value: unknown) => {
      if (sequence <= (lastEventSequenceRef.current[match.id] ?? -1)) {
        return;
      }
      lastEventSequenceRef.current[match.id] = sequence;
      const payload = typeof value === "string" ? (JSON.parse(value) as unknown) : value;
      if (typeof payload !== "object" || payload === null) {
        return;
      }
      // AppSync JSON is checked for an object before individual fields are narrowed below.
      // oxlint-disable-next-line quality/no-unsafe-dictionary-type, typescript/no-unsafe-type-assertion
      const data = payload as Record<string, unknown>;
      if (eventType === "started") {
        const startedAt =
          typeof data.startedAtIso === "string" ? Date.parse(data.startedAtIso) : Date.now();
        setMatchStartedAtMs(Number.isFinite(startedAt) ? startedAt : Date.now());
        setClockText("4:00");
        setIsMatchFinished(false);
        setActionLog([
          {
            id: `${match.id}-kickoff`,
            minuteLabel: "0:00",
            text: `Kick-off! ${match.homeTeamName} vs ${match.awayTeamName}.`,
            highlight: false,
          },
        ]);
        return;
      }
      if (eventType === "try") {
        const teamName = String(data.teamName ?? "A team");
        const homeScore = Number(data.homeScore ?? 0);
        const awayScore = Number(data.awayScore ?? 0);
        setDisplayHomeScore(homeScore);
        setDisplayAwayScore(awayScore);
        setActionLog((current) => [
          ...current.filter((item) => item.id !== `${match.id}-try-${sequence}`),
          {
            id: `${match.id}-try-${sequence}`,
            minuteLabel: `${sequence}:00`,
            text: `TRY! ${teamName} score. ${homeScore} – ${awayScore}.`,
            highlight: true,
          },
        ]);
        return;
      }
      if (eventType === "completed") {
        const homeScore = Number(data.homeScore ?? 0);
        const awayScore = Number(data.awayScore ?? 0);
        setDisplayHomeScore(homeScore);
        setDisplayAwayScore(awayScore);
        setClockText("0:00");
        setIsMatchFinished(true);
        setActionLog((current) => [
          ...current.filter((item) => item.id !== `${match.id}-fulltime`),
          {
            id: `${match.id}-fulltime`,
            minuteLabel: "4:00",
            text: `Full-time: ${match.homeTeamName} ${homeScore} – ${awayScore} ${match.awayTeamName}.`,
            highlight: true,
          },
        ]);
        if (!completionNotifiedRef.current.has(match.id)) {
          completionNotifiedRef.current.add(match.id);
          onMatchCompleted(match, manualMatch?.id === match.id ? "manual" : "scheduled");
        }
      }
    },
    [manualMatch, onMatchCompleted],
  );

  const launchAndObserveMatch = useCallback(
    async (match: SeasonMatchItem) => {
      triggeredMatchIdsRef.current.add(match.id);
      setActiveMatchId(match.id);
      setIsModalOpen(true);
      setMatchKitColors(DEFAULT_MATCH_KIT_COLORS);
      setHasDismissedFinishedBanner(false);
      setConnectionError(null);
      const client = await loadAmplifyDataClient();
      const subscription = client.models.MatchLiveEvent.onCreate().subscribe({
        next: (event) => {
          if (event.matchId !== match.id) {
            return;
          }
          const sequence = Number(event.sequence);
          applyMatchPayload(match, sequence, String(event.eventType), event.payload);
        },
        error: () => setConnectionError("The live match connection was interrupted."),
      });
      const { data, errors } = await client.queries.getActiveMatchSession({
        matchId: match.id,
        managerProfileId: myTeamId,
      });
      if (errors?.length || !data) {
        subscription.unsubscribe();
        throw new Error(errors?.[0]?.message ?? "Could not reconnect to the match session.");
      }
      let snapshot: unknown = data;
      if (typeof snapshot === "string") {
        snapshot = JSON.parse(snapshot) as unknown;
      }
      if (typeof snapshot === "object" && snapshot !== null) {
        // The authorized session response is JSON; each accessed value is narrowed below.
        // oxlint-disable-next-line quality/no-unsafe-dictionary-type, typescript/no-unsafe-type-assertion
        const state = snapshot as Record<string, unknown>;
        const sessionSequence = Number(state.eventSequence ?? 0);
        if (Number.isFinite(sessionSequence)) {
          lastEventSequenceRef.current[match.id] = Math.max(
            lastEventSequenceRef.current[match.id] ?? -1,
            sessionSequence,
          );
        }
        const startedAt =
          typeof state.startedAtIso === "string" ? Date.parse(state.startedAtIso) : Number.NaN;
        if (Number.isFinite(startedAt)) {
          setMatchStartedAtMs(startedAt);
        }
        const matchData = state.match;
        if (typeof matchData === "object" && matchData !== null) {
          // The nested match values are narrowed by typeof checks before use.
          // oxlint-disable-next-line quality/no-unsafe-dictionary-type, typescript/no-unsafe-type-assertion
          const result = matchData as Record<string, unknown>;
          const homeScore = typeof result.homeScore === "number" ? result.homeScore : 0;
          const awayScore = typeof result.awayScore === "number" ? result.awayScore : 0;
          setDisplayHomeScore(homeScore);
          setDisplayAwayScore(awayScore);
          setMatchKitColors({
            home: {
              jerseyColor: normalizeKitColor(result.homeJerseyColor),
              shortsColor: normalizeKitColor(result.homeShortsColor),
            },
            away: {
              jerseyColor: normalizeKitColor(result.awayJerseyColor),
              shortsColor: normalizeKitColor(result.awayShortsColor),
            },
          });
          const winnersRaw = state.winners;
          const parsedWinners: unknown =
            typeof winnersRaw === "string" ? (JSON.parse(winnersRaw) as unknown) : [];
          const winners = Array.isArray(parsedWinners)
            ? parsedWinners.filter((winner): winner is string => typeof winner === "string")
            : [];
          let runningHome = 0;
          let runningAway = 0;
          const restored: Array<MatchActionEvent> = [
            {
              id: `${match.id}-kickoff`,
              minuteLabel: "0:00",
              text: `Kick-off! ${match.homeTeamName} vs ${match.awayTeamName}.`,
              highlight: false,
            },
          ];
          winners.forEach((winnerId, index) => {
            if (index >= Number(state.eventSequence ?? 0)) {
              return;
            }
            if (winnerId === match.homeTeamId) {
              runningHome += 5;
            } else {
              runningAway += 5;
            }
            restored.push({
              id: `${match.id}-try-${index + 1}`,
              minuteLabel: `${index + 1}:00`,
              text: `TRY! ${winnerId === match.homeTeamId ? match.homeTeamName : match.awayTeamName} score. ${runningHome} – ${runningAway}.`,
              highlight: true,
            });
          });
          if (state.status === "completed") {
            restored.push({
              id: `${match.id}-fulltime`,
              minuteLabel: "4:00",
              text: `Full-time: ${match.homeTeamName} ${homeScore} – ${awayScore} ${match.awayTeamName}.`,
              highlight: true,
            });
            setIsMatchFinished(true);
            if (!completionNotifiedRef.current.has(match.id)) {
              completionNotifiedRef.current.add(match.id);
              onMatchCompleted(match, manualMatch?.id === match.id ? "manual" : "scheduled");
            }
          } else {
            setIsMatchFinished(false);
          }
          setActionLog(restored);
          lastEventSequenceRef.current[match.id] = Number(state.eventSequence ?? 0);
        }
      }
      return () => subscription.unsubscribe();
    },
    [applyMatchPayload, manualMatch, myTeamId, onMatchCompleted],
  );

  useEffect(() => {
    if (!matchStartedAtMs || isMatchFinished) {
      return;
    }
    const updateClock = () => {
      const remaining = Math.max(0, 240 - Math.floor((Date.now() - matchStartedAtMs) / 1000));
      setClockText(`${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, "0")}`);
    };
    updateClock();
    const timer = window.setInterval(updateClock, 1000);
    return () => window.clearInterval(timer);
  }, [matchStartedAtMs, isMatchFinished]);

  useEffect(() => {
    if (!candidateMatch) {
      return;
    }
    if (manualMatch?.id === candidateMatch.id) {
      let disposed = false;
      let unsubscribe: (() => void) | undefined;
      // This effect synchronizes the modal with its server session subscription.
      // oxlint-disable-next-line react/set-state-in-effect
      void launchAndObserveMatch(candidateMatch)
        .then((cleanup) => {
          if (disposed) {
            cleanup?.();
          } else {
            unsubscribe = cleanup;
          }
        })
        .catch((error: unknown) => {
          triggeredMatchIdsRef.current.delete(candidateMatch.id);
          setConnectionError(
            error instanceof Error ? error.message : "Could not reconnect to match.",
          );
        });
      return () => {
        disposed = true;
        unsubscribe?.();
      };
    }
    if (secondsUntilKickoff === null) {
      return;
    }
    if (
      secondsUntilKickoff <= 0 &&
      (!triggeredMatchIdsRef.current.has(candidateMatch.id) || reconnectNonce > 0)
    ) {
      let disposed = false;
      let unsubscribe: (() => void) | undefined;
      void launchAndObserveMatch(candidateMatch)
        .then((cleanup) => {
          if (disposed) {
            cleanup?.();
          } else {
            unsubscribe = cleanup;
          }
        })
        .catch((error: unknown) => {
          triggeredMatchIdsRef.current.delete(candidateMatch.id);
          setConnectionError(
            error instanceof Error ? error.message : "Could not reconnect to match.",
          );
        });
      return () => {
        disposed = true;
        unsubscribe?.();
      };
    }
  }, [candidateMatch, manualMatch, reconnectNonce, secondsUntilKickoff, launchAndObserveMatch]);

  // Draggable splitter pointer handlers
  useEffect(() => {
    function handlePointerMove(e: PointerEvent) {
      if (!draggingAxisRef.current) {
        return;
      }
      if (draggingAxisRef.current === "horizontal" && containerRef.current) {
        const rect = containerRef.current.getBoundingClientRect();
        const pct = ((e.clientX - rect.left) / rect.width) * 100;
        setLeftColPct(Math.min(80, Math.max(35, pct)));
      } else if (draggingAxisRef.current === "vertical" && leftColRef.current) {
        const rect = leftColRef.current.getBoundingClientRect();
        const pct = ((e.clientY - rect.top) / rect.height) * 100;
        setTopRowPct(Math.min(78, Math.max(28, pct)));
      }
    }

    function handlePointerUp() {
      draggingAxisRef.current = null;
    }

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
    };
  }, []);

  function handleCloseModal() {
    setIsModalOpen(false);
    if (manualMatch) {
      setActiveMatchId(null);
      // Keep an unfinished manual claim in the dashboard so it can be reopened.
      // Once finished, closing the view dismisses its client-side placeholder.
      if (isMatchFinished) {
        onManualMatchClosed?.();
      }
      return;
    }
    if (isMatchFinished) {
      setHasDismissedFinishedBanner(true);
    }
  }

  async function toggleTactic(switchId: string) {
    const enabled = !switches[switchId];
    setSwitches((current) => ({ ...current, [switchId]: enabled }));
    if (!activeMatchId) {
      return;
    }
    try {
      const client = await loadAmplifyDataClient();
      const result = await client.mutations.submitMatchCommand({
        matchId: activeMatchId,
        managerProfileId: myTeamId,
        commandId: crypto.randomUUID(),
        commandType: "strategy",
        payload: { switchId, enabled },
      });
      if (result.errors?.length) {
        setSwitches((current) =>
          current[switchId] === enabled ? { ...current, [switchId]: !enabled } : current,
        );
        setConnectionError(result.errors[0]?.message ?? "Could not save this tactic.");
      }
    } catch (error) {
      setSwitches((current) =>
        current[switchId] === enabled ? { ...current, [switchId]: !enabled } : current,
      );
      setConnectionError(error instanceof Error ? error.message : "Could not save this tactic.");
    }
  }

  const showCountdownBanner =
    candidateMatch !== null &&
    secondsUntilKickoff !== null &&
    secondsUntilKickoff > 0 &&
    secondsUntilKickoff <= 300 &&
    !isModalOpen;

  const showReopenNotification =
    candidateMatch !== null &&
    secondsUntilKickoff !== null &&
    secondsUntilKickoff <= 0 &&
    !hasDismissedFinishedBanner;
  const candidateFlowKind = candidateMatch
    ? getMatchFlowKind(candidateMatch, myTeamId, manualMatch?.id === candidateMatch.id)
    : undefined;
  const candidateKit = candidateMatch ? matchKitColors : undefined;
  const leftColumnStyle: CSSProperties & { "--left-column-width": string } = {
    "--left-column-width": `${leftColPct}%`,
  };
  const topRowStyle: CSSProperties & { "--top-row-height": string } = {
    "--top-row-height": `${topRowPct}%`,
  };

  return (
    <>
      {showCountdownBanner &&
        candidateMatch &&
        secondsUntilKickoff !== null &&
        candidateFlowKind && (
          <div className="sticky top-14 z-40 px-4 pt-3">
            <MatchFlowNotification
              flow={candidateFlowKind}
              state="countdown"
              teams={`${candidateMatch.homeTeamName} vs ${candidateMatch.awayTeamName}`}
              countdown={formatMmSs(secondsUntilKickoff)}
              kickoffLocal={localDateTime(candidateMatch.matchDateGmt, candidateMatch.matchTimeGmt)}
            />
          </div>
        )}

      {showReopenNotification && candidateMatch && candidateFlowKind && (
        <div className="sticky top-14 z-40 px-4 pt-3">
          <MatchFlowNotification
            flow={candidateFlowKind}
            state={isMatchFinished ? "completed" : "in-progress"}
            teams={`${candidateMatch.homeTeamName} vs ${candidateMatch.awayTeamName}`}
            score={`${displayHomeScore} – ${displayAwayScore}`}
            onOpen={() => {
              setIsModalOpen(true);
              setReconnectNonce((value) => value + 1);
            }}
          />
        </div>
      )}

      {/* Centered Live Match Window Modal */}
      {isModalOpen && candidateMatch && candidateKit && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-3 backdrop-blur-sm sm:p-6">
          <div className="flex h-[calc(100dvh-1.5rem)] w-[95vw] max-w-7xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl sm:h-[90vh]">
            {/* Modal Header */}
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-slate-800 bg-slate-950 px-3 py-2.5 sm:flex-nowrap sm:px-5 sm:py-3">
              <div className="flex min-w-0 flex-wrap items-center gap-2 sm:flex-nowrap sm:gap-3">
                <span className="inline-block h-2.5 w-2.5 rounded-full bg-emerald-400" />
                <h2 className="text-sm font-bold uppercase tracking-wider text-white">
                  live match window
                </h2>
                <span className="text-xs text-slate-400">
                  {localDateTime(candidateMatch.matchDateGmt, candidateMatch.matchTimeGmt)}
                </span>
              </div>
              <button
                type="button"
                aria-label="Close live match window"
                onClick={handleCloseModal}
                className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-sm font-bold text-slate-300 transition hover:border-slate-500 hover:text-white"
              >
                ×
              </button>
            </div>

            {connectionError && (
              <p
                role="alert"
                className="border-b border-amber-900 bg-amber-950/60 px-4 py-2 text-sm text-amber-200"
              >
                {connectionError} Close and reopen the match window to reconnect.
              </p>
            )}

            {/* Two-Column Split Body */}
            <div
              ref={containerRef}
              className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain lg:flex-row lg:overflow-hidden"
            >
              {/* Left Column (2 Rows separated by horizontal draggable splitter) */}
              <div
                ref={leftColRef}
                style={leftColumnStyle}
                className="flex min-h-0 w-full flex-none flex-col lg:w-[var(--left-column-width)]"
              >
                {/* Upper-Left Subview: Rugby Pitch + Scoreboard + 0:00 -> 4:00 Timer */}
                <div
                  style={topRowStyle}
                  className="flex h-auto min-h-60 flex-col justify-between bg-slate-950 p-3 sm:p-4 lg:h-[var(--top-row-height)] lg:min-h-0"
                >
                  {/* Scoreboard & Clock */}
                  <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 rounded-xl border border-slate-800 bg-slate-900/90 px-2 py-2.5 sm:px-4">
                    <div className="min-w-0 flex-1">
                      <p className="text-[11px] uppercase tracking-wider text-slate-400">Home</p>
                      <p className="truncate text-sm font-bold text-white">
                        {candidateMatch.homeTeamName}
                      </p>
                      <MatchKitSwatches
                        teamName={candidateMatch.homeTeamName}
                        kit={candidateKit.home}
                      />
                    </div>

                    <div className="mx-1 flex items-center gap-1.5 sm:mx-4 sm:gap-4">
                      <span className="font-mono text-xl font-black text-emerald-400 sm:text-2xl">
                        {displayHomeScore}
                      </span>
                      <div className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-center sm:px-3">
                        <div className="font-mono text-sm font-bold text-amber-400">
                          {clockText}
                        </div>
                        <div className="text-[10px] uppercase tracking-wider text-slate-400">
                          {isMatchFinished ? "Full Time" : "Live"}
                        </div>
                      </div>
                      <span className="font-mono text-xl font-black text-emerald-400 sm:text-2xl">
                        {displayAwayScore}
                      </span>
                    </div>

                    <div className="min-w-0 flex-1 text-right">
                      <p className="text-[11px] uppercase tracking-wider text-slate-400">Away</p>
                      <p className="truncate text-sm font-bold text-white">
                        {candidateMatch.awayTeamName}
                      </p>
                      <MatchKitSwatches
                        teamName={candidateMatch.awayTeamName}
                        kit={candidateKit.away}
                        align="right"
                      />
                    </div>
                  </div>

                  {/* Graphical Rugby Field */}
                  <div className="relative mt-3 flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-xl border border-emerald-800/60 bg-emerald-950/60 p-2">
                    <svg
                      viewBox="0 0 600 320"
                      className="h-full w-full max-h-64"
                      role="img"
                      aria-label="Rugby pitch"
                    >
                      <rect
                        x="10"
                        y="10"
                        width="580"
                        height="300"
                        rx="6"
                        fill="#065f46"
                        stroke="#a7f3d0"
                        strokeWidth="2"
                      />
                      {/* In-goal try lines */}
                      <line x1="60" y1="10" x2="60" y2="310" stroke="#ecfdf5" strokeWidth="2" />
                      <line x1="540" y1="10" x2="540" y2="310" stroke="#ecfdf5" strokeWidth="2" />
                      {/* 22m lines */}
                      <line x1="155" y1="10" x2="155" y2="310" stroke="#a7f3d0" strokeWidth="1.5" />
                      <line x1="445" y1="10" x2="445" y2="310" stroke="#a7f3d0" strokeWidth="1.5" />
                      {/* 10m dashed lines */}
                      <line
                        x1="255"
                        y1="10"
                        x2="255"
                        y2="310"
                        stroke="#a7f3d0"
                        strokeWidth="1"
                        strokeDasharray="6 6"
                      />
                      <line
                        x1="345"
                        y1="10"
                        x2="345"
                        y2="310"
                        stroke="#a7f3d0"
                        strokeWidth="1"
                        strokeDasharray="6 6"
                      />
                      {/* Halfway line */}
                      <line x1="300" y1="10" x2="300" y2="310" stroke="#ffffff" strokeWidth="2" />
                      {/* Goalposts */}
                      <line x1="60" y1="142" x2="60" y2="178" stroke="#fbbf24" strokeWidth="4" />
                      <line x1="540" y1="142" x2="540" y2="178" stroke="#fbbf24" strokeWidth="4" />
                      {/* Ball marker */}
                      <ellipse
                        cx="300"
                        cy="160"
                        rx="9"
                        ry="6"
                        fill="#f8fafc"
                        stroke="#0f172a"
                        strokeWidth="2"
                      />
                    </svg>
                  </div>
                </div>

                {/* Horizontal Draggable Splitter */}
                <div
                  role="separator"
                  aria-orientation="horizontal"
                  onPointerDown={() => {
                    draggingAxisRef.current = "vertical";
                  }}
                  className="hidden h-2 cursor-row-resize items-center justify-center bg-slate-800 hover:bg-emerald-500/50 lg:flex"
                >
                  <div className="h-0.5 w-10 rounded-full bg-slate-500" />
                </div>

                {/* Lower-Left Subview: Tactical Remote Control */}
                <div className="flex min-h-72 flex-none flex-col overflow-y-auto bg-slate-900/90 p-3 sm:p-4 lg:min-h-0 lg:flex-1">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300">
                      Tactical Remote Control
                    </h3>
                    <span className="text-[11px] text-slate-400">
                      Hover over a switch for tactical details
                    </span>
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    {TACTICAL_INSTRUCTIONS.map((instr) => {
                      const isOn = Boolean(switches[instr.id]);
                      return (
                        <div
                          key={instr.id}
                          title={instr.tooltip}
                          className={`group relative flex items-center justify-between rounded-xl border p-3 transition ${
                            isOn
                              ? "border-emerald-500/60 bg-emerald-500/10"
                              : "border-slate-800 bg-slate-950/70 hover:border-slate-700"
                          }`}
                        >
                          <div className="pr-3">
                            <p className="text-[10px] uppercase tracking-wider text-slate-400">
                              {instr.category}
                            </p>
                            <p className="text-xs font-semibold text-slate-100">{instr.label}</p>
                          </div>

                          <button
                            type="button"
                            role="switch"
                            aria-checked={isOn}
                            aria-label={instr.label}
                            onClick={() => void toggleTactic(instr.id)}
                            className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${
                              isOn ? "bg-emerald-500" : "bg-slate-700"
                            }`}
                          >
                            <span
                              className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${
                                isOn ? "translate-x-5" : "translate-x-0"
                              }`}
                            />
                          </button>

                          {/* Rich Hover Tooltip */}
                          <div className="pointer-events-none absolute bottom-full left-1/2 z-30 mb-2 hidden w-64 -translate-x-1/2 rounded-lg border border-slate-700 bg-slate-950 p-2.5 text-[11px] leading-relaxed text-slate-200 shadow-xl group-hover:block">
                            {instr.tooltip}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Vertical Draggable Splitter */}
              <div
                role="separator"
                aria-orientation="vertical"
                onPointerDown={() => {
                  draggingAxisRef.current = "horizontal";
                }}
                className="hidden w-2 cursor-col-resize items-center justify-center bg-slate-800 hover:bg-emerald-500/50 lg:flex"
              >
                <div className="h-10 w-0.5 rounded-full bg-slate-500" />
              </div>

              {/* Right Column: Vertical Scrollable Match Action Feed */}
              <div className="flex min-h-72 flex-none flex-col bg-slate-950/90 p-3 sm:p-4 lg:min-h-0 lg:flex-1">
                <h3 className="mb-3 text-xs font-bold uppercase tracking-wider text-slate-300">
                  Match Commentary &amp; Actions
                </h3>
                <div className="flex-1 space-y-2 overflow-y-auto pr-1">
                  {actionLog.map((ev) => (
                    <div
                      key={ev.id}
                      className={`rounded-lg border px-3 py-2 text-xs ${
                        ev.highlight
                          ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
                          : "border-slate-800 bg-slate-900/70 text-slate-300"
                      }`}
                    >
                      <span className="mr-2 font-mono font-bold text-amber-400">
                        [{ev.minuteLabel}]
                      </span>
                      <span>{ev.text}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
