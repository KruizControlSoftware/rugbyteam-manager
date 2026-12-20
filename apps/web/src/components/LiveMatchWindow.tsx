import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { loadAmplifyDataClient } from "@/lib/load-amplify-data-client";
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

export interface LiveMatchWindowProps {
  myTeamId: string;
  matches: ReadonlyArray<SeasonMatchItem>;
  onMatchCompleted: () => void;
}

function parseMatchKickoffMs(match: SeasonMatchItem): number {
  return Date.parse(`${match.matchDateGmt}T${match.matchTimeGmt}:00Z`);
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

export function LiveMatchWindow({ myTeamId, matches, onMatchCompleted }: LiveMatchWindowProps) {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [activeMatchId, setActiveMatchId] = useState<string | null>(null);
  const [isMatchFinished, setIsMatchFinished] = useState(false);
  const [hasDismissedFinishedBanner, setHasDismissedFinishedBanner] = useState(false);

  const [displayHomeScore, setDisplayHomeScore] = useState<number>(0);
  const [displayAwayScore, setDisplayAwayScore] = useState<number>(0);
  const [clockText, setClockText] = useState<string>("0:00");
  const [actionLog, setActionLog] = useState<Array<MatchActionEvent>>([]);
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
  }, [matches, myTeamId, activeMatchId, nowMs]);

  const secondsUntilKickoff = useMemo(() => {
    if (!candidateMatch) {
      return null;
    }
    const kickoffMs = parseMatchKickoffMs(candidateMatch);
    return Math.ceil((kickoffMs - nowMs) / 1000);
  }, [candidateMatch, nowMs]);

  // Trigger fake match completion immediately at 00:00 kick-off when online
  const launchAndSimulateFakeMatch = useCallback(
    async (match: SeasonMatchItem) => {
      if (triggeredMatchIdsRef.current.has(match.id)) {
        return;
      }
      triggeredMatchIdsRef.current.add(match.id);
      if (triggeredMatchIdsRef.current.size > 100) {
        const oldestMatchId = triggeredMatchIdsRef.current.values().next().value;
        if (oldestMatchId) {
          triggeredMatchIdsRef.current.delete(oldestMatchId);
        }
      }

      setActiveMatchId(match.id);
      setIsModalOpen(true);
      setHasDismissedFinishedBanner(false);

      // Immediate fake match presentation: set timer to 4:00 & show 14-7 or 7-14
      const client = await loadAmplifyDataClient();
      const { data: result, errors } = await client.mutations.completeFakeMatch({
        matchId: match.id,
      });
      if (errors?.length || !result) {
        throw new Error(errors?.[0]?.message ?? "Match simulation failed.");
      }
      const parsedResult: unknown = typeof result === "string" ? JSON.parse(result) : result;
      if (
        typeof parsedResult !== "object" ||
        parsedResult === null ||
        !("homeScore" in parsedResult) ||
        !("awayScore" in parsedResult) ||
        typeof parsedResult.homeScore !== "number" ||
        typeof parsedResult.awayScore !== "number"
      ) {
        throw new Error("Match simulation returned an invalid score.");
      }
      const homeScore = parsedResult.homeScore;
      const awayScore = parsedResult.awayScore;
      const homeWins = homeScore > awayScore;
      const winnerName = homeWins ? match.homeTeamName : match.awayTeamName;
      const loserName = homeWins ? match.awayTeamName : match.homeTeamName;

      setClockText("4:00");
      setDisplayHomeScore(homeScore);
      setDisplayAwayScore(awayScore);
      setActionLog([
        {
          id: "kickoff",
          minuteLabel: "0:00",
          text: `Kick-off! ${match.homeTeamName} vs ${match.awayTeamName}.`,
          highlight: false,
        },
        {
          id: "try1",
          minuteLabel: "1:15",
          text: `TRY & CONVERSION! ${winnerName} break the line to take a 7 - 0 lead.`,
          highlight: true,
        },
        {
          id: "try2",
          minuteLabel: "2:40",
          text: `TRY & CONVERSION! ${loserName} respond off a quick phase play to level at 7 - 7.`,
          highlight: true,
        },
        {
          id: "try3",
          minuteLabel: "3:35",
          text: `TRY & CONVERSION! ${winnerName} score the decisive second try (${homeScore} - ${awayScore}).`,
          highlight: true,
        },
        {
          id: "fulltime",
          minuteLabel: "4:00",
          text: `Full-Time! Final Score: ${match.homeTeamName} ${homeScore} - ${awayScore} ${match.awayTeamName}.`,
          highlight: true,
        },
      ]);
      setIsMatchFinished(true);

      onMatchCompleted();
    },
    [onMatchCompleted],
  );

  useEffect(() => {
    if (!candidateMatch || secondsUntilKickoff === null) {
      return;
    }
    if (secondsUntilKickoff <= 0 && !triggeredMatchIdsRef.current.has(candidateMatch.id)) {
      void launchAndSimulateFakeMatch(candidateMatch);
    }
  }, [candidateMatch, secondsUntilKickoff, launchAndSimulateFakeMatch]);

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
    if (isMatchFinished) {
      setHasDismissedFinishedBanner(true);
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

  return (
    <>
      {/* Pre-match non-closable T-5m blinking countdown banner */}
      {showCountdownBanner && candidateMatch && secondsUntilKickoff !== null && (
        <div className="fixed inset-x-0 top-4 z-50 mx-auto max-w-xl px-4">
          <div className="rounded-2xl border-2 border-amber-400 bg-slate-950/95 p-5 text-center shadow-2xl shadow-amber-500/20">
            <div className="animate-pulse font-mono text-5xl font-black tracking-widest text-amber-400">
              {formatMmSs(secondsUntilKickoff)}
            </div>
            <p className="mt-2 text-sm font-medium text-slate-100">
              Stand-by for your next match...
            </p>
            <p className="mt-1 text-xs text-slate-400">
              {candidateMatch.homeTeamName} vs {candidateMatch.awayTeamName} (
              {candidateMatch.matchTimeGmt} GMT)
            </p>
          </div>
        </div>
      )}

      {/* Background notification with "Open Live Match Window" button */}
      {showReopenNotification && candidateMatch && (
        <div className="fixed bottom-5 right-5 z-40 flex items-center gap-4 rounded-xl border border-emerald-500/60 bg-slate-950/95 px-4 py-3 shadow-xl">
          <div>
            <p className="text-xs font-semibold text-emerald-400">
              {isMatchFinished ? "Match Completed" : "Match In Progress"}
            </p>
            <p className="text-xs text-slate-300">
              {candidateMatch.homeTeamName} {displayHomeScore} - {displayAwayScore}{" "}
              {candidateMatch.awayTeamName}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setIsModalOpen(true)}
            className="rounded-lg bg-emerald-500 px-4 py-2 text-xs font-bold text-slate-950 transition hover:bg-emerald-400"
          >
            Open Live Match Window
          </button>
        </div>
      )}

      {/* Centered Live Match Window Modal */}
      {isModalOpen && candidateMatch && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-3 backdrop-blur-sm sm:p-6">
          <div className="flex h-[90vh] w-[95vw] max-w-7xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl">
            {/* Modal Header */}
            <div className="flex items-center justify-between border-b border-slate-800 bg-slate-950 px-5 py-3">
              <div className="flex items-center gap-3">
                <span className="inline-block h-2.5 w-2.5 rounded-full bg-emerald-400" />
                <h2 className="text-sm font-bold uppercase tracking-wider text-white">
                  live match window
                </h2>
                <span className="text-xs text-slate-400">
                  {candidateMatch.matchDateGmt} · {candidateMatch.matchTimeGmt} GMT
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

            {/* Two-Column Split Body */}
            <div ref={containerRef} className="flex min-h-0 flex-1 flex-col lg:flex-row">
              {/* Left Column (2 Rows separated by horizontal draggable splitter) */}
              <div
                ref={leftColRef}
                style={{ width: `${leftColPct}%` }}
                className="flex min-h-0 w-full flex-col lg:w-auto"
              >
                {/* Upper-Left Subview: Rugby Pitch + Scoreboard + 0:00 -> 4:00 Timer */}
                <div
                  style={{ height: `${topRowPct}%` }}
                  className="flex min-h-0 flex-col justify-between bg-slate-950 p-4"
                >
                  {/* Scoreboard & Clock */}
                  <div className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-900/90 px-4 py-2.5">
                    <div className="min-w-0 flex-1">
                      <p className="text-[11px] uppercase tracking-wider text-slate-400">Home</p>
                      <p className="truncate text-sm font-bold text-white">
                        {candidateMatch.homeTeamName}
                      </p>
                    </div>

                    <div className="mx-4 flex items-center gap-4">
                      <span className="font-mono text-2xl font-black text-emerald-400">
                        {displayHomeScore}
                      </span>
                      <div className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1 text-center">
                        <div className="font-mono text-sm font-bold text-amber-400">
                          {clockText}
                        </div>
                        <div className="text-[10px] uppercase tracking-wider text-slate-400">
                          {isMatchFinished ? "Full Time" : "Live"}
                        </div>
                      </div>
                      <span className="font-mono text-2xl font-black text-emerald-400">
                        {displayAwayScore}
                      </span>
                    </div>

                    <div className="min-w-0 flex-1 text-right">
                      <p className="text-[11px] uppercase tracking-wider text-slate-400">Away</p>
                      <p className="truncate text-sm font-bold text-white">
                        {candidateMatch.awayTeamName}
                      </p>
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
                <div className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-slate-900/90 p-4">
                  <div className="mb-3 flex items-center justify-between">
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
                            onClick={() =>
                              setSwitches((prev) => ({
                                ...prev,
                                [instr.id]: !prev[instr.id],
                              }))
                            }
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
              <div className="flex min-h-0 flex-1 flex-col bg-slate-950/90 p-4">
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
